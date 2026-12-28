import type { BuildItem, BuildItemCategory, Finding } from "@/domain/build/types";
import type { StructuredIntent } from "@/contracts/design";
import type { CandidateSummary } from "@/domain/catalog/ranking";
import { existingPartCategories } from "./revision";
import { isOverBudget } from "./budget-tiers";
import { allocateCategoryBudgets } from "./budget-allocation";
import { transientItemOf, type CandidateQualityContext } from "./proposal";

/**
 * 约束感知的规则选件：先定平台，再让后面的类别受已选件约束。
 *
 * 规则路径此前每类直接取排名第一的候选，跨类目约束（插槽、内存代际、尺寸、供电）
 * 要等整份方案生成后才检查，冲突只能事后换件。这里用同一套确定性规则当裁判，
 * 在挑每一件时就避开会与已选件冲突的候选：
 * - 顺序 cpu → motherboard → cooler → ram → gpu → case → psu → storage（先平台、后受约束的类别）；
 * - 每类按排名逐个试（排名已含预算档位门），取得分最好的候选，得分依次比：
 *   阻断数 → 是否超出预算口径 → 警告数。预算口径夹在中间：一条取舍提醒不能把候选
 *   顶到超预算的型号后面（预算是用户给的硬条件，警告只是提醒），但真正的兼容阻断仍优先避开；
 * - 整类都做不到零阻断、不超预算时退回得分最好的那个，交给后续换件迭代与核验台如实呈现；
 * - pins（用户点名型号 / 模型已选的类别）先落位且不会被换掉——不替换用户明确保留的硬件；
 * - 电源优先取满足容量的最小功率（数据集口径：峰值 × 1.25 ≤ 额定），不为余量多花预算。
 *
 * 这里的 check 只用于"挑选"，不是方案结论的来源：方案摘要与主张仍由编排器注入的
 * 兼容检查工具在整份方案上复核（唯一检查来源）。
 */

export const COMPOSE_ORDER: BuildItemCategory[] = [
  "cpu",
  "motherboard",
  "cooler",
  "ram",
  "gpu",
  "case",
  "psu",
  "storage",
];

/** 电源余量口径：额定功率至少是估算峰值的 1.25 倍（与 R-PSU-001 的 20% 余量告警一致） */
const PSU_HEADROOM = 1.25;
/** 与 R-PSU-001 相同的主板/内存/存储/散热基线功耗 */
const OTHER_COMPONENTS_BASELINE_WATTS = 80;

export type ComposeInput = {
  /** 类别 → 候选（保持排名顺序） */
  byCategory: ReadonlyMap<BuildItemCategory, CandidateSummary[]>;
  intent: StructuredIntent;
  /** 兼容裁判：必须接受不完整清单（规则对缺项返回 null，unknown 不视为阻断） */
  check: (items: BuildItem[]) => Finding[];
  /** 必选件（canonicalId）：先落位且不被替换 */
  pins?: Partial<Record<BuildItemCategory, string>>;
  qualityContextByCanonicalId?: ReadonlyMap<string, CandidateQualityContext>;
};

type Chosen = { candidate: CandidateSummary; item: BuildItem };

type ConstraintScore = { blocks: number; overBudget: boolean; warns: number };

function scoreOf(
  check: ComposeInput["check"],
  chosen: readonly Chosen[],
  item: BuildItem,
  candidate: CandidateSummary,
  intent: Pick<StructuredIntent, "budgetCents" | "useCases">,
): ConstraintScore {
  const findings = check([...chosen.map((entry) => entry.item), item]);
  return {
    blocks: findings.filter((finding) => finding.status === "block").length,
    overBudget: isOverBudget(candidate, intent),
    warns: findings.filter((finding) => finding.status === "warn").length,
  };
}

/** 得分比较：阻断 → 超预算 → 警告（预算是硬条件，取舍提醒不是） */
function isCleaner(next: ConstraintScore, current: ConstraintScore): boolean {
  if (next.blocks !== current.blocks) return next.blocks < current.blocks;
  if (next.overBudget !== current.overBudget) return !next.overBudget;
  return next.warns < current.warns;
}

function isClean(score: ConstraintScore): boolean {
  return score.blocks === 0 && !score.overBudget && score.warns === 0;
}

/** 估算整机峰值（与 R-PSU-001 同公式）；CPU 功耗未知时返回 null，电源保持排名顺序 */
function estimatedPeakWatts(chosen: readonly Chosen[]): number | null {
  const cpu = chosen.find((entry) => entry.candidate.category === "cpu");
  const gpu = chosen.find((entry) => entry.candidate.category === "gpu");
  const cpuWatts = cpu?.candidate.spec["ptpMaxWatts"] ?? cpu?.candidate.spec["tdpWatts"];
  if (typeof cpuWatts !== "number") return null;
  const gpuWatts = gpu?.candidate.spec["tdpWatts"];
  return cpuWatts + (typeof gpuWatts === "number" ? gpuWatts : 0) + OTHER_COMPONENTS_BASELINE_WATTS;
}

/** 电源：够用的里面功率最小的排前面，其余保持排名顺序跟在后面 */
function orderForCategory(category: BuildItemCategory, bucket: readonly CandidateSummary[], chosen: readonly Chosen[]): CandidateSummary[] {
  if (category !== "psu") return [...bucket];
  const peak = estimatedPeakWatts(chosen);
  if (peak === null) return [...bucket];
  const isSufficient = (candidate: CandidateSummary) => {
    const rated = candidate.spec["ratedWatts"];
    return typeof rated === "number" && rated >= peak * PSU_HEADROOM;
  };
  return [
    ...bucket.filter(isSufficient).sort((a, b) => Number(a.spec["ratedWatts"]) - Number(b.spec["ratedWatts"])),
    ...bucket.filter((candidate) => !isSufficient(candidate)),
  ];
}

/** 各类别里用户点名的型号（exact 优先于 alias，各取第一条）——这些是 pins，不参与替换 */
export function namedPicksOf(pool: readonly CandidateSummary[]): Partial<Record<BuildItemCategory, string>> {
  const picks: Partial<Record<BuildItemCategory, string>> = {};
  const categories = [...new Set(pool.map((candidate) => candidate.category))];
  for (const category of categories) {
    const named = pool.find((candidate) => candidate.category === category && candidate.bucket === "exact")
      ?? pool.find((candidate) => candidate.category === category && candidate.bucket === "alias");
    if (named) picks[category] = named.canonicalId;
  }
  return picks;
}

export function composeCoherentPicks(input: ComposeInput): Partial<Record<BuildItemCategory, string>> {
  const exclude = new Set(existingPartCategories(input.intent.existingParts));
  const chosen: Chosen[] = [];
  const picks: Partial<Record<BuildItemCategory, string>> = {};

  const choose = (candidate: CandidateSummary): Chosen => {
    const item = transientItemOf(candidate, input.qualityContextByCanonicalId?.get(candidate.canonicalId));
    chosen.push({ candidate, item });
    picks[candidate.category] = candidate.canonicalId;
    return chosen[chosen.length - 1]!;
  };

  // 第一遍：pins 先落位（用户点名 / 模型已选），后续类别围绕它们选
  for (const category of COMPOSE_ORDER) {
    if (exclude.has(category)) continue;
    const pinnedId = input.pins?.[category];
    const pinned = pinnedId ? input.byCategory.get(category)?.find((candidate) => candidate.canonicalId === pinnedId) : undefined;
    if (pinned) choose(pinned);
  }

  // 第二遍：其余类别按约束传播逐个挑选；若后续仍有带价类别，同步留出最低余量避免提前花光整机预算
  const budgetCents = input.intent.budgetCents;
  const pinnedCategories = new Set(Object.keys(picks) as BuildItemCategory[]);
  const minPriceByCategory = new Map<BuildItemCategory, number>();
  for (const category of COMPOSE_ORDER) {
    if (exclude.has(category) || pinnedCategories.has(category)) continue;
    const priced = (input.byCategory.get(category) ?? [])
      .map((candidate) => candidate.priceCents)
      .filter((price): price is number => price !== null && price > 0);
    if (priced.length > 0) minPriceByCategory.set(category, Math.min(...priced));
  }

  for (const category of COMPOSE_ORDER) {
    if (exclude.has(category) || picks[category]) continue;
    const bucket = input.byCategory.get(category) ?? [];
    if (bucket.length === 0) continue;
    const runningPriced = chosen.reduce((sum, entry) => sum + (entry.candidate.priceCents ?? 0), 0);
    let minRemaining = 0;
    for (const remainingCategory of COMPOSE_ORDER) {
      if (remainingCategory === category || exclude.has(remainingCategory) || picks[remainingCategory]) continue;
      minRemaining += minPriceByCategory.get(remainingCategory) ?? 0;
    }
    let best: { candidate: CandidateSummary; score: ConstraintScore } | null = null;
    for (const candidate of orderForCategory(category, bucket, chosen)) {
      const item = transientItemOf(candidate, input.qualityContextByCanonicalId?.get(candidate.canonicalId));
      const baseScore = scoreOf(input.check, chosen, item, candidate, input.intent);
      const exceedsTotal =
        budgetCents !== null &&
        budgetCents > 0 &&
        candidate.priceCents !== null &&
        runningPriced + candidate.priceCents + minRemaining > budgetCents;
      const score: ConstraintScore = {
        ...baseScore,
        overBudget: baseScore.overBudget || exceedsTotal,
      };
      if (!best || isCleaner(score, best.score)) best = { candidate, score };
      if (isClean(score)) break;
    }
    choose(best!.candidate);
  }

  // 第三遍：确定性整机合价调优（仅当有已审核价格且合计超预算时生效，最多 16 步）
  if (budgetCents !== null && budgetCents > 0) {
    const categoryBudgets = allocateCategoryBudgets(input.intent, [...exclude]);
    const blockCountOf = (list: readonly Chosen[]): number =>
      input.check(list.map((entry) => entry.item)).filter((finding) => finding.status === "block").length;
    const totalPricedOf = (list: readonly Chosen[]): number =>
      list.reduce((sum, entry) => sum + (entry.candidate.priceCents ?? 0), 0);

    for (let step = 0; step < 16; step += 1) {
      const totalPriced = totalPricedOf(chosen);
      if (totalPriced <= budgetCents) break;
      const currentBlocks = blockCountOf(chosen);
      const overage = totalPriced - budgetCents;

      let bestSwap: { index: number; replacement: Chosen; score: number } | null = null;
      for (let i = 0; i < chosen.length; i += 1) {
        const current = chosen[i]!;
        if (pinnedCategories.has(current.candidate.category)) continue;
        if (current.candidate.priceCents === null) continue;
        const target = categoryBudgets?.[current.candidate.category];
        const overRatio = target && target > 0 ? current.candidate.priceCents / target : 1;
        const cheaper = (input.byCategory.get(current.candidate.category) ?? [])
          .filter(
            (candidate) =>
              candidate.canonicalId !== current.candidate.canonicalId &&
              candidate.priceCents !== null &&
              candidate.priceCents < current.candidate.priceCents!,
          )
          // 优先试"降价后刚好最接近目标"的候选（从贵到便宜）
          .sort((a, b) => (b.priceCents ?? 0) - (a.priceCents ?? 0));

        for (const candidate of cheaper) {
          const item = transientItemOf(candidate, input.qualityContextByCanonicalId?.get(candidate.canonicalId));
          const trial = [...chosen];
          trial[i] = { candidate, item };
          if (blockCountOf(trial) > currentBlocks) continue;
          const saved = current.candidate.priceCents - (candidate.priceCents ?? 0);
          const fitsNow = saved >= overage ? 1 : 0;
          const swapScore = fitsNow * 100 + overRatio * 10 - (current.candidate.priceCents - saved) / Math.max(budgetCents, 1);
          if (!bestSwap || swapScore > bestSwap.score) {
            bestSwap = { index: i, replacement: { candidate, item }, score: swapScore };
          }
          if (fitsNow === 1) break;
        }
      }
      if (!bestSwap) break;
      chosen[bestSwap.index] = bestSwap.replacement;
      picks[bestSwap.replacement.candidate.category] = bestSwap.replacement.candidate.canonicalId;
    }
  }

  return picks;
}

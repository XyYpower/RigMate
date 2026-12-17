import { describe, expect, it } from "vitest";
import { composeCoherentPicks, namedPicksOf } from "@/domain/design/compose";
import { generateDesignProposal, transientItemOf } from "@/domain/design/proposal";
import { parseDesignIntent } from "@/domain/design/intent";
import { runBuildChecks } from "@/domain/rules/engine";
import type { BuildItemCategory } from "@/domain/build/types";
import type { CandidateSummary } from "@/domain/catalog/ranking";
import type { BuildItem } from "@/domain/build/types";

const INTENT = parseDesignIntent({ rawInput: "1 万预算，玩游戏" });

function candidate(
  category: BuildItemCategory,
  id: string,
  spec: Record<string, unknown>,
  bucket: CandidateSummary["bucket"] = "ranked",
): CandidateSummary {
  return {
    canonicalId: id,
    category,
    name: id,
    spec,
    qualityStatus: "supported",
    sourceIds: [],
    missingFields: [],
    priceCents: null,
    retrievalReasons: [],
    bucket,
  };
}

function byCategoryOf(pool: CandidateSummary[]): Map<BuildItemCategory, CandidateSummary[]> {
  const map = new Map<BuildItemCategory, CandidateSummary[]>();
  for (const entry of pool) {
    const bucket = map.get(entry.category);
    if (bucket) bucket.push(entry);
    else map.set(entry.category, [entry]);
  }
  return map;
}

/** 把挑选结果还原成整份方案，用真实规则复核（模拟编排器的最终核验） */
function proposalWith(pool: CandidateSummary[], picks: Partial<Record<BuildItemCategory, string>>) {
  return generateDesignProposal({
    requestId: "00000000-0000-4000-8000-0000000000c0",
    intent: INTENT,
    candidates: pool,
    preferredIds: picks,
  });
}

const AM5_CPU = candidate("cpu", "cpu-am5", { socket: "AM5", tdpWatts: 65, ptpMaxWatts: 120, tier: 5 });

describe("约束感知的规则选件", () => {
  it("先定平台：主板跟随处理器插槽，不再取排名第一的冲突板", () => {
    const pool = [
      AM5_CPU,
      candidate("motherboard", "mb-am4", { socket: "AM4", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }),
      candidate("motherboard", "mb-am5", { socket: "AM5", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }),
    ];
    const picks = composeCoherentPicks({ byCategory: byCategoryOf(pool), intent: INTENT, check: runBuildChecks });
    expect(picks).toEqual({ cpu: "cpu-am5", motherboard: "mb-am5" });
    const result = proposalWith(pool, picks);
    expect(result.status === "ok" && result.proposal.compatibility.blockCount).toBe(0);
  });

  it("用户点名的型号先落位，其余类别围绕它选（不替换用户保留的硬件）", () => {
    const pool = [
      AM5_CPU,
      candidate("cpu", "cpu-am4", { socket: "AM4", tdpWatts: 65, tier: 4 }),
      candidate("motherboard", "mb-am4", { socket: "AM4", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }),
    ];
    const picks = composeCoherentPicks({
      byCategory: byCategoryOf(pool),
      intent: INTENT,
      check: runBuildChecks,
      pins: { motherboard: "mb-am4" },
    });
    expect(picks).toEqual({ motherboard: "mb-am4", cpu: "cpu-am4" });
  });

  it("散热器必须支持处理器插槽；内存代际跟随主板", () => {
    const pool = [
      AM5_CPU,
      candidate("motherboard", "mb-am5-ddr5", { socket: "AM5", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }),
      candidate("cooler", "cooler-lga-only", { supportedSockets: ["LGA1700", "LGA1851"], heightMm: 150 }),
      candidate("cooler", "cooler-both", { supportedSockets: ["AM5", "LGA1700"], heightMm: 150 }),
      candidate("ram", "ram-ddr4", { ddrType: "DDR4", sticks: 2 }),
      candidate("ram", "ram-ddr5", { ddrType: "DDR5", sticks: 2 }),
    ];
    const picks = composeCoherentPicks({ byCategory: byCategoryOf(pool), intent: INTENT, check: runBuildChecks });
    expect(picks).toMatchObject({ cooler: "cooler-both", ram: "ram-ddr5" });
  });

  it("电源取够用的最小功率：不为多余瓦数花预算", () => {
    const pool = [
      AM5_CPU,
      candidate("gpu", "gpu-220w", { tdpWatts: 220, pcie8pin: 2, twelveVhpwr: 0 }),
      // 峰值 = 120 + 220 + 80 = 420W → 额定 ≥ 525W 才无余量告警
      candidate("psu", "psu-850", { ratedWatts: 850, pcie8pin: 4, twelveVhpwr: 1 }),
      candidate("psu", "psu-650", { ratedWatts: 650, pcie8pin: 2, twelveVhpwr: 0 }),
      candidate("psu", "psu-450", { ratedWatts: 450, pcie8pin: 2, twelveVhpwr: 0 }),
    ];
    const picks = composeCoherentPicks({ byCategory: byCategoryOf(pool), intent: INTENT, check: runBuildChecks });
    expect(picks.psu).toBe("psu-650");
  });

  it("已有硬件的类别不再挑选", () => {
    const pool = [AM5_CPU, candidate("psu", "psu-650", { ratedWatts: 650, pcie8pin: 2, twelveVhpwr: 0 })];
    const picks = composeCoherentPicks({
      byCategory: byCategoryOf(pool),
      intent: { ...INTENT, existingParts: ["已有电源"] },
      check: runBuildChecks,
    });
    expect(picks).toEqual({ cpu: "cpu-am5" });
  });

  it("整类都做不到零阻断时，退回阻断最少的候选并如实留给核验", () => {
    const pool = [
      AM5_CPU,
      candidate("motherboard", "mb-am4-a", { socket: "AM4", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }),
      candidate("motherboard", "mb-am4-b", { socket: "AM4", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }),
    ];
    const picks = composeCoherentPicks({ byCategory: byCategoryOf(pool), intent: INTENT, check: runBuildChecks });
    expect(picks.motherboard).toBe("mb-am4-a");
    const result = proposalWith(pool, picks);
    expect(result.status === "ok" && result.proposal.compatibility.blockCount).toBe(1);
  });

  it("namedPicksOf：每个类别取第一条点名型号，exact 优先于 alias", () => {
    const pool = [
      candidate("gpu", "gpu-alias", { tdpWatts: 200 }, "alias"),
      candidate("gpu", "gpu-exact", { tdpWatts: 220 }, "exact"),
      candidate("gpu", "gpu-ranked", { tdpWatts: 180 }, "ranked"),
      candidate("cpu", "cpu-ranked", { socket: "AM5" }, "ranked"),
    ];
    expect(namedPicksOf(pool)).toEqual({ gpu: "gpu-exact" });
  });

  it("瞬态件带上字段质量层，供规则按 unknown 处理不可用字段", () => {
    const item: BuildItem = transientItemOf(AM5_CPU, { fieldQuality: { socket: "stale" }, evidenceSourceIds: ["src-1"] });
    expect(item.fieldQuality).toEqual({ socket: "stale" });
    expect(transientItemOf(AM5_CPU).fieldQuality).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import {
  buildCategoryCandidates,
  modelLikePhrases,
  unmatchedModelPhrases,
  type RankedCandidate,
} from "@/domain/catalog/ranking";
import type { StructuredIntent } from "@/contracts/design";

// M2 Task 2：分桶召回 + 动态 K + 类目账目（blueprint §6.1 §6.3）。
// 桶序：exact（型号/别名/中文名与型号短语全等）→ alias（别名包含于短语）
//   → ranked（现有规则排序补满）→ diversity（不同性能档补召回 ≤2）。

function entryOf(overrides: Partial<RankedCandidate> & { id: string; name: string }): RankedCandidate {
  return {
    category: "gpu",
    aliases: [],
    spec: {},
    qualityStatus: "supported",
    ...overrides,
  };
}

const INTENT: StructuredIntent = {
  budgetCents: null,
  useCases: [],
  appearance: [],
  existingParts: [],
  constraints: [],
  region: "中国大陆",
};

describe("buildCategoryCandidates（分桶召回）", () => {
  const entries: RankedCandidate[] = [
    entryOf({ id: "gpu-4070s", name: "RTX 4070 SUPER（参考规格）", aliases: ["4070s", "4070 SUPER"], spec: { tier: 7 } }),
    entryOf({ id: "gpu-4060", name: "RTX 4060", aliases: ["4060"], spec: { tier: 5 } }),
    entryOf({ id: "gpu-5090", name: "RTX 5090", aliases: ["5090"], spec: { tier: 10 } }),
    entryOf({ id: "gpu-9070", name: "RX 9070 XT", aliases: ["9070xt"], spec: { tier: 8 } }),
    // 质量门外：不计入 considered 池，但记账
    { ...entryOf({ id: "gpu-partial", name: "Partial GPU", aliases: [] }), qualityStatus: "partial" },
    // 超长名称：质量门内但不进候选，记账
    entryOf({ id: "gpu-longname", name: "X".repeat(200), aliases: [] }),
  ];

  it("无型号短语：全部走 ranked 桶，默认 K=6，账目如实", () => {
    const { candidates, stats } = buildCategoryCandidates({
      entries,
      category: "gpu",
      intent: INTENT,
      queries: [],
    });
    expect(stats.considered).toBe(5); // 质量门内 5 条（含超长名）
    expect(stats.rejectedByQuality).toBe(1);
    expect(stats.rejectedByNameLength).toBe(1);
    expect(stats.pooled).toBe(4);
    for (const candidate of candidates) {
      expect(candidate.bucket).toBe("ranked");
    }
  });

  it("点名型号（run 与别名全等）→ exact 置顶并扩 K", () => {
    const { candidates } = buildCategoryCandidates({
      entries,
      category: "gpu",
      intent: INTENT,
      queries: ["换成 4070S"],
    });
    expect(candidates[0]?.canonicalId).toBe("gpu-4070s");
    expect(candidates[0]?.bucket).toBe("exact");
    // 点名型号激活 K=20：ranked 桶补满全部剩余
    expect(candidates).toHaveLength(4);
    expect(candidates[1]?.bucket).toBe("ranked");
  });

  it("短语与别名规范化后全等 → exact 桶", () => {
    const { candidates } = buildCategoryCandidates({
      entries,
      category: "gpu",
      intent: INTENT,
      queries: ["4070 SUPER"],
    });
    expect(candidates[0]?.canonicalId).toBe("gpu-4070s");
    expect(candidates[0]?.bucket).toBe("exact");
  });

  it("中文别名包含于整句（无 run）→ alias 桶", () => {
    const { candidates } = buildCategoryCandidates({
      entries: [entryOf({ id: "gpu-cruiser", name: "Colorful CVN Cruiser", aliases: ["七彩虹巡洋舰"], spec: { tier: 8 } })],
      category: "gpu",
      intent: INTENT,
      queries: ["就想用七彩虹巡洋舰"],
    });
    expect(candidates[0]?.canonicalId).toBe("gpu-cruiser");
    expect(candidates[0]?.bucket).toBe("alias");
  });

  it("中文名：短语包含 → alias 桶；全等 → exact 桶", () => {
    const contained = buildCategoryCandidates({
      entries: [entryOf({ id: "gpu-zh", name: "Some GPU", nameZh: "小雕显卡", spec: { tier: 3 } })],
      category: "gpu",
      intent: INTENT,
      queries: ["就用小雕显卡"],
    });
    expect(contained.candidates[0]?.canonicalId).toBe("gpu-zh");
    expect(contained.candidates[0]?.bucket).toBe("alias");

    const equal = buildCategoryCandidates({
      entries: [entryOf({ id: "gpu-zh", name: "Some GPU", nameZh: "小雕显卡", spec: { tier: 3 } })],
      category: "gpu",
      intent: INTENT,
      queries: ["小雕显卡"],
    });
    expect(equal.candidates[0]?.bucket).toBe("exact");
  });

  it("diversity 桶：主池之外补不同性能档 ≤2 条", () => {
    // 20 条同档 + 2 条不同档：默认 K=6，主池取前 6，diversity 补 2 条不同档
    const same = Array.from({ length: 20 }, (_, i) =>
      entryOf({ id: `gpu-same-${i}`, name: `Same Tier ${i}`, spec: { tier: 5, perfScore: 100 - i } }),
    );
    const other = [
      entryOf({ id: "gpu-tier2", name: "Low Tier", spec: { tier: 2, perfScore: 20 } }),
      entryOf({ id: "gpu-tier9", name: "High Tier", spec: { tier: 9, perfScore: 90 } }),
    ];
    const { candidates } = buildCategoryCandidates({
      entries: [...same, ...other],
      category: "gpu",
      intent: INTENT,
      queries: [],
    });
    expect(candidates).toHaveLength(8); // 6 主池 + 2 diversity
    const diversity = candidates.filter((candidate) => candidate.bucket === "diversity");
    expect(diversity.map((candidate) => candidate.canonicalId).sort()).toEqual(["gpu-tier2", "gpu-tier9"]);
  });

  it("空类目：pooled=0 且 missing 语义由调用方据 stats 判定", () => {
    const { candidates, stats } = buildCategoryCandidates({
      entries,
      category: "psu",
      intent: INTENT,
      queries: [],
    });
    expect(candidates).toHaveLength(0);
    expect(stats.pooled).toBe(0);
    expect(stats.considered).toBe(0);
  });
});

// 点名匹配的变体守卫（2026-12-18 真实数据发现）：点名 RTX 4060 时 4060 Ti 不能算精确命中。
describe("点名匹配：前缀命中的变体守卫与未命中说明", () => {
  const entries: RankedCandidate[] = [
    entryOf({ id: "gpu-4060", name: "RTX 4060", aliases: ["4060"], spec: { tier: 5, perfScore: 58 } }),
    entryOf({ id: "gpu-4060ti-16g", name: "RTX 4060 Ti 16GB", aliases: ["4060 Ti", "4060ti"], spec: { tier: 6, perfScore: 72 } }),
    entryOf({ id: "gpu-4060ti-8g", name: "RTX 4060 Ti 8GB", aliases: ["4060 Ti 8GB"], spec: { tier: 5, perfScore: 68 } }),
    entryOf({ id: "gpu-5080-fe", name: "RTX 5080 FE 公版（16GB）", aliases: ["5080 FE"], spec: { tier: 9, perfScore: 175 } }),
    // 只有资料不足的条目：过不了质量门，等于没有可用候选
    { ...entryOf({ id: "case-p200a", category: "case", name: "Phanteks Eclipse P200A Performance", aliases: ["P200A"] }), qualityStatus: "partial" },
    entryOf({ id: "case-flux", category: "case", name: "安钛克 FLUX", aliases: ["flux"], spec: { tier: 6 } }),
    // 纯数字别名：不能粘在更长的型号里命中
    entryOf({ id: "gpu-980", name: "GTX 980", aliases: ["GTX 980", "980"], spec: { tier: 3 } }),
    // 处理器：身份文本是中文名 + 一组别名（取自真实目录的别名形态）
    entryOf({
      id: "cpu-7800x",
      category: "cpu",
      name: "锐龙7 7800X",
      aliases: ["锐龙7 7800X", "R7 7800X", "AMD锐龙7 7800X", "77800X", "Ryzen 7 7800X"],
      spec: { tier: 7, perfScore: 60 },
    }),
    entryOf({
      id: "cpu-7800x3d",
      category: "cpu",
      name: "锐龙7 7800X3D",
      aliases: ["锐龙7 7800X3D", "R7 7800X3D", "AMD锐龙7 7800X3D", "锐龙77800X3D", "Ryzen 7 7800X3D"],
      spec: { tier: 8, perfScore: 70 },
    }),
    entryOf({ id: "cpu-245k", category: "cpu", name: "酷睿Ultra 5 245K", aliases: ["Ultra 5 245K", "U5 245K"], spec: { tier: 7, perfScore: 70 } }),
    entryOf({ id: "cpu-245kf", category: "cpu", name: "酷睿Ultra 5 245KF", aliases: ["Ultra 5 245KF", "U5 245KF"], spec: { tier: 7, perfScore: 72 } }),
  ];

  function poolOf(
    queries: string[],
    category: "gpu" | "case" | "cpu" = "gpu",
  ): ReturnType<typeof buildCategoryCandidates>["candidates"] {
    return buildCategoryCandidates({ entries, category, intent: INTENT, queries }).candidates;
  }

  const namedOf = (queries: string[], category: "gpu" | "case" | "cpu" = "gpu") =>
    poolOf(queries, category).filter((candidate) => candidate.bucket === "exact" || candidate.bucket === "alias");

  it("点名 RTX 4060：只有 RTX 4060 是 exact，4060 Ti 两个变体不算", () => {
    const candidates = poolOf(["显卡用 RTX 4060"]);
    expect(candidates[0]?.canonicalId).toBe("gpu-4060");
    expect(candidates[0]?.bucket).toBe("exact");
    expect(candidates.find((candidate) => candidate.canonicalId === "gpu-4060ti-16g")?.bucket).toBe("ranked");
    expect(candidates.find((candidate) => candidate.canonicalId === "gpu-4060ti-8g")?.bucket).toBe("ranked");
    // 点名 4060 Ti 时反过来：只有 Ti 命中
    const ti = poolOf(["显卡用 RTX 4060 Ti"]);
    expect(ti.filter((candidate) => candidate.bucket === "exact").map((candidate) => candidate.canonicalId).sort()).toEqual([
      "gpu-4060ti-16g",
      "gpu-4060ti-8g",
    ]);
  });

  it("不是变体词的前缀仍然算命中：RTX 5080 点名到 RTX 5080 FE 公版", () => {
    const candidates = poolOf(["显卡用 RTX 5080"]);
    expect(candidates[0]?.canonicalId).toBe("gpu-5080-fe");
    expect(candidates[0]?.bucket).toBe("exact");
  });

  it("点名 7800X3D：7800X 的别名被包含不算命中（尾部 3d 是另一个变体）；反过来也一样", () => {
    for (const query of ["处理器用 AMD Ryzen 7 7800X3D", "处理器用 R7 7800X3D"]) {
      expect(namedOf([query], "cpu").map((candidate) => candidate.canonicalId), query).toEqual(["cpu-7800x3d"]);
    }
    expect(namedOf(["处理器用 7800X"], "cpu").map((candidate) => candidate.canonicalId)).toEqual(["cpu-7800x"]);
    // 中文名被整句包含的路径同样守卫：点名不存在的「锐龙 7 9800X4D」不冒充 9800X
    const ghost = buildCategoryCandidates({
      entries: [entryOf({ id: "cpu-9800x", category: "cpu", name: "锐龙7 9800X", nameZh: "锐龙7 9800X", aliases: ["R7 9800X"], spec: { tier: 8 } })],
      category: "cpu",
      intent: INTENT,
      queries: ["锐龙 7 9800X4D"],
    });
    expect(ghost.candidates.every((candidate) => candidate.bucket === "ranked")).toBe(true);
  });

  it("纯数字别名粘在别的数字上不算点名：点名 R7 9800X3D 时 GTX 980（别名 980）不被顺带点名", () => {
    expect(namedOf(["处理器用 R7 9800X3D"])).toEqual([]);
    // 用户确实点了 980（后面没有别的数字）：照常命中
    expect(namedOf(["显卡用 GTX 980"])[0]?.canonicalId).toBe("gpu-980");
    expect(namedOf(["显卡就用 980"])[0]?.canonicalId).toBe("gpu-980");
  });

  it("同是命中时贴得紧的排前面：点名 245K 时 245K 排在 245KF 前（即使 245KF 排序分更高）", () => {
    const named = namedOf(["处理器用 Ultra 5 245K"], "cpu");
    expect(named.filter((candidate) => candidate.bucket === "exact").map((candidate) => candidate.canonicalId)).toEqual([
      "cpu-245k",
      "cpu-245kf",
    ]);
    expect(named[0]?.canonicalId).toBe("cpu-245k");
    // 点名 245KF：245KF 是唯一精确命中
    expect(namedOf(["处理器用 Ultra 5 245KF"], "cpu")[0]?.canonicalId).toBe("cpu-245kf");
  });

  it("modelLikePhrases：只认「字母 + 至少 3 位数字」的短语，排除 3A / 2K 与容量功率规格", () => {
    expect(modelLikePhrases("预算 1.5 万，玩 3A 游戏和剪视频，2K 高刷")).toEqual([]);
    expect(modelLikePhrases("内存要 128GB，电源 1000W，DDR5-6000 也行")).toEqual(["ddr5-6000"]);
    expect(modelLikePhrases("显卡用 RTX 4060，机箱要用 追风者 P200A")).toEqual(["rtx 4060", "p200a"]);
  });

  it("unmatchedModelPhrases：点名了可用型号不算未命中；只有资料不足条目的型号如实报出来（保留用户打的大小写）", () => {
    const pool = [...poolOf(["显卡用 RTX 4060"]), ...poolOf(["机箱要用 追风者 P200A"], "case")];
    expect(unmatchedModelPhrases({ pool, entries, queries: ["显卡用 RTX 4060"] })).toEqual([]);
    expect(unmatchedModelPhrases({ pool, entries, queries: ["机箱要用 追风者 P200A"] })).toEqual(["P200A"]);
    // 没有点名任何型号：什么都不报（3A、预算数字都不是型号）
    expect(unmatchedModelPhrases({ pool: [], entries, queries: ["预算 1.5 万，玩 3A 游戏"] })).toEqual([]);
  });

  it("unmatchedModelPhrases：别名被短语包含（用户打了更长的名字）也算命中", () => {
    const pool = poolOf(["显卡用 NVIDIA GeForce RTX 4060"]);
    expect(pool[0]?.canonicalId).toBe("gpu-4060");
    expect(unmatchedModelPhrases({ pool, entries, queries: ["显卡用 NVIDIA GeForce RTX 4060"] })).toEqual([]);
  });
});

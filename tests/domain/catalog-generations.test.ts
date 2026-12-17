import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  GENERATION_SCORE,
  GENERATION_TABLE,
  GENERATION_TABLE_RAW,
  generationTableSchema,
  isExcludedByDefault,
  normalizeChipsetKey,
  normalizeSocketKey,
  renderGenerationSummary,
  resolveGeneration,
  sanitizeGenerationClaim,
  staleGenerationRows,
} from "@/domain/catalog/generations";
import { mapHwagentRecord, arrayKeyOf, HWAGENT_FILES, ssdArrayOf } from "@/infra/catalog-import/hwagent/map";
import { applyHwagentCorrections, loadHwagentReview } from "@/infra/catalog-import/hwagent/review";

// 平台世代表（数据，不是提示词）：每行带出处；解析只认 spec 里的结构化字段，
// 解析不到返回 null；current 行的证据会过期（G8）。

const mappedSpecs = (): Array<{ category: string; name: string; spec: Record<string, unknown> }> => {
  const review = loadHwagentReview();
  const out: Array<{ category: string; name: string; spec: Record<string, unknown> }> = [];
  for (const file of HWAGENT_FILES) {
    const data = JSON.parse(readFileSync("data/catalog/hwagent/" + file, "utf8")) as Record<string, unknown>;
    const { key, hwCategory } = arrayKeyOf(file);
    const lists: Array<[unknown[], string]> = [[(data[key] as unknown[]) ?? [], hwCategory]];
    if (file === "ram_ssd_full.json") lists.push([ssdArrayOf(data), "storage"]);
    for (const [records, category] of lists) {
      for (const record of records) {
        const raw = record as Record<string, unknown>;
        const sourceId = String(raw.id);
        if (review.quarantineBySourceId.has(sourceId)) continue;
        out.push(mapHwagentRecord(applyHwagentCorrections(review, raw, sourceId).record, sourceId, category as never));
      }
    }
  }
  return out;
};

describe("世代表本身", () => {
  it("原始表可被 schema 解析（唯一 id/键、GPU 样例顺序自检）", () => {
    expect(generationTableSchema.parse(GENERATION_TABLE_RAW)).toHaveLength(GENERATION_TABLE_RAW.length);
    expect(GENERATION_TABLE.length).toBeGreaterThan(30);
  });

  it("每行都有出处与抓取日期；current 行至少一条非范围决策证据", () => {
    for (const row of GENERATION_TABLE) {
      expect(row.evidence.length, row.id).toBeGreaterThan(0);
      for (const ev of row.evidence) expect(ev.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (row.status === "current") expect(row.evidence.some((ev) => ev.level !== "scope"), row.id).toBe(true);
    }
  });

  it("B850 / X870 / B860 / Z890 是当前；B650 / B760 是上一代；不存在的 Z860 解析不到", () => {
    const status = (chipset: string) => resolveGeneration("motherboard", { chipset })?.status;
    expect(status("B850")).toBe("current");
    expect(status("X870")).toBe("current");
    expect(status("X870E")).toBe("current");
    expect(status("B860")).toBe("current");
    expect(status("Z890")).toBe("current");
    expect(status("B650")).toBe("prior");
    expect(status("B760")).toBe("prior");
    expect(status("B550")).toBe("prior");
    expect(status("B560")).toBe("legacy");
    expect(status("X99")).toBe("legacy");
    expect(status("Z860")).toBeUndefined();
  });

  it("summary 从表渲染，包含当前世代关键字", () => {
    const text = renderGenerationSummary();
    expect(text).toContain("B850");
    expect(text).toContain("B860");
    expect(text).toContain("RTX 50");
    expect(text).toContain("RX 9000");
    expect(text).not.toContain("Z860");
  });
});

describe("resolveGeneration", () => {
  it("主板：只认 spec.chipset，营销名里出现芯片组不算", () => {
    expect(resolveGeneration("motherboard", { chipset: "amd b850" })?.status).toBe("current");
    expect(resolveGeneration("motherboard", { socket: "AM5" })).toBeNull();
    expect(resolveGeneration("motherboard", { name: "微星 MAG B850M MORTAR" })).toBeNull();
  });

  it("CPU：插槽归一（Socket AM5 / LGA 1851 / sTR5）", () => {
    expect(normalizeSocketKey("Socket AM5")).toBe("AM5");
    expect(normalizeSocketKey("LGA 1851")).toBe("LGA1851");
    expect(normalizeSocketKey("sTR5")).toBe("STR5");
    expect(normalizeChipsetKey("AMD B850")).toBe("B850");
    expect(resolveGeneration("cpu", { socket: "AM5" })?.status).toBe("current");
    expect(resolveGeneration("cpu", { socket: "LGA1700" })?.status).toBe("prior");
    expect(resolveGeneration("cpu", { socket: "LGA1200" })?.status).toBe("legacy");
    expect(resolveGeneration("cpu", { socket: "sTR5" })?.status).toBe("out_of_scope");
    expect(resolveGeneration("cpu", { socket: "LGA4677" })?.status).toBe("out_of_scope");
  });

  it("GPU：按产品芯片名的系列规则匹配；专业卡/计算卡/矿卡是范围外", () => {
    const status = (gpuChip: string) => resolveGeneration("gpu", { gpuChip })?.status;
    expect(status("RTX 5090 D V2")).toBe("current");
    expect(status("RTX 5090 Founders Edition")).toBe("current");
    expect(status("RX 9070 XT Reference")).toBe("current");
    expect(status("Arc B580")).toBe("current");
    expect(status("RTX 4070 SUPER")).toBe("prior");
    expect(status("RX 7900 XTX")).toBe("prior");
    expect(status("RTX 3080 12GB")).toBe("legacy");
    expect(status("GTX 1080 Ti")).toBe("legacy");
    expect(status("RX 6650 XT")).toBe("legacy");
    expect(status("RTX A4000")).toBe("out_of_scope");
    expect(status("RTX 5000 Ada Generation")).toBe("out_of_scope");
    expect(status("Quadro P2200")).toBe("out_of_scope");
    expect(status("Tesla T4")).toBe("out_of_scope");
    expect(status("L40S")).toBe("out_of_scope");
    expect(status("P106-100")).toBe("out_of_scope");
    // 消费卡不得被专业卡规则误伤
    expect(status("RTX 3060 8GB")).toBe("legacy");
  });

  it("字段缺失或表里没有 → null；无世代概念的类别恒为 null", () => {
    expect(resolveGeneration("gpu", {})).toBeNull();
    expect(resolveGeneration("gpu", { gpuChip: "GPU X" })).toBeNull();
    expect(resolveGeneration("motherboard", { chipset: "B999" })).toBeNull();
    expect(resolveGeneration("ram", { ddrType: "DDR5" })).toBeNull();
    expect(resolveGeneration("case", {})).toBeNull();
  });

  it("得分：current 为正、prior 为 0、legacy/out_of_scope 为负且默认剔除", () => {
    expect(GENERATION_SCORE.current).toBeGreaterThan(0);
    expect(GENERATION_SCORE.prior).toBe(0);
    expect(GENERATION_SCORE.legacy).toBeLessThan(0);
    expect(isExcludedByDefault(resolveGeneration("gpu", { gpuChip: "RTX 3070" }))).toBe(true);
    expect(isExcludedByDefault(resolveGeneration("gpu", { gpuChip: "RTX A6000" }))).toBe(true);
    expect(isExcludedByDefault(resolveGeneration("gpu", { gpuChip: "RTX 5070" }))).toBe(false);
    expect(isExcludedByDefault(resolveGeneration("motherboard", { chipset: "B650" }))).toBe(false);
    expect(isExcludedByDefault(null)).toBe(false);
  });
});

describe("真实数据集覆盖", () => {
  it("hw-agent 全部主板芯片组 / CPU 插槽 / GPU 芯片名都能解析到世代（解析不到的必须显式列出）", () => {
    const allowedUnresolved = new Set<string>();
    const unresolved: string[] = [];
    const distribution: Record<string, number> = {};
    for (const entry of mappedSpecs()) {
      if (!["motherboard", "cpu", "gpu"].includes(entry.category)) continue;
      const match = resolveGeneration(entry.category as "cpu", entry.spec);
      if (!match) {
        const tag = `${entry.category}:${entry.name}`;
        if (!allowedUnresolved.has(tag)) unresolved.push(tag);
        continue;
      }
      distribution[`${entry.category}/${match.status}`] = (distribution[`${entry.category}/${match.status}`] ?? 0) + 1;
    }
    expect(unresolved).toEqual([]);
    // 默认池里仍有足够的当前/上一代显卡可选
    expect(distribution["gpu/current"]).toBeGreaterThanOrEqual(20);
    expect(distribution["gpu/legacy"] + distribution["gpu/out_of_scope"]).toBeGreaterThan(60);
    expect(distribution["motherboard/current"]).toBeGreaterThan(60);
  });
});

describe("选件理由的世代声明守卫", () => {
  const current = resolveGeneration("gpu", { gpuChip: "RTX 5070" });
  const prior = resolveGeneration("gpu", { gpuChip: "RTX 4070" });
  const legacy = resolveGeneration("gpu", { gpuChip: "RTX 3060" });

  it("候选不是 current、理由却说“最新/新一代” → 换成确定性说明", () => {
    const result = sanitizeGenerationClaim({ generation: prior, retrievalReasons: ["必填字段 4/4 完整", "世代：NVIDIA GeForce RTX 40 上一代，仍在售"], reason: "RTX 4070 是最新一代显卡，性能强" });
    expect(result.sanitized).toBe(true);
    expect(result.reason).toContain("按规则排序入选");
    expect(result.reason).not.toContain("最新一代");
    expect(sanitizeGenerationClaim({ generation: legacy, retrievalReasons: [], reason: "新一代架构" }).sanitized).toBe(true);
  });

  it("current 候选、或理由没提世代 → 原样保留", () => {
    expect(sanitizeGenerationClaim({ generation: current, retrievalReasons: [], reason: "最新一代架构，功耗更低" })).toEqual({ reason: "最新一代架构，功耗更低", sanitized: false });
    expect(sanitizeGenerationClaim({ generation: prior, retrievalReasons: [], reason: "显存 12GB 适合剪辑" })).toEqual({ reason: "显存 12GB 适合剪辑", sanitized: false });
    expect(sanitizeGenerationClaim({ generation: null, retrievalReasons: [], reason: "最新款" })).toEqual({ reason: "最新款", sanitized: false });
  });
});

describe("过期检查（G8 的计算基础）", () => {
  it("证据抓取日距今超过 183 天的 current 行被判过期；prior/legacy 不参与", () => {
    const currentCount = GENERATION_TABLE.filter((row) => row.status === "current").length;
    expect(currentCount).toBeGreaterThan(10);
    // 证据全部抓取于 2026-12-17：当天与第 182 天（2027-06-17）不过期，第 184 天（2027-06-19）全部过期
    expect(staleGenerationRows(GENERATION_TABLE, "2026-12-17")).toHaveLength(0);
    expect(staleGenerationRows(GENERATION_TABLE, "2027-06-17")).toHaveLength(0);
    const stale = staleGenerationRows(GENERATION_TABLE, "2027-06-19");
    expect(stale).toHaveLength(currentCount);
    expect(stale.every((row) => row.status === "current")).toBe(true);
  });
});

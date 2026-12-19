import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createAgentAttempt, orchestrateDesignGeneration } from "@/application/agent/orchestrator";
import { parseDesignIntent } from "@/domain/design/intent";
import { STEP_FAILURE_TEXT } from "@/domain/design/narrative";
import type { RankedCandidate } from "@/domain/catalog/ranking";
import { createAgentTools } from "@/application/agent/tools/registry";

/**
 * Agent 编排器测试（v2 Phase 5 §8）：
 * 状态机相位顺序、事件审计字段、守卫回退、池空/候选不足/grounding 阻断三条异常路径。
 */

const tempDir = mkdtempSync(join(tmpdir(), "rigmate-agent-orchestrator-"));
process.env.RIGMATE_DB_PATH = join(tempDir, "orchestrator.db");

const { seedCatalogFixtureIntoDb } = await import("@/infra/catalog-import/fixture");
seedCatalogFixtureIntoDb();

const { loadCatalogEntries } = await import("@/infra/db/repositories/catalog-repository");
const { loadPriceContext } = await import("@/application/design/price-context");

afterAll(async () => {
  const { closeDatabase } = await import("@/infra/db/client");
  closeDatabase();
  rmSync(tempDir, { recursive: true, force: true });
});

const CATEGORIES = ["cpu", "motherboard", "gpu", "ram", "storage", "psu", "cooler", "case"] as const;
const INTENT_RAW = "2 万预算，白色海景房，剪辑和游戏";
const INTENT = parseDesignIntent({ rawInput: INTENT_RAW });

function attempt() {
  return createAgentAttempt({
    model: "test-model",
    promptVersion: "selection-v1",
    deadlineMs: 20_000,
  });
}

function fixtureRetrieve() {
  const entries = loadCatalogEntries() as RankedCandidate[];
  return {
    catalogSize: entries.length,
    entries,
    priceByCanonicalId: loadPriceContext({ region: "中国大陆" }),
  };
}

describe("Agent 编排器（Phase 5）", () => {
  it("工具复核是方案摘要和主张的唯一检查来源，调用一次", async () => {
    const context = fixtureRetrieve();
    const tools = createAgentTools(context);
    const realCheck = tools.runCompatibilityCheck;
    let checkCalls = 0;
    tools.runCompatibilityCheck = (input) => {
      checkCalls += 1;
      return realCheck(input).map((finding) => ({ ...finding, status: "unknown" as const }));
    };
    const result = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a007", intent: INTENT,
      attempt: attempt(), categories: CATEGORIES, retrieve: () => context, tools,
    });
    expect(checkCalls).toBe(1);
    expect(result.proposal?.compatibility.passCount).toBe(0);
    expect(result.proposal?.compatibility.status).toBe("unknown");
  });

  it("工具故障阻止回答并记录异常，不伪装成候选为空", async () => {
    const context = fixtureRetrieve();
    const tools = createAgentTools(context);
    tools.searchCatalog = () => { throw new Error("internal database detail"); };
    const result = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a008", intent: INTENT,
      attempt: attempt(), categories: CATEGORIES, retrieve: () => context, tools,
    });
    expect(result.status).toBe("blocked");
    expect(result.runtimeEvents.some((event) => event.errorCode === "TOOL_UNAVAILABLE")).toBe(true);
    expect(JSON.stringify(result)).not.toContain("internal database detail");
  });

  it("编排结果暴露质量门候选池（混合建议层的输入，不影响正式路径）", async () => {
    const context = fixtureRetrieve();
    const result = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a009", intent: INTENT,
      attempt: attempt(), categories: CATEGORIES, retrieve: () => context,
    });
    expect(result.status).toBe("ok");
    expect(result.pool.length).toBeGreaterThan(0);
    for (const candidate of result.pool) {
      expect(["verified", "supported"]).toContain(candidate.qualityStatus);
    }
  });

  it("正常路径：相位按主链推进，事件携带审计字段，主张全部入账", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a001",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      retrieve: fixtureRetrieve,
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.proposal?.items.length).toBe(8);
    expect(outcome.usedModelPath).toBe(false);
    expect(outcome.grounding?.ok).toBe(true);

    // 主链相位按序推进（同相位过程事件如工具复核留痕会复用相位名，按去重序列比对）
    const phases = [...new Set(outcome.runtimeEvents.map((event) => event.phase))];
    expect(phases).toEqual([
      "received",
      "screened",
      "understanding",
      "retrieved",
      "composed",
      "validated",
      "answered",
    ]);
    for (const event of outcome.runtimeEvents) {
      expect(event.attemptId).toBe(outcome.attempts[0]!.attemptId);
      expect(event.at).toBeTruthy();
    }
    // retrieved 事件携带检索命中与工具调用留痕（池 = 各类全部合格候选 15 条；提案取每类第一名 8 件）
    const retrieved = outcome.runtimeEvents.find((event) => event.phase === "retrieved");
    expect(retrieved?.retrievalIds?.length).toBe(15);
    for (const item of outcome.proposal?.items ?? []) {
      expect(retrieved?.retrievalIds).toContain(item.catalogId);
    }
    expect(retrieved?.toolCalls?.[0]?.tool).toBe("searchCatalog");
    expect(retrieved?.toolCalls?.some((call) => call.tool === "searchEvidence")).toBe(true);
    expect(outcome.runtimeEvents.find((event) => event.phase === "validated")?.toolCalls?.[0]?.tool).toBe("runCompatibilityCheck");

    // 主张：8 条 catalog_fact + 8 条 price_fact + 规则结果若干
    const kinds = outcome.claims.map((claim) => claim.kind);
    expect(kinds.filter((kind) => kind === "catalog_fact")).toHaveLength(8);
    expect(kinds.filter((kind) => kind === "price_fact")).toHaveLength(8);
    expect(kinds).toContain("rule_result");
  });

  it("模型路径：守卫通过的选择被采用（usedModelPath）", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a002",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      retrieve: fixtureRetrieve,
      tryModelSelection: async (pool) => {
        const selected: Partial<Record<string, string>> = {};
        for (const candidate of pool) {
          selected[candidate.category] ??= candidate.canonicalId;
        }
        return { selectedIds: selected, rationaleByCategory: { cpu: "模型选择的理由" } };
      },
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.usedModelPath).toBe(true);
    expect(outcome.selectedCategoryCount).toBe(8);
    expect(outcome.fallbackReason).toBeNull();
    expect(outcome.proposal?.items.find((item) => item.category === "cpu")?.rationale).toBe("模型选择的理由");
  });

  it("守卫拒绝 → 回退规则排序：anomaly + fallback 事件留痕，方案照常产出", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a003",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      retrieve: fixtureRetrieve,
      tryModelSelection: async () => null,
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.usedModelPath).toBe(false);
    expect(outcome.fallbackReason).toContain("模型路径");
    const anomaly = outcome.runtimeEvents.find((event) => event.phase === "anomaly");
    expect(anomaly?.errorCode).toBe("MODEL_FALLBACK");
    expect(anomaly?.fallback).toEqual({
      reason: outcome.fallbackReason,
      from: "test-model",
      to: "rule-engine",
    });
    // 规则路径仍然给出完整方案
    expect(outcome.proposal?.items.length).toBe(8);
  });

  it("过程文案是用户语言：不含内部术语与类别内部键，原始回退原因只留在审计字段", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a009",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      retrieve: fixtureRetrieve,
      tryModelSelection: async () => null,
    });
    for (const text of outcome.runtimeEvents.map((runtimeEvent) => runtimeEvent.message)) {
      expect(text).not.toContain("质量门");
      expect(text).not.toContain("安全筛查");
      expect(text).not.toMatch(/已检索 (cpu|motherboard|gpu|ram|storage|psu|cooler|case)/);
    }
    // 逐类检索行用中文类别名，仍保留「命中 N 个候选」（会话页检索摘要依赖）
    expect(outcome.runtimeEvents.some((runtimeEvent) => runtimeEvent.message.startsWith("主板：命中 "))).toBe(true);
    // 用户看到的是统一说法；模型名与原始原因只在 fallback 审计字段里
    const anomaly = outcome.runtimeEvents.find((runtimeEvent) => runtimeEvent.phase === "anomaly");
    expect(anomaly?.message).toBe(STEP_FAILURE_TEXT.selection);
    expect(anomaly?.fallback?.reason).toContain("模型路径");
    expect(anomaly?.fallback?.from).toBe("test-model");
  });

  it("点名了目录里没有的型号：unavailableNamed 如实报出（助手据此说明），方案照常产出", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a010",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      modelQueries: ["机箱要用 追风者 P200A"],
      retrieve: fixtureRetrieve,
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.proposal?.items.length).toBe(8);
    expect(outcome.unavailableNamed).toEqual(["P200A"]);
    // 没有点名型号时不报（预算数字、用途说法都不是型号）
    const plain = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a011",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      modelQueries: [INTENT_RAW],
      retrieve: fixtureRetrieve,
    });
    expect(plain.unavailableNamed).toEqual([]);
  });

  it("池空：empty_pool + EMPTY_CANDIDATE_POOL，不产出方案", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a004",
      intent: INTENT,
      attempt: attempt(),
      categories: [...CATEGORIES],
      retrieve: () => ({ catalogSize: 0, entries: [], priceByCanonicalId: new Map() }),
    });
    expect(outcome.status).toBe("empty_pool");
    expect(outcome.proposal).toBeNull();
    const anomaly = outcome.runtimeEvents.find((event) => event.phase === "anomaly");
    expect(anomaly?.errorCode).toBe("EMPTY_CANDIDATE_POOL");
  });

  it("候选不足：insufficient 携带缺失类别", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a005",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "gpu"],
      retrieve: () => ({
        catalogSize: 2,
        entries: loadCatalogEntries().filter((entry) => entry.category === "gpu") as RankedCandidate[],
        priceByCanonicalId: new Map(),
      }),
    });
    // 池级缺失如实返回（cpu 无候选）；gpu 可选时生成器产出单件方案并诚实标注，不硬凑八类
    expect(outcome.missingCategories).toEqual(["cpu"]);
    expect(outcome.proposal?.items.map((item) => item.category)).toEqual(["gpu"]);
    expect(outcome.proposal?.fitNotes.join("；")).toContain("候选不足");
  });

  it("超过截止时间：模型尝试直接跳过并回退规则", async () => {
    const expired = attempt();
    expired.deadlineAt = new Date(Date.now() - 1000).toISOString();
    let modelCalled = false;
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000a006",
      intent: INTENT,
      attempt: expired,
      categories: [...CATEGORIES],
      retrieve: fixtureRetrieve,
      tryModelSelection: async () => {
        modelCalled = true;
        return null;
      },
    });
    expect(modelCalled).toBe(false);
    expect(outcome.status).toBe("ok");
    expect(outcome.fallbackReason).toContain("截止时间");
  });
});

describe("有限迭代：检查 → 模型换件 → 再检查", () => {
  // 合成池：AM4 主板 + AM5 CPU 必然产生 R-CPU-MB-001 阻断；换 AM5 主板即解除。
  // 规则路径本身会避开冲突（约束感知选件），所以这里的冲突都由模型选择强制选出 AM4 主板来制造。
  const incompatiblePool: RankedCandidate[] = [
    { id: "cpu-am5-a", category: "cpu", name: "AM5 CPU A", aliases: [], spec: { socket: "AM5", tdpWatts: 120 }, qualityStatus: "supported" },
    { id: "mb-am4-x", category: "motherboard", name: "AM4 Board X", aliases: [], spec: { socket: "AM4", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 2, sataPorts: 4, pcieX16Slots: 1 }, qualityStatus: "supported" },
    { id: "mb-am4-z", category: "motherboard", name: "AM4 Board Z", aliases: [], spec: { socket: "AM4", ramType: "DDR5", formFactor: "ATX", ramSlots: 2, m2Slots: 1, sataPorts: 2, pcieX16Slots: 1 }, qualityStatus: "supported" },
    { id: "mb-am5-y", category: "motherboard", name: "AM5 Board Y", aliases: [], spec: { socket: "AM5", ramType: "DDR5", formFactor: "ATX", ramSlots: 4, m2Slots: 3, sataPorts: 4, pcieX16Slots: 1 }, qualityStatus: "supported" },
    { id: "case-x", category: "case", name: "Case X", aliases: [], spec: { supportedFormFactors: ["ATX"], maxGpuLengthMm: 400, maxCoolerHeightMm: 180 }, qualityStatus: "supported" },
  ];

  function incompatibleRetrieve() {
    return { catalogSize: incompatiblePool.length, entries: incompatiblePool, priceByCanonicalId: new Map() };
  }

  /** 模型选错板：强制 AM4 主板进入方案，制造插槽冲突 */
  const picksAm4Board = async () => ({ selectedIds: { motherboard: "mb-am4-x" } });

  it("换件减少阻断：采纳并在事件中留痕", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000b001",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "motherboard", "case"],
      retrieve: incompatibleRetrieve,
      tryModelSelection: picksAm4Board,
      tryModelSwap: async (input) => {
        expect(input.findings[0]?.ruleId).toBe("R-CPU-MB-001");
        // 规则同时点名 CPU 与主板：cpu 无替换候选不会进入换件询问；
        // 模型对 motherboard 给出 AM5 替换
        expect(["cpu", "motherboard"]).toContain(input.currentItem.category);
        if (input.currentItem.category !== "motherboard") return null;
        return { category: "motherboard", catalogId: "mb-am5-y", reason: "改用 AM5 主板解除插槽冲突" };
      },
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.proposal?.compatibility.blockCount).toBe(0);
    expect(outcome.proposal?.items.find((item) => item.category === "motherboard")?.label).toBe("AM5 Board Y");
    const swapEvent = outcome.runtimeEvents.find((event) => event.message.includes("第 1 轮换件"));
    expect(swapEvent?.message).toContain("阻断 1→0");
    expect(swapEvent?.retrievalIds).toContain("mb-am5-y");
  });

  it("模型换件未减少阻断：不采纳，规则兜底继续找到可用替换", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000b002",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "motherboard", "case"],
      retrieve: incompatibleRetrieve,
      tryModelSelection: picksAm4Board,
      tryModelSwap: async (input) =>
        input.currentItem.category === "motherboard"
          ? { category: "motherboard", catalogId: "mb-am4-z", reason: "换成另一块 AM4（不解决问题）" }
          : null,
    });
    expect(outcome.status).toBe("ok");
    // 模型给的 AM4 板没有改善 → 不采纳；规则按排名找到 AM5 板 → 冲突解除
    expect(outcome.proposal?.compatibility.blockCount).toBe(0);
    expect(outcome.proposal?.items.find((item) => item.category === "motherboard")?.label).toBe("AM5 Board Y");
    expect(outcome.repairs).toHaveLength(1);
    expect(outcome.repairs[0]).toMatchObject({
      category: "motherboard",
      fromLabel: "AM4 Board X",
      toLabel: "AM5 Board Y",
      source: "rule",
      blocks: [1, 0],
    });
    // 换件留痕用类别词与型号名，不露目录 ID
    const swapEvent = outcome.runtimeEvents.find((event) => event.message.includes("第 1 轮换件"));
    expect(swapEvent?.message).toContain("阻断 1→0");
    expect(swapEvent?.message).toContain("主板");
    expect(swapEvent?.message).not.toContain("mb-am5-y");
  });

  it("池内没有可行替换：保留原组合并如实留痕，不硬换", async () => {
    const am4Only = incompatiblePool.filter((entry) => entry.id !== "mb-am5-y");
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000b005",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "motherboard", "case"],
      retrieve: () => ({ catalogSize: am4Only.length, entries: am4Only, priceByCanonicalId: new Map() }),
      tryModelSelection: picksAm4Board,
      tryModelSwap: async (input) =>
        input.currentItem.category === "motherboard"
          ? { category: "motherboard", catalogId: "mb-am4-z", reason: "再试一块 AM4" }
          : null,
    });
    expect(outcome.status).toBe("ok");
    // 阻断保留：换件没有改善就不得采纳
    expect(outcome.proposal?.compatibility.blockCount).toBe(1);
    expect(outcome.proposal?.items.find((item) => item.category === "motherboard")?.label).toBe("AM4 Board X");
    const stopEvent = outcome.runtimeEvents.find((event) => event.message.includes("未产生可采纳的更优组合"));
    expect(stopEvent).toBeTruthy();
    expect(outcome.repairs).toEqual([]);
  });

  it("用户点名的型号不参与换件：冲突如实保留，不替换用户保留的硬件", async () => {
    const context = incompatibleRetrieve();
    const tools = createAgentTools(context);
    // 用户点名了 AM4 主板（exact 桶）：它与池里唯一的 AM5 CPU 冲突
    tools.searchCatalog = ({ category }) =>
      incompatiblePool
        .filter((entry) => entry.category === category)
        .map((entry) => ({
          canonicalId: entry.id,
          category: entry.category,
          name: entry.name,
          spec: entry.spec,
          qualityStatus: "supported" as const,
          sourceIds: [],
          missingFields: [],
          priceCents: null,
          retrievalReasons: [],
          bucket: entry.id === "mb-am4-x" ? ("exact" as const) : ("ranked" as const),
        }));
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000b006",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "motherboard", "case"],
      retrieve: () => context,
      tools,
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.proposal?.compatibility.blockCount).toBe(1);
    expect(outcome.proposal?.items.find((item) => item.category === "motherboard")?.label).toBe("AM4 Board X");
    expect(outcome.repairs).toEqual([]);
  });

  it("迭代有界：模型反复提议也最多 2 轮", async () => {
    let calls = 0;
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000b003",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "motherboard", "case"],
      retrieve: incompatibleRetrieve,
      tryModelSelection: picksAm4Board,
      tryModelSwap: async (input) => {
        if (input.currentItem.category !== "motherboard") return null;
        calls += 1;
        return { category: "motherboard", catalogId: "mb-am5-y", reason: "持续提议" };
      },
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.proposal?.compatibility.blockCount).toBe(0);
    expect(calls).toBe(1); // 第一轮已解决阻断，后续无发现即停止
  });

  it("没有模型：约束感知的规则选件直接避开冲突，不进入换件迭代", async () => {
    const outcome = await orchestrateDesignGeneration({
      requestId: "00000000-0000-4000-8000-00000000b004",
      intent: INTENT,
      attempt: attempt(),
      categories: ["cpu", "motherboard", "case"],
      retrieve: incompatibleRetrieve,
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.proposal?.compatibility.blockCount).toBe(0);
    expect(outcome.proposal?.items.find((item) => item.category === "motherboard")?.label).toBe("AM5 Board Y");
    expect(outcome.runtimeEvents.some((event) => event.message.includes("轮换件"))).toBe(false);
  });
});

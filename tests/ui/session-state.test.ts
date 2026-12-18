import { describe, expect, it } from "vitest";
import type { RigEnvelope, RigEvent } from "@/contracts/agent-events";
import {
  applyEnvelope,
  hydrateSnapshot,
  initialSessionState,
  toTurns,
  type SessionSnapshot,
} from "@/ui/session/session-state";
import { sessionHeadlineStatus } from "@/ui/status-vocabulary";
import { anomalyTextOfItem, failureTextOf, toolMetaOf, toolSummaryOf } from "@/ui/session/tool-renderers";
import { STEP_FAILURE_TEXT } from "@/domain/design/narrative";

// 会话状态投影回归（agent-ui P2）：seq 幂等去重、时间线折叠、快照引导补缺口。

const REQUEST_ID = "req-1";
const RUN_ID = "run-1";

function envelope(seq: number, payload: RigEvent): RigEnvelope {
  return { id: `evt-${seq}`, seq, requestId: REQUEST_ID, runId: RUN_ID, at: "2026-10-13T08:00:00.000Z", payload };
}

function replay(payloads: RigEvent[]): ReturnType<typeof applyAll> {
  return applyAll(payloads.map((payload, index) => envelope(index + 1, payload)));
}

function applyAll(envelopes: RigEnvelope[]) {
  let state = initialSessionState();
  for (const item of envelopes) state = applyEnvelope(state, item);
  return state;
}

describe("会话状态投影（session-state）", () => {
  it("按 seq 幂等折叠：重复投递不产生重复条目", () => {
    let state = initialSessionState();
    const message = envelope(1, { type: "user_message", runId: RUN_ID, text: "两万预算" });
    state = applyEnvelope(state, message);
    state = applyEnvelope(state, message);
    state = applyEnvelope(state, message);
    expect(state.timeline).toHaveLength(1);
    expect(state.lastSeq).toBe(1);
    expect(state.log).toHaveLength(1);
  });

  it("事件折叠为时间线条目；run_completed 只推进状态不进时间线", () => {
    const state = replay([
      { type: "user_message", runId: RUN_ID, text: "两万预算" },
      { type: "run_started", runId: RUN_ID, model: "glm-5.3", promptVersion: "selection-v1" },
      { type: "phase", runId: RUN_ID, phase: "understanding", message: "已理解目标" },
      { type: "tool_call", runId: RUN_ID, tool: "searchCatalog", state: "done", detail: "已检索 cpu：命中 8 个候选。", resultIds: ["cpu-1"], startedAt: "t", finishedAt: "t" },
      { type: "question", runId: RUN_ID, message: "还缺少预算" },
      { type: "run_completed", runId: RUN_ID, status: "ok" },
    ]);
    expect(state.timeline.map((item) => item.kind)).toEqual([
      "user",
      "run_started",
      "phase",
      "tool",
      "question",
    ]);
    expect(state.runStatus).toBe("completed");
    expect(state.question).toBe("还缺少预算");
    expect(state.status).toBe("ready");
  });

  it("run_started 计轮：第 N 轮由 run_started 出现次数决定", () => {
    const state = replay([
      { type: "run_started", runId: RUN_ID, model: "rule-engine", promptVersion: "v1" },
      { type: "run_completed", runId: RUN_ID, status: "ok" },
      { type: "run_started", runId: RUN_ID, model: "rule-engine", promptVersion: "v1" },
    ]);
    const runItems = state.timeline.filter((item) => item.kind === "run_started");
    expect(runItems.map((item) => (item.kind === "run_started" ? item.runNumber : -1))).toEqual([1, 2]);
  });

  it("run_completed 之后的追加事件（如 advice 非阻塞到达）不得把状态翻回生成中", () => {
    const state = replay([
      { type: "run_started", runId: RUN_ID, model: "rule-engine", promptVersion: "v1" },
      { type: "run_completed", runId: RUN_ID, status: "ok" },
      { type: "advice", runId: RUN_ID, proposalId: "p1", advice: [
        { kind: "experience_advice", category: "cooler", title: "散热", detail: "这个功耗风冷足够", requiresVerification: false },
      ] },
    ]);
    expect(state.runStatus).toBe("completed");
  });

  it("快照引导：重放快照事件并保留快照缺口之外的实时事件", () => {
    const before = replay([
      { type: "user_message", runId: RUN_ID, text: "两万预算" },
      { type: "phase", runId: RUN_ID, phase: "understanding", message: "已理解目标" },
    ]);
    // 快照只含第 1 条（读取时第 2 条尚未落库的竞态）；result 为 GET wire 契约（versions 字段）
    const snapshot: SessionSnapshot = {
      result: {
        request: {
          id: REQUEST_ID,
          rawInput: "两万预算",
          intent: { budgetCents: null, useCases: [], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
          status: "generating",
          createdAt: "2026-10-13T08:00:00.000Z",
          updatedAt: "2026-10-13T08:00:00.000Z",
        },
        proposal: null,
        run: {
          id: "run-snapshot",
          requestId: REQUEST_ID,
          proposalId: null,
          status: "running",
          createdAt: "2026-10-13T08:00:00.000Z",
          completedAt: null,
          events: [],
        },
        changes: [],
        versions: [],
      },
      request: null,
      events: [envelope(1, { type: "user_message", runId: RUN_ID, text: "两万预算" })],
    };
    const hydrated = hydrateSnapshot(before, snapshot);
    expect(hydrated.timeline.map((item) => item.kind)).toEqual(["user", "phase"]);
    expect(hydrated.request?.id).toBe(REQUEST_ID);
    expect(hydrated.lastSeq).toBe(2);
    expect(hydrated.log.map((entry) => entry.seq)).toEqual([1, 2]);
  });

  it("部分快照（生成进行中 result=null）：挂 request，时间线仍从事件引导", () => {
    const snapshot: SessionSnapshot = {
      result: null,
      request: {
        id: REQUEST_ID,
        rawInput: "主要玩游戏",
        intent: { budgetCents: null, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" },
        status: "generating",
        createdAt: "2026-10-13T08:00:00.000Z",
        updatedAt: "2026-10-13T08:00:00.000Z",
      },
      events: [
        envelope(1, { type: "user_message", runId: RUN_ID, text: "主要玩游戏" }),
        envelope(2, { type: "run_started", runId: RUN_ID, model: "glm-5.3-flash", promptVersion: "selection-v1" }),
      ],
    };
    const hydrated = hydrateSnapshot(initialSessionState(), snapshot);
    expect(hydrated.status).toBe("ready");
    expect(hydrated.request?.id).toBe(REQUEST_ID);
    expect(hydrated.timeline.map((item) => item.kind)).toEqual(["user", "run_started"]);
    expect(hydrated.proposals).toEqual([]);
    expect(hydrated.runStatus).toBe("running");
  });

  it("anomaly 事件保留 errorCode 与 fallback", () => {
    const state = replay([
      {
        type: "anomaly",
        runId: RUN_ID,
        message: "模型选件不可用",
        errorCode: "MODEL_FALLBACK",
        fallback: { reason: "模型服务返回 429", from: "glm-5.3", to: "rule-engine" },
      },
    ]);
    expect(state.timeline).toHaveLength(1);
    const item = state.timeline[0]!;
    expect(item.kind).toBe("anomaly");
    if (item.kind === "anomaly") {
      expect(item.errorCode).toBe("MODEL_FALLBACK");
      expect(item.fallback?.to).toBe("rule-engine");
    }
  });

  it("message（助手发言）进时间线，不改动追问状态与运行态", () => {
    const state = replay([
      { type: "user_message", runId: RUN_ID, text: "2 万预算" },
      { type: "message", runId: RUN_ID, text: "明白：预算 20,000 元。我现在开始搭配。" },
    ]);
    expect(state.timeline.map((item) => item.kind)).toEqual(["user", "message"]);
    const message = state.timeline[1];
    expect(message?.kind === "message" && message.text).toContain("我现在开始搭配");
    expect(state.question).toBeNull();
    expect(state.runStatus).toBe("idle");
  });
});

describe("失败与异常的用户说法（tool-renderers）", () => {
  it("工具失败行按步骤替换成统一说法，原始报错不外露", () => {
    const legacy = {
      kind: "tool" as const,
      seq: 1,
      tool: "select_catalog_candidates",
      state: "error" as const,
      detail: "模型回复不可解析（Unexpected non-whitespace character after JSON）",
      resultIds: [],
      at: "t",
    };
    expect(toolSummaryOf(legacy)).toBe(STEP_FAILURE_TEXT.selection);
    expect(failureTextOf({ ...legacy, tool: "generate_advice" })).toBe(STEP_FAILURE_TEXT.advice);
    expect(failureTextOf({ ...legacy, tool: "unknown_tool" })).toBe("这一步没有成功，已用备用方式继续。");
  });

  it("异常行有 errorCode 时用统一说法；未知工具不再落到「工具调用」兜底标签", () => {
    expect(anomalyTextOfItem({ kind: "anomaly", seq: 1, message: "原始原因", errorCode: "MODEL_DEADLINE", at: "t" })).toBe(
      "AI 响应超时，已改用目录排序来搭配。",
    );
    expect(anomalyTextOfItem({ kind: "anomaly", seq: 1, message: "旧事件文案", at: "t" })).toBe("旧事件文案");
    expect(toolMetaOf("generate_reference_prices").label).toBe("参考价估算");
    expect(toolMetaOf("generate_advice").label).toBe("经验建议");
  });
});

describe("会话轮次（toTurns，对话式会话）", () => {
  const tool = {
    type: "tool_call" as const,
    runId: RUN_ID,
    tool: "searchCatalog",
    state: "done" as const,
    detail: "主板：命中 8 个候选。",
    resultIds: ["mb-1"],
    startedAt: "t",
    finishedAt: "t",
  };

  it("按用户消息分轮：助手发言与结果卡、过程行各成一组，run_started 不进任何分组", () => {
    const state = replay([
      { type: "user_message", runId: RUN_ID, text: "2 万预算，玩游戏" },
      { type: "run_started", runId: RUN_ID, model: "rule-engine", promptVersion: "selection-v2" },
      { type: "message", runId: RUN_ID, text: "明白：预算 20,000 元。" },
      tool,
      { type: "phase", runId: RUN_ID, phase: "validated", message: "兼容性核验完成。" },
      { type: "proposal", runId: RUN_ID, proposalId: "p1", version: 1, title: "方案" },
      { type: "run_completed", runId: RUN_ID, status: "ok" },
      { type: "user_message", runId: RUN_ID, text: "预算压到 4000" },
      { type: "run_started", runId: RUN_ID, model: "rule-engine", promptVersion: "selection-v2" },
      { type: "message", runId: RUN_ID, text: "好的，预算调整为 4,000 元，我按这个重新搭配。" },
    ]);
    const turns = toTurns(state.timeline, "running");
    expect(turns.map((turn) => turn.index)).toEqual([1, 2]);
    expect(turns[0]!.user?.text).toBe("2 万预算，玩游戏");
    expect(turns[0]!.spoken.map((item) => item.kind)).toEqual(["message", "proposal"]);
    expect(turns[0]!.steps.map((item) => item.kind)).toEqual(["tool", "phase"]);
    expect(turns[0]!.running).toBe(false);
    expect(turns[1]!.running).toBe(true);
    expect(turns[1]!.spoken.map((item) => item.kind)).toEqual(["message"]);
    // 运行结束后最后一轮不再标记进行中
    expect(toTurns(state.timeline, "completed")[1]!.running).toBe(false);
  });

  it("没有用户消息的收尾事件（接受方案 / 后台建议）归入上一轮", () => {
    const state = replay([
      { type: "user_message", runId: RUN_ID, text: "2 万预算" },
      { type: "run_completed", runId: RUN_ID, status: "ok" },
      {
        type: "advice",
        runId: RUN_ID,
        proposalId: "p1",
        advice: [
          { kind: "experience_advice", category: "cooler", title: "散热", detail: "这个功耗风冷足够", requiresVerification: false },
        ],
      },
    ]);
    const turns = toTurns(state.timeline, "completed");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.spoken.map((item) => item.kind)).toEqual(["advice"]);
  });

  it("历史会话（没有 message 事件）：轮次只有用户气泡、结果卡与过程，不补造助手发言", () => {
    const turns = toTurns(
      replay([
        { type: "user_message", runId: RUN_ID, text: "2 万预算" },
        { type: "run_started", runId: RUN_ID, model: "glm-5.3", promptVersion: "selection-v1" },
        tool,
        { type: "proposal", runId: RUN_ID, proposalId: "p1", version: 1, title: "方案" },
      ]).timeline,
      "completed",
    );
    expect(turns[0]!.spoken.map((item) => item.kind)).toEqual(["proposal"]);
    expect(turns[0]!.steps).toHaveLength(1);
  });
});

describe("会话头部状态词（统一词表）", () => {
  it("运行中固定「生成中」；结束后按请求状态取词，不出现词表外的词", () => {
    expect(sessionHeadlineStatus("running", { status: "generating" }, null)).toBe("生成中");
    expect(sessionHeadlineStatus("completed", { status: "ready_to_review" }, null)).toBe("待确认");
    expect(sessionHeadlineStatus("completed", { status: "needs_input" }, null)).toBe("待补充");
    expect(sessionHeadlineStatus("completed", { status: "ready_to_review" }, "build-1")).toBe("已接受");
    expect(sessionHeadlineStatus("idle", null, null)).toBe("");
  });
});

describe("answer 富事件（M6 信任层）", () => {
  it("answer 折叠为结构化回答条目，不污染 question 状态", () => {
    const state = replay([
      { type: "user_message", runId: RUN_ID, text: "为什么选这个显卡？" },
      { type: "run_started", runId: RUN_ID, model: "glm-5.3", promptVersion: "revision-v1" },
      {
        type: "answer",
        runId: RUN_ID,
        summary: "【显卡】RTX 4070 SUPER：2K 下兼顾剪辑与游戏\n需要留意的未知项：暂无。",
        actions: ["继续调整：直接说要改哪里", "接受这一版"],
      },
      { type: "run_completed", runId: RUN_ID, status: "needs_input" },
    ]);
    const answerItem = state.timeline.find((item) => item.kind === "answer");
    expect(answerItem).toBeDefined();
    expect(answerItem?.kind === "answer" && answerItem.actions).toEqual(["继续调整：直接说要改哪里", "接受这一版"]);
    // 回答不是追问：question 状态保持 null（needs-input 横幅不被误触发）
    expect(state.question).toBeNull();
  });
});

describe("advice 非阻塞到达（M6 异步化）", () => {
  it("advice 事件就地补进对应方案的建议分区，并出时间线条目", () => {
    // 快照先带一个无建议的方案
    let state = initialSessionState();
    state = hydrateSnapshot(state, {
      result: {
        request: { id: "req-9", rawInput: "2 万", intent: { budgetCents: 2000000, useCases: ["游戏"], appearance: [], existingParts: [], constraints: [], region: "中国大陆" }, status: "ready_to_review", createdAt: "t", updatedAt: "t" },
        proposal: null,
        run: { id: "run-0", requestId: "req-9", proposalId: "prop-1", status: "completed", createdAt: "t", completedAt: "t", events: [] },
        changes: [],
        versions: [{
          id: "prop-1", requestId: "req-9", version: 1, status: "ready", title: "方案", summary: "s",
          budgetCents: 2000000, estimatedLowCents: 1, estimatedHighCents: 2,
          items: [{ category: "gpu", label: "4070S", spec: {}, sourceLevel: "supported_catalog", qualityStatus: "supported", fieldQuality: {}, evidenceSourceIds: [], priceEstimateLowCents: null, priceEstimateHighCents: null, priceBasis: "unknown", rationale: "r", confirmationRequired: false }],
          fitNotes: [], tradeoffs: [], unknowns: [], experienceAdvice: [],
    referencePrices: [],
          compatibility: { status: "ok", message: "m", blockCount: 0, warnCount: 0, unknownCount: 0, passCount: 0 },
          createdAt: "t", updatedAt: "t",
        }],
      },
      request: null,
      events: [],
    });
    state = applyEnvelope(state, envelope(20, { type: "advice", runId: "run-9", proposalId: "prop-1", advice: [{ kind: "experience_advice", category: "gpu", title: "显存取舍", detail: "d", requiresVerification: false }] }));
    const updated = state.proposals.find((p) => p.id === "prop-1");
    expect(updated?.experienceAdvice).toHaveLength(1);
    expect(state.timeline.at(-1)?.kind).toBe("advice");
  });
});

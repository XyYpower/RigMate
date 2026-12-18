import type { RigEnvelope } from "@/contracts/agent-events";
import type { DesignProposal, DesignRequest, DesignResult, ProposalChange } from "@/contracts/design";

/**
 * 会话状态投影（agent-ui-design §5.1，P2）。
 *
 * UI = 事件流的纯函数投影（借鉴 ZCode EventReducer）：applyEnvelope 只追加、
 * 按 seq 去重，任何来源（快照回放 / SSE 实时 / 重连续传）重复投递都幂等。
 * hydrateSnapshot 用快照重放引导并保留快照缺口之外的实时事件（竞态安全）。
 */

export type TimelineItem =
  | { kind: "run_started"; seq: number; runNumber: number; model: string; at: string }
  | { kind: "user"; seq: number; text: string; at: string }
  | { kind: "message"; seq: number; text: string; at: string }
  | { kind: "phase"; seq: number; phase: string; message: string; at: string }
  | {
      kind: "tool";
      seq: number;
      tool: string;
      state: "running" | "done" | "error";
      detail: string;
      resultIds: string[];
      at: string;
    }
  | {
      kind: "anomaly";
      seq: number;
      message: string;
      errorCode?: string;
      fallback?: { reason: string; from: string; to: string };
      at: string;
    }
  | { kind: "question"; seq: number; message: string; at: string }
  | { kind: "answer"; seq: number; summary: string; actions: string[]; at: string }
  | { kind: "advice"; seq: number; proposalId: string; count: number; at: string }
  | { kind: "proposal"; seq: number; proposalId: string; version: number; title: string; at: string };

export type SessionRunStatus = "idle" | "running" | "completed";

export type SessionState = {
  status: "loading" | "ready" | "error";
  errorMessage: string | null;
  request: DesignRequest | null;
  /** 快照携带的全部版本方案（proposal 事件只带 id/version/title，卡片渲染时按 id 查这里） */
  proposals: DesignProposal[];
  /** 最新方案相对上一版的差异（快照 result.changes） */
  changes: ProposalChange[];
  /** 已应用的原始事件（按 seq 升序）；hydrate 时用于补齐快照缺口 */
  log: RigEnvelope[];
  timeline: TimelineItem[];
  lastSeq: number;
  runStatus: SessionRunStatus;
  /** 最近一条追问（needs_input / 无法理解修订等） */
  question: string | null;
};

export function initialSessionState(): SessionState {
  return {
    status: "loading",
    errorMessage: null,
    request: null,
    proposals: [],
    changes: [],
    log: [],
    timeline: [],
    lastSeq: 0,
    runStatus: "idle",
    question: null,
  };
}

/** 单条事件折叠进状态：seq 去重（幂等），其余只追加 */
export function applyEnvelope(state: SessionState, envelope: RigEnvelope): SessionState {
  if (envelope.seq <= state.lastSeq) return state;
  const payload = envelope.payload;
  const at = envelope.at;
  let item: TimelineItem | null = null;
  switch (payload.type) {
    case "run_started":
      item = {
        kind: "run_started",
        seq: envelope.seq,
        runNumber: state.timeline.filter((entry) => entry.kind === "run_started").length + 1,
        model: payload.model,
        at,
      };
      break;
    case "user_message":
      item = { kind: "user", seq: envelope.seq, text: payload.text, at };
      break;
    case "message":
      // 助手发言（模型零参与的模板叙述）：进时间线，不触碰 question / runStatus
      item = { kind: "message", seq: envelope.seq, text: payload.text, at };
      break;
    case "phase":
      item = { kind: "phase", seq: envelope.seq, phase: payload.phase, message: payload.message, at };
      break;
    case "tool_call":
      item = {
        kind: "tool",
        seq: envelope.seq,
        tool: payload.tool,
        state: payload.state,
        detail: payload.detail,
        // 同一事件里同名工具的批量留痕可能有重复 id（如多候选共享证据来源），去重保稳定 key
        resultIds: [...new Set(payload.resultIds)],
        at,
      };
      break;
    case "anomaly":
      item = {
        kind: "anomaly",
        seq: envelope.seq,
        message: payload.message,
        ...(payload.errorCode ? { errorCode: payload.errorCode } : {}),
        ...(payload.fallback ? { fallback: payload.fallback } : {}),
        at,
      };
      break;
    case "question":
      item = { kind: "question", seq: envelope.seq, message: payload.message, at };
      break;
    case "advice": {
      // 非阻塞建议到达（M6 异步化）：就地补进对应方案的建议分区
      const proposalIndex = state.proposals.findIndex((entry) => entry.id === payload.proposalId);
      const proposals =
        proposalIndex >= 0
          ? state.proposals.map((entry, index) =>
              index === proposalIndex ? { ...entry, experienceAdvice: [...payload.advice] } : entry,
            )
          : state.proposals;
      state = { ...state, proposals };
      item = { kind: "advice", seq: envelope.seq, proposalId: payload.proposalId, count: payload.advice.length, at };
      break;
    }
    case "answer":
      // 结构化回答卡（M6）：不进 question 状态——回答不是追问，不触发 needs-input 横幅
      item = { kind: "answer", seq: envelope.seq, summary: payload.summary, actions: payload.actions, at };
      break;
    case "reference_prices": {
      // 非阻塞参考价到达（独立估算层）：就地补进对应方案；不进时间线（方案卡价格列承载）
      const proposalIndex = state.proposals.findIndex((entry) => entry.id === payload.proposalId);
      const proposals =
        proposalIndex >= 0
          ? state.proposals.map((entry, index) =>
              index === proposalIndex ? { ...entry, referencePrices: [...payload.prices] } : entry,
            )
          : state.proposals;
      state = { ...state, proposals };
      break;
    }
    case "proposal":
      item = {
        kind: "proposal",
        seq: envelope.seq,
        proposalId: payload.proposalId,
        version: payload.version,
        title: payload.title,
        at,
      };
      break;
    case "run_completed":
      // 终态不进时间线（追问/方案卡已承载结果），只推进 runStatus
      break;
  }
  return {
    ...state,
    status: "ready",
    errorMessage: null,
    log: [...state.log, envelope],
    lastSeq: envelope.seq,
    timeline: item ? [...state.timeline, item] : state.timeline,
    // 状态机语义：只有 run_started/run_completed 改变运行态——advice 等完成后的
    // 追加事件（含快照重放）不得把已完成翻回"生成中"
    runStatus:
      payload.type === "run_started"
        ? "running"
        : payload.type === "run_completed"
          ? "completed"
          : state.runStatus,
    question: payload.type === "question" ? payload.message : state.question,
  };
}

/** 助手发言与结果卡的条目种类（按事件顺序出现在轮次正文里） */
const SPOKEN_KINDS: ReadonlySet<TimelineItem["kind"]> = new Set(["message", "question", "answer", "proposal", "advice"]);
/** 过程行的条目种类（折叠进每轮的「过程」） */
const STEP_KINDS: ReadonlySet<TimelineItem["kind"]> = new Set(["phase", "tool", "anomaly"]);

/**
 * 会话轮次（对话式会话）：用户每发一句话（首次目标 / 修订 / 补充）开启一轮，
 * 轮内分「助手发言与结果卡」和「过程行」两组，顺序都保持事件顺序。
 * 没有用户消息的收尾事件（接受方案、后台建议）归入上一轮。
 */
export type SessionTurn = {
  /** 第几轮（从 1 起） */
  index: number;
  /** 开启这轮的条目 seq（React key） */
  key: number;
  user: Extract<TimelineItem, { kind: "user" }> | null;
  /** 这轮的时间：取用户消息的时间（轮次分隔行只显示这一个时间戳） */
  at: string;
  spoken: TimelineItem[];
  steps: TimelineItem[];
  /** 这轮的 run 尚未结束——只有最后一轮可能为 true */
  running: boolean;
};

/** 时间线 → 轮次（纯投影）：run_started 只决定过轮次计数，不进任何分组 */
export function toTurns(items: readonly TimelineItem[], runStatus: SessionRunStatus): SessionTurn[] {
  const turns: SessionTurn[] = [];
  let current: SessionTurn | null = null;
  for (const item of items) {
    if (item.kind === "user" || current === null) {
      current = {
        index: turns.length + 1,
        key: item.seq,
        user: item.kind === "user" ? item : null,
        at: item.at,
        spoken: [],
        steps: [],
        running: false,
      };
      turns.push(current);
    }
    if (item.kind === "run_started") continue;
    if (SPOKEN_KINDS.has(item.kind)) current.spoken.push(item);
    else if (STEP_KINDS.has(item.kind)) current.steps.push(item);
  }
  const last = turns[turns.length - 1];
  if (last && runStatus === "running") last.running = true;
  return turns;
}

export type SessionSnapshot = {
  /** GET /api/design/[id] 的 result（生成进行中为 null：run 尚未落库） */
  result: DesignResult | null;
  /** 部分快照时单独携带的 request（result 为 null 时也保证时间线可引导） */
  request: DesignRequest | null;
  events: RigEnvelope[];
};

/** 快照引导：重放事件流 + 挂快照实体；重放后补投本地已有而快照未含的实时事件（竞态安全） */
export function hydrateSnapshot(previous: SessionState, snapshot: SessionSnapshot): SessionState {
  let state = initialSessionState();
  // result 为 null = 生成进行中：挂 request，方案实体等 proposal 事件触发的补拉
  // DesignResult.versions 是该请求全部版本方案（proposal 事件只带 id/version/title，卡片按 id 查这里）
  state = {
    ...state,
    status: "ready",
    request: snapshot.result?.request ?? snapshot.request ?? null,
    proposals: snapshot.result?.versions ?? [],
    changes: snapshot.result?.changes ?? [],
  };
  const snapshotMaxSeq = snapshot.events.at(-1)?.seq ?? 0;
  for (const envelope of snapshot.events) {
    state = applyEnvelope(state, envelope);
  }
  for (const envelope of previous.log) {
    if (envelope.seq > snapshotMaxSeq) state = applyEnvelope(state, envelope);
  }
  return state;
}

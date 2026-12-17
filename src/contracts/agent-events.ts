import { z } from "zod";
import { experienceAdviceItemSchema, referencePriceItemSchema } from "./design";

/**
 * 会话事件流契约（agent-ui-design §4，P1）。
 *
 * 以 AgentRuntimeEvent 为唯一事实源的富事件模型：orchestrator/service 每发生一步
 * 就追加一条，经 agent_event_log 落库 + 进程内总线广播，SSE 按序吐给前端。
 * envelope.seq 是 request 内单调递增的游标：断线重连用 Last-Event-ID 续传，
 * 前端把事件流折叠成时间线（UI = 事件流的投影，借鉴 ZCode EventReducer）。
 *
 * 与 contracts/design.ts 的 AgentEvent（run 维度 8 种降维事件）并存：
 * 后者仅供现有工作台 UI，P2 会话时间线切换后整体退役。
 */

/** 业务阶段状态机（与 application/agent/runtime-types.ts 的 AgentPhase 对齐） */
export const agentPhaseSchema = z.enum([
  "received",
  "screened",
  "understanding",
  "retrieved",
  "composed",
  "validated",
  "answered",
]);

export const rigEventTypeSchema = z.enum([
  "run_started",
  "phase",
  "tool_call",
  "anomaly",
  "question",
  "proposal",
  "user_message",
  "message",
  "run_completed",
  "revision_merged",
  "answer",
  "advice",
  "reference_prices",
]);
export type RigEventType = z.infer<typeof rigEventTypeSchema>;

export const rigPayloadSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run_started"),
    runId: z.string(),
    model: z.string(),
    promptVersion: z.string(),
  }),
  z.object({
    type: z.literal("phase"),
    runId: z.string(),
    phase: agentPhaseSchema,
    message: z.string(),
  }),
  z.object({
    type: z.literal("tool_call"),
    runId: z.string(),
    tool: z.string(),
    state: z.enum(["running", "done", "error"]),
    detail: z.string(),
    resultIds: z.array(z.string()).default([]),
    startedAt: z.string(),
    finishedAt: z.string().nullable().default(null),
  }),
  z.object({
    type: z.literal("anomaly"),
    runId: z.string(),
    message: z.string(),
    errorCode: z.string().optional(),
    fallback: z.object({ reason: z.string(), from: z.string(), to: z.string() }).optional(),
  }),
  z.object({
    type: z.literal("question"),
    runId: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("proposal"),
    runId: z.string(),
    proposalId: z.string(),
    version: z.number().int().positive(),
    title: z.string(),
  }),
  z.object({
    type: z.literal("user_message"),
    runId: z.string(),
    text: z.string(),
  }),
  z.object({
    // 助手发言（对话式会话）：模型零参与的模板叙述，内容只来自意图、候选池、
    // 方案与核验结果——用户在时间线上直接读到的"助手说话"，与过程行（相位/工具）分开
    type: z.literal("message"),
    runId: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal("run_completed"),
    runId: z.string(),
    status: z.enum(["ok", "blocked", "insufficient", "empty_pool", "needs_input"]),
  }),
  z.object({
    // 修订合并审计（M1）：每轮修订保存 before/instruction/model/merged + 字段清单，
    // 用于定位"模型理解错在哪"；rejectedFields = 被来源优先级拦下的漂移字段
    type: z.literal("revision_merged"),
    runId: z.string(),
    instruction: z.string(),
    beforeIntent: z.record(z.string(), z.unknown()),
    modelIntent: z.record(z.string(), z.unknown()),
    mergedIntent: z.record(z.string(), z.unknown()),
    changedFields: z.array(z.string()),
    rejectedFields: z.array(z.string()),
  }),
  z.object({
    // 结构化回答（M6 信任层）：AnswerDraft 渲染前的结构化形态——summary 按行渲染，
    // 动作单独展示；内容全部来自方案事实，模型零参与
    type: z.literal("answer"),
    runId: z.string(),
    summary: z.string(),
    actions: z.array(z.string()),
  }),
  z.object({
    // 非阻塞建议到达（M6 异步化）：方案已落库返回后，后台建议跑完经此事件推送。
    // 建议不参与兼容检查/价格/接受路径；前端就地补进方案卡的建议分区。
    type: z.literal("advice"),
    runId: z.string(),
    proposalId: z.string(),
    advice: z.array(experienceAdviceItemSchema).max(8),
  }),
  z.object({
    // 非阻塞参考价到达（独立估算层）：与 advice 同一批后台任务，跑完经此事件推送。
    // 参考价只供展示"参考 ~¥"，绝不写入 items.priceCents；展示必须带估算标注。
    type: z.literal("reference_prices"),
    runId: z.string(),
    proposalId: z.string(),
    prices: z.array(referencePriceItemSchema).max(8),
  }),
]);
export type RigEvent = z.infer<typeof rigPayloadSchema>;

/** 统一 envelope：seq 是 SSE 断线续传的游标（Last-Event-ID） */
export const rigEnvelopeSchema = z.object({
  id: z.string(),
  seq: z.number().int().positive(),
  requestId: z.string(),
  runId: z.string(),
  at: z.string(),
  payload: rigPayloadSchema,
});
export type RigEnvelope = z.infer<typeof rigEnvelopeSchema>;

"use client";

import { useEffect, useRef } from "react";
import { ChevronDown } from "lucide-react";
import type { DesignProposal, ProposalChange } from "@/contracts/design";
import { BUILD_CATEGORY_LABELS } from "@/domain/build/category-labels";
import { toTurns, type SessionRunStatus, type TimelineItem } from "./session-state";
import { anomalyTextOfItem, toolMetaOf, toolSummaryOf } from "./tool-renderers";

/**
 * 会话时间线（对话式会话，DESIGN.md v5.1「会话轮次」）：TimelineItem[] → 轮次。
 * 每轮：分隔行（第 N 轮 + 一个时间戳）→ 用户气泡 → 助手发言与结果卡 → 「过程」折叠。
 * 用户读的是助手说了什么，过程按需展开；折叠只发生在展示层，事件流（reducer）保持完整可审计。
 */

/** 相位行的说法：与工作台四阶段轨道同一套词（理解目标 → 检索目录 → 搭配方案 → 核验清单） */
const PHASE_LABELS: Record<string, string> = {
  understanding: "理解目标",
  retrieved: "检索目录",
  composed: "搭配方案",
  validated: "核验清单",
};

/** 机械相位（目标接收 / 开始检索 / 方案就绪）不进时间线 */
const HIDDEN_PHASES: ReadonlySet<string> = new Set(["received", "screened", "answered"]);

function formatTime(at: string): string {
  return new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/**
 * 过程降噪（agent-ui 反馈：不向用户展示"agent 已帮你怎么样"的过程噪音）：
 * - 隐藏机械相位；
 * - 同名工具的 running→终态合并为终态一块；
 * - 与相邻相位同文案的汇总块不重复出现；
 * - 连续的逐类目 searchCatalog 合并为一行检索摘要（可展开看每类命中）。
 */
type DisplayItem =
  | { kind: "item"; item: TimelineItem }
  | { kind: "search-group"; seq: number; at: string; categories: number; hits: number; details: string[] };

function toDisplayItems(items: TimelineItem[]): DisplayItem[] {
  const out: DisplayItem[] = [];
  let lastPhaseMessage: string | null = null;
  const lastToolDetail = (): string | null => {
    const last = out.at(-1);
    if (!last) return null;
    if (last.kind === "item" && last.item.kind === "tool") return last.item.detail;
    if (last.kind === "search-group") return last.details.at(-1) ?? null;
    return null;
  };
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (item.kind === "phase" && HIDDEN_PHASES.has(item.phase)) continue;
    if (item.kind === "tool") {
      // 与最近相位同文案的汇总块不重复展示（同一次 mapper 输出里 phase 和 tool 相邻或隔一个同名块）
      if (lastPhaseMessage !== null && lastPhaseMessage === item.detail) continue;
      const previous = items[index - 1];
      if (previous && previous.kind === "phase" && previous.message === item.detail) continue;
      const last = out.at(-1);
      if (last && last.kind === "item" && last.item.kind === "tool" && last.item.tool === item.tool && item.state !== "running") {
        out[out.length - 1] = { kind: "item", item };
        continue;
      }
    }
    if (item.kind === "phase") {
      const previousDetail = lastToolDetail();
      if (previousDetail !== null && previousDetail === item.message) continue;
      lastPhaseMessage = item.message;
    }
    if (item.kind === "tool" && item.tool === "searchCatalog" && item.state !== "error") {
      const details: string[] = [];
      let hits = 0;
      let cursor = index;
      while (cursor < items.length) {
        const entry = items[cursor]!;
        if (entry.kind !== "tool" || entry.tool !== "searchCatalog" || entry.state === "error") break;
        if (entry.state === "done") {
          hits += entry.resultIds.length;
          details.push(entry.detail);
        }
        cursor += 1;
      }
      out.push({ kind: "search-group", seq: item.seq, at: item.at, categories: details.length, hits, details });
      index = cursor - 1;
      continue;
    }
    out.push({ kind: "item", item });
  }
  return out;
}

type TurnContext = {
  proposals: DesignProposal[];
  changes: ProposalChange[];
  latestProposalId: string | null;
  accepting: boolean;
  onAccept: (proposal: DesignProposal) => void;
  workbenchHref: string;
  /** 追问卡上「补充目标」按钮的动作；只在需要用户补充时提供给最后一张追问卡 */
  onRequestInput?: () => void;
};

/** 轮内正文的展示分组：连续的助手发言合并成一组（「装机助手」标签只出现一次），其余条目各自成段 */
type SpokenBlock = { kind: "speech"; key: string; messages: Extract<TimelineItem, { kind: "message" }>[] } | { kind: "item"; key: string; item: TimelineItem };

function toSpokenBlocks(spoken: readonly TimelineItem[]): SpokenBlock[] {
  const blocks: SpokenBlock[] = [];
  for (const item of spoken) {
    const last = blocks[blocks.length - 1];
    if (item.kind === "message") {
      if (last?.kind === "speech") last.messages.push(item);
      else blocks.push({ kind: "speech", key: `speech-${item.seq}`, messages: [item] });
      continue;
    }
    blocks.push({ kind: "item", key: `${item.kind}-${item.seq}`, item });
  }
  return blocks;
}

export function SessionTimeline({
  items,
  proposals,
  changes,
  runStatus,
  latestProposalId,
  accepting,
  onAccept,
  workbenchHref,
  onRequestInput,
  followNewTurns = false,
}: {
  items: TimelineItem[];
  proposals: DesignProposal[];
  changes: ProposalChange[];
  runStatus: SessionRunStatus;
  latestProposalId: string | null;
  accepting: boolean;
  onAccept: (proposal: DesignProposal) => void;
  workbenchHref: string;
  onRequestInput?: () => void;
  /** 用户刚提交了一句话（请求进行中）：新一轮出现时把视口带过去；历史回放不滚动 */
  followNewTurns?: boolean;
}) {
  const turns = toTurns(items, runStatus);
  const listRef = useRef<HTMLOListElement | null>(null);
  const seenTurnKeyRef = useRef<number | null>(null);
  const lastTurn = turns[turns.length - 1] ?? null;
  const lastTurnKey = lastTurn?.key ?? null;

  // 窄屏方案卡排在时间线之前：用户发出修订后，新的一轮会出现在视口之外——提交期间跟进到新一轮
  useEffect(() => {
    const previousKey = seenTurnKeyRef.current;
    seenTurnKeyRef.current = lastTurnKey;
    if (!lastTurn || !followNewTurns || previousKey === null || previousKey === lastTurnKey) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    listRef.current
      ?.querySelector(`[data-turn="${lastTurn.index}"]`)
      ?.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
  }, [lastTurn, lastTurnKey, followNewTurns]);

  return (
    <ol className="session-timeline" aria-label="方案会话时间线" ref={listRef}>
      {turns.map((turn) => {
        const isLastTurn = turn.key === lastTurnKey;
        const displaySteps = toDisplayItems(turn.steps);
        const lastSpoken = turn.spoken[turn.spoken.length - 1] ?? null;
        return (
          <li
            className="session-turn"
            key={turn.key}
            data-testid="session-turn"
            data-turn={turn.index}
            data-running={turn.running ? "true" : "false"}
          >
            <p className="session-run-divider">
              第 {turn.index} 轮
              <time className="session-turn-time mono" dateTime={turn.at}>
                {formatTime(turn.at)}
              </time>
            </p>
            {turn.user && <p className="session-user-text">{turn.user.text}</p>}
            <div className="session-turn-body">
              {toSpokenBlocks(turn.spoken).map((block) =>
                block.kind === "speech"
                  ? renderSpeech(block.messages)
                  : renderSpoken(block.item, {
                      proposals,
                      changes,
                      latestProposalId,
                      accepting,
                      onAccept,
                      workbenchHref,
                      // 追问只在时间线出现一次：入口按钮就挂在这张追问卡上
                      onRequestInput:
                        isLastTurn && block.item === lastSpoken ? onRequestInput : undefined,
                    }),
              )}
              {turn.steps.length > 0 && (
                // 运行中展开让用户看得到进度，结束后自动折叠
                <details className="session-steps" open={turn.running} data-testid="session-steps">
                  <summary>
                    <span className="session-steps-label">过程 · {displaySteps.length} 步</span>
                    <ChevronDown size={14} className="session-tool-chevron" aria-hidden />
                  </summary>
                  <div className="session-steps-body">
                    {displaySteps.map(renderStep)}
                  </div>
                </details>
              )}
              {turn.running && (
                <p className="session-running-hint" role="status">
                  <span className="session-running-dot" aria-hidden />
                  正在生成…
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** 连续的助手发言合并成一组：「装机助手」标签只出现一次，每条发言一段（模型零参与的模板叙述） */
function renderSpeech(messages: readonly Extract<TimelineItem, { kind: "message" }>[]) {
  return (
    <div className="session-assistant" key={`speech-${messages[0]!.seq}`}>
      <span className="session-assistant-label">装机助手</span>
      {messages.map((item) => (
        <p className="session-assistant-text" key={`message-${item.seq}`} data-testid="session-assistant-text">
          {item.text}
        </p>
      ))}
    </div>
  );
}

function renderSpoken(item: TimelineItem, context: TurnContext) {
  switch (item.kind) {
    case "question":
      return (
        <div className="session-question" key={`question-${item.seq}`}>
          <p className="session-question-text">{item.message}</p>
          {context.onRequestInput && (
            <button className="button primary" type="button" onClick={context.onRequestInput}>
              补充目标
            </button>
          )}
        </div>
      );
    case "advice":
      return (
        <p className="session-advice-note" key={`advice-${item.seq}`}>
          经验建议 {item.count} 条已补充到方案卡（不参与兼容检查与价格）。
        </p>
      );
    case "answer":
      // 结构化回答卡（M6 信任层）：内容全部来自方案事实（AnswerDraft），按行渲染
      return (
        <div className="session-answer" key={`answer-${item.seq}`} aria-label="装机助手的回答">
          <span className="session-answer-label">装机助手</span>
          <div className="session-answer-body">
            {item.summary
              .split("\n")
              .filter((line) => line.trim().length > 0)
              .map((line, index) => (
                <p key={index}>{line}</p>
              ))}
          </div>
          {item.actions.length > 0 && (
            <p className="session-answer-actions">接下来可以：{item.actions.join("；")}。</p>
          )}
        </div>
      );
    case "proposal": {
      // 方案卡只挂载一份（gate 69：一个事实说一次），时间线只留轻量指针行；
      // 宽屏卡片在右栏，窄屏卡片排在时间线之前
      const proposal = context.proposals.find((entry) => entry.id === item.proposalId);
      const isLatest = proposal && item.proposalId === context.latestProposalId;
      const changedCategories = proposal && isLatest && proposal.version > 1 ? context.changes : [];
      return (
        <p className="session-phase-text session-proposal-pointer" key={`proposal-${item.seq}`}>
          <span className="session-phase-label">方案就绪</span>
          {proposal ? `《${proposal.title}》v${item.version}` : `${item.title}（v${item.version}）`}
          {changedCategories.length > 0 && (
            <span className="session-proposal-diff-hint">
              ，较上一版调整了
              {changedCategories.map((change) => BUILD_CATEGORY_LABELS[change.category] ?? change.category).join("、")}
            </span>
          )}
          {isLatest ? (
            <>
              <span className="session-pointer-wide">—— 方案卡在右侧</span>
              <span className="session-pointer-narrow">—— 方案卡在上方</span>
            </>
          ) : (
            <span className="session-proposal-diff-hint">—— 历史版本，可在完整工作台查看</span>
          )}
        </p>
      );
    }
    default:
      return null;
  }
}

function renderStep(entry: DisplayItem) {
  if (entry.kind === "search-group") {
    return (
      <details className="session-tool state-done" key={`search-group-${entry.seq}`}>
        <summary>
          <span className="session-tool-state" aria-hidden />
          <span className="session-tool-label">检索目录</span>
          <span className="session-tool-summary">{entry.categories} 类 · 命中 {entry.hits} 个候选</span>
          <ChevronDown size={14} className="session-tool-chevron" aria-hidden />
        </summary>
        <div className="session-tool-detail">
          <span className="session-tool-detail-label">逐类命中</span>
          <ul className="session-tool-lines">
            {entry.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        </div>
      </details>
    );
  }
  const item = entry.item;
  switch (item.kind) {
    case "phase": {
      const label = PHASE_LABELS[item.phase] ?? item.phase;
      return (
        <p className="session-phase-text" key={`phase-${item.seq}`}>
          <span className="session-phase-label">{label}</span>
          {item.message}
        </p>
      );
    }
    case "tool": {
      const meta = toolMetaOf(item.tool);
      const summary = toolSummaryOf(item);
      return (
        <details
          className={`session-tool state-${item.state}`}
          key={`tool-${item.seq}`}
          open={item.state === "running"}
          // 失败行显示统一说法，原始原因留在 title 供排查
          title={item.state === "error" ? `工具执行失败：${item.detail}` : undefined}
        >
          <summary>
            <span className="session-tool-state" aria-hidden />
            <span className="session-tool-label">{meta.label}</span>
            <span className="session-tool-summary">{summary}</span>
            <ChevronDown size={14} className="session-tool-chevron" aria-hidden />
          </summary>
          {item.resultIds.length > 0 && (
            <div className="session-tool-detail">
              <span className="session-tool-detail-label">{meta.detailLabel ?? "命中"}</span>
              <ul className="session-tool-ids">
                {item.resultIds.map((id) => (
                  <li key={id} className="mono">{id}</li>
                ))}
              </ul>
            </div>
          )}
        </details>
      );
    }
    case "anomaly": {
      const text = anomalyTextOfItem(item);
      return (
        <p
          className="session-anomaly-text"
          key={`anomaly-${item.seq}`}
          title={text === item.message ? undefined : item.message}
        >
          {text}
          {item.fallback && (
            <span className="session-anomaly-fallback">已自动改用备用方式继续，结果不受影响。</span>
          )}
        </p>
      );
    }
    default:
      return null;
  }
}

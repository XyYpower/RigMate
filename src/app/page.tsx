"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import { formatDateTime } from "@/ui/workbench/format";

type BuildSummary = {
  id: string;
  name: string;
  updatedAt: string;
  items: unknown[];
  budgetCents: number | null;
};

/** 示例：展示短标签，点击填入完整目标——展示与数据分离，消除重复长句 */
const GOAL_SUGGESTIONS = [
  { tag: "白色海景房 · 2 万", full: "2 万预算，白色海景房，主要做视频剪辑和玩 3A 游戏" },
  { tag: "2K 游戏 · 安静 · 8 千", full: "8 千预算，主要玩 2K 游戏，想要安静一点" },
  { tag: "代码虚拟机 · 1.5 万", full: "1 万 5 预算，写代码加虚拟机多开，不要灯效" },
];

/**
 * 首页 = 会话起点（agent-ui）：居中 hero + composer 签名物。
 * 一个输入框，一句话进来；缺什么 agent 在会话里追问（用途 → 外观 → 预算），
 * 不用表单把用户拦在门外。提交即进会话页看生成全程（异步）。
 */
export default function Home() {
  const router = useRouter();
  const [goal, setGoal] = useState("");
  const [builds, setBuilds] = useState<BuildSummary[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/builds").then(async (response) => {
      if (!response.ok) return;
      const data = await response.json();
      if (cancelled) return;
      // 接口不保证顺序（按创建先后返回）：先按更新时间倒序再取前 4 条，才是「最近」的方案
      const recent: BuildSummary[] = [...(data.builds ?? [])].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
      setBuilds(recent.slice(0, 4));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  async function startDesign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const goalValue = String(formData.get("goal") ?? "").trim();
    if (!goalValue) return;
    // 与服务端校验（rawInput ≥3 字）同口径：太短不发请求，就地给可执行的示例提示
    if (goalValue.length < 3) {
      setMessage("目标描述太短了，多写几个字——比如「预算 8000，办公和网课用」。");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      // 异步模式：请求落库即跳会话页，agent 生成全程在时间线上点亮；
      // 预算/外观缺什么由 agent 在会话里追问，不在表单里拦人
      const response = await fetch("/api/design", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawInput: goalValue, async: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "暂时无法生成方案。");
      router.push(`/design/${data.requestId}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "暂时无法生成方案，请重试。");
      setBusy(false);
    }
  }

  return (
    <div className="home-shell">
      <header className="home-topbar">
        <span className="home-topbar-title">开始配置</span>
        <div className="home-topbar-actions">
          <Link className="button ghost" href="/projects?mode=review">粘贴配置单查坑</Link>
          <Link className="button secondary" href="/diy">高级 DIY</Link>
        </div>
      </header>
      <main className="home-page">
        {/* 启动台居中命令面板（Linear / Raycast 风格） */}
        <div className="home-layout">
          <div className="home-entry">
            <span className="home-brandmark" aria-hidden>R</span>
            <h1>你想配一台什么样的电脑？</h1>
            <form className="home-composer" onSubmit={(event) => void startDesign(event)}>
              <label className="sr-only" htmlFor="design-goal">描述你的装机目标</label>
              <textarea
                id="design-goal"
                name="goal"
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                onInput={(event) => setGoal(event.currentTarget.value)}
                rows={4}
                maxLength={4000}
                placeholder="例如：1 万预算，主要玩 3A 和三角洲，偶尔剪视频，外观无要求……"
                disabled={busy}
                autoFocus
              />
              <div className="home-composer-toolbar">
                <span className="home-composer-hint">输入预算与用途，缺什么系统会追问</span>
                <button className="button primary home-submit" type="submit" disabled={busy || goal.trim().length < 3}>
                  {busy ? "正在开始…" : "开始搭配"}<ArrowRight size={14} aria-hidden />
                </button>
              </div>
              {message && <p className="form-feedback" role="status">{message}</p>}
            </form>

            {!busy && (
              <div className="home-suggestions" aria-label="示例目标">
                {GOAL_SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion.tag}
                    type="button"
                    className="home-suggestion"
                    onClick={() => setGoal(suggestion.full)}
                    disabled={busy}
                  >
                    <ChevronRight size={12} aria-hidden />
                    {suggestion.tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 启动台下方：最近方案列表 */}
        <aside className="home-side" aria-label="最近方案">
          {builds.length > 0 ? (
            <section className="home-recent wb-panel" aria-labelledby="recent-title">
              <h2 id="recent-title">最近的方案</h2>
              <ul>
                {builds.map((build) => (
                  <li key={build.id}>
                    <Link href={`/diy?project=${build.id}`}>
                      <span>{build.name}</span>
                      <span className="home-recent-meta">{build.items.length} 件 · {formatDateTime(build.updatedAt)}</span>
                    </Link>
                  </li>
                ))}
                <li className="home-recent-more">
                  <Link href="/projects?tab=sessions">全部 AI 会话 <ChevronRight size={12} aria-hidden /></Link>
                </li>
              </ul>
            </section>
          ) : (
            <section className="home-recent wb-panel" aria-labelledby="recent-title">
              <h2 id="recent-title">最近的方案</h2>
              <p className="home-recent-empty">还没有方案，第一套会出现在这里。</p>
            </section>
          )}
        </aside>
      </main>
    </div>
  );
}

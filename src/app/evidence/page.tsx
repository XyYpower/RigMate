"use client";

import { useEffect, useState } from "react";
import { LoadError } from "@/ui/components/load-error";
import { parseBulkEvidenceLines } from "@/ui/evidence-bulk";
import { WorkspaceHeader } from "@/ui/workbench/workspace-header";
import { BUILD_CATEGORY_ENTRIES, buildCategoryLabel } from "@/domain/build/category-labels";
import { formatDateTime, formatYuanExact } from "@/ui/workbench/format";

type EvidenceRecord = {
  id: string;
  category: string;
  productName: string;
  priceCents: number;
  priceBasis?: string;
  sourceType: string;
  platform?: string;
  shop?: string;
  condition?: string;
  canonicalProductId?: string;
  region?: string;
  reviewStatus: string;
  evidenceUrl?: string;
  note?: string;
  capturedAt: string;
};

type EcommercePreviewMatch = {
  canonicalProductId: string;
  category: string;
  productName: string;
  medianPriceCents: number;
  minPriceCents: number;
  maxPriceCents: number;
  sampleCount: number;
  sampleTitles: string[];
};

type EcommercePreviewState = {
  extractedCount: number;
  rejectedCount: number;
  unmatchedCount: number;
  rejectedSamples: string[];
  matches: EcommercePreviewMatch[];
};

type CatalogTargetOption = {
  id: string;
  displayName?: string;
  name: string;
};

const PLATFORMS = ["京东", "淘宝", "拼多多", "抖音", "线下", "其他"];
const CONDITIONS = ["全新", "散片", "二手"];
const BASES = ["到手价", "标价", "券后价"];

const REVIEW_LABELS: Record<string, string> = {
  unreviewed: "待复核",
  verified: "已复核",
  rejected: "已驳回",
};

const EMPTY_FORM = {
  category: "cpu",
  productName: "",
  priceYuan: "",
  priceBasis: "",
  platform: "",
  shop: "",
  condition: "",
  evidenceUrl: "",
  note: "",
};

export default function EvidencePage() {
  const [records, setRecords] = useState<EvidenceRecord[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formMessage, setFormMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [filterCategory, setFilterCategory] = useState("");
  const [filterStatus, setFilterStatus] = useState<"active" | "all" | "verified" | "unreviewed" | "rejected">("active");

  async function loadList(
    category: string,
    status: "active" | "all" | "verified" | "unreviewed" | "rejected" = filterStatus,
  ) {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (status === "active") params.set("excludeRejected", "1");
    else if (status !== "all") params.set("reviewStatus", status);
    const qs = params.toString();
    const response = await fetch(`/api/evidence${qs ? `?${qs}` : ""}`);
    if (!response.ok) throw new Error("failed");
    const data = await response.json();
    setRecords(data.evidence ?? []);
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        if (!cancelled) await loadList("", "active");
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function setField(field: keyof typeof EMPTY_FORM, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function submitEvidence() {
    const priceYuan = Number(form.priceYuan.replace(/[¥,]/g, ""));
    if (!form.productName.trim()) {
      setFormMessage("型号名不能为空。");
      return;
    }
    if (!Number.isFinite(priceYuan) || priceYuan <= 0) {
      setFormMessage("价格需要是大于 0 的数字（单位：元）。");
      return;
    }
    setSubmitting(true);
    setFormMessage("");
    try {
      const response = await fetch("/api/evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: form.category,
          productName: form.productName.trim(),
          priceCents: Math.round(priceYuan * 100),
          priceBasis: form.priceBasis || undefined,
          sourceType: "manual_entry",
          platform: form.platform || undefined,
          shop: form.shop || undefined,
          condition: form.condition || undefined,
          evidenceUrl: form.evidenceUrl || undefined,
          note: form.note || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "提交失败");
      setFormMessage(`已记录：${data.evidence.productName} ${formatYuanExact(data.evidence.priceCents)}。`);
      setForm((prev) => ({ ...prev, productName: "", priceYuan: "", evidenceUrl: "", note: "" }));
      await loadList(filterCategory);
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  // ---- 电商搜索页粘贴取均价（京东 / 拼多多 / 淘宝） ----
  const [ecPlatform, setEcPlatform] = useState<"京东" | "拼多多" | "淘宝">("京东");
  const [ecCategory, setEcCategory] = useState("cpu");
  const [ecCondition, setEcCondition] = useState<"全新" | "散片">("全新");
  const [ecRawText, setEcRawText] = useState("");
  const [ecTargetQuery, setEcTargetQuery] = useState("");
  const [ecTargetOptions, setEcTargetOptions] = useState<CatalogTargetOption[]>([]);
  const [ecTarget, setEcTarget] = useState<CatalogTargetOption | null>(null);
  const [ecPreview, setEcPreview] = useState<EcommercePreviewState | null>(null);
  const [ecBusy, setEcBusy] = useState(false);
  const [ecMessage, setEcMessage] = useState("");

  async function searchEcTarget() {
    const q = ecTargetQuery.trim();
    if (!q) {
      setEcTargetOptions([]);
      return;
    }
    try {
      const res = await fetch(`/api/catalog?activeOnly=1&category=${ecCategory}&q=${encodeURIComponent(q)}`);
      if (!res.ok) return;
      const data = await res.json();
      setEcTargetOptions(((data.entries ?? []) as CatalogTargetOption[]).slice(0, 8));
    } catch {
      setEcTargetOptions([]);
    }
  }

  async function runEcommercePaste(action: "preview" | "commit") {
    if (!ecRawText.trim()) return;
    setEcBusy(true);
    setEcMessage("");
    try {
      const res = await fetch("/api/evidence/ecommerce", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          platform: ecPlatform,
          category: ecCategory,
          condition: ecCondition,
          rawText: ecRawText,
          targetCanonicalId: ecTarget?.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "处理失败");
      setEcPreview({
        extractedCount: data.extractedCount ?? 0,
        rejectedCount: data.rejectedCount ?? 0,
        unmatchedCount: data.unmatchedCount ?? 0,
        rejectedSamples: data.rejectedSamples ?? [],
        matches: data.matches ?? [],
      });
      if (action === "commit") {
        setEcMessage(
          `已生效 ${data.committedVerified ?? 0} 条 · 跳变待审 ${data.flaggedUnreviewed ?? 0} 条 · 24h去重 ${data.skippedDuplicate ?? 0} 条`,
        );
        if ((data.committedVerified ?? 0) > 0 || (data.flaggedUnreviewed ?? 0) > 0) {
          setEcRawText("");
          setEcPreview(null);
          await loadList(filterCategory);
        }
      }
    } catch (error) {
      setEcMessage(error instanceof Error ? error.message : "处理失败");
    } finally {
      setEcBusy(false);
    }
  }

  // ---- 批量粘贴录入 ----
  const [bulkText, setBulkText] = useState("");
  const [bulkDefaultCategory, setBulkDefaultCategory] = useState("cpu");
  const [bulkPreview, setBulkPreview] = useState<{ results: Array<{ category: string; productName: string; priceYuan: number }>; errors: Array<{ line: string; reason: string }> } | null>(null);
  const [submittingBulk, setSubmittingBulk] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");

  function parseBulk() {
    const lines = parseBulkEvidenceLines(bulkText, bulkDefaultCategory as never);
    setBulkPreview({
      results: lines.filter((line) => line.ok).map((line) => line as { category: string; productName: string; priceYuan: number }),
      errors: lines.filter((line) => !line.ok).map((line) => ({ line: line.line, reason: line.reason })),
    });
  }

  async function submitBulk() {
    if (!bulkPreview || bulkPreview.results.length === 0) return;
    setSubmittingBulk(true);
    setBulkMessage("");
    let ok = 0;
    for (const row of bulkPreview.results) {
      try {
        const response = await fetch("/api/evidence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            category: row.category,
            productName: row.productName,
            priceCents: Math.round(row.priceYuan * 100),
            sourceType: "manual_entry",
            platform: "京东",
            condition: "全新",
            region: "中国大陆",
          }),
        });
        if (response.ok) ok += 1;
      } catch {
        // 单条失败不中断批量
      }
    }
    setBulkMessage(`已录入 ${ok}/${bulkPreview.results.length} 条（待复核）。`);
    setBulkText("");
    setBulkPreview(null);
    setSubmittingBulk(false);
    await loadList(filterCategory);
  }

  return (
    <main className="hw-page">
      <WorkspaceHeader title="证据台账" />

      <section className="sec">
        <div className="hw-sec-head">
          <h2>电商搜索页粘贴取均价</h2>
          <span className="hw-total">京东 / 拼多多 / 淘宝 · 自动去噪取中位数</span>
        </div>
        <div className="ev-form">
          <label className="ev-field">
            <span>渠道</span>
            <select
              value={ecPlatform}
              onChange={(event) => setEcPlatform(event.target.value as "京东" | "拼多多" | "淘宝")}
            >
              <option value="京东">京东</option>
              <option value="拼多多">拼多多</option>
              <option value="淘宝">淘宝</option>
            </select>
          </label>
          <label className="ev-field">
            <span>类别</span>
            <select
              value={ecCategory}
              onChange={(event) => {
                setEcCategory(event.target.value);
                setEcTarget(null);
                setEcTargetOptions([]);
              }}
            >
              {BUILD_CATEGORY_ENTRIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="ev-field">
            <span>成色</span>
            <select
              value={ecCondition}
              onChange={(event) => setEcCondition(event.target.value as "全新" | "散片")}
            >
              <option value="全新">全新</option>
              <option value="散片">散片</option>
            </select>
          </label>
          <label className="ev-field ev-wide">
            <span>指定目标型号（可选，留空则整页自动匹配多型号）</span>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                value={ecTargetQuery}
                onChange={(event) => setEcTargetQuery(event.target.value)}
                placeholder="搜型号，例如：9800X3D 或 RTX 5070"
              />
              <button type="button" className="button secondary" onClick={() => void searchEcTarget()}>
                查目录
              </button>
              {ecTarget && (
                <button type="button" className="button secondary" onClick={() => setEcTarget(null)}>
                  取消绑定
                </button>
              )}
            </div>
          </label>
        </div>
        {ecTarget && (
          <p className="helper">已绑定目标型号：{ecTarget.displayName ?? ecTarget.name}</p>
        )}
        {!ecTarget && ecTargetOptions.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {ecTargetOptions.map((item) => (
              <button
                key={item.id}
                type="button"
                className="button secondary"
                onClick={() => {
                  setEcTarget(item);
                  setEcTargetOptions([]);
                }}
              >
                {item.displayName ?? item.name}
              </button>
            ))}
          </div>
        )}
        <textarea
          className="review-paste"
          value={ecRawText}
          onChange={(event) => setEcRawText(event.target.value)}
          rows={5}
          aria-label="粘贴电商搜索页文本"
          placeholder="打开京东 / 拼多多 / 淘宝搜索页，全选或复制商品列表粘贴到这里，自动过滤套装/定金/配件/评价噪音并计算截尾中位数。"
        />
        <div className="review-bar">
          <span className="helper">零审核、零反爬风险；超过 40% 的异常跳变会留在待复核队列。</span>
          <button
            type="button"
            className="button secondary"
            onClick={() => void runEcommercePaste("preview")}
            disabled={ecBusy || !ecRawText.trim()}
          >
            {ecBusy ? "清洗中…" : "清洗并预览均价"}
          </button>
        </div>
        {ecPreview && (
          <>
            <p className="helper">
              提取有效报价 {ecPreview.extractedCount} 条 · 剔除套装/噪音 {ecPreview.rejectedCount} 条 · 未匹配型号 {ecPreview.unmatchedCount} 条
            </p>
            {ecPreview.matches.length > 0 && (
              <table className="hw-table" aria-label="电商均价预览">
                <thead>
                  <tr>
                    <th>匹配型号</th>
                    <th className="num">样本数</th>
                    <th className="num">价格区间（元）</th>
                    <th className="num">清洗均价（元）</th>
                  </tr>
                </thead>
                <tbody>
                  {ecPreview.matches.map((row) => (
                    <tr key={row.canonicalProductId}>
                      <td>{row.productName}</td>
                      <td className="num">{row.sampleCount}</td>
                      <td className="num">
                        {Math.round(row.minPriceCents / 100)}–{Math.round(row.maxPriceCents / 100)}
                      </td>
                      <td className="num">{Math.round(row.medianPriceCents / 100)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="review-bar">
              <span className="helper">确认均价合理后点击入库（立即作为 7 天新鲜行情参与预算）。</span>
              <button
                type="button"
                className="button primary"
                onClick={() => void runEcommercePaste("commit")}
                disabled={ecBusy || ecPreview.matches.length === 0}
              >
                {ecBusy ? "入库中…" : `确认入库并生效（${ecPreview.matches.length} 款）`}
              </button>
            </div>
          </>
        )}
        {ecMessage && <p className="review-msg">{ecMessage}</p>}
      </section>

      <section className="sec">
        <div className="hw-sec-head">
          <h2>批量粘贴录入</h2>
          <span className="hw-total">每行一条：类别 型号 价格</span>
        </div>
        <textarea
          className="review-paste"
          value={bulkText}
          onChange={(event) => setBulkText(event.target.value)}
          rows={4}
          aria-label="批量粘贴价格"
          placeholder="每行一条：[类别] 型号 价格。例如：gpu RTX 5090 8999（类别可省略，用默认类别）"
        />
        <div className="review-bar">
          <label className="ev-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <span>默认类别</span>
            <select value={bulkDefaultCategory} onChange={(event) => setBulkDefaultCategory(event.target.value)}>
              {BUILD_CATEGORY_ENTRIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button className="button secondary" onClick={parseBulk} disabled={!bulkText.trim()}>
            解析预览
          </button>
        </div>
        {bulkPreview && (
          <>
            {bulkPreview.errors.length > 0 && (
              <ul className="helper" aria-label="解析错误">
                {bulkPreview.errors.map((error, index) => (
                  <li key={index}>✗ {error.line}：{error.reason}</li>
                ))}
              </ul>
            )}
            {bulkPreview.results.length > 0 && (
              <table className="hw-table" aria-label="批量录入预览">
                <thead>
                  <tr>
                    <th>类别</th>
                    <th>型号</th>
                    <th className="num">价格（元）</th>
                  </tr>
                </thead>
                <tbody>
                  {bulkPreview.results.map((row, index) => (
                    <tr key={index}>
                      <td>{buildCategoryLabel(row.category)}</td>
                      <td>{row.productName}</td>
                      <td className="num">{row.priceYuan}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="review-bar">
              <span className="helper">有效 {bulkPreview.results.length} 条，错误 {bulkPreview.errors.length} 条；录入后人工复核，通过才用于预算</span>
              <button
                className="button primary"
                onClick={() => void submitBulk()}
                disabled={submittingBulk || bulkPreview.results.length === 0}
              >
                {submittingBulk ? "录入中…" : `全部录入（${bulkPreview.results.length} 条）`}
              </button>
            </div>
          </>
        )}
        {bulkMessage && <p className="review-msg">{bulkMessage}</p>}
      </section>

      <section className="sec">
        <div className="hw-sec-head">
          <h2>录入证据</h2>
        </div>
        <div className="ev-form">
          <label className="ev-field">
            <span>类别</span>
            <select value={form.category} onChange={(event) => setField("category", event.target.value)}>
              {BUILD_CATEGORY_ENTRIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="ev-field ev-wide">
            <span>型号 / 商品名</span>
            <input value={form.productName} onChange={(event) => setField("productName", event.target.value)} placeholder="例如：技嘉 B650M 小雕" />
          </label>
          <label className="ev-field">
            <span>价格（元）</span>
            <input value={form.priceYuan} onChange={(event) => setField("priceYuan", event.target.value)} placeholder="例如：1099" />
          </label>
          <label className="ev-field">
            <span>价格口径</span>
            <select value={form.priceBasis} onChange={(event) => setField("priceBasis", event.target.value)}>
              <option value="">未注明</option>
              {BASES.map((basis) => (
                <option key={basis} value={basis}>
                  {basis}
                </option>
              ))}
            </select>
          </label>
          <label className="ev-field">
            <span>渠道</span>
            <select value={form.platform} onChange={(event) => setField("platform", event.target.value)}>
              <option value="">未注明</option>
              {PLATFORMS.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>
          <label className="ev-field">
            <span>店铺</span>
            <input value={form.shop} onChange={(event) => setField("shop", event.target.value)} placeholder="例如：京东自营" />
          </label>
          <label className="ev-field">
            <span>成色</span>
            <select value={form.condition} onChange={(event) => setField("condition", event.target.value)}>
              <option value="">未注明</option>
              {CONDITIONS.map((condition) => (
                <option key={condition} value={condition}>
                  {condition}
                </option>
              ))}
            </select>
          </label>
          <label className="ev-field ev-wide">
            <span>证据链接（商品页/截图地址）</span>
            <input value={form.evidenceUrl} onChange={(event) => setField("evidenceUrl", event.target.value)} placeholder="https://…" />
          </label>
        </div>
        {formMessage && <p className="review-msg">{formMessage}</p>}
        <div className="review-bar">
          <button className="button primary" onClick={() => void submitEvidence()} disabled={submitting}>
            {submitting ? "记录中…" : "记录这条证据"}
          </button>
        </div>
      </section>

      <section className="sec">
        <div className="hw-sec-head">
          <h2>台账</h2>
          <span className="hw-total">
            {filterCategory ? `类别：${buildCategoryLabel(filterCategory)}` : "全部类别"}
            {" · "}
            {filterStatus === "active"
              ? "有效（隐藏已驳回）"
              : filterStatus === "all"
                ? "全部状态"
                : REVIEW_LABELS[filterStatus]}
          </span>
        </div>
        <div className="ev-filter" style={{ flexWrap: "wrap", alignItems: "center" }}>
          <button
            className={`ev-filter-btn${filterCategory === "" ? " active" : ""}`}
            onClick={() => { setFilterCategory(""); void loadList("", filterStatus); }}
          >
            全部
          </button>
          {BUILD_CATEGORY_ENTRIES.map(([value, label]) => (
            <button
              key={value}
              className={`ev-filter-btn${filterCategory === value ? " active" : ""}`}
              onClick={() => { setFilterCategory(value); void loadList(value, filterStatus); }}
            >
              {label}
            </button>
          ))}
          <label className="ev-field" style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto" }}>
            <span>状态</span>
            <select
              aria-label="审核状态筛选"
              value={filterStatus}
              onChange={(event) => {
                const next = event.target.value as "active" | "all" | "verified" | "unreviewed" | "rejected";
                setFilterStatus(next);
                void loadList(filterCategory, next);
              }}
            >
              <option value="active">有效（已复核+待复核）</option>
              <option value="verified">仅已复核</option>
              <option value="unreviewed">仅待复核</option>
              <option value="rejected">仅已驳回</option>
              <option value="all">全部（含已驳回）</option>
            </select>
          </label>
        </div>
        {loadError && <LoadError label="台账没有加载出来" onRetry={() => { setLoadError(false); void loadList(filterCategory); }} />}
        {records && records.length === 0 && <p className="helper">还没有证据记录。</p>}
        {records && records.length > 0 && (
          <table className="hw-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>类别</th>
                <th>型号</th>
                <th className="num">价格</th>
                <th>口径 / 渠道 / 店铺</th>
                <th>成色</th>
                <th>地区</th>
                <th>审核</th>
                <th>证据</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => {
                const reviewStatus = record.reviewStatus in REVIEW_LABELS ? record.reviewStatus : "unreviewed";
                return (
                  <tr key={record.id}>
                    <td>{formatDateTime(record.capturedAt, { withYear: true })}</td>
                    <td>{buildCategoryLabel(record.category)}</td>
                    <td>{record.productName}</td>
                    <td className="num">{formatYuanExact(record.priceCents)}</td>
                    <td>
                      {[record.priceBasis, record.platform, record.shop].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td>{record.condition ?? "—"}</td>
                    <td>{record.region ?? "中国大陆"}</td>
                    <td>
                      <span className={`ev-review ${reviewStatus}`}>{REVIEW_LABELS[reviewStatus]}</span>
                    </td>
                    <td>
                      {record.evidenceUrl ? (
                        <a href={record.evidenceUrl} target="_blank" rel="noreferrer" className="pj-open">
                          链接
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

    </main>
  );
}

"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { LoadError } from "@/ui/components/load-error";
import { CATEGORY_META, type ItemSpec } from "@/ui/category-form";
import { productPageUrl } from "@/ui/product-link";
import { WorkspaceHeader } from "@/ui/workbench/workspace-header";
import { BUILD_CATEGORY_ENTRIES, buildCategoryLabel } from "@/domain/build/category-labels";
import { formatDateTime } from "@/ui/workbench/format";

type SourceInfo = {
  key: string;
  label: string;
  count: number;
  importedAt: string | null;
  note: string | null;
  attribution: { upstreamCommit: string; upstreamUrl: string; license: string; licenseUrl: string } | null;
};

type CategoryCoverage = {
  category: string;
  total: number;
  withSpec: number;
  bySource: { seed: number; manual: number; buildcores: number };
};

type Overview = {
  sources: SourceInfo[];
  categories: CategoryCoverage[];
  totalEntries: number;
};

type ImportRun = {
  id: string;
  upstreamCommit: string;
  license: string;
  sourcePath: string;
  importedAt: string;
  importedCount: number;
  skippedCount: number;
  errorCount: number;
};

type CatalogHit = {
  id: string;
  category: string;
  name: string;
  /** 中文展示名（服务端按目录解析后附加）；缺失时回退 name */
  displayName?: string;
  displayNameOriginal?: string;
  spec: ItemSpec;
  source: string;
  refUrl?: string;
  color?: string | null;
  tags?: string[];
  refPriceCents?: number | null;
};

type QualityOverview = {
  products: { total: number; byQualityStatus: Record<string, number> };
  bySource: Record<string, number>;
  categories: Array<{ category: string; total: number; filledFields: number; totalFields: number; fillRate: number }>;
  evidence: { total: number; verified: number; productsWithEvidence: number; productFieldPairs: number; productCoverageRate: number };
  conflicts: { products: number; rate: number };
  stale: { products: number; rate: number };
  queue: {
    open: number;
    byType: Record<string, number>;
    topBlockingFields: Array<{ field: string; count: number }>;
  };
};

const CATEGORY_PURPOSE: Record<string, string> = {
  cpu: "处理器负责运行程序和游戏逻辑，决定平台和部分生产力性能。",
  motherboard: "主板连接处理器、内存、显卡和存储，也决定扩展接口。",
  gpu: "显卡负责画面渲染、游戏帧率和部分视频编码。",
  ram: "内存为正在运行的程序提供空间，容量不足会影响多任务和剪辑。",
  storage: "存储保存系统、软件和素材，速度与容量会影响加载和工作流。",
  psu: "电源为整机供电，需要匹配功耗、接口和安全余量。",
  cooler: "散热器把处理器热量带走，影响持续性能和噪音。",
  case: "机箱决定部件能否放下，也影响风道、扩展和外观。",
};

/** 来源列（检索结果）：消费者可懂的标签 */
const SOURCE_SHORT: Record<string, string> = {
  curated: "精选在售",
  hwagent: "精选规格",
  manufacturer_cn: "官网规格",
  seed: "内置精选",
  manual: "人工核验",
  buildcores: "已核数据",
};

/** 人话规格摘要；未知类别回退 JSON */
function specSummary(category: string, spec: ItemSpec): string {
  const meta = (CATEGORY_META as Record<string, typeof CATEGORY_META[keyof typeof CATEGORY_META]>)[category];
  if (!meta) return JSON.stringify(spec);
  return meta.summary(spec) || "—";
}

export default function HardwarePage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [quality, setQuality] = useState<QualityOverview | null>(null);
  const [imports, setImports] = useState<ImportRun[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState("cpu");
  const [searchQuery, setSearchQuery] = useState("");
  const [hits, setHits] = useState<CatalogHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/catalog/overview");
        if (!response.ok) throw new Error("overview failed");
        const data = await response.json();
        if (!cancelled) {
          setOverview(data.overview ?? null);
          setQuality(data.quality ?? null);
          setImports(data.imports ?? []);
        }
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // 打开页面或切换类别时直接给出真实目录条目，不让主任务停在空白面板；
  // 手动检索仍由输入框与「检索」按钮触发，初始列表只取前 8 条控制阅读负担。
  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/catalog?category=${encodeURIComponent(selectedCategory)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("catalog failed");
        const data = await response.json();
        if (!cancelled) setHits((data.entries ?? []).slice(0, 8));
      })
      .catch(() => { if (!cancelled) setHits([]); });
    return () => { cancelled = true; };
  }, [selectedCategory]);

  async function runSearch() {
    setSearching(true);
    try {
      const params = new URLSearchParams({ category: selectedCategory });
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      const response = await fetch(`/api/catalog?${params.toString()}`);
      const data = await response.json();
      setHits(data.entries ?? []);
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  }

  return (
    <main className="hw-page">
      <WorkspaceHeader
        title="硬件资料"
        meta={overview ? `${overview.totalEntries.toLocaleString("zh-CN")} 条型号资料，均可溯源` : "先了解，再选择"}
        actions={
          <Link className="button secondary" href="/">
            去描述你的目标
          </Link>
        }
      />

      {loadError && <LoadError label="目录总览没有加载出来" onRetry={() => { setLoadError(false); setReloadKey((k) => k + 1); }} />}

      {/* 探索目录：类别 + 说明 + 检索 + 结果，一个面板讲完（消费者主任务） */}
      <section className="wb-panel hw-explore" aria-labelledby="hardware-explore-title">
        <div className="hw-explore-tabs" role="tablist" aria-label="硬件类别">
          {BUILD_CATEGORY_ENTRIES.map(([category, label]) => (
            <button
              key={category}
              type="button"
              role="tab"
              aria-selected={selectedCategory === category}
              className={selectedCategory === category ? "active" : ""}
              onClick={() => {
                setSelectedCategory(category);
                setSearchQuery("");
                setHits(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="hw-purpose" role="tabpanel">
          <p>
            <strong>{buildCategoryLabel(selectedCategory)}</strong>
            {CATEGORY_PURPOSE[selectedCategory]}
          </p>
        </div>
        <div className="hw-searchbar">
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void runSearch();
            }}
            placeholder={`在${buildCategoryLabel(selectedCategory)}里搜型号或关键词，例如 5070 / 速虎 / B650M`}
            aria-label="目录关键词"
          />
          <button className="button secondary" onClick={() => void runSearch()} disabled={searching || hits === null}>
            {searching || hits === null ? "检索中…" : "检索"}
          </button>
        </div>
        {hits && (
          <table className="hw-table hw-hits">
            <thead>
              <tr>
                <th>型号</th>
                <th>资料来源</th>
                <th>规格</th>
              </tr>
            </thead>
            <tbody>
              {hits.map((hit) => (
                <tr key={hit.id}>
                  <td>
                    <a
                      className="pj-open"
                      href={productPageUrl(hit.displayName ?? hit.name, hit.refUrl)}
                      target="_blank"
                      rel="noreferrer"
                      title={hit.displayNameOriginal && hit.displayNameOriginal !== hit.displayName
                        ? `打开 ${hit.displayName} 的商品页（英文原名 ${hit.displayNameOriginal}）`
                        : `打开 ${hit.displayName ?? hit.name} 的商品页`}
                    >
                      {hit.displayName ?? hit.name}
                    </a>
                  </td>
                  <td>{SOURCE_SHORT[hit.source] ?? hit.source}</td>
                  <td className="hw-spec">
                    {specSummary(hit.category, hit.spec)}
                    {hit.color ? ` · ${hit.color}` : ""}
                    {hit.refPriceCents ? ` · 参考 ¥${Math.round(hit.refPriceCents / 100).toLocaleString("zh-CN")}` : ""}
                  </td>
                </tr>
              ))}
              {hits.length === 0 && (
                <tr>
                  <td colSpan={3}>没有找到已核实的型号，可以换一个关键词或提交型号线索。</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </section>

      {/* 数据底座与质量报表：面向运营/信任核查，折叠收起（v3 原则 2：消费者主任务之外的结构按需展开） */}
      {overview && (
        <details className="hw-audit" open={false}>
          <summary>这 {overview.totalEntries.toLocaleString("zh-CN")} 条数据是怎么来的 · {overview.sources.length} 个来源</summary>
          <div className="hw-panel-block" style={{ marginTop: 12 }}>
            <div className="hw-stats">
              {overview.sources.map((source) => (
                <div className="hw-stat" key={source.key}>
                  <span className="hw-stat-num">{source.count.toLocaleString("zh-CN")}</span>
                  <span className="hw-stat-label">{source.label}</span>
                  <span className="hw-stat-meta">
                    {source.key === "buildcores" && source.attribution ? (
                      <>
                        <a href={source.attribution.upstreamUrl} target="_blank" rel="noreferrer">
                          {source.attribution.license}
                        </a>
                        {" · "}
                        {formatDateTime(source.importedAt)}
                      </>
                    ) : source.key === "manual" ? (
                      `导入于 ${formatDateTime(source.importedAt)}`
                    ) : (
                      "随系统版本维护"
                    )}
                  </span>
                </div>
              ))}
            </div>
            <table className="hw-table">
              <thead>
                <tr>
                  <th>类别</th>
                  <th className="num">条目</th>
                  <th>规格覆盖</th>
                  <th className="num">内置精选 / 人工核验 / 已核数据</th>
                </tr>
              </thead>
              <tbody>
                {overview.categories.map((row) => {
                  const pct = row.total > 0 ? Math.round((row.withSpec / row.total) * 100) : 0;
                  return (
                    <tr key={row.category}>
                      <td>{buildCategoryLabel(row.category)}</td>
                      <td className="num">{row.total.toLocaleString("zh-CN")}</td>
                      <td>
                        <span className="cov">
                          <span className="cov-track" aria-hidden="true">
                            <span className="cov-fill" style={{ width: `${pct}%` }} />
                          </span>
                          <span className="cov-pct">{pct}%</span>
                        </span>
                      </td>
                      <td className="num hw-mix">
                        {row.bySource.seed} · {row.bySource.manual} · {row.bySource.buildcores.toLocaleString("zh-CN")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 数据质量（只读报表） */}
          {quality && (
            <div className="hw-panel-block" aria-labelledby="catalog-quality-title">
              <div className="hw-panel-head">
                <div>
                  <h2 id="catalog-quality-title">数据质量</h2>
                  <p className="hw-section-note">
                    共 {quality.products.total.toLocaleString("zh-CN")} 条，每条的规格都有出处，经人工复核后标记为已核验。
                    <Link href="/review" style={{ marginLeft: 8 }}>
                      去审核台复核 <ArrowRight size={12} aria-hidden />
                    </Link>
                  </p>
                </div>
                <span className="hw-total">
                  证据 {quality.evidence.total.toLocaleString("zh-CN")} 条（已复核 {quality.evidence.verified.toLocaleString("zh-CN")}，覆盖 {quality.evidence.productCoverageRate}% 产品）
                </span>
              </div>
              <div className="hw-stats">
                <div className="hw-stat">
                  <span className="hw-stat-num">{quality.products.byQualityStatus.verified?.toLocaleString("zh-CN") ?? 0}</span>
                  <span className="hw-stat-label">已核验</span>
                </div>
                <div className="hw-stat">
                  <span className="hw-stat-num">{quality.products.byQualityStatus.supported?.toLocaleString("zh-CN") ?? 0}</span>
                  <span className="hw-stat-label">有参考资料</span>
                </div>
                <div className="hw-stat">
                  <span className="hw-stat-num">{quality.conflicts.products.toLocaleString("zh-CN")}</span>
                  <span className="hw-stat-label">来源冲突（{quality.conflicts.rate}%）</span>
                </div>
                <div className="hw-stat">
                  <span className="hw-stat-num">{quality.stale.products.toLocaleString("zh-CN")}</span>
                  <span className="hw-stat-label">来源过期（{quality.stale.rate}%）</span>
                </div>
                <div className="hw-stat">
                  <span className="hw-stat-num">{quality.queue.open.toLocaleString("zh-CN")}</span>
                  <span className="hw-stat-label">待审核（新品 {quality.queue.byType.new_product ?? 0}、缺字段 {quality.queue.byType.missing_field ?? 0}、冲突 {quality.queue.byType.conflict ?? 0}、过期 {quality.queue.byType.stale ?? 0}）</span>
                </div>
              </div>
              <table className="hw-table">
                <thead>
                  <tr>
                    <th>类别</th>
                    <th className="num">条目</th>
                    <th>关键字段完整率</th>
                  </tr>
                </thead>
                <tbody>
                  {quality.categories.map((row) => (
                    <tr key={row.category}>
                      <td>{buildCategoryLabel(row.category)}</td>
                      <td className="num">{row.total.toLocaleString("zh-CN")}</td>
                      <td>
                        <span className="cov">
                          <span className="cov-track" aria-hidden="true">
                            <span className="cov-fill" style={{ width: `${row.fillRate}%` }} />
                          </span>
                          <span className="cov-pct">{row.fillRate}%</span>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {quality.queue.topBlockingFields.length > 0 && (
                <p className="hw-section-note">
                  阻塞最多的字段：
                  {quality.queue.topBlockingFields.map((item) => ` ${item.field}（${item.count}）`).join(" ·")}
                </p>
              )}
            </div>
          )}

          {/* 导入审计 */}
          <div className="hw-panel-block">
            <table className="hw-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>来源</th>
                  <th>版本</th>
                  <th className="num">结果</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((run) => (
                  <tr key={run.id}>
                    <td>{formatDateTime(run.importedAt)}</td>
                    <td className="hw-spec">{run.sourcePath.split(/[\\/]/).pop()}</td>
                    <td className="hw-spec">
                      {run.upstreamCommit === "manual" ? "人工整理" : run.upstreamCommit.slice(0, 7)}
                    </td>
                    <td className="num">
                      导入 {run.importedCount.toLocaleString("zh-CN")}
                      {run.errorCount > 0 ? ` · 错 ${run.errorCount}` : ""}
                    </td>
                  </tr>
                ))}
                {imports.length === 0 && (
                  <tr>
                    <td colSpan={4}>暂无导入记录。</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </main>
  );
}

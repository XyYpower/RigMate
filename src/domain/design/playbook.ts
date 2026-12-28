import type { StructuredIntent } from "@/contracts/design";

/**
 * 场景装机决策卡（Context Engineering，替代外置向量 RAG）。
 *
 * 装机领域的硬核避坑与配平经验精炼后只有几千字，不需要切片 + 向量库：
 * 按用户意图里的用途、外观、约束确定性挑出 ≤5 条高密度短卡片直接注入提示词，
 * 零检索延迟、零向量误召回、成本可控（~200 tokens）。
 */

export const PLAYBOOK_VERSION = "pb-2026-12-28";

const MAX_GUIDANCE_ITEMS = 5;

const USE_CASE_CARDS: ReadonlyArray<{ test: RegExp; guidance: string }> = [
  {
    test: /游戏|电竞/i,
    guidance: "游戏场景：预算优先向显卡倾斜（约 40%–45%），避免高 U 低显；高功耗显卡优先配 ATX 3.x 与原生 12V-2×6 电源。",
  },
  {
    test: /本地部署|大模型|深度学习|炼丹|ollama|comfyui|ai\s*本地/i,
    guidance: "AI 本地部署场景：优先 NVIDIA CUDA 且显存 ≥16GB 的显卡（1 万预算优先 RTX 5060 Ti 16GB，避免超预算的 5070 Ti），内存优先 64GB DDR5 支撑模型权重卸载，主板与电源选主流高性价比（B850/B860/B760 + 750W–850W 金牌），严禁在 Z890/X870 主板和钛金电源上浪费预算。",
  },
  {
    test: /ai|绘图|画图|作图|绘画|stable|midjourney|大模型/i,
    guidance: "AI 与绘图场景：显卡显存容量与算力最优先，电源留足持续满载余量，散热保证长时间稳定释放。",
  },
  {
    test: /剪辑|视频|premiere|达芬奇|影视|建模|渲染/i,
    guidance: "剪辑渲染场景：兼顾多核处理器、显卡显存与编码能力，优先大容量内存（32GB/64GB）和高速大容量 NVMe 固态。",
  },
  {
    test: /开发|编程|代码|虚拟机/i,
    guidance: "开发与虚拟机场景：多核处理器、大内存与高速固态优先，独立显卡按需配置，不要挤压核心计算预算。",
  },
  {
    test: /办公|文档|网课/i,
    guidance: "办公与日常场景：优先带核显、低功耗、静音稳定的平台，避免为了性能指标盲目堆高功耗独显。",
  },
];

const PREFERENCE_CARDS: ReadonlyArray<{ test: RegExp; guidance: string }> = [
  {
    test: /白色|雪白|海景房|全景/i,
    guidance: "白色/海景房偏好：优先选择明确标注白色或海景房形态且限长/限高字段齐全的机箱、散热与显卡。",
  },
  {
    test: /静音|安静|低噪/i,
    guidance: "静音偏好：优先静音机箱、双塔风冷或低噪散热方案，以及支持低负载风扇停转的电源。",
  },
  {
    test: /水冷|360|240|冷排/i,
    guidance: "水冷偏好：确认散热器为 AIO 水冷并兼顾机箱兼容性与冷排安装空间。",
  },
];

const BASELINE_GUIDANCE =
  "通用底线：优先当前在售主流平台世代，非用户点名不选已被取代的老旧平台；配件间确保插槽、内存代际、尺寸与供电严格兼容。";

export function selectPlaybookGuidance(
  intent: Pick<StructuredIntent, "useCases" | "appearance" | "constraints" | "existingParts">,
): string[] {
  const picked: string[] = [];
  const add = (text: string) => {
    if (!picked.includes(text)) picked.push(text);
  };

  for (const card of USE_CASE_CARDS) {
    if (intent.useCases.some((useCase) => card.test.test(useCase))) {
      add(card.guidance);
    }
  }

  const prefText = [...intent.appearance, ...intent.constraints].join(" ");
  if (prefText.length > 0) {
    for (const card of PREFERENCE_CARDS) {
      if (card.test.test(prefText)) add(card.guidance);
    }
  }

  if (intent.existingParts.length > 0) {
    add("已有硬件：用户已有类别不计入购置清单，预算向剩余待购核心件倾斜。");
  }

  // 预留 1 个位置给通用底线，总数严格封顶 MAX_GUIDANCE_ITEMS
  const limited = picked.slice(0, MAX_GUIDANCE_ITEMS - 1);
  limited.push(BASELINE_GUIDANCE);
  return limited;
}

import type { BuildItemCategory } from "./types";

/**
 * 八类硬件的统一用词（DESIGN.md §6、§1.5 原则 3「词汇全局唯一」）。
 * 全站同一实体只用这一套名字：处理器 / 主板 / 显卡 / 内存 / 存储 / 电源 / 散热器 / 机箱。
 * 消费者页面与领域文案一律从这里取词，不再各页面自建词典。
 */
export const BUILD_CATEGORY_LABELS: Record<BuildItemCategory, string> = {
  cpu: "处理器",
  motherboard: "主板",
  gpu: "显卡",
  ram: "内存",
  storage: "存储",
  psu: "电源",
  cooler: "散热器",
  case: "机箱",
};

/** 展示与生成的固定类别顺序 */
export const BUILD_CATEGORY_ORDER: BuildItemCategory[] = [
  "cpu",
  "motherboard",
  "gpu",
  "ram",
  "storage",
  "psu",
  "cooler",
  "case",
];

/** 类别词表条目（按固定顺序）：筛选按钮、类别页签这类需要遍历词表的场合 */
export const BUILD_CATEGORY_ENTRIES: ReadonlyArray<readonly [BuildItemCategory, string]> = BUILD_CATEGORY_ORDER.map(
  (category) => [category, BUILD_CATEGORY_LABELS[category]] as const,
);

/** 按字符串键取类别词（目录行、筛选条件这类类别是字符串的场合）；未知类别原样返回 */
export function buildCategoryLabel(category: string): string {
  return (BUILD_CATEGORY_LABELS as Record<string, string>)[category] ?? category;
}

/** 类别清单的中文说法：面向用户的文案里不再出现 cpu / motherboard 这类内部键 */
export function buildCategoryLabels(categories: readonly BuildItemCategory[]): string {
  return categories.map((category) => BUILD_CATEGORY_LABELS[category]).join("、");
}

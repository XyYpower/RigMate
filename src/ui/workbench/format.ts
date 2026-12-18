/** 等宽数字格式化：分 → ¥xx,xxx（价格/时间等数据展示统一走这里） */
export function formatYuanParts(cents: number): string {
  return `¥${Math.round(cents / 100).toLocaleString("zh-CN")}`;
}

/** 精确到分的金额（¥1,099 / ¥99.9）：证据台账、项目列表这类需要核对到分的场合 */
export function formatYuanExact(cents: number): string {
  return `¥${(cents / 100).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;
}

export function formatYuanRange(lowCents: number | null, highCents: number | null): string {
  if (lowCents === null || highCents === null) return "价格待确认";
  return `${formatYuanParts(lowCents)} ～ ${formatYuanParts(highCents)}`;
}

/** 日期时间（zh-CN，「月/日 时:分」；withYear 带年份）；空值显示占位符 */
export function formatDateTime(iso: string | null | undefined, options: { withYear?: boolean } = {}): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(
    "zh-CN",
    options.withYear
      ? { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }
      : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" },
  );
}

import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import type { SpecRecord } from "@/domain/build/specs";

/**
 * hw-agent 数据集的复核裁定（data/catalog/hwagent-review.json）。
 *
 * 数据集本身没有逐条出处，错值只能靠复核裁定纠正。裁定是**版本化产物**：
 * - quarantine：整条隔离——库内 quality_status → rejected（留质量事件），不再进候选池；
 * - corrections.exact：原始字段更正——要求 from 与当前数据集值完全相等；
 * - corrections.replace：原始字符串替换——要求 find 子串存在；
 * - corrections.override：映射后字段覆盖——原始字段是自由文本（如 pcie_slots）、exact 表达不了时，
 *   直接给出映射结果；要求 from 与当前映射值相等。
 * 对不上就抛错，防止裁定悄悄过期后继续生效。
 *
 * 每条裁定必须带证据（url + 原文摘录 + 抓取日期）。裁定是复核决策：由复核人写入
 * （人，或受人委托、逐条带官网证据的 Agent）；采集与导入代码不得自动改写这个文件，
 * 脚本只能产出草稿（scripts/verify-*.ts --emit-corrections）。
 */

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const reviewEvidenceSchema = z.object({
  url: z.string().url(),
  quote: z.string().min(1),
  capturedAt: dateSchema,
});
export type ReviewEvidence = z.infer<typeof reviewEvidenceSchema>;

export const quarantineDecisionSchema = z.object({
  /** 数据集原始 id（hw- 前缀之前） */
  sourceId: z.string().min(1),
  method: z.enum(["not_in_official_lineup", "field_conflict"]),
  decidedAt: dateSchema,
  reason: z.string().min(1),
  evidence: z.array(reviewEvidenceSchema).min(1),
});
export type QuarantineDecision = z.infer<typeof quarantineDecisionSchema>;

const correctionBase = {
  decidedAt: dateSchema,
  reason: z.string().min(1),
  evidence: z.array(reviewEvidenceSchema).min(1),
};

export const fieldCorrectionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("exact"),
      sourceId: z.string().min(1),
      field: z.string().min(1),
      from: z.unknown(),
      to: z.unknown(),
      ...correctionBase,
    })
    .refine((item) => !["id"].includes(item.field), { message: "不允许更正 id" }),
  z
    .object({
      kind: z.literal("replace"),
      sourceIds: z.array(z.string().min(1)).min(1),
      field: z.string().min(1),
      find: z.string().min(1),
      replace: z.string(),
      ...correctionBase,
    })
    .refine((item) => !["id"].includes(item.field), { message: "不允许更正 id" })
    .refine((item) => item.find !== item.replace, { message: "find 与 replace 相同，裁定无意义" }),
  z
    .object({
      kind: z.literal("override"),
      sourceId: z.string().min(1),
      /** 映射后的 spec 字段名（pcieX16Slots / m2Slots …），不是数据集原始字段 */
      field: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/),
      /** 当前映射值（守卫用）：数据集或映射规则变了就报错，裁定必须重新复核 */
      from: z.unknown(),
      /** 覆盖值；null = 置空（官网自相矛盾、无法裁决的字段宁缺勿错） */
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      ...correctionBase,
    })
    .refine((item) => !["id", "category"].includes(item.field), { message: "不允许覆盖 id / category" }),
]);
export type FieldCorrection = z.infer<typeof fieldCorrectionSchema>;
export type OverrideCorrection = Extract<FieldCorrection, { kind: "override" }>;

/** 一条裁定涉及的数据集 id（replace 可作用于多条同模具记录） */
export function correctionIds(correction: FieldCorrection): string[] {
  return correction.kind === "replace" ? correction.sourceIds : [correction.sourceId];
}

export const hwagentReviewFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    _doc: z.string().optional(),
    quarantine: z.array(quarantineDecisionSchema),
    corrections: z.array(fieldCorrectionSchema),
  })
  .superRefine((file, ctx) => {
    const quarantined = new Set(file.quarantine.map((item) => item.sourceId));
    if (quarantined.size !== file.quarantine.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "quarantine 存在重复 sourceId" });
    }
    for (const correction of file.corrections) {
      for (const id of correctionIds(correction)) {
        if (quarantined.has(id)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${id} 同时出现在 quarantine 与 corrections 中` });
        }
      }
    }
  });
export type HwagentReviewFile = z.infer<typeof hwagentReviewFileSchema>;

export type HwagentReview = {
  file: HwagentReviewFile;
  quarantineBySourceId: Map<string, QuarantineDecision>;
  correctionsBySourceId: Map<string, FieldCorrection[]>;
  quarantineIds: string[];
};

export const HWAGENT_REVIEW_PATH = "data/catalog/hwagent-review.json";

export function loadHwagentReview(path: string = HWAGENT_REVIEW_PATH): HwagentReview {
  if (!existsSync(path)) {
    throw new Error(`缺少 hw-agent 复核裁定文件：${path}`);
  }
  const file = hwagentReviewFileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const correctionsBySourceId = new Map<string, FieldCorrection[]>();
  for (const correction of file.corrections) {
    for (const id of correctionIds(correction)) {
      correctionsBySourceId.set(id, [...(correctionsBySourceId.get(id) ?? []), correction]);
    }
  }
  return {
    file,
    quarantineBySourceId: new Map(file.quarantine.map((item) => [item.sourceId, item])),
    correctionsBySourceId,
    quarantineIds: file.quarantine.map((item) => item.sourceId),
  };
}

/** 浅拷贝一条原始记录并套用全部原始字段更正（exact / replace）；返回套用次数（0 = 该条无裁定） */
export function applyHwagentCorrections(
  review: HwagentReview,
  rawRecord: Record<string, unknown>,
  sourceId: string,
): { record: Record<string, unknown>; applied: number } {
  const record: Record<string, unknown> = { ...rawRecord };
  let applied = 0;
  for (const correction of review.correctionsBySourceId.get(sourceId) ?? []) {
    if (correction.kind === "override") continue;
    const current = record[correction.field];
    if (correction.kind === "exact") {
      if (JSON.stringify(current) !== JSON.stringify(correction.from)) {
        throw new Error(
          `hw-agent 复核裁定已过期：${sourceId}.${correction.field} 期望 ${JSON.stringify(correction.from)}，实际 ${JSON.stringify(current)}（数据集已变，请重新复核）`,
        );
      }
      record[correction.field] = correction.to;
    } else {
      if (typeof current !== "string" || !current.includes(correction.find)) {
        throw new Error(
          `hw-agent 复核裁定已过期：${sourceId}.${correction.field} 中找不到「${correction.find}」（数据集已变，请重新复核）`,
        );
      }
      record[correction.field] = current.split(correction.find).join(correction.replace);
    }
    applied += 1;
  }
  return { record, applied };
}

/**
 * 在映射结果上套用 override 裁定（原始字段是自由文本、exact 表达不了的更正）。
 * from 与当前映射值对不上即报错——数据集或映射规则变了，裁定必须重新复核。
 * value 为 null 时把字段置空：官网自相矛盾的字段宁缺勿错。
 */
export function applyHwagentOverrides(
  review: HwagentReview,
  spec: SpecRecord,
  sourceId: string,
): { spec: SpecRecord; applied: number } {
  const next: Record<string, unknown> = { ...spec };
  let applied = 0;
  for (const correction of review.correctionsBySourceId.get(sourceId) ?? []) {
    if (correction.kind !== "override") continue;
    const current = next[correction.field] ?? null;
    if (JSON.stringify(current) !== JSON.stringify(correction.from)) {
      throw new Error(
        `hw-agent 复核裁定已过期：${sourceId}.${correction.field} 映射值期望 ${JSON.stringify(correction.from)}，实际 ${JSON.stringify(current)}（数据集或映射规则已变，请重新复核）`,
      );
    }
    if (correction.value === null) delete next[correction.field];
    else next[correction.field] = correction.value;
    applied += 1;
  }
  return { spec: next as SpecRecord, applied };
}

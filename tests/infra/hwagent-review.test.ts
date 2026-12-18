import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  applyHwagentCorrections,
  correctionIds,
  hwagentReviewFileSchema,
  loadHwagentReview,
  type FieldCorrection,
  type HwagentReview,
} from "@/infra/catalog-import/hwagent/review";
import { mapHwagentRecord } from "@/infra/catalog-import/hwagent/map";

// hw-agent 复核裁定（data/catalog/hwagent-review.json）：数据集没有逐条出处，
// 错值只能靠裁定纠正。裁定的全部安全性来自两条守卫：from/find 对不上就报错（裁定过期），
// 隔离与更正不得落在同一条上。

const evidence = { url: "https://example.com/source", quote: "原文摘录", capturedAt: "2026-12-17" };

function reviewOf(file: unknown): HwagentReview {
  return {
    file: hwagentReviewFileSchema.parse(file),
    quarantineBySourceId: new Map(),
    correctionsBySourceId: new Map(),
    quarantineIds: [],
  };
}

const CORRECTIONS: FieldCorrection[] = [
  { kind: "exact", sourceId: "cpu-a", field: "ptp_max", from: 120, to: 162, decidedAt: "2026-12-17", reason: "测试", evidence: [evidence] },
  { kind: "replace", sourceIds: ["gpu-a", "gpu-b"], field: "model", find: "GTX 20", replace: "RTX 20", decidedAt: "2026-12-17", reason: "测试", evidence: [evidence] },
];

describe("hw-agent 复核裁定文件", () => {
  it("真实裁定文件通过 schema 校验，且每条都带证据", () => {
    const review = loadHwagentReview();
    expect(review.file.quarantine.length).toBeGreaterThan(0);
    expect(review.file.corrections.length).toBeGreaterThan(0);
    const idOf = (item: { sourceId?: string; sourceIds?: string[] }): string => item.sourceId ?? (item.sourceIds ?? []).join("/");
    for (const item of [...review.file.quarantine, ...review.file.corrections]) {
      expect(item.evidence.length, idOf(item)).toBeGreaterThan(0);
      for (const ev of item.evidence) expect(ev.quote.length).toBeGreaterThan(3);
    }
    // 隔离 id 不得同时出现在更正里
    for (const id of review.quarantineIds) {
      expect(review.correctionsBySourceId.has(id), id).toBe(false);
    }
  });

  it("隔离与更正落在同一条上 → 拒绝", () => {
    const bad = {
      schemaVersion: 1,
      quarantine: [{ sourceId: "x", method: "not_in_official_lineup", decidedAt: "2026-12-17", reason: "r", evidence: [evidence] }],
      corrections: CORRECTIONS,
    };
    const ok = hwagentReviewFileSchema.safeParse(bad);
    expect(ok.success).toBe(true);
    const clash = hwagentReviewFileSchema.safeParse({ ...bad, quarantine: [{ ...bad.quarantine[0], sourceId: "cpu-a" }] });
    expect(clash.success).toBe(false);
  });

  it("裁定文件里的 sourceId 都真实存在于数据集（防手滑写错 id 导致裁定静默不生效）", () => {
    const review = loadHwagentReview();
    const dir = "data/catalog/hwagent/";
    const files = ["cpu_full.json", "gpu_full.json", "mobo_full.json", "ram_ssd_full.json", "psu_full.json", "cooler_full.json", "case_full.json"];
    const ids = new Set<string>();
    for (const file of files) {
      const data = JSON.parse(readFileSync(dir + file, "utf8")) as Record<string, unknown>;
      for (const value of Object.values(data)) {
        if (Array.isArray(value)) for (const row of value) if (row && typeof row === "object" && "id" in row) ids.add(String((row as { id: unknown }).id));
      }
    }
    for (const id of review.quarantineIds) expect(ids.has(id), id).toBe(true);
    for (const id of review.correctionsBySourceId.keys()) expect(ids.has(id), id).toBe(true);
  });
});

describe("applyHwagentCorrections", () => {
  const review = reviewOf({ schemaVersion: 1, quarantine: [], corrections: CORRECTIONS });
  // 手工建索引：与 loadHwagentReview 同一语义
  const indexed: HwagentReview = {
    ...review,
    correctionsBySourceId: new Map([
      ["cpu-a", [CORRECTIONS[0]]],
      ["gpu-a", [CORRECTIONS[1]]],
      ["gpu-b", [CORRECTIONS[1]]],
    ]),
  };

  it("exact：from 一致才改；返回新对象不动原记录", () => {
    const raw = { id: "cpu-a", ptp_max: 120, tdp: 120 };
    const result = applyHwagentCorrections(indexed, raw, "cpu-a");
    expect(result.applied).toBe(1);
    expect(result.record).toEqual({ id: "cpu-a", ptp_max: 162, tdp: 120 });
    expect(raw.ptp_max).toBe(120);
  });

  it("exact：数据集已变 → 报错（裁定过期不能静默生效）", () => {
    expect(() => applyHwagentCorrections(indexed, { ptp_max: 162 }, "cpu-a")).toThrow(/复核裁定已过期/);
  });

  it("replace：find 子串存在才替换；不存在 → 报错", () => {
    expect(applyHwagentCorrections(indexed, { model: "GeForce GTX 2080 Ti" }, "gpu-a").record).toEqual({ model: "GeForce RTX 2080 Ti" });
    expect(() => applyHwagentCorrections(indexed, { model: "GeForce RTX 2080 Ti" }, "gpu-a")).toThrow(/复核裁定已过期/);
  });

  it("无裁定的条目原样返回", () => {
    const raw = { id: "cpu-z", ptp_max: 88 };
    expect(applyHwagentCorrections(indexed, raw, "cpu-z")).toEqual({ record: raw, applied: 0 });
  });

  it("override 不在原始记录阶段生效（它是映射后字段的裁定）", () => {
    const withOverride = reviewOf({
      schemaVersion: 1,
      quarantine: [],
      corrections: [
        {
          kind: "override",
          sourceId: "mb-a",
          field: "pcieX16Slots",
          from: 1,
          value: 3,
          decidedAt: "2026-12-18",
          reason: "测试",
          evidence: [evidence],
        },
      ],
    });
    const raw = { id: "mb-a", pcie_slots: "1× PCIe 5.0 x16 + 1× PCIe 4.0 x4" };
    expect(applyHwagentCorrections(withOverride, raw, "mb-a")).toEqual({ record: raw, applied: 0 });
    // 不传 review → 不套用，保持旧调用方式的行为
    expect(mapHwagentRecord(raw, "mb-a", "motherboard").spec.pcieX16Slots).toBe(1);
  });

  it("override：映射值一致才覆盖；数据集或映射规则变了 → 报错；value 为 null 置空", () => {
    const override: FieldCorrection = {
      kind: "override",
      sourceId: "mb-a",
      field: "pcieX16Slots",
      from: 1,
      value: 3,
      decidedAt: "2026-12-18",
      reason: "测试",
      evidence: [evidence],
    };
    const blank: FieldCorrection = { ...override, field: "m2Slots", from: 4, value: null };
    // 与 loadHwagentReview 同一语义建索引（reviewOf 只做 schema 校验，不建索引）
    const review: HwagentReview = {
      ...reviewOf({ schemaVersion: 1, quarantine: [], corrections: [override, blank] }),
      correctionsBySourceId: new Map([["mb-a", [override, blank]]]),
    };
    const raw = { id: "mb-a", pcie_slots: "1× PCIe 5.0 x16 + 1× PCIe 4.0 x4", m2_slots: 4, socket: "AM5" };
    const mapped = mapHwagentRecord(raw, "mb-a", "motherboard", review);
    expect(mapped.spec.pcieX16Slots).toBe(3);
    expect(mapped.spec.m2Slots).toBeUndefined();
    expect(mapped.spec.socket).toBe("AM5");
    // 映射值变了（数据集更新或映射规则调整）→ 裁定过期，不能静默生效。
    // 守卫看的是映射值：原文改成 "2× … x16" 映射值仍是 1，不算过期；多出一条 x16 槽才是。
    expect(mapHwagentRecord({ ...raw, pcie_slots: "2× PCIe 5.0 x16" }, "mb-a", "motherboard", review).spec.pcieX16Slots).toBe(3);
    expect(() =>
      mapHwagentRecord({ ...raw, pcie_slots: "1× PCIe 5.0 x16 + 1× PCIe 4.0 x16" }, "mb-a", "motherboard", review),
    ).toThrow(/复核裁定已过期/);
  });

  it("override 的字段名必须是 spec 字段名；非法名字被 schema 拒绝", () => {
    const base = { kind: "override", sourceId: "mb-a", from: 1, value: 3, decidedAt: "2026-12-18", reason: "r", evidence: [evidence] };
    expect(hwagentReviewFileSchema.safeParse({ schemaVersion: 1, quarantine: [], corrections: [{ ...base, field: "pcieX16Slots" }] }).success).toBe(true);
    expect(hwagentReviewFileSchema.safeParse({ schemaVersion: 1, quarantine: [], corrections: [{ ...base, field: "spec.pcieX16Slots" }] }).success).toBe(false);
    expect(hwagentReviewFileSchema.safeParse({ schemaVersion: 1, quarantine: [], corrections: [{ ...base, field: "id" }] }).success).toBe(false);
  });
});

describe("真实数据集 + 微星官网裁定（2026-12-18，msi.cn 规格页）", () => {
  const review = loadHwagentReview();
  const mobos = (JSON.parse(readFileSync("data/catalog/hwagent/mobo_full.json", "utf8")) as { mobos: Array<Record<string, unknown>> }).mobos;
  const mapMobo = (sourceId: string) => {
    const raw = mobos.find((row) => row.id === sourceId);
    expect(raw, sourceId).toBeDefined();
    return mapHwagentRecord(applyHwagentCorrections(review, raw!, sourceId).record, sourceId, "motherboard", review);
  };

  it("B850 TOMAHAWK MAX WIFI：x16 槽数按官网物理槽数 1 → 3", () => {
    expect(mapMobo("mb-msi-mag-b850-tomahawk-max-wifi").spec.pcieX16Slots).toBe(3);
  });

  it("Z890 ACE：板型 / M.2 / x16 三处都更正到官网值", () => {
    expect(mapMobo("mb-msi-meg-z890-ace").spec).toMatchObject({ formFactor: "ATX", m2Slots: 5, pcieX16Slots: 3 });
  });

  it("X870I EDGE TI EVO WIFI：芯片组 X870E → X870；M.2 官网自相矛盾，置空而不是猜", () => {
    const spec = mapMobo("mb-msi-mpg-x870i-edge-ti").spec;
    expect(spec.chipset).toBe("X870");
    expect(spec.m2Slots).toBeUndefined();
  });

  it("每条微星裁定都带 msi.cn 证据与抓取日期", () => {
    const msi = review.file.corrections.filter((correction) =>
      correction.evidence.every((item) => item.url.startsWith("https://www.msi.cn/Motherboard/")),
    );
    expect(msi.length).toBeGreaterThan(30);
    for (const correction of msi) {
      const id = correctionIds(correction).join("/");
      expect(correction.decidedAt, id).toBe("2026-12-18");
      for (const item of correction.evidence) {
        expect(item.capturedAt, id).toBe("2026-12-18");
        expect(item.quote.length, id).toBeGreaterThan(4);
      }
    }
  });
});

describe("真实数据集 + 真实裁定", () => {
  it("9800X3D：PPT 120 → 162 落到 spec.ptpMaxWatts", () => {
    const cpus = (JSON.parse(readFileSync("data/catalog/hwagent/cpu_full.json", "utf8")) as { cpus: Array<Record<string, unknown>> }).cpus;
    const raw = cpus.find((row) => row.id === "amd-9800x3d");
    expect(raw).toBeDefined();
    const review = loadHwagentReview();
    const mapped = mapHwagentRecord(applyHwagentCorrections(review, raw!, "amd-9800x3d").record, "amd-9800x3d", "cpu");
    expect(mapped.spec.tdpWatts).toBe(120);
    expect(mapped.spec.ptpMaxWatts).toBe(162);
  });

  it("RTX 2080 Ti：展示名与芯片名都更正为 RTX", () => {
    const file = JSON.parse(readFileSync("data/catalog/hwagent/gpu_full.json", "utf8")) as { gpus: Array<Record<string, unknown>> };
    const raw = file.gpus.find((row) => row.id === "gpu-nv-2080ti");
    const review = loadHwagentReview();
    const mapped = mapHwagentRecord(applyHwagentCorrections(review, raw!, "gpu-nv-2080ti").record, "gpu-nv-2080ti", "gpu");
    expect(mapped.name).toBe("RTX 2080 Ti");
    expect(mapped.spec.gpuChip).toBe("RTX 2080 Ti");
  });
});

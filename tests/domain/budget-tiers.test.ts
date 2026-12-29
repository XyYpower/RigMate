import { describe, expect, it } from "vitest";
import {
  budgetTargetTiers,
  budgetTierCapForCategory,
  gpuTierHardCap,
  isOverBudget,
  TIERED_CATEGORIES,
} from "@/domain/design/budget-tiers";

const NO_USE = [] as string[];

describe("预算档位表（无已审核价格时预算的落点）", () => {
  it("没有预算就不给目标档位（预算缺失由意图阶段先追问）", () => {
    expect(budgetTargetTiers({ budgetCents: null, useCases: ["游戏"] })).toBeNull();
    expect(budgetTargetTiers({ budgetCents: 0, useCases: NO_USE })).toBeNull();
  });

  it("预算带决定基础档位：预算越高档位越高", () => {
    expect(budgetTargetTiers({ budgetCents: 600_000, useCases: NO_USE })).toEqual({
      gpu: 5, cpu: 4, motherboard: 4, ram: 4, storage: 5, case: 4,
    });
    expect(budgetTargetTiers({ budgetCents: 1_500_000, useCases: NO_USE })).toEqual({
      gpu: 8, cpu: 6, motherboard: 6, ram: 6, storage: 6, case: 6,
    });
    expect(budgetTargetTiers({ budgetCents: 4_000_000, useCases: NO_USE })).toEqual({
      gpu: 10, cpu: 9, motherboard: 9, ram: 8, storage: 9, case: 7,
    });
  });

  it("用途修正档位：游戏抬显卡、办公压显卡、剪辑抬处理器与内存", () => {
    expect(budgetTargetTiers({ budgetCents: 1_500_000, useCases: ["游戏"] })).toMatchObject({ gpu: 9, cpu: 6 });
    expect(budgetTargetTiers({ budgetCents: 1_500_000, useCases: ["办公"] })).toMatchObject({ gpu: 6, cpu: 6 });
    expect(
      budgetTargetTiers({ budgetCents: 1_500_000, useCases: ["视频剪辑"] }),
    ).toMatchObject({ gpu: 8, cpu: 7, ram: 7, storage: 7 });
    // 多个用途叠加修正；模型给出的自由用途按关键词命中
    expect(
      budgetTargetTiers({ budgetCents: 1_500_000, useCases: ["3A 游戏", "剪视频"] }),
    ).toMatchObject({ gpu: 9, cpu: 7, ram: 7, storage: 7 });
  });

  it("显卡预算硬封顶：3.5 万以内最高 RTX 5080（tier 9），绝不放进 RTX 5090（tier 10）", () => {
    expect(gpuTierHardCap(1_000_000)).toBe(8);
    expect(gpuTierHardCap(2_000_000)).toBe(9);
    expect(gpuTierHardCap(2_500_000)).toBe(9);
    expect(gpuTierHardCap(3_499_900)).toBe(9);
    expect(gpuTierHardCap(3_500_000)).toBe(10);

    const streamGame20k = { budgetCents: 2_000_000, useCases: ["直播", "游戏"] };
    expect(budgetTargetTiers(streamGame20k)?.gpu).toBe(9);
    expect(budgetTierCapForCategory("gpu", streamGame20k)).toBe(9);
    expect(
      isOverBudget({ category: "gpu", priceCents: null, spec: { tier: 10 } }, streamGame20k),
    ).toBe(true);
    expect(
      isOverBudget({ category: "gpu", priceCents: null, spec: { tier: 9 } }, streamGame20k),
    ).toBe(false);
  });

  it("任意预算与用途组合：档位夹在 1–10，处理器与显卡档位差不超过 3", () => {
    const budgets = [300_000, 500_000, 800_000, 1_000_000, 1_500_000, 2_000_000, 3_000_000, 5_000_000];
    const useCases = [[], ["游戏"], ["办公"], ["开发"], ["视频剪辑"], ["AI 绘图"], ["直播"], ["游戏", "视频剪辑", "AI 绘图"]];
    for (const budgetCents of budgets) {
      for (const cases of useCases) {
        const targets = budgetTargetTiers({ budgetCents, useCases: cases });
        expect(targets).not.toBeNull();
        for (const category of TIERED_CATEGORIES) {
          expect(targets![category]).toBeGreaterThanOrEqual(1);
          expect(targets![category]).toBeLessThanOrEqual(10);
        }
        expect(Math.abs(targets!.gpu - targets!.cpu)).toBeLessThanOrEqual(3);
      }
    }
  });
});

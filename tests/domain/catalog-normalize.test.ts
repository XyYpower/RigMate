import { describe, expect, it } from "vitest";
import {
  aliasMentionedIn,
  aliasMatchBlockedByVariantTail,
  modelPhrases,
  modelTokens,
  normalizeModelText,
  normalizeModelTextWithSeparators,
  splitPositiveAndNegatedClauses,
} from "@/domain/catalog/normalize";

// M2 Task 1：型号文本规范化（launch-readiness §6.1 召回顺序第一步）。
// 目标：同一型号在不同写法下规范化结果一致——大小写、全角、空格/连字符、括号注记。

describe("normalizeModelText", () => {
  it("大小写与空格归一", () => {
    expect(normalizeModelText("AMD Ryzen 7 9800X3D")).toBe("amdryzen79800x3d");
    expect(normalizeModelText("rtx 4070 super")).toBe(normalizeModelText("RTX 4070 SUPER"));
  });

  it("连字符与点不参与比较", () => {
    expect(normalizeModelText("TUF GAMING B850-PLUS WIFI")).toBe("tufgamingb850pluswifi");
    expect(normalizeModelText("Ryzen 5 7500F")).toBe(normalizeModelText("ryzen5.7500f"));
  });

  it("全角字符转半角", () => {
    expect(normalizeModelText("ＲＴＸ４０７０")).toBe("rtx4070");
    expect(normalizeModelText("ＧＢ")).toBe("gb");
  });

  it("剥离括号注记（真实目录的脏尾巴）", () => {
    expect(normalizeModelText("AMD RX 7600（参考规格）")).toBe("amdrx7600");
    expect(normalizeModelText("RTX 4060 (参考规格)")).toBe("rtx4060");
    expect(normalizeModelText("锐龙 7 9800X3D（8 核 16 线程）")).toBe("锐龙79800x3d");
  });

  it("中文保留（中文名可直接比较）", () => {
    expect(normalizeModelText("小雕 B850M")).toBe("小雕b850m");
  });
});

describe("modelTokens / modelPhrases", () => {
  it("抽取字母数字 token，中文当分隔符", () => {
    expect(modelTokens("预算9800X3D 处理器")).toEqual(["9800x3d"]);
    expect(modelTokens("B850M 小雕")).toEqual(["b850m"]);
  });

  it("modelPhrases 抽取字母数字 run，中文是天然边界", () => {
    expect(modelPhrases("预算 1.5 万，换成 4070S")).toEqual(["4070s"]);
    expect(modelPhrases("我已有 7950X3D 和 850W 金牌")).toEqual(["7950x3d", "850w"]);
    expect(modelPhrases("cpu 就用 9800X3D，打网游为主")).toEqual(["9800x3d"]);
    // 带内部空格的型号保持完整 run
    expect(modelPhrases("换成 r7 9800x3d")).toEqual(["r7 9800x3d"]);
    // 纯数字或纯字母段不是型号短语
    expect(modelPhrases("预算压到 1.2 万")).toEqual([]);
    expect(modelPhrases("cpu 就用 intel 的")).toEqual([]);
  });
});


describe("aliasMatchBlockedByVariantTail（型号变体消歧，M3）", () => {
  it("命中点尾部是变体 token → 拒绝（5090 Ti ≠ 5090）", () => {
    expect(aliasMatchBlockedByVariantTail("5090", "rtx5090ti")).toBe(true);
    expect(aliasMatchBlockedByVariantTail("4070", "rtx4070super")).toBe(true);
    expect(aliasMatchBlockedByVariantTail("7900", "7900xtx")).toBe(true);
  });

  it("错字与规格后缀不受影响", () => {
    // 错字尾部不在词表：保留命中（typo 评测用例依赖）
    expect(aliasMatchBlockedByVariantTail("4070s", "4070suer")).toBe(false);
    // 数字开头的规格尾巴（32g）不是变体 token
    expect(aliasMatchBlockedByVariantTail("光威龙武6000", "光威龙武600032g")).toBe(false);
    // 命中到串尾：无尾部
    expect(aliasMatchBlockedByVariantTail("5090", "rtx5090")).toBe(false);
  });

  it("AMD 3D 缓存版：尾部 3d 是另一个变体（7800X3D ≠ 7800X）", () => {
    expect(aliasMatchBlockedByVariantTail("77800x", "amdryzen77800x3d")).toBe(true);
    expect(aliasMatchBlockedByVariantTail("ryzen77800x", "amdryzen77800x3d")).toBe(true);
    // 命中到串尾：无尾部
    expect(aliasMatchBlockedByVariantTail("ryzen77800x3d", "amdryzen77800x3d")).toBe(false);
    // 数字开头的规格尾巴（16gb）仍然不算变体
    expect(aliasMatchBlockedByVariantTail("rtx4060", "rtx406016gb")).toBe(false);
  });

  it("aliasMentionedIn：纯数字别名粘在别的数字上不算点名（980 ∉ 9800X3D），有空格隔开的照常命中", () => {
    expect(aliasMentionedIn("980", normalizeModelTextWithSeparators("处理器用 R7 9800X3D"))).toBe(false);
    expect(aliasMentionedIn("980", normalizeModelTextWithSeparators("预算 9800 元"))).toBe(false);
    expect(aliasMentionedIn("980", normalizeModelTextWithSeparators("显卡就用 980"))).toBe(true);
    expect(aliasMentionedIn("980", normalizeModelTextWithSeparators("GTX 980"))).toBe(true);
    // "DDR5 6000"：前面的 5 与 6000 之间有空格，不算粘连；连写才算
    expect(aliasMentionedIn("6000", normalizeModelTextWithSeparators("DDR5 6000 32G"))).toBe(true);
    expect(aliasMentionedIn("6000", normalizeModelTextWithSeparators("DDR56000"))).toBe(false);
    // 变体尾部与错字尾部沿用既有口径
    expect(aliasMentionedIn("4070", normalizeModelTextWithSeparators("RTX 4070 SUPER"))).toBe(false);
    expect(aliasMentionedIn("4070", normalizeModelTextWithSeparators("4070suer"))).toBe(true);
    // 规范化结果与 normalizeModelText 一致（带分隔符的版本只是多了边界信息）
    for (const text of ["AMD Ryzen 7 7800X3D", "RTX 5080 FE 公版（16GB）", "预算 1.5 万，玩 3A 游戏"]) {
      expect(normalizeModelTextWithSeparators(text).value).toBe(normalizeModelText(text));
    }
  });
});

describe("splitPositiveAndNegatedClauses（否定语境拆句，防误判点名）", () => {
  it("拒绝/太贵/疯了上某型号全部归入 negated，不进 positive", () => {
    const r = splitPositiveAndNegatedClauses("你疯了给我上5090，5090一张显卡都好几万了");
    expect(r.positive).toEqual([]);
    expect(r.negated).toEqual(["你疯了给我上5090", "5090一张显卡都好几万了"]);
  });

  it("替换句式左右拆分：把 5090 换成 5080 同时排除 5090 并点名 5080", () => {
    expect(splitPositiveAndNegatedClauses("把 5090 换成 5080")).toEqual({
      positive: ["5080"],
      negated: ["5090"],
    });
    expect(splitPositiveAndNegatedClauses("换成 4070S")).toEqual({
      positive: ["4070S"],
      negated: [],
    });
  });

  it("混合句式：不要华擎，预算 2 万", () => {
    expect(splitPositiveAndNegatedClauses("不要华擎，预算 2 万")).toEqual({
      positive: ["预算 2 万"],
      negated: ["不要华擎"],
    });
  });
});

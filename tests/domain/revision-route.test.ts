import { describe, expect, it } from "vitest";
import {
  classifyRevision,
  isClearlyOffTopic,
  isPureConsultationInput,
} from "@/domain/design/revision-route";

// M3 修订快速路由（blueprint §2 §8.1）：每轮修订先过确定性分类器——
// 规则能处理的不调模型（省钱省时），说明类问题不重新生成方案，其余才进 LLM。

describe("classifyRevision（修订路由）", () => {
  it("预算类指令 → rules（确定性解析器覆盖）", () => {
    expect(classifyRevision("预算压到 8000")).toBe("rules");
    expect(classifyRevision("预算控制在 1.5 万")).toBe("rules");
  });

  it("已有硬件类指令 → rules", () => {
    expect(classifyRevision("我已有电源")).toBe("rules");
    expect(classifyRevision("机箱保留，不用配")).toBe("rules");
  });

  it("说明类问题 → question（不重新生成方案）", () => {
    expect(classifyRevision("为什么选这个显卡？")).toBe("question");
    expect(classifyRevision("这套配置的依据是什么")).toBe("question");
    expect(classifyRevision("电源为啥选 850W")).toBe("question");
    expect(classifyRevision("为什么要换掉 4070？")).toBe("question");
  });

  it("硬件对比 / 帧率瓶颈 / 选型咨询 / 模型自省（即使不带问号）→ question", () => {
    expect(classifyRevision("5080 和 5070 Ti 打三角洲差多少")).toBe("question");
    expect(classifyRevision("DDR5 6000 和 6400 区别大吗")).toBe("question");
    expect(classifyRevision("2K 260Hz 吃 CPU 还是吃显卡")).toBe("question");
    expect(classifyRevision("你用的什么模型分析得")).toBe("question");
    expect(classifyRevision("这套电源 750W 够不够用")).toBe("question");
    expect(classifyRevision("跑本地 32B 模型需要多大显存")).toBe("question");
    expect(classifyRevision("已有电源要不要换")).toBe("question");
  });

  it("明显无关话题 → question（走礼貌引导，不重新生成方案）", () => {
    expect(classifyRevision("帮我写首诗")).toBe("question");
    expect(classifyRevision("今天天气怎么样")).toBe("question");
  });

  it("其余修改诉求 → llm", () => {
    expect(classifyRevision("换成白色海景房机箱")).toBe("llm");
    expect(classifyRevision("安静一点，预算可以加一点")).toBe("llm");
    expect(classifyRevision("把显卡换成 5080")).toBe("llm");
    expect(classifyRevision("帮我重配一套白色的")).toBe("llm");
    // 含问号但带修改动词的仍是修改诉求
    expect(classifyRevision("机箱能不能换白色的？")).toBe("llm");
  });
});

describe("isClearlyOffTopic & isPureConsultationInput", () => {
  it("区分无关话题与含硬件关键词的请求", () => {
    expect(isClearlyOffTopic("帮我写首诗")).toBe(true);
    expect(isClearlyOffTopic("今天天气怎么样")).toBe(true);
    expect(isClearlyOffTopic("写个冒泡排序")).toBe(true);
    expect(isClearlyOffTopic("帮我看看 5080 怎么样")).toBe(false);
    expect(isClearlyOffTopic("推荐一台跑本地大模型的电脑")).toBe(false);
    expect(isClearlyOffTopic("帮我写个装机配置单")).toBe(false);
  });

  it("首轮/补充轮只拦截纯咨询与无关话题，不误拦配机诉求", () => {
    expect(isPureConsultationInput("5080 和 5070 Ti 差多少？")).toBe(true);
    expect(isPureConsultationInput("你用的什么模型分析得")).toBe(true);
    expect(isPureConsultationInput("今天天气怎么样")).toBe(true);
    expect(isPureConsultationInput("跑本地大模型需要多大显存")).toBe(true);

    expect(isPureConsultationInput("帮我配一台电脑")).toBe(false);
    expect(isPureConsultationInput("主要玩 2K 游戏")).toBe(false);
    expect(isPureConsultationInput("1w 预算打三角洲")).toBe(false);
    expect(isPureConsultationInput("5080 怎么样？", 1_000_000)).toBe(false);
  });
});

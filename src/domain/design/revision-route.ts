import { parseBudgetRevision } from "./revision";

/**
 * 修订与首轮快速路由（三路语义分流）：
 * - rules：预算 / 已有硬件这两类确定性解析器已覆盖的修改指令——直接走规则，不花模型的钱和时间；
 * - question：硬件与方案咨询（"为什么选这个显卡" / "5080 和 5070 Ti 差多少" / "你用的什么模型"）
 *   以及明显无关话题（"写首诗" / "今天天气怎么样"）——不重新生成方案，由问答通道或礼貌引导回应；
 * - llm：其余修改诉求（隐含偏好、外观、组合调整）。
 *
 * 保守原则：带有明确修改动词的指令仍走 llm/rules，避免误把改配置请求当成问答。
 */

export type RevisionRoute = "rules" | "llm" | "question";

const EXISTING_PARTS_PATTERN = /已有|保留|手里有|现有|不用配|不要配|不配/;
const WHY_PATTERN = /为什么|为啥|凭什么|依据是什么|依据在哪|好在哪|哪里好/;
const WHY_IMPERATIVE_OVERRIDE_PATTERN = /给我换|帮我换|帮我改|重新配|重配|预算.{0,4}(?:改|调|升|降|加|减|压)/;

const PC_HARDWARE_KEYWORD_PATTERN =
  /显卡|处理器|cpu|gpu|内存|主板|电源|机箱|散热|水冷|风冷|固态|ssd|硬盘|装机|配电脑|电脑|主机|显存|帧率|fps|rtx|rx\s*\d|gtx|锐龙|酷睿|英特尔|intel|amd|英伟达|nvidia|ddr[45]|nvme|pcie|atx|itx|matx|bios|dlss|fsr|rigmate|本地\s*模型|本地部署|大模型|ollama|llm|vram|5090|5080|5070|5060|4090|4080|4070|4060|9070|7900|7800|x3d/i;

const OFF_TOPIC_PATTERN =
  /写首诗|写一首诗|写一首歌|天气怎么样|今天天气|明天天气|菜谱|怎么做菜|做饭|炒菜|股票|基金|买什么股|讲个笑话|讲笑话|情感咨询|星座|算命|翻译成|写周报|写请假条|冒泡排序|leetcode|刷题|高考志愿/i;

const BUILD_REQUEST_VERB_PATTERN =
  /帮我配|配一台|配个主机|配主机|配电脑|出一套|装一台|装机方案|来一套|组一台|推荐一套|重新配|重配/;

const EXPLICIT_MODIFY_PATTERN =
  /换成|改成|给我换|帮我换|帮我改|把.{0,12}(?:换|改)|压到|降到|提到|加到|预算.{0,4}(?:改|调|升|降|加|减|压)|重新配|重配|去掉|删掉|加上|加一个/;

const CONSULTATION_PATTERN =
  /(差多少|什么区别|有何区别|区别大吗|区别|对比|哪个好|选哪个|怎么选|值不值|值得买|性价比|够不够|够用吗|带得动|能不能跑|能跑吗|能玩吗|稳得住|多少帧|帧率|吃\s*(?:cpu|显卡|内存|显存)|瓶颈|有必要|要不要上|要不要换|需要多大|多大显存|多大内存|多大电源|合适吗|推荐吗|怎么样|如何选|什么意思|是什么|啥意思|行不行|可以吗|靠谱吗|用的什么模型|用什么模型|什么模型|你是谁|你能做什么|怎么工作)/i;

/** 明显与电脑硬件、装机决策无关的话题（含硬件关键词时一律不误判为无关） */
export function isClearlyOffTopic(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (PC_HARDWARE_KEYWORD_PATTERN.test(trimmed)) return false;
  return OFF_TOPIC_PATTERN.test(trimmed);
}

/** 是否是硬件 / 方案 / 平台说明类的咨询问题（排除带明确修改动词的指令） */
export function isHardwareConsultationQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (WHY_PATTERN.test(trimmed) && !WHY_IMPERATIVE_OVERRIDE_PATTERN.test(trimmed)) return true;
  if (EXPLICIT_MODIFY_PATTERN.test(trimmed)) return false;
  if (CONSULTATION_PATTERN.test(trimmed)) return true;
  if (/[?？]$/.test(trimmed) && !/换|要|配|上|加|改|压|控/.test(trimmed)) return true;
  return false;
}

/**
 * 首轮或方案生成前的补充轮：判断用户输入是纯咨询/无关话题，还是想推进装机方案。
 * 显式填了预算输入框或带明确配机/修改动词时，一律按装机流程处理。
 */
export function isPureConsultationInput(rawInput: string, explicitBudgetCents?: number | null): boolean {
  if (explicitBudgetCents !== null && explicitBudgetCents !== undefined) return false;
  const trimmed = rawInput.trim();
  if (!trimmed) return false;
  if (BUILD_REQUEST_VERB_PATTERN.test(trimmed) || EXPLICIT_MODIFY_PATTERN.test(trimmed)) return false;
  return isClearlyOffTopic(trimmed) || isHardwareConsultationQuestion(trimmed);
}

export function classifyRevision(instruction: string): RevisionRoute {
  const trimmed = instruction.trim();
  if (isClearlyOffTopic(trimmed)) return "question";
  if (WHY_PATTERN.test(trimmed) && !WHY_IMPERATIVE_OVERRIDE_PATTERN.test(trimmed)) return "question";
  if (parseBudgetRevision(trimmed) !== null) return "rules";
  if (EXISTING_PARTS_PATTERN.test(trimmed) && !CONSULTATION_PATTERN.test(trimmed)) return "rules";
  if (isHardwareConsultationQuestion(trimmed)) return "question";
  return "llm";
}

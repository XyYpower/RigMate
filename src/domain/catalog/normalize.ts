/**
 * 型号文本规范化（launch-readiness §6.1 召回顺序第一步 / blueprint M2）。
 *
 * 目标：同一型号在不同写法下规范化结果一致——大小写、全角、空格/连字符/点、
 * 括号注记（如「AMD RX 7600（参考规格）」的真实目录脏尾巴）。
 * 中文保留原文参与比较（中文名命中的基础）。
 */

/** 全角（FF01–FF5E）转半角；全角空格转半角空格 */
function toHalfWidth(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code === 0x3000) out += " ";
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else out += char;
  }
  return out;
}

/** 剥离全/半角括号注记（目录导入的「（参考规格）」「(8 核 16 线程)」等说明尾巴） */
function stripAnnotations(text: string): string {
  return text
    .replace(/（[^（）]*）/g, " ")
    .replace(/\([^()]*\)/g, " ");
}

/** 规范化文本 + 边界标记：separatorAfter[k] = 原文里第 k 个字符之后有被去掉的分隔符（空格 / 连字符 / 括号注记） */
export type NormalizedText = { value: string; separatorAfter: readonly boolean[] };

const MODEL_SEPARATOR = /[\s\-_.+/\\|,]/;
const ASCII_DIGIT = /[0-9]/;

export function normalizeModelTextWithSeparators(text: string): NormalizedText {
  let value = "";
  const separatorAfter: boolean[] = [];
  for (const char of stripAnnotations(toHalfWidth(text).toLowerCase())) {
    if (MODEL_SEPARATOR.test(char)) {
      if (value.length > 0) separatorAfter[value.length - 1] = true;
      continue;
    }
    value += char;
    separatorAfter[value.length - 1] = false;
  }
  return { value, separatorAfter };
}

export function normalizeModelText(text: string): string {
  return normalizeModelTextWithSeparators(text).value;
}

/** 抽取字母数字 token（中文当分隔符）：别名 token 命中用 */
export function modelTokens(text: string): string[] {
  const normalized = toHalfWidth(text).toLowerCase();
  const matches = normalized.match(/[a-z0-9]+/g) ?? [];
  return [...new Set(matches)];
}

/**
 * 从用户语句抽取「型号短语」：抽取字母数字连续段（run）——段内允许空格/连字符/点
 * 连接（"R7 9800X3D""4070 SUPER"），中文字符天然成为 run 边界。
 * 必须同时含字母和数字（纯数字预算、纯 "cpu" 不是型号）；抽不出来就不激活，绝不硬凑。
 */
export function modelPhrases(text: string): string[] {
  const normalized = toHalfWidth(text).toLowerCase();
  const runs = normalized.match(/[a-z0-9]+(?:[\-_. ][a-z0-9]+)*/g) ?? [];
  return [
    ...new Set(
      runs
        .map((run) => run.trim())
        .filter((run) => run.length > 0 && /[a-z]/.test(run) && /[0-9]/.test(run)),
    ),
  ];
}

/**
 * 型号变体词表（M3）：alias 命中点之后紧跟这些 token = 用户点名的是**另一个变体**
 * （"5090 Ti"≠"5090"、"4070 SUPER"≠"4070"）。规格后缀（32G）与错字尾部不在词表，
 * 不影响正常命中——这是词表法与"一刀切尾部守卫"的差异所在。
 */
export const MODEL_VARIANT_TOKENS: ReadonlySet<string> = new Set([
  "ti",
  "super",
  "xt",
  "xtx",
  "ks",
  "kf",
  "pro",
  "max",
  "ultra",
]);

/**
 * 命中点尾部是否说明用户点名的是**另一个变体**：尾部首个字母 token 在变体词表里（"5090 Ti"≠"5090"、
 * "4070 SUPER"≠"4070"），或是 AMD 3D 缓存版的「3d」/「x3d」这类尾巴
 * （7800X3D ≠ 7800X——数字开头，不是字母 token，词表法认不出来，单独认）。
 * 规格后缀（32G / 16GB）与错字尾部不算变体，不影响正常命中。
 */
export function isVariantTail(tail: string): boolean {
  if (/^[a-z]*\d+d/.test(tail)) return true;
  const nextWord = tail.match(/^[a-z]+/);
  return nextWord !== null && MODEL_VARIANT_TOKENS.has(nextWord[0]);
}

/** alias 包含命中后，检查命中点尾部是否为变体词（是 = 拒绝该命中） */
export function aliasMatchBlockedByVariantTail(aliasNorm: string, phraseNorm: string): boolean {
  const index = phraseNorm.indexOf(aliasNorm);
  if (index < 0) return false;
  return isVariantTail(phraseNorm.slice(index + aliasNorm.length));
}

/**
 * 纯数字别名（"980""4060"）粘在别的数字上时不算点名：原文里紧挨着另一个数字、中间没有分隔符
 * （"980" 不出现在 "R7 9800X3D" 里；"DDR5 6000" 有空格，"6000" 照常命中）。
 */
export function digitAliasGlued(aliasNorm: string, text: NormalizedText, index: number): boolean {
  if (!/^\d+$/.test(aliasNorm)) return false;
  const before = index > 0 ? text.value[index - 1] : "";
  const after = text.value[index + aliasNorm.length] ?? "";
  return (
    (ASCII_DIGIT.test(before) && !text.separatorAfter[index - 1]) ||
    (ASCII_DIGIT.test(after) && !text.separatorAfter[index + aliasNorm.length - 1])
  );
}

/**
 * 文本是否点名了这个别名：任一次出现既不在变体尾部（5090 Ti ≠ 5090），
 * 纯数字别名也不与别的数字粘连（980 ∉ 9800X3D）。
 */
export function aliasMentionedIn(aliasNorm: string, text: NormalizedText): boolean {
  for (let index = text.value.indexOf(aliasNorm); index >= 0; index = text.value.indexOf(aliasNorm, index + 1)) {
    if (!isVariantTail(text.value.slice(index + aliasNorm.length)) && !digitAliasGlued(aliasNorm, text, index)) return true;
  }
  return false;
}

const CLAUSE_SPLIT_RE = /[，,。！？!?；;\n]+/;
const REPLACE_CLAUSE_RE = /^(?:把|将)?(.*?)(?:换成|改为|改成|替换成|换为)(.+)$/;
const NEGATION_CLAUSE_RE =
  /不要|别用|别上|别给|别配|不用|不想用|拒绝|排除|换掉|去掉|剔除|别买|不买|别选|不选|不考虑|疯了.*上|上不了|买不起|太贵|好几万|咋可能上|怎么可能上|不可能上|用不起/;

/**
 * 将用户语句拆分为正向点名子句与否定/排除子句，防止「别用 5090 / 你疯了给我上 5090 / 把 5090 换成 5080」
 * 被召回器误判为「用户主动点名 RTX 5090」而强行锁回方案。
 */
export function splitPositiveAndNegatedClauses(query: string): { positive: string[]; negated: string[] } {
  const positive: string[] = [];
  const negated: string[] = [];
  for (const rawClause of query.split(CLAUSE_SPLIT_RE)) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const replaceMatch = clause.match(REPLACE_CLAUSE_RE);
    if (replaceMatch) {
      const removed = replaceMatch[1]!.trim();
      const target = replaceMatch[2]!.trim();
      if (removed) negated.push(removed);
      if (target) positive.push(target);
      continue;
    }
    if (NEGATION_CLAUSE_RE.test(clause)) {
      negated.push(clause);
    } else {
      positive.push(clause);
    }
  }
  return { positive, negated };
}

/**
 * 随机短码 id —— variable 和 preset 共用同一套规则。
 *
 * 为什么不再从名字推:节点 plugin data 每条上限 2048 B,而 id 由名字推出时长度没有
 * 上限(中文一个字 3 字节),长名字会把节点数据撑爆(审核第 2 条)。
 * 改成固定长度的 ASCII 短码后,节点数据的大小和名字长短完全无关;
 * 插件读到短码后去库里查名字再显示。
 *
 * 🔴 唯一性检查**同时比对现存对象和退休名单**:删掉一个再建,绝不允许旧 id 被
 * 重新分配(否则孤儿绑定会当场"复活",琥珀信号凭空消失)。
 *
 * 纯函数、不碰 framer —— 唯一性和格式规则可以单测。
 */
import type { CaliperDocument, RetiredEntry, VariableCategory } from "./types.ts"

/** 短码字母表:base36 小写。固定长度、只用 ASCII。 */
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"
/** 固定 6 位 —— 62^6 ≈ 5.7 亿,配合查重足够。 */
export const SHORT_ID_LENGTH = 6
export const VARIABLE_ID_PREFIX = "v_"
export const PRESET_ID_PREFIX = "p_"

const VARIABLE_ID_RE = /^v_[0-9a-z]{6}$/
const PRESET_ID_RE = /^p_[0-9a-z]{6}$/

/** 生成一个固定长度的随机短码(不查重 —— 查重由 newVariableId / newPresetId 负责) */
export function randomShortId(prefix: string, rand: () => number = Math.random): string {
  let out = ""
  for (let i = 0; i < SHORT_ID_LENGTH; i++) {
    out += ALPHABET[Math.floor(rand() * ALPHABET.length)]
  }
  return prefix + out
}

/** 格式校验 —— 导入 / 读取时用来判断「是不是当前版本 Caliper 的 id」 */
export function isValidVariableId(id: unknown): id is string {
  return typeof id === "string" && VARIABLE_ID_RE.test(id)
}

export function isValidPresetId(id: unknown): id is string {
  return typeof id === "string" && PRESET_ID_RE.test(id)
}

/**
 * 该 id 是否已被占用:现存对象或退休名单里有都不行。
 * variable / preset 的 id 命名空间前缀不同(`v_` / `p_`),交叉检查只是兜底。
 */
function taken(doc: CaliperDocument, id: string): boolean {
  return (
    (doc.retired ?? []).some(entry => entry.id === id) ||
    doc.variables.some(t => t.id === id) ||
    doc.presets.some(p => p.id === id)
  )
}

/** 生成不重复的 variable 短码 id */
export function newVariableId(doc: CaliperDocument, rand: () => number = Math.random): string {
  let candidate = randomShortId(VARIABLE_ID_PREFIX, rand)
  let guard = 0
  while (taken(doc, candidate) && guard++ < 1000) {
    candidate = randomShortId(VARIABLE_ID_PREFIX, rand)
  }
  return candidate
}

/** 生成不重复的 preset 短码 id */
export function newPresetId(doc: CaliperDocument, rand: () => number = Math.random): string {
  let candidate = randomShortId(PRESET_ID_PREFIX, rand)
  let guard = 0
  while (taken(doc, candidate) && guard++ < 1000) {
    candidate = randomShortId(PRESET_ID_PREFIX, rand)
  }
  return candidate
}

/**
 * 在退休名单里找**同 category、同名**的记录 —— 撞名对话的判断依据。
 * variable 用真实 category 匹配;preset 传 "preset"。
 */
export function findRetired(
  doc: CaliperDocument,
  category: VariableCategory | "preset",
  name: string
): RetiredEntry | undefined {
  return (doc.retired ?? []).find(entry => entry.category === category && entry.name === name)
}

/** 按 id 找退休记录 —— 孤儿格子显示原名字用 */
export function findRetiredById(doc: CaliperDocument, id: string): RetiredEntry | undefined {
  return (doc.retired ?? []).find(entry => entry.id === id)
}

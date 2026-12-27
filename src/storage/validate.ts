/**
 * 外部数据的结构校验 —— 全项目唯一一份「什么算合法 variable」正本。
 *
 * 为什么必须集中:import(portable)和 code file / 存量文档解析(serialize)读的是
 * 同一种外部数据。各写一套 validator 迟早漂移 —— 一边拒绝坏数据、另一边放进来,
 * 坏 entry 就会经 mergeDocument / groupVariables / App 顶层 `doc.variables.map(v => v.id)`
 * 解引用崩掉,甚至写回盘里变成「打不开的库」。
 *
 * 纯函数,不碰 framer,可单测。
 */

import {
  isValueAllowedForCategory,
  isVariableValue,
  type DesignVariable,
  type ScaleRule,
  type VariableCategory,
} from "../core/types.ts"

/** non-null、非数组的普通对象 —— 外部 JSON 里唯一可信的「对象」形状 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 已知分类;未知分类照旧放行(未来的分类不该把整份库判坏) */
const KNOWN_CATEGORIES: readonly VariableCategory[] = [
  "spacing",
  "radius",
  "layout",
  "position",
  "sticky",
  "size",
]

function knownCategory(value: unknown): VariableCategory | undefined {
  return typeof value === "string" && (KNOWN_CATEGORIES as readonly string[]).includes(value)
    ? (value as VariableCategory)
    : undefined
}

/**
 * 最小合法 variable 契约 —— 只查**结构完整性**和**值形状**:
 *
 * - entry:non-null,非数组 object(数组下标里混进 null / 字符串会直接崩)
 * - id:非空 string(全项目当 Map / Set / retiredIds 的 key 用,空串等于没有身份)
 * - name:string(groupVariables 排序直接 `.localeCompare`,非 string 会 TypeError)
 * - values:non-null,非数组 object,每个值必须是 `VariableValue` 之一
 * - `"off"` 只允许出现在已知的 `sticky` 分类
 *
 * 刻意**不**拒绝的情况:
 * - unknown 额外字段 —— 未来的 forward-compatible 数据必须能照常读入;
 * - 未知分类(没有 `"off"` 时)—— 不会让运行时解引用崩;
 * - 类别 / 断点上的业务语义(例如数字类引用到 sticky)—— 那是解析期失效,不是坏数据。
 */
export function isDesignVariable(value: unknown): value is DesignVariable {
  if (!isRecord(value)) return false
  if (typeof value.id !== "string" || value.id.length === 0) return false
  if (typeof value.name !== "string") return false
  if (!isRecord(value.values)) return false

  const category = knownCategory(value.category)
  for (const raw of Object.values(value.values)) {
    if (!isVariableValue(raw)) return false
    if (!isValueAllowedForCategory(raw, category)) return false
  }
  return true
}

/** 数组里每一项都是合法 variable(空数组合法 —— 空库是正常状态) */
export function isVariableList(value: unknown): value is DesignVariable[] {
  return Array.isArray(value) && value.every(isDesignVariable)
}

/** 刻度规则形状 —— base 必须是有限数字 */
export function isScaleRule(value: unknown): value is ScaleRule {
  return isRecord(value) && typeof value.base === "number" && Number.isFinite(value.base)
}

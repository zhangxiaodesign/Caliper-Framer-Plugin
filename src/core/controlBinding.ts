/**
 * 组件实例控件绑定。
 *
 * 目标身份是 `control.<key>`，key 来自实例节点的 `typedControls`。控件 key 是动态的，
 * 不进固定属性表 `SLOTS`；本模块单独负责：
 * · 控件值形态（number / padding）的规范值与写入值；
 * · 节点 plugin data 里 `caliper.controls` 这把独立键的编解码；
 * · 派生账本里 `control.<key>` 紧凑条目的读写。
 *
 * 独立 plugin data 键的理由见 STORAGE.md：旧插件只读写 `caliper.bindings`，
 * 不会碰这把键，所以旧插件重写不会丢控件绑定，也不会丢既有固定属性绑定。
 */

/** 账本 / 待合流 / 历史里表示控件绑定的 property 名 */
export const CONTROL_PROPERTY = "control" as const

/** 目标写法前缀 */
export const CONTROL_PREFIX = "control."

/** 节点 plugin data 里控件绑定的键 */
export const CONTROL_STORAGE_KEY = "caliper.controls"

/** 控件 plugin data 格式版本；和固定绑定的 SCHEMA_VERSION 无关 */
export const CONTROL_SCHEMA_VERSION = 1

/** 一条控件绑定：实例控件 key → DesignVariable.id */
export interface ControlBinding {
  controlKey: string
  variable: string
}

/** 首批已实测的两类控件；其它类型一律拒绝，不猜写值形态 */
export type SupportedControlType = "number" | "padding"

/** `control.<key>` → key；不是控件写法时返回 null。key 去掉前后空白（身份口径，和 cleanControlBindings 一致） */
export function controlKeyFromProperty(property: string): string | null {
  if (!property.startsWith(CONTROL_PREFIX)) return null
  const key = property.slice(CONTROL_PREFIX.length).trim()
  return key === "" ? null : key
}

/** 账本 / 索引里的紧凑键 */
export function controlIndexKey(controlKey: string): string {
  return `${CONTROL_PREFIX}${controlKey}`
}

/**
 * 控件类型能不能写。只在 `` 复验了 number 和 padding；
 * gap / borderRadius / enum 等类型明确拒绝（BRIEF：未证实的类型拒绝写入）。
 */
export function supportedControlType(type: string): SupportedControlType | null {
  return type === "number" || type === "padding" ? type : null
}

/**
 * 画布读到的控件值 → 规范字符串（用于试运行期望值 / 写后读回比较）。
 *
 * number 用 `String(n)`；padding 用去首尾空白的原始 CSS 字符串。
 * 引用 / 对象 / 缺失 / 非有限数字都是 null（读不出，不猜）。
 */
export function normalizeControlCanvasValue(type: SupportedControlType, raw: unknown): string | null {
  if (type === "number") {
    return typeof raw === "number" && Number.isFinite(raw) ? String(raw) : null
  }
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null
}

/**
 * variable 解析出的像素值 → 画布写入值。
 *
 * number 控件写数字；padding 控件写单值 CSS（四边同值，Framer 接受 `"64px"`）。
 */
export function controlWriteValue(type: SupportedControlType, px: number): number | string {
  return type === "number" ? px : `${px}px`
}

/** 同上，但用作计划 / 历史里的规范字符串 */
export function controlPlanValue(type: SupportedControlType, px: number): string {
  return type === "number" ? String(px) : `${px}px`
}

export interface EncodeControlOk {
  ok: true
  /** null = 没有任何控件绑定，调用方应删掉 plugin data 键 */
  payload: string | null
  bytes: number
}

export interface EncodeControlFail {
  ok: false
  bytes: number
  limit: number
}

export type EncodeControlResult = EncodeControlOk | EncodeControlFail

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 控件绑定去重：同一 key 只留最后一条；空 key / 空 variable 丢弃 */
export function cleanControlBindings(bindings: readonly ControlBinding[]): ControlBinding[] {
  const byKey = new Map<string, ControlBinding>()
  for (const binding of bindings) {
    const controlKey = typeof binding.controlKey === "string" ? binding.controlKey.trim() : ""
    const variable = typeof binding.variable === "string" ? binding.variable.trim() : ""
    if (controlKey === "" || variable === "") continue
    byKey.set(controlKey, { controlKey, variable })
  }
  return [...byKey.values()]
}

/**
 * 先编码、再动手。超限返回 `ok:false`，调用方必须在写任何一把 plugin data 键之前拒绝。
 */
export function encodeControlBindings(
  bindings: readonly ControlBinding[],
  limit = 2048
): EncodeControlResult {
  const cleaned = cleanControlBindings(bindings)
  if (cleaned.length === 0) return { ok: true, payload: null, bytes: 0 }
  const controls: Record<string, string> = {}
  for (const binding of cleaned) controls[binding.controlKey] = binding.variable
  const payload = JSON.stringify({ v: CONTROL_SCHEMA_VERSION, c: controls })
  const bytes = utf8Bytes(payload)
  if (bytes > limit) return { ok: false, bytes, limit }
  return { ok: true, payload, bytes }
}

export interface ControlDecodeResult {
  bindings: ControlBinding[]
  /**
   * 键存在但读不懂（坏 JSON / 未知版本 / 形状不对 / 有条目不是字符串）。
   *
   * 复核 F2：展示层可以按空处理，但任何「读出来再写回去」的路径必须保留原文，
   * 不能把这份坏数据当成「没有控件绑定」删掉。
   */
  unreadable: boolean
}

/**
 * 从 plugin data 原文解出控件绑定，并明确区分「没有键」和「键在但读不懂」。
 */
export function parseControlBindings(raw: string | null | undefined): ControlDecodeResult {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return { bindings: [], unreadable: false }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { bindings: [], unreadable: true }
  }
  if (!isRecord(parsed) || parsed.v !== CONTROL_SCHEMA_VERSION) {
    return { bindings: [], unreadable: true }
  }
  const controls = parsed.c
  if (!isRecord(controls)) return { bindings: [], unreadable: true }
  const out: ControlBinding[] = []
  let unreadable = false
  for (const [controlKey, variable] of Object.entries(controls)) {
    if (controlKey.trim() === "") {
      unreadable = true
      continue
    }
    if (typeof variable !== "string" || variable.trim() === "") {
      unreadable = true
      continue
    }
    out.push({ controlKey, variable })
  }
  return { bindings: out, unreadable }
}

/**
 * 宽容解码：坏数据按「没有控件绑定」显示（不让插件白屏）。
 * 写回路径必须用 `parseControlBindings` 拿到 unreadable 标记。
 */
export function decodeControlBindings(raw: string | null | undefined): ControlBinding[] {
  return parseControlBindings(raw).bindings
}

/** 索引里单个控件分量的紧凑值；和 EncodedBindings 的数组形状一致 */
export type EncodedControlSlot = string[]

/**
 * 控件绑定 → 账本 nodes 里的紧凑条目（`control.<key>` → `["<variableId>"]`）。
 * 空列表返回 undefined（调用方删掉该节点的控件条目）。
 */
export function encodeControlBindingsCompact(
  bindings: readonly ControlBinding[]
): Record<string, EncodedControlSlot> | undefined {
  const cleaned = cleanControlBindings(bindings)
  if (cleaned.length === 0) return undefined
  const out: Record<string, EncodedControlSlot> = {}
  for (const binding of cleaned) out[controlIndexKey(binding.controlKey)] = [binding.variable]
  return out
}

/**
 * 账本 nodes 的原始对象 → 控件绑定。只认 `control.<key>` 且第一个值是非空字符串；
 * 其它键（固定属性）原样忽略。
 */
export function decodeControlBindingsCompact(
  raw: Record<string, unknown> | undefined
): ControlBinding[] {
  if (!raw) return []
  const out: ControlBinding[] = []
  for (const [property, slots] of Object.entries(raw)) {
    const controlKey = controlKeyFromProperty(property)
    if (controlKey === null) continue
    if (!Array.isArray(slots)) continue
    const variable = slots[0]
    if (typeof variable !== "string" || variable.trim() === "") continue
    out.push({ controlKey, variable })
  }
  return out
}

/** 从一份账本 nodes 条目里剥掉控件键，只留固定属性键（给固定属性解码路径用） */
export function fixedIndexEntries(
  raw: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!raw) return raw
  const out: Record<string, unknown> = {}
  for (const [property, slots] of Object.entries(raw)) {
    if (controlKeyFromProperty(property) !== null) continue
    out[property] = slots
  }
  return out
}

/**
 * 写入前的节点控件数据预检。
 *
 * 和固定属性的 `nodeDataBytes` 同形：只回答「这份控件数据放不放得下」，不改任何东西。
 */
export function controlBindingsBytes(
  bindings: readonly ControlBinding[],
  limit = 2048
): EncodeControlResult {
  return encodeControlBindings(bindings, limit)
}

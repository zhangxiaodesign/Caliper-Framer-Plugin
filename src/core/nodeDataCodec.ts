/**
 * 节点 plugin data 的紧凑编解码 —— 纯函数,不碰 framer。
 *
 * 目标:让「超出 2048 B/条」在构造上不可能发生,暂存也永远不用丢。
 *
 * 做法:
 * · 分量按**固定顺序**排成数组,不再每条绑定都重复 `"property"` / `"slot"` /
 * `"variable"` 这些键名;
 * · variable / preset 的 id 是固定长度的 ASCII 短码,节点数据大小与名字长短无关;
 * · 编码是一对纯函数,`readNodeData` / `writeNodeData` 只调用它们。
 *
 * 分量顺序**以 cssValue.ts 的 SLOTS 为准,不许另写一份**。
 *
 * 旧格式(本轮之前)不做迁移、不做兼容读取:读到旧格式按「没有绑定」处理。
 */

import { SLOTS, type FusedProperty, type Slot } from "./cssValue.ts"
import type { LinkGroups } from "./links.ts"
import type { ModeMap, ModeStash, PropertyStash } from "./modeStash.ts"
import { SCHEMA_VERSION, isVariableBinding, type Binding, type NodeData } from "./types.ts"

/** 全部可绑定属性,顺序 = SLOTS 的书写顺序 */
const PROPERTIES = Object.keys(SLOTS) as FusedProperty[]

/**
 * 参与「联动 / 统一分别 / 暂存」的属性。
 *
 * grid 的四个分量互相独立(BRIEF:不做成 variable、不改类型),没有联动,
 * 也没有统一 / 分别这套形式 —— 这三块不编码 grid,节点数据才不会为它白占预算。
 * 绑定仍然照常编码(见 encodeBindingsCompact)。
 */
const BOXED_PROPERTIES = PROPERTIES.filter(
  property => property !== "grid" && property !== "size" && property !== "anchor"
)

/** 一个分量在紧凑数组里的值:字符串 = variable id;数字 = 字面量(px);null = 没绑定 */
type SlotValue = string | number | null

interface EncodedStashEntry {
  /** 统一态那一份 */
  u?: { v: string | null; x?: string }
  /** 分别态那一份:b = [slotIndex, idOrNumber][] */
  i?: { v: string | null; b: [number, string | number][] }
}

/** 写进 plugin data 的紧凑形状 */
export interface EncodedNodeData {
  /** 格式版本 */
  v: number
  /** bindings,按属性分组 */
  b?: Record<string, SlotValue[]>
  /** links */
  l?: Record<string, string[][]>
  /** modes,u = unified,i = individual */
  m?: Record<string, "u" | "i">
  /** stash */
  s?: Record<string, EncodedStashEntry>
  /** preset id */
  p?: string
}

export const EMPTY_NODE_DATA: NodeData = {
  bindings: [],
  links: {},
  modes: {},
  stash: {},
  presetId: null,
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isEmptyNodeData(data: NodeData): boolean {
  return (
    data.bindings.length === 0 &&
    Object.keys(data.links).length === 0 &&
    Object.keys(data.modes).length === 0 &&
    Object.keys(data.stash).length === 0 &&
    data.presetId === null
  )
}

// ─────────────────────────────────────────────────────────────
// 编码
// ─────────────────────────────────────────────────────────────

/**
 * 绑定的紧凑编码。派生绑定索引(core/bindingIndex.ts)复用这一份 ——
 * 全项目只有一种绑定编码,不许另发明一种。
 */
export type EncodedBindings = Record<string, SlotValue[]>

export function encodeBindingsCompact(bindings: readonly Binding[]): EncodedBindings | undefined {
  const out: Record<string, SlotValue[]> = {}
  for (const property of PROPERTIES) {
    const slots = SLOTS[property] as readonly string[]
    const arr: SlotValue[] = new Array(slots.length).fill(null)
    let any = false
    for (const binding of bindings) {
      if (binding.property !== property) continue
      const index = slots.indexOf(binding.slot as string)
      if (index < 0) continue
      arr[index] = isVariableBinding(binding) ? binding.variable : binding.value
      any = true
    }
    if (!any) continue
    // 去掉尾部的 null —— 解码时缺失位一律按「没绑定」补回
    let end = arr.length
    while (end > 0 && arr[end - 1] === null) end--
    out[property] = arr.slice(0, end)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function encodeLinks(links: LinkGroups): Record<string, string[][]> | undefined {
  const out: Record<string, string[][]> = {}
  for (const property of BOXED_PROPERTIES) {
    const groups = links[property]
    if (groups && groups.length > 0) out[property] = groups.map(group => [...group])
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function encodeModes(modes: ModeMap): Record<string, "u" | "i"> | undefined {
  const out: Record<string, "u" | "i"> = {}
  for (const property of BOXED_PROPERTIES) {
    const mode = modes[property]
    if (mode) out[property] = mode === "unified" ? "u" : "i"
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function encodeStash(stash: ModeStash): Record<string, EncodedStashEntry> | undefined {
  const out: Record<string, EncodedStashEntry> = {}
  for (const property of BOXED_PROPERTIES) {
    const entry = stash[property]
    if (!entry) continue
    const encoded: EncodedStashEntry = {}
    if (entry.unified) {
      encoded.u = { v: entry.unified.value }
      if (entry.unified.variable) encoded.u.x = entry.unified.variable
    }
    if (entry.individual) {
      const slots = SLOTS[property] as readonly string[]
      const b: [number, string | number][] = []
      for (const binding of entry.individual.bindings) {
        const index = slots.indexOf(binding.slot as string)
        if (index < 0) continue
        b.push([index, isVariableBinding(binding) ? binding.variable : binding.value])
      }
      encoded.i = { v: entry.individual.value, b }
    }
    if (encoded.u || encoded.i) out[property] = encoded
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export interface EncodeOk {
  ok: true
  /** null = 没有任何内容,调用方应删掉 plugin data 键 */
  payload: string | null
  bytes: number
}

export interface EncodeFail {
  ok: false
  bytes: number
  limit: number
}

export type EncodeResult = EncodeOk | EncodeFail

/**
 * 先编码、再动手。
 *
 * 返回 `ok: false` 表示放不下 —— 调用方必须在**碰画布之前**拒绝整个动作,
 * 不允许偷偷丢掉任何东西(旧的「先丢暂存再抛错」逻辑已删除)。
 */
export function encodeNodeData(data: NodeData, limit = 2048): EncodeResult {
  if (isEmptyNodeData(data)) return { ok: true, payload: null, bytes: 0 }

  const encoded: EncodedNodeData = { v: SCHEMA_VERSION }
  const b = encodeBindingsCompact(data.bindings)
  if (b) encoded.b = b
  const l = encodeLinks(data.links)
  if (l) encoded.l = l
  const m = encodeModes(data.modes)
  if (m) encoded.m = m
  const s = encodeStash(data.stash)
  if (s) encoded.s = s
  if (data.presetId) encoded.p = data.presetId

  const payload = JSON.stringify(encoded)
  const bytes = utf8Bytes(payload)
  if (bytes > limit) return { ok: false, bytes, limit }
  return { ok: true, payload, bytes }
}

// ─────────────────────────────────────────────────────────────
// 解码
// ─────────────────────────────────────────────────────────────

function decodeBindings(raw: unknown): Binding[] {
  if (!isRecord(raw)) return []
  const bindings: Binding[] = []
  for (const property of PROPERTIES) {
    const arr = raw[property]
    if (!Array.isArray(arr)) continue
    const slots = SLOTS[property] as readonly Slot<FusedProperty>[]
    arr.forEach((value, index) => {
      const slot = slots[index]
      if (!slot) return
      if (value === null || value === undefined) return
      if (typeof value === "string") {
        bindings.push({ property, slot, variable: value })
      } else if (typeof value === "number" && Number.isFinite(value)) {
        bindings.push({ property, slot, value })
      }
    })
  }
  return bindings
}

/** 紧凑绑定的解码 —— 和 encodeBindingsCompact 成对,派生索引复用 */
export function decodeBindingsCompact(raw: unknown): Binding[] {
  return decodeBindings(raw)
}

function decodeLinks(raw: unknown): LinkGroups {
  if (!isRecord(raw)) return {}
  const out: LinkGroups = {}
  for (const property of BOXED_PROPERTIES) {
    const groups = raw[property]
    if (!Array.isArray(groups)) continue
    const slots = SLOTS[property] as readonly string[]
    const cleaned = groups
      .filter((group): group is unknown[] => Array.isArray(group))
      .map(group => group.filter((slot): slot is string => typeof slot === "string" && slots.includes(slot)))
      .filter(group => group.length > 1)
    if (cleaned.length > 0) out[property] = cleaned
  }
  return out
}

function decodeModes(raw: unknown): ModeMap {
  if (!isRecord(raw)) return {}
  const out: ModeMap = {}
  for (const property of BOXED_PROPERTIES) {
    const mode = raw[property]
    if (mode === "u") out[property] = "unified"
    else if (mode === "i") out[property] = "individual"
  }
  return out
}

function decodeStash(raw: unknown): ModeStash {
  if (!isRecord(raw)) return {}
  const out: ModeStash = {}
  for (const property of BOXED_PROPERTIES) {
    const entry = raw[property]
    if (!isRecord(entry)) continue
    const slots = SLOTS[property] as readonly Slot<FusedProperty>[]
    const parsed: PropertyStash = {}

    const unified = entry.u
    if (isRecord(unified) && "v" in unified) {
      parsed.unified = {
        value: typeof unified.v === "string" || unified.v === null ? (unified.v as string | null) : null,
        ...(typeof unified.x === "string" ? { variable: unified.x } : {}),
      }
    }

    const individual = entry.i
    if (isRecord(individual) && Array.isArray(individual.b)) {
      const bindings: Binding[] = []
      for (const pair of individual.b as unknown[]) {
        if (!Array.isArray(pair) || pair.length < 2) continue
        const index = pair[0]
        const value = pair[1]
        if (typeof index !== "number") continue
        const slot = slots[index]
        if (!slot) continue
        if (typeof value === "string") bindings.push({ property, slot, variable: value })
        else if (typeof value === "number" && Number.isFinite(value)) bindings.push({ property, slot, value })
      }
      parsed.individual = {
        value: typeof individual.v === "string" || individual.v === null ? (individual.v as string | null) : null,
        bindings,
      }
    }

    if (parsed.unified || parsed.individual) out[property] = parsed
  }
  return out
}

/**
 * 从 plugin data 原文解出节点状态。
 *
 * 任何解析失败 / 旧格式 / 未来格式都返回空状态,**绝不抛错** ——
 * 宁可让用户看到「没有绑定」也不能让插件白屏。
 */
export function decodeNodeData(raw: string | null | undefined): NodeData {
  if (!raw) return EMPTY_NODE_DATA

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return EMPTY_NODE_DATA
  }
  if (!isRecord(parsed)) return EMPTY_NODE_DATA

  // 旧格式(schema 3 及之前)没有 `v`;未来格式 v 不等于当前版本 —— 都按空处理
  if (parsed.v !== SCHEMA_VERSION) return EMPTY_NODE_DATA

  return {
    bindings: decodeBindings(parsed.b),
    links: decodeLinks(parsed.l),
    modes: decodeModes(parsed.m),
    stash: decodeStash(parsed.s),
    presetId: typeof parsed.p === "string" && parsed.p !== "" ? parsed.p : null,
  }
}

/** 预检用:这个节点数据编码后多少字节、放不放得下 */
export function nodeDataBytes(data: NodeData, limit = 2048): EncodeResult {
  return encodeNodeData(data, limit)
}

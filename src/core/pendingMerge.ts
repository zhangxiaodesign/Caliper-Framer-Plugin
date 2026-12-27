/**
 * 第 3c 期:把待合流条目合进节点数据的**纯函数**部分。
 *
 * 优先级:待合流 > 节点 > 索引。
 * 这一层只算「每个节点该写成什么」和「哪些要清掉 / 点名」,不碰 framer ——
 * 丢数据的判断必须能单测。
 *
 * 合流成功与否由调用方读回确认;这里只给出**想要的结果**,不假装成功。
 */

import type { PendingBinding } from "./bindingIndex.ts"
import { CONTROL_PROPERTY, type ControlBinding } from "./controlBinding.ts"
import { isVariableBinding, type Binding, type NodeData } from "./types.ts"

export interface PendingNodeState {
  /** 节点已不存在(或已经不是可绑定的 Frame) */
  exists: boolean
  /** 图层名 —— 状态条点名用 */
  name: string
  /** 节点当前数据(存在时) */
  data: NodeData | null
}

export interface PendingNodeWrite {
  nodeId: string
  name: string
  /** 合并后的完整节点数据(保留 links / modes / stash / preset) */
  data: NodeData
  /** 这次合进去的条目 */
  applied: PendingBinding[]
}

export interface PendingMergePlan {
  writes: PendingNodeWrite[]
  /** 节点已不存在的条目 —— 调用方清掉并计数 */
  dropped: PendingBinding[]
  /** 节点在、但读不出数据 —— 条目留着下次重试,不能当「节点没了」清掉 */
  unreadable: PendingBinding[]
  /**
   * 节点上本来绑着**另一个 variable**、被待合流盖住的分量。
   * 状态条按图层名点名(`status.agentBindingsKept`)。
   */
  kept: { nodeId: string; name: string }[]
}

/**
 * 这一条待合流会不会盖掉人改过的绑定。
 *
 * 新条目带 `baseline`(写的时候索引里这一分量的绑定):节点现值 ≠ 基线,
 * 且不等于 Agent 这次要写的值,才算人改过。这样 Agent 改自己以前合流过的
 * 绑定不会再被误报成「人也改过」。
 *
 * 没有基线的旧条目沿用第 3c 的行为:节点上是另一个 variable 就算人改过。
 */
function humanChanged(entry: PendingBinding, existing: Binding | undefined): boolean {
  const current = existing !== undefined && isVariableBinding(existing) ? existing.variable : null
  if ("baseline" in entry) {
    const baseline = entry.baseline ?? null
    return current !== baseline && current !== entry.variable
  }
  return (
    entry.variable !== null &&
    existing !== undefined &&
    isVariableBinding(existing) &&
    existing.variable !== entry.variable
  )
}

function applyEntries(
  bindings: readonly Binding[],
  entries: readonly PendingBinding[]
): { bindings: Binding[]; overridden: boolean } {
  const out = [...bindings]
  let overridden = false

  for (const entry of entries) {
    if (entry.property === CONTROL_PROPERTY) continue
    const at = out.findIndex(candidate => candidate.property === entry.property && candidate.slot === entry.slot)
    const existing = at >= 0 ? out[at] : undefined
    if (humanChanged(entry, existing)) {
      overridden = true
    }
    if (entry.variable === null) {
      if (at >= 0) out.splice(at, 1)
    } else {
      const binding = { property: entry.property, slot: entry.slot, variable: entry.variable } as Binding
      if (at >= 0) out[at] = binding
      else out.push(binding)
    }
  }

  return { bindings: out, overridden }
}

/** 控件条目：节点现值 ≠ 基线且不是这次要写的值，才算人改过（和固定属性同一规则） */
function humanChangedControl(entry: PendingBinding, existing: ControlBinding | undefined): boolean {
  const current = existing?.variable ?? null
  if ("baseline" in entry) {
    const baseline = entry.baseline ?? null
    return current !== baseline && current !== entry.variable
  }
  return entry.variable !== null && existing !== undefined && existing.variable !== entry.variable
}

/** 控件条目合进 `NodeData.controls`；固定属性原样保留 */
function applyControlEntries(
  controls: readonly ControlBinding[],
  entries: readonly PendingBinding[]
): { controls: ControlBinding[]; overridden: boolean } {
  const out = [...controls]
  let overridden = false
  for (const entry of entries) {
    if (entry.property !== CONTROL_PROPERTY) continue
    const at = out.findIndex(candidate => candidate.controlKey === entry.slot)
    const existing = at >= 0 ? out[at] : undefined
    if (humanChangedControl(entry, existing)) overridden = true
    if (entry.variable === null) {
      if (at >= 0) out.splice(at, 1)
    } else {
      const binding: ControlBinding = { controlKey: entry.slot, variable: entry.variable }
      if (at >= 0) out[at] = binding
      else out.push(binding)
    }
  }
  return { controls: out, overridden }
}

/**
 * 算一次合流。
 *
 * `stateOf` 按 nodeId 返回节点现状 —— 调用方负责读节点,name 用于点名。
 * 同一节点只产生一次写入(所有分量一次 setPluginData,尽量少插进人的撤销历史)。
 */
export function planPendingMerge(
  pending: readonly PendingBinding[],
  stateOf: (nodeId: string) => PendingNodeState
): PendingMergePlan {
  const order: string[] = []
  const groups = new Map<string, PendingBinding[]>()
  for (const entry of pending) {
    const list = groups.get(entry.nodeId)
    if (!list) {
      groups.set(entry.nodeId, [entry])
      order.push(entry.nodeId)
    } else {
      list.push(entry)
    }
  }

  const writes: PendingNodeWrite[] = []
  const dropped: PendingBinding[] = []
  const unreadable: PendingBinding[] = []
  const kept: { nodeId: string; name: string }[] = []
  /**
   * 按**图层名**去重:同一逻辑图层的 4 个断点副本同名,
   * 提示原本会变成「Text, Text, Text and Text」。同一逻辑图层只点一次名。
   */
  const keptSeen = new Set<string>()

  for (const nodeId of order) {
    const entries = groups.get(nodeId) ?? []
    const state = stateOf(nodeId)
    if (!state.exists) {
      dropped.push(...entries)
      continue
    }
    if (state.data === null) {
      unreadable.push(...entries)
      continue
    }
    const merged = applyEntries(state.data.bindings, entries)
    const mergedControls = applyControlEntries(state.data.controls ?? [], entries)
    writes.push({
      nodeId,
      name: state.name,
      data: { ...state.data, bindings: merged.bindings, controls: mergedControls.controls },
      applied: entries,
    })
    if ((merged.overridden || mergedControls.overridden) && !keptSeen.has(state.name)) {
      keptSeen.add(state.name)
      kept.push({ nodeId, name: state.name })
    }
  }

  return { writes, dropped, unreadable, kept }
}

/**
 * 读回确认:节点写完之后,这些条目是否真的生效。
 *
 * 只认「分量上正好是这条待合流要的结果」—— 墓碑要求分量上没有绑定。
 * 返回**条目本身**(不是 key):清条目的调用方要按身份匹配,
 * 防止把 CLI 在确认之后写进同一分量的新条目一起删掉(BRIEF 3c-fix B)。
 */
export function confirmedPendingEntries(
  written: NodeData,
  entries: readonly PendingBinding[]
): PendingBinding[] {
  const confirmed: PendingBinding[] = []
  for (const entry of entries) {
    if (entry.property === CONTROL_PROPERTY) {
      const found = (written.controls ?? []).find(candidate => candidate.controlKey === entry.slot)
      if (entry.variable === null) {
        if (!found) confirmed.push(entry)
        continue
      }
      if (found && found.variable === entry.variable) confirmed.push(entry)
      continue
    }
    const found = written.bindings.find(
      candidate => candidate.property === entry.property && candidate.slot === entry.slot
    )
    if (entry.variable === null) {
      if (!found) confirmed.push(entry)
      continue
    }
    if (found && isVariableBinding(found) && found.variable === entry.variable) {
      confirmed.push(entry)
    }
  }
  return confirmed
}

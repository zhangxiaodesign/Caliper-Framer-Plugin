/**
 * 全插件唯一的「逻辑图层」计数原语。
 *
 * 规则:同一个图层在各个断点上的副本(由跨断点配对
 * `getPairingMap` 配成一组)算 **1 个**;没有配对的 frame 自己算 1 个。
 * 一个逻辑图层里不管有多少个 slot 指向同一个 variable / 预设,都只算 1 个。
 *
 * **所有面向用户的图层数字都只能通过这里算** —— 不允许再在别处写 `n++`。
 * 配对只在同一页内成立,所以跨页计数 = 每一页各自 count 后求和。
 *
 * 纯函数、不 import framer。
 */

/** 配对表:primaryId → [primaryId, ...replica ids](见 core/breakpointOriginalPairing.ts) */
export type PairingMap = ReadonlyMap<string, readonly string[]>

export interface LogicalIndex {
  /** node id → 它所属逻辑图层的 key(没配对的返回自己) */
  keyOf: (nodeId: string) => string
}

/** 建反查索引 —— 一次遍历 O(n),供大量 keyOf 调用复用 */
export function createLogicalIndex(map: PairingMap): LogicalIndex {
  const reverse = new Map<string, string>()
  for (const [primary, members] of map) {
    for (const member of members) reverse.set(member, primary)
  }
  return { keyOf: nodeId => reverse.get(nodeId) ?? nodeId }
}

/** 这一批 frame 覆盖的逻辑图层 key 集合(去重) */
export function logicalLayerKeys(nodeIds: Iterable<string>, map: PairingMap): Set<string> {
  const index = createLogicalIndex(map)
  const keys = new Set<string>()
  for (const nodeId of nodeIds) keys.add(index.keyOf(nodeId))
  return keys
}

/** 这一批 frame 覆盖的逻辑图层数 */
export function countLogicalLayers(nodeIds: Iterable<string>, map: PairingMap): number {
  return logicalLayerKeys(nodeIds, map).size
}

/**
 * 按「每个逻辑图层用到哪些 variable」计数。
 *
 * 一个逻辑图层里不管有多少个 frame / slot 引用同一个 variable,都只算 1。
 * 输入只需要「每个 frame 引用了哪些 variable」,由适配层从画布读出来。
 */
export function countUsageFromFrames(
  frames: Iterable<{ nodeId: string; variables: readonly string[] }>,
  map: PairingMap
): Map<string, number> {
  const index = createLogicalIndex(map)
  const layersByVariable = new Map<string, Set<string>>()
  for (const frame of frames) {
    const key = index.keyOf(frame.nodeId)
    // 同一 frame 内同一 variable 只算一次(四条边都绑同一个 variable 仍是一处)
    for (const variable of new Set(frame.variables)) {
      let layers = layersByVariable.get(variable)
      if (!layers) {
        layers = new Set()
        layersByVariable.set(variable, layers)
      }
      layers.add(key)
    }
  }
  return new Map([...layersByVariable].map(([variable, layers]) => [variable, layers.size]))
}

/**
 * 有多少个**逻辑图层**满足 match(每个逻辑图层只看一次)。
 *
 * 孤儿绑定 / 预设引用这类「这个图层有没有某情况」的计数都走它 ——
 * 一个图层四条边都指向已删除 variable,也只算 1。
 */
export function countLayersWhere(
  frames: Iterable<{ nodeId: string; matched: boolean }>,
  map: PairingMap
): number {
  const index = createLogicalIndex(map)
  const layers = new Set<string>()
  for (const frame of frames) {
    if (frame.matched) layers.add(index.keyOf(frame.nodeId))
  }
  return layers.size
}

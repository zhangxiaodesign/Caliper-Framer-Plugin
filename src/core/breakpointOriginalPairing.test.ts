/**
 * 跨断点配对(原生 originalId / isReplica)的纯逻辑测试。
 *
 * P16 探针结论:非主断点 225/225 带 replica 标记、与路径法逐对比对一致 44850·
 * 不一致 0 —— 原生字段是 O(1) 反查,路径法在绑定这条路径上退役。
 * 这里测配对映射本身,外加任务书 1.3 的构建开销下界(2000 个假节点)。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  buildPairingMap,
  pairedNodeIds,
  type NodePairDescriptor,
} from "./breakpointOriginalPairing.ts"

test("配对映射 —— 主节点 + replica 同组,断点节点被排除", () => {
  const nodes: NodePairDescriptor[] = [
    { id: "desktop-card", originalId: null, isReplica: false, isBreakpoint: false },
    { id: "tablet-card", originalId: "desktop-card", isReplica: true, isBreakpoint: false },
    { id: "phone-card", originalId: "desktop-card", isReplica: true, isBreakpoint: false },
    // 断点容器自己也带 originalId(样本实测:Tablet → Desktop),指向的是主断点
    // **容器**,不是图层配对 —— 必须排除(任务书 第一条)
    { id: "bp-tablet", originalId: "bp-desktop", isReplica: true, isBreakpoint: true },
    { id: "bp-desktop", originalId: null, isReplica: false, isBreakpoint: true },
    // 只存在于一个断点的图层 —— 自成一组的合法成员
    { id: "desktop-only", originalId: null, isReplica: false, isBreakpoint: false },
  ]

  const map = buildPairingMap(nodes)

  assert.deepEqual(
    [...(map.get("desktop-card") ?? [])].sort(),
    ["desktop-card", "phone-card", "tablet-card"]
  )
  assert.ok(!map.has("bp-tablet"), "断点容器不许进配对映射")
  assert.deepEqual(map.get("desktop-only"), ["desktop-only"])
})

test("originalId === null 不当作「无配对」的唯一依据 —— 双向判定", () => {
  // A 的 originalId 是 null(没实测支撑的推断:null = 没有对应物),
  // 但 B 的 originalId 指向 A —— 双向判定(X.id === primaryId || X.originalId === primaryId)
  // 必须把 A 和 B 配成一组,不许因为 A 是 null 就把 B 丢成孤儿。
  const nodes: NodePairDescriptor[] = [
    { id: "A", originalId: null, isReplica: false, isBreakpoint: false },
    { id: "B", originalId: "A", isReplica: true, isBreakpoint: false },
  ]

  const map = buildPairingMap(nodes)
  assert.deepEqual(map.get("A"), ["A", "B"])
  assert.deepEqual(pairedNodeIds(nodes[0], map), ["A", "B"])
})

test("配对映射构建开销(2000 个假节点)下界", () => {
  const nodes: NodePairDescriptor[] = []
  for (let g = 0; g < 100; g++) {
    nodes.push({
      id: `g${g}-primary`,
      originalId: null,
      isReplica: false,
      isBreakpoint: false,
    })
    for (let r = 0; r < 19; r++) {
      nodes.push({
        id: `g${g}-r${r}`,
        originalId: `g${g}-primary`,
        isReplica: true,
        isBreakpoint: false,
      })
    }
  }
  assert.equal(nodes.length, 2000)

  const t0 = performance.now()
  const map = buildPairingMap(nodes)
  const ms = performance.now() - t0

  assert.equal(map.size, 100)
  assert.equal([...map.values()].reduce((n, list) => n + list.length, 0), 2000)
  // 🔴 绑定是「点一下立刻生效」的操作 —— 纯映射构建必须远低于 100ms 红线,
  // 超了就得改成异步补写。真机枚举耗时另见验收回报(留用户 第 2 件)。
  assert.ok(ms < 100, `2000 节点建映射耗时 ${ms.toFixed(2)}ms,超过 100ms 红线`)
  console.log(`[] buildPairingMap(2000 nodes) = ${ms.toFixed(2)}ms`)
})

test("pairedNodeIds: 反查找不到组时只回自己(单断点图层,不报错)", () => {
  const map = buildPairingMap([
    { id: "solo", originalId: null, isReplica: false, isBreakpoint: false },
  ])
  const solo: NodePairDescriptor = {
    id: "solo",
    originalId: null,
    isReplica: false,
    isBreakpoint: false,
  }
  assert.deepEqual(pairedNodeIds(solo, map), ["solo"])

  // 不在映射里的节点(理论上不会发生)—— 只回自己,不扩散
  const ghost: NodePairDescriptor = {
    id: "ghost",
    originalId: null,
    isReplica: false,
    isBreakpoint: false,
  }
  assert.deepEqual(pairedNodeIds(ghost, map), ["ghost"])
})

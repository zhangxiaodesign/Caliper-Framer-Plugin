/**
 * 逻辑图层计数原语的测试。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { countLayersWhere, countLogicalLayers, countUsageFromFrames, createLogicalIndex, logicalLayerKeys } from "./logicalCount.ts"

// 两个逻辑图层,各 4 个断点副本(primary + 3 replica)
const map = new Map<string, string[]>([
  ["p1", ["p1", "r1a", "r1b", "r1c"]],
  ["p2", ["p2", "r2a", "r2b", "r2c"]],
])

test("4 个断点副本配成一组 → 算 1", () => {
  assert.equal(countLogicalLayers(["p1", "r1a", "r1b", "r1c"], map), 1)
})

test("两组 → 算 2", () => {
  assert.equal(countLogicalLayers(["p1", "r1a", "p2", "r2b"], map), 2)
})

test("没配对的 frame 各自算 1", () => {
  assert.equal(countLogicalLayers(["solo-a", "solo-b"], map), 2)
  assert.equal(countLogicalLayers(["p1", "r1a", "solo-a"], map), 2)
})

test("同一组内多个 frame(多 slot / 多副本)只算 1", () => {
  // 同一组重复出现多次
  assert.equal(countLogicalLayers(["p1", "p1", "r1a", "r1a", "r1a"], map), 1)
})

test("logicalLayerKeys / createLogicalIndex 与计数一致", () => {
  const keys = logicalLayerKeys(["p1", "r1a", "p2"], map)
  assert.deepEqual([...keys].sort(), ["p1", "p2"])
  const index = createLogicalIndex(map)
  assert.equal(index.keyOf("r1c"), "p1")
  assert.equal(index.keyOf("solo"), "solo")
})

test("空输入 → 0", () => {
  assert.equal(countLogicalLayers([], map), 0)
})

// ── author 真机场景 ─────────────────────────────────────

test("2 个逻辑图层 × 4 断点,每个图层四条边都绑同一个 variable → 2(原来算 8)", () => {
  // 组 p1: p1/r1a/r1b/r1c;组 p2: p2/r2a/r2b/r2c。每个 frame 四条边都绑 "A"
  const frames = ["p1", "r1a", "r1b", "r1c", "p2", "r2a", "r2b", "r2c"].map(nodeId => ({
    nodeId,
    variables: ["A", "A", "A", "A"],
  }))
  const counts = countUsageFromFrames(frames, map)
  assert.equal(counts.get("A"), 2)
})

test("孤儿绑定按逻辑图层计(一个图层四条边都指向已删除 variable → 1)", () => {
  const frames = ["p1", "r1a", "r1b", "r1c"].map(nodeId => ({ nodeId, matched: true }))
  assert.equal(countLayersWhere(frames, map), 1)
})

test("其它页各 1 个逻辑图层用同一预设 → 两页之和 = 2(每页各用自己的配对表)", () => {
  // 页 A 和页 B 各有一个逻辑图层用预设(页内 key 不同,各自 count 后相加)
  const pageA = countLayersWhere([{ nodeId: "pa", matched: true }, { nodeId: "pa-r", matched: true }], new Map([["pa", ["pa", "pa-r"]]]))
  const pageB = countLayersWhere([{ nodeId: "pb", matched: true }, { nodeId: "pb-r", matched: true }], new Map([["pb", ["pb", "pb-r"]]]))
  assert.equal(pageA + pageB, 2)
})

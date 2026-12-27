/**
 * 第 8 期:账本并发写入的三方合并(纯函数)。
 *
 * 复现的是真机问题:两条 CLI 线同时写 `CaliperBindings.ts`,
 * 后写的把先写的整份盖掉 —— 索引里刚出现的待合流条目消失。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  emptyBindingIndex,
  ledgerRevisionOf,
  mergeBindingIndexes,
  nextLedgerRevision,
  parseBindingIndex,
  serializeBindingIndex,
  setPendingBindings,
  type BindingIndex,
  type PendingBinding,
} from "./bindingIndex.ts"

const VERSION = "9.9.9"
const T0 = "2026-11-16T03:00:00.000Z"
const T1 = "2026-11-16T03:00:01.000Z"
const T2 = "2026-11-16T03:00:02.000Z"

function empty(): BindingIndex {
  return emptyBindingIndex(VERSION)
}

function entry(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "blY9ZKlB1",
    property: "gap",
    slot: "horizontal",
    variable: "v_4r5c0c",
    batchId: "20261116T030000-aaaa",
    at: T1,
    ...overrides,
  }
}

test("第 8 期:两方各加一条不同分量 —— 两条都留住,不互相覆盖", () => {
  const base = empty()
  const mine = setPendingBindings(base, [entry()], T1)
  const theirs = setPendingBindings(base, [entry({ nodeId: "d28jjKKNM", property: "grid", slot: "columns", variable: "v_grid", batchId: "20261116T030000-bbbb" })], T1)

  const { index, report } = mergeBindingIndexes(base, mine, theirs)
  assert.equal(index.pending?.length, 2)
  assert.deepEqual(
    index.pending?.map(item => `${item.nodeId}:${item.property}.${item.slot}`).sort(),
    ["blY9ZKlB1:gap.horizontal", "d28jjKKNM:grid.columns"]
  )
  assert.equal(report.keptFromMine, 1)
  assert.equal(report.keptFromTheirs, 1)
  assert.equal(report.conflicts.length, 0)
})

test("第 8 期:同键双方都写了新条目 —— 较新的 at 赢,并在报告里点名", () => {
  const base = empty()
  const mine = setPendingBindings(base, [entry({ variable: "v_mine", at: T1 })], T1)
  const theirs = setPendingBindings(base, [entry({ variable: "v_theirs", batchId: "20261116T030000-cccc", at: T2 })], T2)

  const { index, report } = mergeBindingIndexes(base, mine, theirs)
  assert.equal(index.pending?.length, 1)
  assert.equal(index.pending?.[0]?.variable, "v_theirs")
  assert.equal(report.conflicts.length, 1)
  assert.equal(report.conflicts[0]?.winner, "theirs")
  assert.equal(report.conflicts[0]?.mineAt, T1)
  assert.equal(report.conflicts[0]?.theirsAt, T2)
})

test("第 8 期:一方清掉(面板已合流),另一方新增别处 —— 清掉的保持清掉,新增保留", () => {
  const base = setPendingBindings(empty(), [entry()], T1)
  // 面板把这条合进节点后清掉
  const mine = setPendingBindings({ ...base, pending: [] }, [], T2)
  // 另一条 CLI 线同时在另一个分量写了新条目
  const theirs = setPendingBindings(base, [entry({ nodeId: "d28jjKKNM", property: "grid", slot: "columns", variable: "v_grid", batchId: "20261116T030000-dddd" })], T2)

  const { index, report } = mergeBindingIndexes(base, mine, theirs)
  assert.deepEqual(index.pending?.map(item => item.nodeId), ["d28jjKKNM"])
  assert.equal(report.cleared, 1)
  assert.equal(report.keptFromTheirs, 1)
})

test("第 8 期:一方清掉、另一方在同一键上又写了新条目 —— 保留新条目", () => {
  const base = setPendingBindings(empty(), [entry()], T1)
  const mine = { ...base, pending: [] }
  const theirs = setPendingBindings(base, [entry({ variable: "v_again", batchId: "20261116T030001-eeee", at: T2 })], T2)

  const { index } = mergeBindingIndexes(base, mine, theirs)
  assert.equal(index.pending?.length, 1)
  assert.equal(index.pending?.[0]?.variable, "v_again")
})

test("第 8 期:合流与新增交错 —— 三条里清掉一条、双方各留一条", () => {
  const first = entry()
  const second = entry({ nodeId: "n2", property: "padding", slot: "top", variable: "v_2", batchId: "20261116T030000-ffff" })
  const base = setPendingBindings(setPendingBindings(empty(), [first], T1), [second], T1)
  // 面板合流了 first,同时另一条线删掉了 second(撤销)
  const mine = { ...base, pending: [second] }
  // 另一条线合流了 second 并在别处新增
  const theirs = setPendingBindings(
    { ...base, pending: [first] },
    [entry({ nodeId: "n3", property: "gap", slot: "vertical", variable: "v_3", batchId: "20261116T030001-gggg", at: T2 })],
    T2
  )

  const { index, report } = mergeBindingIndexes(base, mine, theirs)
  const keys = index.pending?.map(item => `${item.nodeId}:${item.property}.${item.slot}`).sort() ?? []
  assert.deepEqual(keys, ["n3:gap.vertical"])
  // first: 我方清掉,对方没再写 → 清掉;second: 对方清掉,我方没再写 → 清掉
  assert.equal(report.cleared, 2)
  assert.equal(report.keptFromTheirs, 1)
})

test("第 8 期:两边都改了 nodes 才按 updatedAt 取较新;fullScanAt 取最大", () => {
  const base: BindingIndex = { ...empty(), updatedAt: T0 }
  const mine: BindingIndex = {
    ...base,
    updatedAt: T1,
    fullScanAt: T1,
    nodes: { n1: { gap: ["v_old"] } },
  }
  const theirs: BindingIndex = {
    ...base,
    updatedAt: T2,
    fullScanAt: T0,
    nodes: { n1: { gap: ["v_new"] }, n2: { padding: [null, "v_pad"] } },
  }

  const { index } = mergeBindingIndexes(base, mine, theirs)
  assert.deepEqual(index.nodes, theirs.nodes, "nodes 是面板派生的:取较新的一份")
  assert.equal(index.fullScanAt, T1)
  assert.equal(index.updatedAt, T2)
})

test("第 8 期:版本号单调递增;旧文件没有字段也能读,第一次合并时补上", () => {
  const old = serializeBindingIndex(setPendingBindings(empty(), [entry()], T1))
  assert.doesNotMatch(old, /ledgerRevision/, "旧格式写出来不带新字段")

  const parsed = parseBindingIndex(old, VERSION)
  assert.equal(ledgerRevisionOf(parsed), 0)
  assert.equal(nextLedgerRevision(parsed), 1)

  const merged = mergeBindingIndexes(parsed, parsed, parsed)
  assert.equal(merged.index.ledgerRevision, 1)
  assert.match(serializeBindingIndex(merged.index), /"ledgerRevision":1/)

  const again = mergeBindingIndexes(merged.index, merged.index, merged.index)
  assert.equal(again.index.ledgerRevision, 2, "每次合并写入都要往前推,不能回退")
})

test("第 8 期:序列化往返保留版本号,待合流条目不变", () => {
  const index = setPendingBindings(empty(), [entry()], T1)
  const bumped = { ...index, ledgerRevision: 7 }
  const parsed = parseBindingIndex(serializeBindingIndex(bumped), VERSION)
  assert.equal(parsed.ledgerRevision, 7)
  assert.deepEqual(parsed.pending, index.pending)
})


// ─────────────────────────────────────────────────────────────
// 第 9 期:nodes 按三方取(CLI 写待合流条目时也会刷 updatedAt)
// ─────────────────────────────────────────────────────────────

test("第 9 期:CLI 在 T2 写待合流条目,不覆盖面板 T1 合流进来的 nodes", () => {
  // T0:CLI 读到这份账本
  const base: BindingIndex = {
    ...empty(),
    updatedAt: T0,
    fullScanAt: T0,
    nodes: { n1: { gap: ["v_old"] } },
  }
  // T1:面板合流 —— 更新 nodes、清掉待合流条目
  const panel: BindingIndex = {
    ...base,
    updatedAt: T1,
    fullScanAt: T1,
    pending: [],
    nodes: { n1: { gap: ["v_new"] } },
  }
  // T2:CLI 拿手里 T0 的账本写一条新条目 —— updatedAt 更晚,nodes 还是旧的
  const cli = setPendingBindings(base, [entry()], T2)
  assert.equal(cli.updatedAt, T2)
  assert.deepEqual(cli.nodes, base.nodes)

  const { index, report } = mergeBindingIndexes(base, cli, panel)
  assert.deepEqual(index.nodes, panel.nodes, "nodes 取面板 T1 的那份,不是 CLI 手里 T0 的")
  assert.equal(index.pending?.length, 1, "CLI 的待合流条目照常保留")
  assert.equal(index.fullScanAt, T1, "fullScanAt 规则照旧取最大")
  assert.equal(index.updatedAt, T2)
  assert.equal(report.nodes, undefined, "只有一方改了 nodes,不算冲突")
})

test("第 9 期:一方没动 nodes(与基线深度相等)就取另一方 —— 两个方向", () => {
  const base: BindingIndex = { ...empty(), updatedAt: T0, nodes: { n1: { gap: ["v_old"] } } }
  const changed: BindingIndex = {
    ...base,
    updatedAt: T0,
    nodes: { n1: { gap: ["v_new"] }, n2: { padding: ["v_pad"] } },
  }

  const mineChanged = mergeBindingIndexes(base, changed, base)
  assert.deepEqual(mineChanged.index.nodes, changed.nodes, "对方没动 → 取我方的")
  assert.equal(mineChanged.report.nodes, undefined)

  const theirsChanged = mergeBindingIndexes(base, base, changed)
  assert.deepEqual(theirsChanged.index.nodes, changed.nodes, "我方没动 → 取对方的")
  assert.equal(theirsChanged.report.nodes, undefined)
})

test("第 9 期:nodes 深度相等按语义比 —— 键顺序、尾部 null 不算改动", () => {
  const base: BindingIndex = {
    ...empty(),
    updatedAt: T0,
    nodes: { n1: { gap: ["v_a"], padding: ["v_p"] }, n2: { grid: ["v_g"] } },
  }
  // 我方只是键顺序不同、尾部多了 null —— 语义上没动
  const reordered: BindingIndex = {
    ...base,
    updatedAt: T2,
    nodes: { n2: { grid: ["v_g", null] }, n1: { padding: ["v_p"], gap: ["v_a"] } },
  }
  const theirs: BindingIndex = { ...base, updatedAt: T1, nodes: { n1: { gap: ["v_b"] } } }

  const { index, report } = mergeBindingIndexes(base, reordered, theirs)
  assert.deepEqual(index.nodes, theirs.nodes)
  assert.equal(report.nodes, undefined)
})

test("第 9 期:两边都改了 nodes —— 按 updatedAt 取较新,并在 report 里点名", () => {
  const base: BindingIndex = { ...empty(), updatedAt: T0, nodes: { n1: { gap: ["v_old"] } } }
  const mine: BindingIndex = { ...base, updatedAt: T1, nodes: { n1: { gap: ["v_mine"] } } }
  const theirs: BindingIndex = {
    ...base,
    updatedAt: T2,
    nodes: { n1: { gap: ["v_theirs"] }, n2: { padding: ["v_pad"] } },
  }

  const { index, report } = mergeBindingIndexes(base, mine, theirs)
  assert.deepEqual(index.nodes, theirs.nodes)
  assert.equal(report.nodes?.winner, "theirs")
  assert.equal(report.nodes?.mineUpdatedAt, T1)
  assert.equal(report.nodes?.theirsUpdatedAt, T2)
  assert.deepEqual(report.nodes?.changedNodes, ["n1", "n2"])

  // 反方向:我方更晚
  const reverse = mergeBindingIndexes(base, { ...mine, updatedAt: T2 }, { ...theirs, updatedAt: T1 })
  assert.deepEqual(reverse.index.nodes, mine.nodes)
  assert.equal(reverse.report.nodes?.winner, "mine")
})

test("第 9 期:两边改得一模一样 —— 取哪份都对,不报冲突", () => {
  const base: BindingIndex = { ...empty(), updatedAt: T0, nodes: { n1: { gap: ["v_old"] } } }
  const same: BindingIndex = { ...base, updatedAt: T1, nodes: { n1: { gap: ["v_new"] } } }

  const { index, report } = mergeBindingIndexes(base, same, { ...same, updatedAt: T2 })
  assert.deepEqual(index.nodes, same.nodes)
  assert.equal(report.nodes, undefined)
})

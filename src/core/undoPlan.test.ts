import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyHistory, type BatchRecord, type BindingSnapshot } from "../core/caliperHistory.ts"
import {
  applyUndo,
  isEmptyBatch,
  latestRedoBatch,
  latestUndoBatch,
  planBindingUndo,
  planPanelRestore,
} from "../core/undoPlan.ts"
import { emptyBindingIndex, setNodeBindings, type BindingIndex } from "../core/bindingIndex.ts"
import { emptyDocument } from "../core/types.ts"

const T = "2026-11-16T09:00:00.000Z"

function batch(batchId: string, extra: Partial<BatchRecord> = {}): BatchRecord {
  return {
    version: 1,
    batchId,
    projectId: "proj",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 1,
    revisionAfter: 2,
    before: {},
    after: {},
    operations: [],
    source: "panel",
    ...extra,
  }
}

function panelEntry(extra: Partial<BindingSnapshot> = {}): BindingSnapshot {
  return {
    nodeId: "n1",
    property: "gap",
    slot: "vertical",
    beforeVariable: "v_old",
    afterVariable: "v_new",
    beforePending: null,
    afterPending: null,
    canvasBefore: "16px",
    canvasAfter: "24px",
    panel: true,
    ...extra,
  }
}

function anchorEntry(extra: Partial<BindingSnapshot> = {}): BindingSnapshot {
  return {
    nodeId: "n1",
    property: "anchor",
    slot: "top",
    beforeVariable: null,
    afterVariable: "v_a",
    beforePending: null,
    afterPending: null,
    canvasBefore: null,
    canvasAfter: "24px",
    panel: true,
    ...extra,
  }
}

function mergedAnchorIndex(): BindingIndex {
  return setNodeBindings(
    emptyBindingIndex("test"),
    "n1",
    [{ property: "anchor", slot: "top", variable: "v_a" }],
    T
  )
}

test("BRIEF 5:未固定 → 固定的撤销不写 null,skipped 点名保留的 pin", () => {
  const record = batch("20261117T050000-aaaa", { bindings: [anchorEntry()] })
  const plan = planBindingUndo(record, mergedAnchorIndex(), {
    batchId: "20261117T050100-bbbb",
    at: T,
  })
  assert.deepEqual(plan.canvas, [])
  assert.equal(plan.skipped.length, 1)
  assert.match(plan.skipped[0] ?? "", /anchor\.top stays at 24px/)
  // 绑定照常恢复(解绑),只是画布不写 null
  assert.equal(plan.restore.length, 1)
})

test("BRIEF 4:副本原来继承 → 撤销写回继承(off),不写显式 pin", () => {
  const record = batch("20261117T050000-aaaa", {
    bindings: [anchorEntry({ canvasBefore: "24px", canvasAfter: "24px", anchorInherited: true })],
  })
  const plan = planBindingUndo(record, mergedAnchorIndex(), {
    batchId: "20261117T050100-bbbb",
    at: T,
  })
  assert.deepEqual(plan.canvas, [
    { nodeId: "n1", property: "anchor", slot: "top", expected: "24px", next: "off" },
  ])
  assert.deepEqual(plan.skipped, [])

  // 副本没有自己的覆盖值时画布读数是 null —— 它仍然继承了主图层的 pin,
  // 不能被「原来未固定」那条规则吃掉(BRIEF 4 优先)。
  const inheritedFromNull = planBindingUndo(
    batch("20261117T050000-aaaa", {
      bindings: [anchorEntry({ canvasBefore: null, canvasAfter: "24px", anchorInherited: true })],
    }),
    mergedAnchorIndex(),
    { batchId: "20261117T050100-bbbb", at: T }
  )
  assert.deepEqual(inheritedFromNull.canvas, [
    { nodeId: "n1", property: "anchor", slot: "top", expected: "24px", next: "off" },
  ])
  assert.deepEqual(inheritedFromNull.skipped, [])
})

test("面板撤销同口径:未固定保留 pin 进 anchorKept;继承写回 off", () => {
  const unpinned = batch("20261117T050000-aaaa", { bindings: [anchorEntry()] })
  const kept = planPanelRestore(unpinned, () => ({ variable: "v_a", canvas: "24px" }), {
    label: () => "Card",
  })
  assert.deepEqual(kept.anchorKept, [{ name: "Card", slot: "top", value: "24px" }])
  assert.deepEqual(kept.canvas, [])

  const inherited = batch("20261117T050000-aaaa", {
    bindings: [anchorEntry({ canvasBefore: "24px", canvasAfter: "24px", anchorInherited: true })],
  })
  const restored = planPanelRestore(inherited, () => ({ variable: "v_a", canvas: "24px" }), {
    label: () => "Card",
  })
  assert.deepEqual(restored.canvas, [
    { nodeId: "n1", property: "anchor", slot: "top", from: "24px", to: "off" },
  ])

  // 继承的副本不进「保留 pin」名单,即使画布读数也是 null
  const inheritedFromNull = planPanelRestore(
    batch("20261117T050000-aaaa", {
      bindings: [anchorEntry({ canvasBefore: null, canvasAfter: "24px", anchorInherited: true })],
    }),
    () => ({ variable: "v_a", canvas: "24px" }),
    { label: () => "Card" }
  )
  assert.deepEqual(inheritedFromNull.anchorKept, [])
  assert.deepEqual(inheritedFromNull.canvas, [
    { nodeId: "n1", property: "anchor", slot: "top", from: "24px", to: "off" },
  ])
})

test("撤销目标:不区分来源,跳过已经被撤销的批次;重做找最近一次还在生效的撤销", () => {
  const a = batch("20261116T090000-aaaa")
  const b = batch("20261116T090100-bbbb", { source: "cli" })
  let history = { ...emptyHistory(), batches: [a, b] }
  assert.equal(latestUndoBatch(history)?.batchId, b.batchId)
  assert.equal(latestRedoBatch(history), null)

  const undoB = batch("20261116T090200-cccc", { kind: "undo", undoes: b.batchId })
  history = { ...history, batches: [a, b, undoB] }
  assert.equal(latestUndoBatch(history)?.batchId, a.batchId, "B 已被撤销,下一个是 A")
  assert.equal(latestRedoBatch(history)?.batchId, undoB.batchId)

  const redoB = batch("20261116T090300-dddd", { kind: "undo", undoes: undoB.batchId })
  history = { ...history, batches: [a, b, undoB, redoB] }
  assert.equal(latestUndoBatch(history)?.batchId, b.batchId, "重做之后 B 又生效")
  assert.equal(latestRedoBatch(history)?.batchId, redoB.batchId)

  const undoB2 = batch("20261116T090400-eeee", { kind: "undo", undoes: b.batchId })
  history = { ...history, batches: [a, b, undoB, redoB, undoB2] }
  assert.equal(latestUndoBatch(history)?.batchId, a.batchId)
  assert.equal(latestRedoBatch(history)?.batchId, undoB2.batchId, "redoB 已被 undoB2 取代")
})

test("面板恢复:现值等于这批写后值才写回;别人改过的点名跳过,不覆盖", () => {
  const record = batch("20261116T090000-aaaa", {
    bindings: [
      panelEntry(),
      panelEntry({ nodeId: "n2", beforeVariable: "v_a", afterVariable: "v_b", canvasBefore: null, canvasAfter: null }),
      panelEntry({ nodeId: "n3" }),
    ],
  })

  const observed = new Map([
    ["n1", { variable: "v_new", canvas: "24px" }],
    ["n2", { variable: "v_someone_else", canvas: null }],
    ["n3", { variable: "v_old", canvas: "16px" }],
  ])

  const plan = planPanelRestore(record, entry => observed.get(entry.nodeId))
  assert.deepEqual(plan.bindings, [{ nodeId: "n1", property: "gap", slot: "vertical", variable: "v_old" }])
  assert.deepEqual(plan.canvas, [{ nodeId: "n1", property: "gap", from: "24px", to: "16px" }])
  assert.equal(plan.skipped.length, 2)
  assert.equal(plan.undoBindings.length, 1)
  // 撤销自己的留底:前 / 后对调
  assert.equal(plan.undoBindings[0].beforeVariable, "v_new")
  assert.equal(plan.undoBindings[0].afterVariable, "v_old")
})

test("第 7 期 面板:同一分量上有别的批次的待合流条目 → 整批拒绝,绑定和画布都不给写", () => {
  const record = batch("20261116T090000-aaaa", { bindings: [panelEntry()] })
  const plan = planPanelRestore(record, () => ({ variable: "v_new", canvas: "24px" }), {
    pendingNow: () => ({ batchId: "20261116T090100-bbbb" }),
  })

  assert.equal(plan.blocked.length, 1)
  assert.match(plan.blocked[0] ?? "", /a newer pending change \(batch 20261116T090100-bbbb\)/)
  assert.deepEqual(plan.bindings, [], "一条绑定都不写")
  assert.deepEqual(plan.canvas, [], "原来那台真机的错:被拒了画布却已经写了")
  assert.deepEqual(plan.undoBindings, [], "被拒的撤销不留底")
})

test("第 7 期 面板:本批自己的待合流条目(还没合流)不算拒绝", () => {
  const record = batch("20261116T090000-aaaa", { bindings: [panelEntry()] })
  const plan = planPanelRestore(record, () => ({ variable: "v_new", canvas: "24px" }), {
    pendingNow: () => ({ batchId: record.batchId }),
  })

  assert.deepEqual(plan.blocked, [])
  assert.deepEqual(plan.bindings, [{ nodeId: "n1", property: "gap", slot: "vertical", variable: "v_old" }])
  assert.deepEqual(plan.canvas, [{ nodeId: "n1", property: "gap", from: "24px", to: "16px" }])
})

test("面板恢复:只有画布变动的条目只比画布;off-page 条目点名跳过", () => {
  const record = batch("20261116T090000-aaaa", {
    bindings: [
      panelEntry({ nodeId: "n1", beforeVariable: null, afterVariable: null, canvasOnly: true }),
      panelEntry({ nodeId: "off", offpage: true }),
    ],
  })
  const plan = planPanelRestore(record, entry =>
    entry.nodeId === "n1" ? { variable: null, canvas: "24px" } : undefined
  )
  assert.deepEqual(plan.bindings, [])
  assert.deepEqual(plan.canvas, [{ nodeId: "n1", property: "gap", from: "24px", to: "16px" }])
  assert.equal(plan.skipped.length, 1)
  assert.match(plan.skipped[0].reason, /off-page/)
})

test("库恢复:面板批次照 CLI 同一套规则(值 / 名称 / 新建 / 删除)", () => {
  const doc = {
    ...emptyDocument(),
    variables: [{ id: "v1", name: "space.card", category: "spacing" as const, values: { "*": 24 } }],
  }
  const record = batch("20261116T090000-aaaa", {
    before: { v1: { name: "space.card", category: "spacing", values: { "*": 16 } } },
    after: { v1: { name: "space.card", category: "spacing", values: { "*": 24 } } },
  })
  const outcome = applyUndo(doc, record)
  assert.equal(outcome.restored.length, 1)
  assert.equal(outcome.doc.variables[0]?.values["*"], 16)
})

test("CLI 能撤面板批次:索引现值等于写后值 → 写反向待合流条目", () => {
  const record = batch("20261116T090000-aaaa", { bindings: [panelEntry()] })
  let index = emptyBindingIndex("test")
  index = setNodeBindings(index, "n1", [{ property: "gap", slot: "vertical", variable: "v_new" }], T)
  const plan = planBindingUndo(record, index, { batchId: "20261116T090100-bbbb", at: T })
  assert.equal(plan.restore.length, 1)
  assert.equal(plan.restore[0]?.variable, "v_old")
  assert.deepEqual(plan.canvas, [{ nodeId: "n1", property: "gap", expected: "24px", next: "16px" }])
  assert.equal(plan.conflicts.length, 0)
  assert.equal(plan.undoBindings.length, 1)
})

test("重做 = 撤销的撤销:把撤销批次的前后对调再撤一次,回到这批之后的值", () => {
  const doc = {
    ...emptyDocument(),
    variables: [{ id: "v1", name: "space.card", category: "spacing" as const, values: { "*": 24 } }],
  }
  const apply = batch("20261116T090000-aaaa", {
    before: { v1: { name: "space.card", category: "spacing", values: { "*": 16 } } },
    after: { v1: { name: "space.card", category: "spacing", values: { "*": 24 } } },
  })
  const undone = applyUndo(doc, apply)
  assert.equal(undone.doc.variables[0]?.values["*"], 16)

  const undoRecord = batch("20261116T090100-bbbb", {
    kind: "undo",
    undoes: apply.batchId,
    before: apply.after,
    after: apply.before,
  })
  const redone = applyUndo(undone.doc, undoRecord)
  assert.equal(redone.doc.variables[0]?.values["*"], 24)
  assert.equal(redone.restored.length, 1)
})

test("F5 回归:未合流批次撤销恢复 beforePending，且纯账本变化也有 Redo 留底", () => {
  const aPending = {
    nodeId: "n1",
    property: "gap" as const,
    slot: "vertical",
    variable: "v_old",
    batchId: "A",
    at: T,
    baseline: null,
  }
  const bPending = {
    nodeId: "n1",
    property: "gap" as const,
    slot: "vertical",
    variable: "v_new",
    batchId: "B",
    at: T,
    baseline: "v_old",
  }
  const record = batch("B", {
    bindings: [
      panelEntry({
        beforeVariable: "v_old",
        afterVariable: "v_new",
        beforePending: aPending,
        afterPending: bPending,
        canvasBefore: "24px",
        canvasAfter: "24px",
      }),
    ],
  })
  const plan = planPanelRestore(record, () => ({ variable: "v_old", canvas: "24px" }), {
    pendingNow: () => bPending,
  })

  assert.deepEqual(plan.blocked, [])
  assert.deepEqual(plan.bindings, [], "节点还是旧值，不重复写绑定")
  assert.deepEqual(plan.pendingRemove, [bPending])
  assert.deepEqual(plan.pendingRestore, [aPending])
  assert.equal(plan.undoBindings.length, 1)
  assert.deepEqual(plan.undoBindings[0].beforePending, bPending)
  assert.deepEqual(plan.undoBindings[0].afterPending, aPending)
  assert.equal(isEmptyBatch({ ...record, bindings: plan.undoBindings }), false, "Redo 目标不能是空批")
})

test("F7 回归:incomplete 批次不进 Undo / Redo 目标", () => {
  const complete = batch("A")
  const incomplete = batch("B", { incomplete: true })
  const history = { ...emptyHistory(), batches: [complete, incomplete] }
  assert.equal(latestUndoBatch(history)?.batchId, "A")
  const undoIncomplete = batch("U", { kind: "undo", undoes: "B", incomplete: true })
  const withUndo = { ...history, batches: [complete, incomplete, undoIncomplete] }
  assert.equal(latestRedoBatch(withUndo), null)
})

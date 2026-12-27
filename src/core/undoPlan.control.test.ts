/**
 * ：控件绑定的撤销计划（CLI undo 复用）。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, setPendingBindings } from "./bindingIndex.ts"
import type { BatchRecord, BindingSnapshot } from "./caliperHistory.ts"
import {
  planBindingUndo,
  planPanelRestore,
  isEmptyBatch,
  latestUndoBatch,
} from "./undoPlan.ts"

const T = "2026-12-02T10:00:00.000Z"
const BATCH = "20261202T100000-abcd"

function record(entry: BindingSnapshot): BatchRecord {
  return {
    version: 1,
    batchId: BATCH,
    projectId: "p",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: ["bind inst control.B_4UPsru0 v2"],
    bindings: [entry],
  }
}

function entry(overrides: Partial<BindingSnapshot> = {}): BindingSnapshot {
  return {
    nodeId: "inst",
    property: "control",
    slot: "B_4UPsru0",
    beforeVariable: "v1",
    afterVariable: "v2",
    beforePending: null,
    afterPending: {
      nodeId: "inst",
      property: "control",
      slot: "B_4UPsru0",
      variable: "v2",
      batchId: BATCH,
      at: T,
    },
    canvasBefore: "64",
    canvasAfter: "48",
    ...overrides,
  }
}

test("控件撤销：条目还在账本 → 删掉并写反向条目；画布写回", () => {
  const batch = entry({ controlType: "number" })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), batch.afterPending ? [batch.afterPending] : [], T)
  const plan = planBindingUndo(record(batch), index, { batchId: "undo-1", at: T })
  assert.equal(plan.blocked.length, 0)
  assert.equal(plan.remove.size, 1)
  assert.deepEqual(plan.restore, [])
  assert.deepEqual(plan.canvas, [
    { nodeId: "inst", property: "control", slot: "B_4UPsru0", expected: "48", next: "64", controlType: "number" },
  ])
})

test("S6 回归：旧历史缺 controlType 时不按值猜，画布跳过并点名", () => {
  const batch = entry({ canvasAfter: "1e+21", canvasBefore: "1e-7" })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), batch.afterPending ? [batch.afterPending] : [], T)
  const plan = planBindingUndo(record(batch), index, { batchId: "undo-1", at: T })
  // 绑定照常撤销，但画布不写 —— 不能因为值像数字就当成 number。
  assert.equal(plan.remove.size, 1)
  assert.deepEqual(plan.canvas, [])
  assert.equal(plan.skipped.some(line => line.includes("no control type")), true)
})

test("控件撤销：已合流 → 按索引现值写反向待合流条目", () => {
  const batch = entry()
  const index = { ...emptyBindingIndex("9.9.9"), nodes: { inst: { "control.B_4UPsru0": ["v2"] } } }
  const plan = planBindingUndo(record(batch), index, { batchId: "undo-1", at: T })
  assert.equal(plan.restore.length, 1)
  assert.equal(plan.restore[0]?.property, "control")
  assert.equal(plan.restore[0]?.slot, "B_4UPsru0")
  assert.equal(plan.restore[0]?.variable, "v1")
  assert.equal(plan.restore[0]?.baseline, "v2")
})

test("控件撤销：被后来的人改过 → 不写绑定，只点名 conflict", () => {
  const batch = entry()
  const index = { ...emptyBindingIndex("9.9.9"), nodes: { inst: { "control.B_4UPsru0": ["v_human"] } } }
  const plan = planBindingUndo(record(batch), index, { batchId: "undo-1", at: T })
  assert.equal(plan.restore.length, 0)
  assert.equal(plan.conflicts.length, 1)
  assert.match(plan.conflicts[0] ?? "", /control\.B_4UPsru0/)
})

test("控件撤销：继承副本写回值，但点名「显式覆盖不能删除」", () => {
  const batch = entry({ controlSameAsMain: true })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), batch.afterPending ? [batch.afterPending] : [], T)
  const plan = planBindingUndo(record(batch), index, { batchId: "undo-1", at: T })
  assert.equal(plan.notes.length, 1)
  assert.match(plan.notes[0] ?? "", /explicit override/)
})

test("t-qr56c P1:same-as-main 跳写副本也逐副本撤销 / 重做画布与绑定", () => {
  /** 一批 bind：主实例与副本都留下前后值；副本写前后值与主图层相同（跳写） */
  const copy = entry({
    nodeId: "inst-copy",
    canvasBefore: "64",
    canvasAfter: "48",
    controlSameAsMain: true,
    controlType: "number",
    afterPending: {
      nodeId: "inst-copy",
      property: "control",
      slot: "B_4UPsru0",
      variable: "v2",
      batchId: BATCH,
      at: T,
    },
  })
  const main = entry({ controlType: "number" })
  const batch: BatchRecord = { ...record(main), bindings: [main, copy] }
  const index = setPendingBindings(
    emptyBindingIndex("9.9.9"),
    [main.afterPending!, copy.afterPending!],
    T
  )

  const plan = planBindingUndo(batch, index, { batchId: "undo-1", at: T })
  assert.equal(plan.blocked.length, 0)
  assert.deepEqual(
    plan.canvas.map(item => [item.nodeId, item.expected, item.next, item.controlType]),
    [
      ["inst", "48", "64", "number"],
      ["inst-copy", "48", "64", "number"],
    ],
    "主实例和跳写副本都要恢复画布，不只主实例"
  )
  // 副本写前后值相同 → 撤销要提示「可能仍是显式覆盖」
  assert.equal(plan.notes.filter(note => note.includes("explicit override")).length, 1)

  // 面板同一条规则：观察到的现值 / 绑定都还是这批写后的状态 → 逐副本恢复
  const observed = () => ({ variable: "v2", canvas: "48" })
  // 面板：这批已经合进节点（账本没有本批条目），按节点现值逐副本恢复
  const panel = planPanelRestore(batch, observed)
  assert.deepEqual(
    panel.bindings.map(item => [item.nodeId, item.variable]),
    [
      ["inst", "v1"],
      ["inst-copy", "v1"],
    ]
  )
  assert.deepEqual(
    panel.canvas.map(item => [item.nodeId, item.from, item.to]),
    [
      ["inst", "48", "64"],
      ["inst-copy", "48", "64"],
    ]
  )
  assert.equal(panel.undoBindings.length, 2, "Redo 也要有副本的留底")

  // Shift+Cmd+Z：撤销批的留底对调后，逐副本写回 48 并重新绑定 v2
  const undoBatch: BatchRecord = {
    ...record(panel.undoBindings[0]!),
    batchId: "undo-1",
    kind: "undo",
    undoes: BATCH,
    bindings: panel.undoBindings,
  }
  const redo = planPanelRestore(
    undoBatch,
    () => ({ variable: "v1", canvas: "64" }),
    {}
  )
  assert.deepEqual(
    redo.canvas.map(item => [item.nodeId, item.from, item.to]),
    [
      ["inst", "64", "48"],
      ["inst-copy", "64", "48"],
    ],
    "重做要逐副本写回这批的值"
  )
  assert.deepEqual(
    redo.bindings.map(item => [item.nodeId, item.variable]),
    [
      ["inst", "v2"],
      ["inst-copy", "v2"],
    ]
  )
})

test("E3 回归:skipEmpty 跳过空批,Cmd+Z 不再卡在同一目标", () => {
  const emptyApply: BatchRecord = {
    version: 1,
    batchId: "20261202T100000-0000",
    projectId: "p1",
    createdAt: "2026-12-02T10:00:00.000Z",
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: ["bind inst1 control.B_4UPsru0 v_ctl"],
  }
  const realApply: BatchRecord = {
    ...emptyApply,
    batchId: "20261202T095000-0000",
    operations: ["bind n1 gap.vertical v_agent"],
    bindings: [
      {
        nodeId: "n1",
        property: "gap",
        slot: "vertical",
        beforeVariable: null,
        afterVariable: "v_agent",
        beforePending: null,
        afterPending: {
          nodeId: "n1",
          property: "gap",
          slot: "vertical",
          variable: "v_agent",
          batchId: "20261202T095000-0000",
          at: "2026-12-02T09:50:00.000Z",
        },
        canvasBefore: "8px",
        canvasAfter: "12px",
      },
    ],
  }
  const history = { batches: [realApply, emptyApply] }

  // 不跳过:选中空批(撤它没有任何效果 → 卡死路径)
  assert.equal(latestUndoBatch(history)?.batchId, "20261202T100000-0000")
  // 跳过空批:选中真正有内容的那批
  assert.equal(latestUndoBatch(history, { skipEmpty: true })?.batchId, "20261202T095000-0000")
  // 空判本身
  assert.equal(isEmptyBatch(emptyApply), true)
  assert.equal(isEmptyBatch(realApply), false)
})

/**
 * 第 3c-fix 期:C 线 —— 同一图层同批绑多个属性时的画布留底与撤销。
 *
 * 覆盖:留底按「节点 + 属性」取画布前/后值;同一属性多个分量(gap.vertical /
 * gap.horizontal)共用一份画布值时,撤销只恢复一次、恢复成整批前的原值。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  emptyBindingIndex,
  setPendingBindings,
  type PendingBinding,
} from "../../src/core/bindingIndex.ts"
import { bindingSnapshotsFor, planBindingUndo } from "./bindFlow.ts"
import type { BindPlan } from "./bind.ts"
import type { BatchRecord } from "./history.ts"

const BATCH = "20261111T101530-ab12"
const T = "2026-11-11T10:15:30.000Z"

function pending(overrides: Partial<PendingBinding>): PendingBinding {
  return {
    nodeId: "n1",
    property: "gap",
    slot: "vertical",
    variable: "v_gap",
    batchId: BATCH,
    at: T,
    ...overrides,
  }
}

function plan(items: {
  pending: PendingBinding[]
  canvas: {
    property: "gap" | "padding"
    slot: string
    current: string
    next: string
    px: number
  }[]
}): BindPlan {
  return {
    pending: items.pending,
    canvas: items.canvas.map(item => ({
      nodeId: "n1",
      name: "Card",
      breakpointName: "Desktop",
      breakpointId: "desktop",
      property: item.property,
      current: item.current,
      next: item.next,
      px: item.px,
    })),
    skipped: [],
    notes: [],
  }
}

function record(bindings: BatchRecord["bindings"]): BatchRecord {
  return {
    version: 1,
    batchId: BATCH,
    projectId: "proj_test",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [],
    bindings,
  }
}

test("留底:同一节点同批绑 gap 和 padding,各拿各的画布前/后值", () => {
  const work = plan({
    pending: [
      pending({ property: "gap", slot: "vertical", variable: "v_gap" }),
      pending({ property: "padding", slot: "top", variable: "v_pad" }),
    ],
    canvas: [
      { property: "gap", slot: "vertical", current: "30px 30px", next: "40px 30px", px: 40 },
      { property: "padding", slot: "top", current: "0px", next: "8px 0px 0px 0px", px: 8 },
    ],
  })

  const snapshots = bindingSnapshotsFor(work, emptyBindingIndex("9.9.9"))

  assert.deepEqual(
    snapshots.map(item => [item.property, item.canvasBefore, item.canvasAfter]),
    [
      ["gap", "30px 30px", "40px 30px"],
      ["padding", "0px", "8px 0px 0px 0px"],
    ],
    "只按节点找会拿到同一节点的另一份画布值"
  )
})

test("撤销:两个属性各还原各的画布前值", () => {
  const work = plan({
    pending: [
      pending({ property: "gap", slot: "vertical", variable: "v_gap" }),
      pending({ property: "padding", slot: "top", variable: "v_pad" }),
    ],
    canvas: [
      { property: "gap", slot: "vertical", current: "30px 30px", next: "40px 30px", px: 40 },
      { property: "padding", slot: "top", current: "0px", next: "8px 0px 0px 0px", px: 8 },
    ],
  })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), work.pending, T)
  const undo = planBindingUndo(record(bindingSnapshotsFor(work, index)), index)

  assert.deepEqual(
    undo.canvas.map(item => [item.property, item.expected, item.next]),
    [
      ["gap", "40px 30px", "30px 30px"],
      ["padding", "8px 0px 0px 0px", "0px"],
    ]
  )
})

test("撤销:同一属性多个分量共用画布值,只恢复一次,写整批前的原值", () => {
  // 同一批的两次操作是两个 prepareBind(各写一个分量),留底拼在一起
  const vertical = pending({ slot: "vertical", variable: "v_gap" })
  const horizontal = pending({ slot: "horizontal", variable: "v_gap" })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), [vertical, horizontal], T)
  const undo = planBindingUndo(
    record([
      {
        nodeId: "n1",
        property: "gap",
        slot: "vertical",
        beforeVariable: null,
        afterVariable: "v_gap",
        beforePending: null,
        afterPending: vertical,
        canvasBefore: "30px 30px",
        canvasAfter: "40px 30px",
      },
      {
        nodeId: "n1",
        property: "gap",
        slot: "horizontal",
        beforeVariable: null,
        afterVariable: "v_gap",
        beforePending: null,
        afterPending: horizontal,
        canvasBefore: "30px 30px",
        canvasAfter: "40px 50px",
      },
    ]),
    index
  )

  assert.equal(undo.canvas.length, 1, "同一节点同一属性整批只写一次画布")
  assert.deepEqual(undo.canvas[0], {
    nodeId: "n1",
    property: "gap",
    expected: "40px 50px",
    next: "30px 30px",
  })
})

test("第 4a 期:sync 批次撤销只按画布值恢复,不碰账本", () => {
  const undo = planBindingUndo(
    record([
      {
        nodeId: "n1",
        property: "gap",
        slot: "*",
        beforeVariable: null,
        afterVariable: null,
        beforePending: null,
        afterPending: null,
        canvasBefore: "30px 30px",
        canvasAfter: "24px 30px",
        canvasOnly: true,
      },
    ]),
    emptyBindingIndex("9.9.9")
  )

  assert.equal(undo.remove.size, 0)
  assert.equal(undo.skipped.length, 0, "没有待合流条目可跳过")
  assert.deepEqual(undo.canvas, [
    { nodeId: "n1", property: "gap", expected: "24px 30px", next: "30px 30px" },
  ])
})

// ─────────────────────────────────────────────────────────────
// 第 4d 期:面板合流之后也能撤销(按索引现值判断)
// ─────────────────────────────────────────────────────────────

const UNDO_BATCH = "20261116T090000-cd34"

function mergedRecord(options: {
  beforeVariable?: string | null
  afterVariable?: string | null
  canvasBefore?: string | null
  canvasAfter?: string | null
  offpage?: boolean
} = {}): BatchRecord {
  const afterVariable = options.afterVariable === undefined ? "v_gap" : options.afterVariable
  return record([
    {
      nodeId: "n1",
      property: "gap",
      slot: "vertical",
      beforeVariable: options.beforeVariable === undefined ? null : options.beforeVariable,
      afterVariable,
      beforePending: null,
      afterPending: pending({ variable: afterVariable }),
      canvasBefore: options.canvasBefore === undefined ? "30px 30px" : options.canvasBefore,
      canvasAfter: options.canvasAfter === undefined ? "40px 30px" : options.canvasAfter,
      ...(options.offpage ? { offpage: true as const } : {}),
    },
  ])
}

/** 索引:某分量现在绑着 variable(没有待合流条目)= 面板已合流 */
function mergedIndex(variable: string | null): ReturnType<typeof emptyBindingIndex> {
  return {
    ...emptyBindingIndex("9.9.9"),
    nodes: variable === null ? {} : { n1: { gap: [variable] } },
  }
}

test("第 4d 期 A:已合流且没人改过 → 写反向条目(变量回批前,基线是这批写入的值)", () => {
  const undo = planBindingUndo(mergedRecord(), mergedIndex("v_gap"), { batchId: UNDO_BATCH, at: T })

  assert.deepEqual(
    undo.restore.map(entry => [entry.nodeId, entry.property, entry.slot, entry.variable, entry.baseline, entry.batchId]),
    [["n1", "gap", "vertical", null, "v_gap", UNDO_BATCH]]
  )
  assert.equal(undo.remove.size, 0, "账本里没有可认领的条目")
  assert.deepEqual(undo.conflicts, [])
  assert.deepEqual(undo.canvas, [{ nodeId: "n1", property: "gap", expected: "40px 30px", next: "30px 30px" }])
})

test("第 4d 期 A:已合流但后来被人改过 → conflict,不写,画布照样恢复", () => {
  const undo = planBindingUndo(mergedRecord(), mergedIndex("v_other"), { batchId: UNDO_BATCH, at: T })

  assert.deepEqual(undo.restore, [], "不覆盖后来的绑定")
  assert.equal(undo.remove.size, 0)
  assert.equal(undo.conflicts.length, 1)
  assert.match(undo.conflicts[0] ?? "", /now v_other/)
  assert.deepEqual(undo.canvas, [{ nodeId: "n1", property: "gap", expected: "40px 30px", next: "30px 30px" }])
})

test("第 4d 期 A:未合流 → 删掉本批条目,账本里没有反向条目", () => {
  const after = pending({ variable: "v_gap" })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), [after], T)
  const undo = planBindingUndo(mergedRecord(), index, { batchId: UNDO_BATCH, at: T })

  assert.deepEqual([...undo.remove], ["n1\u0000gap\u0000vertical"])
  assert.deepEqual(undo.restore, [])
  assert.deepEqual(undo.conflicts, [])
})

test("第 7 期:后来的批次在同一分量留了新条目 → 整批拒绝,画布也不写", () => {
  const later = pending({ variable: "v_later", batchId: "20261115T090000-ffff" })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), [later], T)
  const undo = planBindingUndo(mergedRecord(), index, { batchId: UNDO_BATCH, at: T })

  assert.deepEqual(undo.restore, [])
  assert.equal(undo.remove.size, 0)
  assert.equal(undo.conflicts.length, 0, "整批拒绝不是「部分 conflict」")
  assert.equal(undo.blocked.length, 1)
  assert.match(undo.blocked[0] ?? "", /a newer pending change \(batch 20261115T090000-ffff\)/)
  assert.deepEqual(undo.canvas, [], "被拒时不写画布(这才是原来那台真机的错)")
  assert.deepEqual(undo.offpage, [])
  assert.deepEqual(undo.undoBindings, [], "被拒的撤销不留底")
})

test("第 7 期:部分分量被人改过不算整批拒绝,其余照写、画布也照恢复", () => {
  const record = mergedRecord()
  // 同一批的另一条留底:另一节点,已经合流且没人动过
  record.bindings = [
    ...(record.bindings ?? []),
    {
      nodeId: "n9",
      property: "gap",
      slot: "vertical",
      beforeVariable: null,
      afterVariable: "v_gap",
      beforePending: null,
      afterPending: pending({ nodeId: "n9", variable: "v_gap" }),
      canvasBefore: "8px 8px",
      canvasAfter: "12px 8px",
    },
  ]
  const index = {
    ...mergedIndex("v_other"),
    nodes: { ...mergedIndex("v_other").nodes, n9: { gap: ["v_gap"] } },
  }

  const undo = planBindingUndo(record, index, { batchId: UNDO_BATCH, at: T })
  assert.equal(undo.blocked.length, 0)
  assert.equal(undo.conflicts.length, 1, "n1 被人改过:点名跳过")
  assert.deepEqual(
    undo.restore.map(entry => [entry.nodeId, entry.variable]),
    [["n9", null]],
    "n1 不写反向条目,n9 照写"
  )
  assert.deepEqual(
    undo.canvas.map(item => [item.nodeId, item.expected, item.next]),
    [
      ["n1", "40px 30px", "30px 30px"],
      ["n9", "12px 8px", "8px 8px"],
    ],
    "画布恢复和账本能否认领无关(4d B):被改过的 n1 也按现值恢复"
  )
})

test("第 4d 期 B:画布前值是 null(纯绑定批次)不碰画布", () => {
  const undo = planBindingUndo(mergedRecord({ canvasBefore: null, canvasAfter: null }), mergedIndex("v_gap"))

  assert.equal(undo.restore.length, 1)
  assert.deepEqual(undo.canvas, [])
})

test("第 4d 期 B:已合流的 off-page 绑定 → 反向条目 + 反向 MCP 程序", () => {
  const undo = planBindingUndo(mergedRecord({ offpage: true }), mergedIndex("v_gap"), { batchId: UNDO_BATCH })

  assert.equal(undo.restore.length, 1)
  assert.deepEqual(undo.canvas, [])
  assert.deepEqual(undo.offpage, [{ nodeId: "n1", property: "gap", expected: "40px 30px", next: "30px 30px" }])
})

test("第 4d 期:撤销的留底前后对调,undo 的 undo 把绑定推回这批之后的状态", () => {
  const after = pending({ variable: "v_gap" })
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), [after], T)

  const first = planBindingUndo(mergedRecord(), index, { batchId: UNDO_BATCH, at: T })
  assert.deepEqual([...first.remove], ["n1\u0000gap\u0000vertical"])
  assert.deepEqual(
    first.undoBindings.map(item => [item.beforeVariable, item.afterVariable, item.beforePending?.variable ?? "<none>"]),
    [["v_gap", null, "v_gap"]]
  )

  // 撤销批次(用把它自己的留底)再撤一次:账本已空、索引回到没有绑定
  const undone: BatchRecord = { ...record(first.undoBindings), kind: "undo", batchId: UNDO_BATCH, undoes: BATCH }
  const second = planBindingUndo(undone, mergedIndex(null), { batchId: "20261116T090100-ef56", at: T })
  assert.deepEqual(
    second.restore.map(entry => [entry.variable, entry.baseline]),
    [["v_gap", null]]
  )
  assert.deepEqual(second.canvas, [{ nodeId: "n1", property: "gap", expected: "30px 30px", next: "40px 30px" }])
})

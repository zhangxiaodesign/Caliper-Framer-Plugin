/**
 * F1 回归：面板必须同时比较固定账本与控件账本，纯控件变更也要叫醒合流。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, serializeBindingIndex } from "../core/bindingIndex.ts"
import { pendingMergeDecision } from "./pendingMergeGate.ts"

const VERSION = "0.0.0-test"

function ledger(pending: { nodeId: string; property: "gap" | "control"; slot: string; variable: string; batchId: string; at: string }[]): string {
  return serializeBindingIndex({ ...emptyBindingIndex(VERSION), pending })
}

const controlPending = {
  nodeId: "inst",
  property: "control" as const,
  slot: "B_4UPsru0",
  variable: "v_gap",
  batchId: "20261202T100000-aaaa",
  at: "2026-12-02T10:00:00.000Z",
}

test("F1 回归:只有控件账本变了也算变化，并按两本账合计调度合流", () => {
  const fixed = ledger([])
  const before = { index: fixed, controlIndex: null }
  const after = { index: fixed, controlIndex: ledger([controlPending]) }

  const decision = pendingMergeDecision(before, after, VERSION)
  assert.equal(decision.changed, true)
  assert.equal(decision.waiting, 1)
  assert.equal(decision.shouldMerge, true)
})

test("F1 回归:两本账都没变且没有待合流条目时不打扰", () => {
  const fixed = ledger([])
  const control = ledger([])
  const decision = pendingMergeDecision(
    { index: fixed, controlIndex: control },
    { index: fixed, controlIndex: control },
    VERSION
  )
  assert.equal(decision.changed, false)
  assert.equal(decision.waiting, 0)
  assert.equal(decision.shouldMerge, false)
})

test("F1 回归:固定账本与控件账本的待合流条目一起计数", () => {
  const fixed = ledger([
    { nodeId: "n1", property: "gap", slot: "vertical", variable: "v1", batchId: "a", at: "2026-12-02T10:00:00.000Z" },
  ])
  const control = ledger([controlPending])
  const decision = pendingMergeDecision(
    { index: null, controlIndex: null },
    { index: fixed, controlIndex: control },
    VERSION
  )
  assert.equal(decision.changed, true)
  assert.equal(decision.waiting, 2)
  assert.equal(decision.shouldMerge, true)
})

test("F1 回归:只有派生索引刷新（没有待合流条目）不排合流", () => {
  const before = { index: ledger([]), controlIndex: ledger([]) }
  const after = {
    index: serializeBindingIndex({
      ...emptyBindingIndex(VERSION),
      updatedAt: "2026-12-02T10:00:00.000Z",
      fullScanAt: "2026-12-02T10:00:00.000Z",
    }),
    controlIndex: ledger([]),
  }
  const decision = pendingMergeDecision(before, after, VERSION)
  assert.equal(decision.changed, true)
  assert.equal(decision.waiting, 0)
  assert.equal(decision.shouldMerge, false)
})

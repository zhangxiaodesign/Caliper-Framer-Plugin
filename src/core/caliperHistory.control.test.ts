/**
 * 复核回归(C1/C2 + E2 的两史合并):历史往返保留 controlSameAsMain 与 baseline;
 * 主/控两份历史按批次合并时 bindings 求并、库 before/after 以主历史为准。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  appendBatch,
  emptyHistory,
  mergeHistoryBatches,
  parseHistory,
  serializeHistory,
  type BatchRecord,
  type BindingSnapshot,
} from "./caliperHistory.ts"

const T = "2026-12-02T10:00:00.000Z"

function snapshot(overrides: Partial<BindingSnapshot> = {}): BindingSnapshot {
  return {
    nodeId: "inst1",
    property: "control",
    slot: "B_4UPsru0",
    beforeVariable: null,
    afterVariable: "v_ctl",
    beforePending: null,
    afterPending: {
      nodeId: "inst1",
      property: "control",
      slot: "B_4UPsru0",
      variable: "v_ctl",
      batchId: "20261202T100000-0000",
      at: T,
      baseline: null,
    },
    canvasBefore: "60",
    canvasAfter: "64",
    ...overrides,
  }
}

function batch(batchId: string, bindings: BindingSnapshot[], overrides: Partial<BatchRecord> = {}): BatchRecord {
  return {
    version: 1,
    batchId,
    projectId: "p1",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [`op ${batchId}`],
    bindings,
    ...overrides,
  }
}

test("C1 回归:controlSameAsMain 历史往返不丢(撤销提示的依据)", () => {
  const text = serializeHistory(
    appendBatch(emptyHistory(T), batch("20261202T100000-0000", [snapshot({ controlSameAsMain: true })]), {
      updatedAt: T,
    }).history
  )
  const back = parseHistory(text)
  const restored = back.batches[0]?.bindings?.[0]
  assert.equal(restored?.controlSameAsMain, true)
})

test("C2 回归:pending 的 baseline 历史往返不丢(「人也改过」判据)", () => {
  const withBaseline = snapshot({
    afterPending: {
      nodeId: "inst1",
      property: "control",
      slot: "B_4UPsru0",
      variable: "v_ctl",
      batchId: "20261202T100000-0000",
      at: T,
      baseline: "v_old",
    },
  })
  const text = serializeHistory(
    appendBatch(emptyHistory(T), batch("20261202T100000-0000", [withBaseline]), { updatedAt: T }).history
  )
  const back = parseHistory(text)
  assert.equal(back.batches[0]?.bindings?.[0]?.afterPending?.baseline, "v_old")
})

test("E2 回归:两史合并 —— 同批次 bindings 求并、before/after 以主历史为准,纯控件批也能被看见", () => {
  const main = appendBatch(
    emptyHistory(T),
    batch("20261202T100000-0000", [], {
      before: { "spacing.gap": { name: "gap", category: "spacing", values: { "*": 8 } } },
      after: { "spacing.gap": { name: "gap", category: "spacing", values: { "*": 12 } } },
    }),
    { updatedAt: T }
  ).history
  const control = appendBatch(
    emptyHistory(T),
    batch("20261202T100000-0000", [snapshot()], { before: {}, after: {} }),
    { updatedAt: T }
  ).history
  const controlOnly = appendBatch(
    emptyHistory(T),
    batch("20261202T100100-1111", [snapshot({ nodeId: "inst2" })], { before: {}, after: {} }),
    { updatedAt: T }
  ).history

  const merged = mergeHistoryBatches(main, control)
  assert.equal(merged.length, 1)
  assert.equal(merged[0]?.bindings?.length, 1)
  assert.equal(merged[0]?.bindings?.[0]?.property, "control")
  // 库 before/after 以主历史为准
  assert.equal(Object.keys(merged[0]?.before ?? {}).length, 1)

  const withPureControl = mergeHistoryBatches(main, controlOnly)
  assert.equal(withPureControl.length, 2)
  const pure = withPureControl.find(item => item.batchId === "20261202T100100-1111")
  assert.equal(pure?.bindings?.[0]?.nodeId, "inst2")
})

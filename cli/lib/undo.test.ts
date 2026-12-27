import { test } from "node:test"
import assert from "node:assert/strict"

import { applyUndo } from "./undo.ts"
import type { BatchRecord } from "./history.ts"
import type { CaliperDocument, VariableValue } from "../../src/core/types.ts"
import { emptyDocument } from "../../src/core/types.ts"

function record(overrides: Partial<BatchRecord> = {}): BatchRecord {
  return {
    version: 1,
    batchId: "20261111T101530-ab12",
    projectId: "p",
    createdAt: "2026-11-11T00:00:00.000Z",
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 1,
    before: { v_1: { name: "space.card", category: "spacing", values: { "*": 16 } } },
    after: { v_1: { name: "space.card", category: "spacing", values: { "*": 24 } } },
    operations: ["variables.set v_1"],
    ...overrides,
  }
}

function doc(values: Record<string, VariableValue> = { "*": 24 }, name = "space.card"): CaliperDocument {
  return {
    ...emptyDocument(),
    variables: [{ id: "v_1", name, category: "spacing", values }],
  }
}

test("恢复这批写过的值", () => {
  const outcome = applyUndo(doc(), record())
  assert.deepEqual(outcome.doc.variables[0]?.values, { "*": 16 })
  assert.deepEqual(outcome.changes, [
    { op: "undo", variableId: "v_1", variableName: "space.card", breakpoint: "*", from: 24, to: 16 },
  ])
  assert.deepEqual(outcome.restored, ["v_1"])
})

test("之后被改过就跳过并列出", () => {
  const outcome = applyUndo(doc({ "*": 32 }), record())
  assert.deepEqual(outcome.doc.variables[0]?.values, { "*": 32 })
  assert.equal(outcome.changes.length, 0)
  assert.equal(outcome.skipped[0]?.reason, "changed after this batch")
  assert.match(outcome.notes.join(" "), /Nothing was restored/)
})

test("这批新建的 variable:仍是写入后的值才删,并进退休名单", () => {
  const creation = record({
    before: { v_9: null },
    after: { v_9: { name: "space.new", category: "spacing", values: { "*": 4 } } },
  })
  const current: CaliperDocument = {
    ...emptyDocument(),
    variables: [{ id: "v_9", name: "space.new", category: "spacing", values: { "*": 4 } }],
  }
  const outcome = applyUndo(current, creation)
  assert.deepEqual(outcome.doc.variables, [])
  assert.equal(outcome.removed[0], "v_9")
  assert.ok((outcome.doc.retired ?? []).some(entry => entry.id === "v_9"))
})

test("这批删掉的 variable:恢复回来,并从退休名单移除", () => {
  const deletion = record({
    before: { v_1: { name: "space.card", category: "spacing", values: { "*": 16 } } },
    after: { v_1: null },
  })
  const current: CaliperDocument = {
    ...emptyDocument(),
    variables: [],
    retired: [{ id: "v_1", name: "space.card", category: "spacing" }],
  }
  const outcome = applyUndo(current, deletion)
  assert.deepEqual(outcome.doc.variables[0]?.values, { "*": 16 })
  assert.deepEqual(outcome.doc.retired, [])
})

test("名字也一起恢复", () => {
  const renamed = record({
    before: { v_1: { name: "space.old", category: "spacing", values: { "*": 24 } } },
    after: { v_1: { name: "space.new", category: "spacing", values: { "*": 24 } } },
  })
  const outcome = applyUndo(doc({ "*": 24 }, "space.new"), renamed)
  assert.equal(outcome.doc.variables[0]?.name, "space.old")
  assert.deepEqual(outcome.renames, [{ variableId: "v_1", from: "space.new", to: "space.old", reason: "requested" }])
})

test("刻度规则也恢复;之后被改过就跳过", () => {
  const scaled = record({
    before: { v_1: null },
    after: { v_1: null },
    scaleBefore: { base: 4 },
    scaleAfter: { base: 8 },
  })
  const restored = applyUndo({ ...doc(), scale: { base: 8 } }, scaled)
  assert.deepEqual(restored.doc.scale, { base: 4 })

  const skipped = applyUndo({ ...doc(), scale: { base: 6 } }, scaled)
  assert.deepEqual(skipped.doc.scale, { base: 6 })
  assert.equal(skipped.skipped[0]?.reason, "scale rule changed after this batch")
})

test("撤销不改入参", () => {
  const before = doc()
  const snapshot = JSON.stringify(before)
  applyUndo(before, record())
  assert.equal(JSON.stringify(before), snapshot)
})

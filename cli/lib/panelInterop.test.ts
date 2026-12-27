import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, setNodeBindings } from "../../src/core/bindingIndex.ts"
import { emptyHistory, serializeHistory, type BatchRecord } from "./history.ts"
import { parseHistory } from "./history.ts"
import { applyUndo } from "./undo.ts"
import { applyBindingUndoToIndex, planBindingUndo } from "./bindFlow.ts"
import { emptyDocument } from "../../src/core/types.ts"
import { CliError } from "./errors.ts"

const T = "2026-11-16T09:00:00.000Z"

function panelRecord(extra: Partial<BatchRecord> = {}): BatchRecord {
  return {
    version: 1,
    batchId: "20261116T090000-abcd",
    projectId: "proj",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 1,
    revisionAfter: 2,
    before: { v1: { name: "space.card", category: "spacing", values: { "*": 16 } } },
    after: { v1: { name: "space.card", category: "spacing", values: { "*": 24 } } },
    operations: ["variables.set v1"],
    bindings: [
      {
        nodeId: "n1",
        property: "gap",
        slot: "vertical",
        beforeVariable: "v_old",
        afterVariable: "v1",
        beforePending: null,
        afterPending: null,
        canvasBefore: "16px",
        canvasAfter: "24px",
        panel: true,
      },
    ],
    source: "panel",
    ...extra,
  }
}

test("CLI 读面板写的历史:来源、面板条目、变量前后值都认", () => {
  const parsed = parseHistory(serializeHistory({ ...emptyHistory(), batches: [panelRecord()] }))
  const record = parsed.batches[0]
  assert.equal(record?.source, "panel")
  assert.equal(record?.bindings?.[0]?.panel, true)
  assert.equal(record?.bindings?.[0]?.beforeVariable, "v_old")
})

test("旧文件没有面板字段照常读;坏条目仍然报 HISTORY_INVALID", () => {
  const legacy = {
    ...panelRecord(),
    source: undefined,
    bindings: [
      {
        nodeId: "n1",
        property: "gap",
        slot: "vertical",
        beforeVariable: "v_old",
        afterVariable: "v1",
        beforePending: null,
        afterPending: { nodeId: "n1", property: "gap", slot: "vertical", variable: "v1", batchId: "x", at: T },
        canvasBefore: "16px",
        canvasAfter: "24px",
      },
    ],
  }
  const parsed = parseHistory(serializeHistory({ ...emptyHistory(), batches: [legacy as BatchRecord] }))
  assert.equal(parsed.batches[0]?.source, undefined)
  assert.equal(parsed.batches[0]?.bindings?.[0]?.panel, undefined)

  const broken = serializeHistory({
    ...emptyHistory(),
    batches: [{ ...panelRecord(), bindings: [{ nodeId: "n1", property: "gap", slot: "vertical", beforeVariable: null, afterVariable: null, beforePending: null, afterPending: null, canvasBefore: null, canvasAfter: null }] }],
  })
  assert.throws(
    () => parseHistory(broken),
    (error: unknown) => error instanceof CliError && error.code === "HISTORY_INVALID"
  )
})

test("CLI undo 撤面板批次:库回到之前的值,绑定写反向待合流条目", () => {
  const record = panelRecord()
  const doc = {
    ...emptyDocument(),
    variables: [{ id: "v1", name: "space.card", category: "spacing" as const, values: { "*": 24 } }],
  }
  const outcome = applyUndo(doc, record)
  assert.equal(outcome.restored.length, 1)
  assert.equal(outcome.doc.variables[0]?.values["*"], 16)

  let index = emptyBindingIndex("test")
  index = setNodeBindings(index, "n1", [{ property: "gap", slot: "vertical", variable: "v1" }], T)
  const plan = planBindingUndo(record, index, { batchId: "20261116T090100-efgh", at: T })
  assert.equal(plan.conflicts.length, 0)
  assert.equal(plan.restore.length, 1)
  assert.equal(plan.restore[0]?.variable, "v_old")
  assert.deepEqual(plan.canvas, [{ nodeId: "n1", property: "gap", expected: "24px", next: "16px" }])

  const applied = applyBindingUndoToIndex(index, plan, T)
  const pending = applied.index.pending ?? []
  assert.equal(pending.length, 1)
  assert.equal(pending[0]?.variable, "v_old")
  assert.equal(pending[0]?.baseline, "v1")
})

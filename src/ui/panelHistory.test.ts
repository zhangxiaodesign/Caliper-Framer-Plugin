import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyDocument } from "../core/types.ts"
import { buildPanelBatchRecord, collectBindingChanges, type NodeCapture } from "./panelHistory.ts"
import { emptyHistory, parseHistory, serializeHistory } from "../core/caliperHistory.ts"

function capture(
  entries: {
    id: string
    canvas?: Record<string, string | null>
    bindings?: { property: string; slot: string; variable: string }[]
  }[]
): NodeCapture {
  return new Map(entries.map(entry => [entry.id, { id: entry.id, canvas: entry.canvas ?? {}, bindings: entry.bindings ?? [] }]))
}

test("绑定留底:只收真正变了的节点 / 属性 / 分量,画布值前后都带上", () => {
  const before = capture([
    { id: "n1", canvas: { gap: "16px" }, bindings: [{ property: "gap", slot: "vertical", variable: "v_old" }] },
    { id: "n2", canvas: { gap: "8px" } },
  ])
  const after = capture([
    { id: "n1", canvas: { gap: "24px" }, bindings: [{ property: "gap", slot: "vertical", variable: "v_new" }] },
    { id: "n2", canvas: { gap: "8px" } },
  ])
  const entries = collectBindingChanges(before, after)
  assert.equal(entries.length, 1)
  const entry = entries[0]
  assert.equal(entry.nodeId, "n1")
  assert.equal(entry.beforeVariable, "v_old")
  assert.equal(entry.afterVariable, "v_new")
  assert.equal(entry.canvasBefore, "16px")
  assert.equal(entry.canvasAfter, "24px")
  assert.equal(entry.panel, true)
  assert.equal(entry.canvasOnly, undefined)
})

test("绑定留底:只有画布变动的分量标 canvasOnly(撤销时只比画布,不碰账本)", () => {
  const before = capture([{ id: "n1", canvas: { padding: "4px" } }])
  const after = capture([{ id: "n1", canvas: { padding: "8px" } }])
  const entries = collectBindingChanges(before, after)
  assert.ok(entries.length >= 1)
  for (const entry of entries) {
    assert.equal(entry.canvasOnly, true)
    assert.equal(entry.beforeVariable, null)
    assert.equal(entry.afterVariable, null)
  }
})

test("一批的记录格式和 CLI 一致:来源 panel、变量前后值、没变就不写批次", () => {
  const beforeDoc = emptyDocument()
  const afterDoc = {
    ...beforeDoc,
    variables: [{ id: "v1", name: "space.card", category: "spacing" as const, values: { "*": 24 } }],
    revision: 2,
  }
  const record = buildPanelBatchRecord({
    batchId: "20261116T090000-abcd",
    projectId: "proj-1",
    createdAt: "2026-11-16T09:00:00.000Z",
    operations: ["variables.create space.card"],
    beforeDoc,
    afterDoc,
    bindings: [],
  })
  assert.ok(record)
  assert.equal(record.source, "panel")
  assert.equal(record.before.v1, null)
  assert.equal(record.after.v1?.values["*"], 24)
  assert.equal(record.revisionAfter, 2)

  const text = serializeHistory({ ...emptyHistory(), batches: [record] })
  const parsed = parseHistory(text)
  assert.equal(parsed.batches[0]?.source, "panel")
  assert.equal(parsed.batches[0]?.after.v1?.name, "space.card")

  const same = buildPanelBatchRecord({
    batchId: "20261116T090000-abcd",
    projectId: "proj-1",
    createdAt: "2026-11-16T09:00:00.000Z",
    operations: ["nothing"],
    beforeDoc,
    afterDoc: { ...beforeDoc, revision: 2 },
    bindings: [],
  })
  assert.equal(same, null, "只有 revision 变不算一批")
})

test("纯画布批次(绑定留底)也写成合法历史,CLI 能读", () => {
  const before = capture([{ id: "n1", canvas: { gap: "16px" } }])
  const after = capture([{ id: "n1", canvas: { gap: "24px" } }])
  const record = buildPanelBatchRecord({
    batchId: "20261116T090000-abcd",
    projectId: "proj-1",
    createdAt: "2026-11-16T09:00:00.000Z",
    operations: ["sync page"],
    beforeDoc: emptyDocument(),
    afterDoc: emptyDocument(),
    bindings: collectBindingChanges(before, after),
  })
  assert.ok(record)
  const parsed = parseHistory(serializeHistory({ ...emptyHistory(), batches: [record] }))
  assert.equal(parsed.batches[0]?.bindings?.[0]?.panel, true)
  assert.equal(parsed.batches[0]?.bindings?.[0]?.canvasOnly, true)
})

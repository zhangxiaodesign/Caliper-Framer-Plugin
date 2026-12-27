/**
 * 第 7 行 —— CLI 那半(E):值语法、variables create / set、bind 规划。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument, DesignVariable } from "../../src/core/types.ts"
import { parseValueToken } from "./plan.ts"
import { buildBatch } from "./batch.ts"
import { buildBindPlan } from "./bind.ts"
import type { BindNodeInput } from "./bind.ts"
import { encodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import { buildSyncPlan, syncBindingSnapshots } from "./sync.ts"
import { planBindingUndo } from "../../src/core/undoPlan.ts"
import type { BatchRecord } from "../../src/core/caliperHistory.ts"
import type { UsageIndex } from "./usage.ts"

const BATCH = "20261116T120000-ab12"
const T = "2026-11-16T12:00:00.000Z"
const BPS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

const USAGE: UsageIndex = {
  indexPresent: false,
  indexComplete: false,
  uses: new Map(),
  referencedBy: new Map(),
  pendingUses: new Set(),
}

function docOf(variables: DesignVariable[]): CaliperDocument {
  return { schema: 6, breakpoints: BPS, variables, presets: [] }
}

// ── 值语法 ──────────────────────────────────────────────────

test("E:--value 接受 50% / 2fr / 100vh / fit / fill", () => {
  assert.deepEqual(parseValueToken("50%"), { kind: "value", value: { unit: "%", value: 50 } })
  assert.deepEqual(parseValueToken("2fr"), { kind: "value", value: { unit: "fr", value: 2 } })
  assert.deepEqual(parseValueToken("100vh"), { kind: "value", value: { unit: "vh", value: 100 } })
  assert.deepEqual(parseValueToken("fit"), { kind: "value", value: "fit" })
  assert.deepEqual(parseValueToken("fill"), { kind: "value", value: "fill" })
  assert.deepEqual(parseValueToken("800"), { kind: "value", value: 800 })
})

test("E:带单位的值只有 size(与 radius 的百分比)能用", () => {
  const size = buildBatch(
    docOf([]),
    [
      {
        op: "variables.create",
        name: null,
        category: "size",
        assignments: [
          { breakpointId: "desktop", value: 800 },
          { breakpointId: "tablet", value: { unit: "%", value: 50 } },
          { breakpointId: "phone", value: "off" },
        ],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(size.ok, true)
  if (!size.ok) return
  assert.equal(size.created[0].name, "size.800-50%-off")
  assert.deepEqual(size.doc.variables[0].values.tablet, { unit: "%", value: 50 })
  assert.equal(size.doc.variables[0].values.phone, "off")

  const spacing = buildBatch(
    docOf([]),
    [
      {
        op: "variables.create",
        name: null,
        category: "spacing",
        assignments: [{ breakpointId: "desktop", value: { unit: "%", value: 50 } }],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(spacing.ok, false)
  if (!spacing.ok) assert.match(spacing.message, /not allowed for the spacing category/)
})

test("E:未知分类的值形状照 parse / 面板放行(CLI 不再更严)", () => {
  const outcome = buildBatch(
    docOf([]),
    [
      {
        op: "variables.create",
        name: "future",
        category: "future" as never,
        assignments: [
          { breakpointId: "desktop", value: { unit: "%", value: 50 } },
          { breakpointId: "tablet", value: "off" },
        ],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.deepEqual(outcome.doc.variables[0].values.desktop, { unit: "%", value: 50 })
  assert.equal(outcome.doc.variables[0].values.tablet, "off")
})

test("E:variables set 把带单位的值写进某一档;改值后自动名保留单位", () => {
  const doc = docOf([
    { id: "v_size01", name: "size.800-640", category: "size", values: { desktop: 800, tablet: 640 } },
  ])
  const outcome = buildBatch(
    doc,
    [
      {
        op: "variables.set",
        id: "v_size01",
        assignments: [{ breakpointId: "phone", value: { unit: "vh", value: 100 } }],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  assert.deepEqual(outcome.doc.variables[0].values.phone, { unit: "vh", value: 100 })
  assert.equal(outcome.renames.at(-1)?.to, "size.800-640-100vh")
})

test("E:undo 计划能按 size 的 off 哨兵把「不限制」写回去", () => {
  const record: BatchRecord = {
    version: 1,
    batchId: BATCH,
    projectId: "proj",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: ["bind n1 size.maxWidth v_size01"],
    bindings: [
      {
        nodeId: "n1",
        property: "size",
        slot: "maxWidth",
        beforeVariable: null,
        afterVariable: "v_size01",
        beforePending: null,
        afterPending: null,
        canvasBefore: "off",
        canvasAfter: "800px",
        panel: true,
      },
    ],
  }
  const plan = planBindingUndo(record, emptyBindingIndex("9.9.9"))
  assert.deepEqual(plan.canvas, [
    { nodeId: "n1", property: "size", slot: "maxWidth", expected: "800px", next: "off" },
  ])
})

// ── bind 规划 ───────────────────────────────────────────────

function sizeNode(
  id: string,
  breakpointName: string | null,
  isReplica: boolean,
  size: Partial<NonNullable<BindNodeInput["values"]["sizeState"]>>
): BindNodeInput {
  return {
    id,
    name: "Hero",
    breakpointName,
    isReplica,
    values: {
      padding: null,
      gap: null,
      borderRadius: null,
      sticky: null,
      sizeState: {
        parentIsStack: false,
        width: null,
        height: null,
        maxWidth: null,
        minWidth: null,
        maxHeight: null,
        minHeight: null,
        ...size,
      },
    },
  }
}

test("E:bind maxWidth 按断点写;副本上关闭且主图层有值 → 跳过并点名", () => {
  const variable: DesignVariable = {
    id: "v_size01",
    name: "Hero max width",
    category: "size",
    values: { desktop: 800, tablet: 640, phone: "off" },
  }
  const plan = buildBindPlan({
    doc: docOf([variable]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      sizeNode("n_main", "Desktop", false, { maxWidth: "600px" }),
      sizeNode("n_tablet", "Tablet", true, { maxWidth: "600px" }),
      sizeNode("n_phone", "Phone", true, { maxWidth: "600px" }),
    ],
    property: "size",
    slot: "maxWidth",
    variableId: "v_size01",
    batchId: BATCH,
    at: T,
  })
  const byNode = new Map(plan.canvas.map(item => [item.nodeId, item.next]))
  assert.equal(byNode.get("n_main"), "800px")
  assert.equal(byNode.get("n_tablet"), "640px")
  assert.equal(byNode.has("n_phone"), false, "副本上无法关闭时不写")
  assert.ok(plan.notes.some(note => /No limit cannot be set on a copy/.test(note)))
})

test("E:主图层本批才写上新值时,副本的 off 也算无法表达(先看本批计划)", () => {
  const variable: DesignVariable = {
    id: "v_size01",
    name: "Hero max width",
    category: "size",
    values: { desktop: 800, phone: "off" },
  }
  const plan = buildBindPlan({
    doc: docOf([variable]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      sizeNode("n_main", "Desktop", false, { maxWidth: null }),
      sizeNode("n_phone", "Phone", true, { maxWidth: null }),
    ],
    property: "size",
    slot: "maxWidth",
    variableId: "v_size01",
    batchId: BATCH,
    at: T,
  })
  assert.deepEqual(plan.canvas.map(item => item.nodeId), ["n_main"])
  assert.ok(plan.notes.some(note => /No limit cannot be set on a copy/.test(note)))
})

test("E:bind width 按父级写 fit-content / 1fr;主图层可写 off 以外的非法值被点名", () => {
  const variable: DesignVariable = {
    id: "v_size01",
    name: "Hero width",
    category: "size",
    values: { desktop: "fit", tablet: "fill", phone: { unit: "%", value: 50 } },
  }
  const plan = buildBindPlan({
    doc: docOf([variable]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      sizeNode("n_main", "Desktop", false, { width: "100%" }),
      sizeNode("n_tablet", "Tablet", true, { width: "100%", parentIsStack: true }),
      sizeNode("n_phone", "Phone", true, { width: "100%" }),
    ],
    property: "size",
    slot: "width",
    variableId: "v_size01",
    batchId: BATCH,
    at: T,
  })
  const byNode = new Map(plan.canvas.map(item => [item.nodeId, item.next]))
  assert.equal(byNode.get("n_main"), "fit-content")
  assert.equal(byNode.get("n_tablet"), "1fr")
  assert.equal(byNode.get("n_phone"), "50%")
})

test("E:sync 认识 size 分量,并按副本自己的断点写", () => {
  const variable: DesignVariable = {
    id: "v_size01",
    name: "Hero max width",
    category: "size",
    values: { desktop: 800, tablet: 640 },
  }
  const index = emptyBindingIndex("9.9.9")
  index.nodes["n_main"] =
    encodeBindingsCompact([{ property: "size", slot: "maxWidth", variable: "v_size01" }]) ?? {}
  const plan = buildSyncPlan({
    doc: docOf([variable]),
    index,
    nodes: {
      n_main: {
        exists: true,
        name: "Hero",
        breakpointName: "Desktop",
        values: {
          padding: null,
          gap: null,
          borderRadius: null,
          sticky: null,
          sizeState: {
            parentIsStack: false,
            width: null,
            height: null,
            maxWidth: "600px",
            minWidth: null,
            maxHeight: null,
            minHeight: null,
          },
        },
      },
    },
    vars: [],
  })
  assert.deepEqual(
    plan.canvas.map(item => [item.property, item.slot, item.expected, item.next]),
    [["size", "maxWidth", "600px", "800px"]]
  )
  const snapshots = syncBindingSnapshots(plan, BATCH, T)
  assert.equal(snapshots[0].slot, "maxWidth")
  assert.equal(snapshots[0].canvasAfter, "800px")
})

test("E:sync 跳过断点读不到的副本,不按主断点写", () => {
  const variable: DesignVariable = {
    id: "v_size01",
    name: "Hero max width",
    category: "size",
    values: { desktop: 800 },
  }
  const index = emptyBindingIndex("9.9.9")
  index.nodes["n_copy"] =
    encodeBindingsCompact([{ property: "size", slot: "maxWidth", variable: "v_size01" }]) ?? {}
  const plan = buildSyncPlan({
    doc: docOf([variable]),
    index,
    nodes: {
      n_copy: {
        exists: true,
        name: "Hero",
        breakpointName: null,
        isReplica: true,
        originalId: "n_main",
        values: {
          padding: null,
          gap: null,
          borderRadius: null,
          sticky: null,
          sizeState: {
            parentIsStack: false,
            width: null,
            height: null,
            maxWidth: "600px",
            minWidth: null,
            maxHeight: null,
            minHeight: null,
          },
        },
      },
    },
    vars: [],
  })
  assert.deepEqual(plan.canvas, [], "断点读不到时不能把主断点的值写进副本")
  assert.ok(
    plan.skipped.some(line => /breakpoint could not be read/.test(line)),
    "要点名跳过的副本"
  )
})

test("E:width 上取 off 非法 → 这个断点跳过并点名", () => {
  const variable: DesignVariable = {
    id: "v_size01",
    name: "Hero width",
    category: "size",
    values: { desktop: 800, tablet: "off" },
  }
  const plan = buildBindPlan({
    doc: docOf([variable]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      sizeNode("n_main", "Desktop", false, { width: "100%" }),
      sizeNode("n_tablet", "Tablet", true, { width: "100%" }),
    ],
    property: "size",
    slot: "width",
    variableId: "v_size01",
    batchId: BATCH,
    at: T,
  })
  assert.deepEqual(plan.canvas.map(item => item.nodeId), ["n_main"])
  assert.ok(plan.skipped.some(item => /cannot be set to no limit/.test(item.reason)))
  assert.ok(plan.notes.some(note => /cannot take this value/.test(note)))
})

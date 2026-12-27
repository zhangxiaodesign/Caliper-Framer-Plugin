/**
 * 路线图 4a:CLI 对百分比圆角的认识(纯函数,不碰 Framer)。
 *
 * 覆盖:create / set 的 % 圆角、bind 四角组合、单角 % 跳过、unbind 四角、
 * sync 写整体百分比、bindings get 显示 %、export / import 往返。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, serializeBindingIndex, setPendingBindings } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument, DesignVariable } from "../../src/core/types.ts"
import { exportToJson, importFromJson } from "../../src/storage/portable.ts"
import { buildBatch } from "./batch.ts"
import { buildBindPlan, parsePropertySlot } from "./bind.ts"
import { CliError } from "./errors.ts"
import { buildSyncPlan } from "./sync.ts"
import { buildBindingsGet } from "./report.ts"
import type { UsageIndex } from "./usage.ts"
import type { RawNode, RawSnapshot } from "./scripts.ts"

const BATCH = "20261116T101530-ab12"
const T = "2026-11-16T10:15:30.000Z"

const BPS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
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

const radiusPct: DesignVariable = {
  id: "v_pct001",
  name: "radius.50%",
  category: "radius",
  values: { desktop: { unit: "%", value: 50 }, tablet: 12 },
}

const radiusPx: DesignVariable = {
  id: "v_px001",
  name: "radius.12",
  category: "radius",
  values: { "*": 12 },
}

function nodes() {
  return [
    {
      id: "n_desktop",
      name: "Card",
      breakpointName: "Desktop",
      values: { padding: null, gap: null, borderRadius: "0px", sticky: null },
    },
    {
      id: "n_tablet",
      name: "Card",
      breakpointName: "Tablet",
      values: { padding: null, gap: null, borderRadius: "0px", sticky: null },
    },
  ]
}

// ── 写法 ────────────────────────────────────────────────────

test("4a:radius / borderRadius 整体写法 = 四角一起", () => {
  assert.deepEqual(parsePropertySlot("radius"), { property: "borderRadius", slot: "all" })
  assert.deepEqual(parsePropertySlot("borderRadius"), { property: "borderRadius", slot: "all" })
  assert.deepEqual(parsePropertySlot("borderRadius.topLeft"), {
    property: "borderRadius",
    slot: "topLeft",
  })
})

// ── 值写法 / variables create·set ───────────────────────────

test("4a:variables create / set 接受 radius 的 50%,拒绝 fr / off", () => {
  const created = buildBatch(
    docOf([]),
    [
      {
        op: "variables.create",
        name: null,
        category: "radius",
        assignments: [
          { breakpointId: "desktop", value: { unit: "%", value: 50 } },
          { breakpointId: "tablet", value: 12 },
        ],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.created[0].name, "radius.50%-12")
  assert.deepEqual(created.doc.variables[0].values.desktop, { unit: "%", value: 50 })

  const badFr = buildBatch(
    docOf([]),
    [
      {
        op: "variables.create",
        name: null,
        category: "radius",
        assignments: [{ breakpointId: "desktop", value: { unit: "fr", value: 1 } }],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(badFr.ok, false)

  const badOff = buildBatch(
    docOf([]),
    [
      {
        op: "variables.create",
        name: null,
        category: "radius",
        assignments: [{ breakpointId: "desktop", value: "off" }],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(badOff.ok, false)

  const set = buildBatch(
    docOf([radiusPx]),
    [
      {
        op: "variables.set",
        id: "v_px001",
        assignments: [{ breakpointId: "*", value: { unit: "%", value: 50 } }],
      },
    ],
    { usage: USAGE, breakpoints: BPS }
  )
  assert.equal(set.ok, true)
  if (set.ok) assert.deepEqual(set.doc.variables[0].values["*"], { unit: "%", value: 50 })
})

// ── bind / unbind ──────────────────────────────────────────

test("4a:bind 四角到百分比圆角 → Desktop 写 \"50%\",Tablet 写 \"12px\"", () => {
  const plan = buildBindPlan({
    doc: docOf([radiusPct]),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes(),
    property: "borderRadius",
    slot: "all",
    variableId: "v_pct001",
    batchId: BATCH,
    at: T,
  })

  assert.equal(plan.pending.length, 8, "两个副本 × 四个角各一条待合流")
  const byBreakpoint = new Map(plan.canvas.map(item => [item.breakpointId, item]))
  assert.equal(byBreakpoint.get("desktop")?.next, "50%")
  assert.equal(byBreakpoint.get("tablet")?.next, "12px", "副本写自己的 12px,不写就会跟着主图层变")
  assert.equal(byBreakpoint.get("desktop")?.px, null)
  assert.equal(byBreakpoint.get("tablet")?.px, 12)
  assert.equal(plan.skipped.length, 0)
})

test("4a:只绑一个角到百分比圆角 → 不写画布,点名跳过", () => {
  const plan = buildBindPlan({
    doc: docOf([radiusPct]),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes().slice(0, 1),
    property: "borderRadius",
    slot: "topLeft",
    variableId: "v_pct001",
    batchId: BATCH,
    at: T,
  })

  assert.equal(plan.pending.length, 1, "绑定条目照写")
  assert.equal(plan.canvas.length, 0, "四角不全相同 → 这个断点不写")
  assert.equal(plan.skipped.length, 1)
  assert.match(plan.skipped[0].reason, /all four corners/)
  assert.match(plan.notes[0], /Desktop/)
})

test("4a:先前三个角已在待合流里,最后一次绑第四角 → 写整体百分比", () => {
  const base = emptyBindingIndex("9.9.9")
  const index = setPendingBindings(
    base,
    ["topLeft", "topRight", "bottomRight"].map(slot => ({
      nodeId: "n_desktop",
      property: "borderRadius" as const,
      slot,
      variable: "v_pct001",
      batchId: BATCH,
      at: T,
    })),
    T
  )
  const plan = buildBindPlan({
    doc: docOf([radiusPct]),
    index,
    nodes: nodes().slice(0, 1),
    property: "borderRadius",
    slot: "bottomLeft",
    variableId: "v_pct001",
    batchId: BATCH,
    at: T,
  })
  assert.deepEqual(plan.canvas.map(item => item.next), ["50%"])
})

test("4a:四角绑 px 变量照旧写四角整串", () => {
  const plan = buildBindPlan({
    doc: docOf([radiusPx]),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes().slice(0, 1),
    property: "borderRadius",
    slot: "all",
    variableId: "v_px001",
    batchId: BATCH,
    at: T,
  })
  assert.deepEqual(plan.canvas.map(item => item.next), ["12px"])
})

test("4a:副本的断点读不到 → 不按主断点解析,跳过并点名", () => {
  const plan = buildBindPlan({
    doc: docOf([radiusPct]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      {
        id: "n_copy",
        name: "Card",
        breakpointName: null,
        isReplica: true,
        values: { padding: null, gap: null, borderRadius: "0px", sticky: null },
      },
    ],
    property: "borderRadius",
    slot: "all",
    variableId: "v_pct001",
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending.length, 4, "绑定条目照写")
  assert.equal(plan.canvas.length, 0, "断点读不到就不写画布")
  assert.equal(plan.skipped.length, 1)
  assert.match(plan.skipped[0].reason, /breakpoint could not be read/)
})

test("4a:属性名 / 分量为空照原来的报错文案", () => {
  for (const token of [".top", "padding."]) {
    assert.throws(
      () => parsePropertySlot(token),
      (error: unknown) =>
        error instanceof CliError &&
        error.code === "INVALID_VALUE" &&
        error.message === `Expected <property>.<slot>, got: ${token}`,
      token
    )
  }
})

test("4a:unbind radius 去掉四个角,不写画布", () => {
  const plan = buildBindPlan({
    doc: docOf([radiusPct]),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes().slice(0, 1),
    property: "borderRadius",
    slot: "all",
    variableId: null,
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending.length, 4)
  assert.deepEqual(plan.pending.map(entry => entry.variable), [null, null, null, null])
  assert.equal(plan.canvas.length, 0)
})

// ── sync ──────────────────────────────────────────────────

function rawNode(_id: string, breakpointName: string, borderRadius: string): RawNode {
  return {
    exists: true,
    name: "Card",
    breakpointName,
    values: { padding: null, gap: null, borderRadius, sticky: null },
  }
}

function snapshotIndex(variableId: string) {
  return setPendingBindings(
    emptyBindingIndex("9.9.9"),
    ["topLeft", "topRight", "bottomRight", "bottomLeft"].map(slot => ({
      nodeId: "n_desktop",
      property: "borderRadius" as const,
      slot,
      variable: variableId,
      batchId: BATCH,
      at: T,
    })),
    T
  )
}

test("4a:sync 四角百分比 → 整体写 \"50%\";混入 px 的断点跳过并点名", () => {
  const plan = buildSyncPlan({
    doc: docOf([radiusPct]),
    index: snapshotIndex("v_pct001"),
    nodes: {
      n_desktop: rawNode("n_desktop", "Desktop", "0px"),
      n_tablet: rawNode("n_tablet", "Tablet", "0px"),
    },
    vars: [],
  })
  // 索引只有 n_desktop:Desktop 解析成 50%,Tablet 的绑定来自索引,不在本快照里
  assert.deepEqual(plan.canvas.map(item => item.next), ["50%"])
  assert.ok(plan.items.some(item => item.status === "write" && item.to === "50%"))

  // Desktop 画布已经是 50% → 仍显式写一次(内容不变),副本才不会跟着主图层漂
  const index = setPendingBindings(
    emptyBindingIndex("9.9.9"),
    ["topLeft", "topRight", "bottomRight", "bottomLeft"].map(slot => ({
      nodeId: "n_desktop",
      property: "borderRadius" as const,
      slot,
      variable: "v_pct001",
      batchId: BATCH,
      at: T,
    })),
    T
  )
  const same = buildSyncPlan({
    doc: docOf([radiusPct]),
    index,
    nodes: { n_desktop: rawNode("n_desktop", "Desktop", "50%") },
    vars: [],
  })
  assert.deepEqual(same.canvas.map(item => item.next), ["50%"])
  assert.ok(same.items.some(item => item.status === "write" && item.to === "50%"))
})

// ── bindings get / export · import ─────────────────────────

test("4a:bindings get 把 % 圆角显示成 \"50%\",不读成没有值", () => {
  const index = setPendingBindings(
    emptyBindingIndex("9.9.9"),
    ["topLeft", "topRight", "bottomRight", "bottomLeft"].map(slot => ({
      nodeId: "n_desktop",
      property: "borderRadius" as const,
      slot,
      variable: "v_pct001",
      batchId: BATCH,
      at: T,
    })),
    T
  )
  const snapshot: RawSnapshot = {
    codeFiles: [],
    codeFileErrors: [],
    document: null,
    index: serializeBindingIndex(index),
    nodes: { n_desktop: rawNode("n_desktop", "Desktop", "50%") },
  }
  const body = buildBindingsGet({
    snapshot,
    nodeId: "n_desktop",
  })
  const canvas = body.canvas?.borderRadius
  assert.equal(canvas?.raw, "50%")
  assert.deepEqual(canvas?.slots, {
    topLeft: "50%",
    topRight: "50%",
    bottomRight: "50%",
    bottomLeft: "50%",
  })
})

test("4a:export / import 往返保留半径百分比", () => {
  const text = exportToJson(docOf([radiusPct]), "2026-11-16T00:00:00.000Z")
  const back = importFromJson(text)
  assert.equal(back.error, null)
  assert.deepEqual(back.doc?.variables[0].values.desktop, { unit: "%", value: 50 })
  assert.equal(back.doc?.schema, 7)
})

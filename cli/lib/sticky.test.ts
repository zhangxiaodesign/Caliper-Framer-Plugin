/**
 * 第 3b 期:BRIEF E —— CLI 各命令认识 sticky。
 *
 * 覆盖:`bind sticky.top`(数字 / off / 副本顺序 / 不在流里拒绝 / 分类)、
 * `sync`、`offpage` 程序里的 position + positionStickyTop。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { buildBindPlan } from "./bind.ts"
import {
  buildOffpageSnapshotProgram,
  buildOffpageWriteProgram,
  offpageBindNodes,
  type OffpageSnapshot,
} from "./offpage.ts"
import { buildSyncPlan } from "./sync.ts"
import { CliError } from "./errors.ts"

const BATCH = "20261116T101530-ab12"
const T = "2026-11-16T10:15:30.000Z"

function doc(): CaliperDocument {
  return {
    schema: 5,
    breakpoints: [
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "desktop-xl", name: "Desktop XL", order: 1600, isPrimary: false },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
      { id: "phone", name: "Phone", order: 400, isPrimary: false },
    ],
    variables: [
      {
        id: "v_sticky",
        name: "sticky.nav",
        category: "sticky",
        values: { "desktop": 12, "desktop-xl": 12, tablet: 8, phone: "off" },
      },
      { id: "v_space", name: "space.card", category: "spacing", values: { "*": 24 } },
    ],
    presets: [],
  }
}

function node(id: string, breakpointName: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: "Nav",
    breakpointName,
    position: "relative",
    values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
    ...overrides,
  }
}

test("E:bind sticky.top —— 四个副本按各自断点解析,off 写 relative", () => {
  const plan = buildBindPlan({
    doc: doc(),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      node("n_desktop", "Desktop", { isReplica: false }),
      node("n_xl", "Desktop XL", { isReplica: true }),
      node("n_tablet", "Tablet", { isReplica: true }),
      node("n_phone", "Phone", { isReplica: true }),
    ],
    property: "sticky",
    slot: "top",
    variableId: "v_sticky",
    batchId: BATCH,
    at: T,
  })
  const byNode = new Map(plan.canvas.map(item => [item.nodeId, item]))
  assert.equal(byNode.get("n_desktop")?.next, "12px")
  assert.equal(byNode.get("n_xl")?.next, "12px")
  assert.equal(byNode.get("n_tablet")?.next, "8px")
  assert.equal(byNode.get("n_phone")?.next, "off")
  assert.equal(byNode.get("n_phone")?.px, null)
  // sticky 的写序:主图层先写,副本随后按各档目标显式覆盖(见 bind.ts 的说明)
  assert.deepEqual(
    plan.canvas.map(item => item.nodeId),
    ["n_desktop", "n_xl", "n_tablet", "n_phone"]
  )
  assert.equal(plan.pending.length, 4)
})

test("E:unbind sticky.top —— 写墓碑、不改画布", () => {
  const plan = buildBindPlan({
    doc: doc(),
    index: emptyBindingIndex("9.9.9"),
    nodes: [node("n_desktop", "Desktop")],
    property: "sticky",
    slot: "top",
    variableId: null,
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending.length, 1)
  assert.equal(plan.pending[0]?.variable, null)
  assert.equal(plan.canvas.length, 0)
})

test("E:bind sticky.top —— absolute / fixed 的图层拒绝并写明原因", () => {
  const plan = buildBindPlan({
    doc: doc(),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      node("n_abs", "Desktop", { position: "absolute" }),
      node("n_fix", "Tablet", { position: "fixed" }),
    ],
    property: "sticky",
    slot: "top",
    variableId: "v_sticky",
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending.length, 0)
  assert.equal(plan.canvas.length, 0)
  assert.equal(plan.skipped.length, 2)
  assert.match(plan.skipped[0].reason, /absolute or fixed/)
})

test("E:分类规则继续成立 —— 数字类不能绑 sticky,sticky 不能绑 padding", () => {
  assert.throws(
    () =>
      buildBindPlan({
        doc: doc(),
        index: emptyBindingIndex("9.9.9"),
        nodes: [node("n_desktop", "Desktop", { position: "relative" })],
        property: "sticky",
        slot: "top",
        variableId: "v_space",
        batchId: BATCH,
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  )

  assert.throws(
    () =>
      buildBindPlan({
        doc: doc(),
        index: emptyBindingIndex("9.9.9"),
        nodes: [node("n_desktop", "Desktop", { position: "relative" })],
        property: "padding",
        slot: "top",
        variableId: "v_sticky",
        batchId: BATCH,
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  )
})

test("E:sync 认识 sticky —— 目标值与现值比较后写 position + top", () => {
  const index = {
    ...emptyBindingIndex("9.9.9"),
    nodes: { n1: { sticky: ["v_sticky"] } },
  }
  const plan = buildSyncPlan({
    doc: doc(),
    index,
    nodes: {
      n1: {
        exists: true,
        name: "Nav",
        breakpointName: "Tablet",
        values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
      },
    },
    vars: [],
  })
  const item = plan.items.find(entry => entry.property === "sticky")
  assert.ok(item)
  assert.equal(item?.from, "off")
  assert.equal(item?.to, "8px")
  assert.equal(item?.status, "write")
  assert.deepEqual(item?.slots, [{ slot: "top", px: 8 }])
  assert.deepEqual(plan.canvas[0], {
    nodeId: "n1",
    property: "sticky",
    expected: "off",
    next: "8px",
  })
})

test("E:sync 认识 sticky —— 值相等也显式写一次(副本要有自己的覆盖值)", () => {
  const index = {
    ...emptyBindingIndex("9.9.9"),
    nodes: { n1: { sticky: ["v_sticky"] } },
  }
  const plan = buildSyncPlan({
    doc: doc(),
    index,
    nodes: {
      n1: {
        exists: true,
        name: "Nav",
        breakpointName: "Phone",
        values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
      },
    },
    vars: [],
  })
  assert.equal(plan.items.find(entry => entry.property === "sticky")?.status, "write")
  assert.deepEqual(plan.canvas[0], {
    nodeId: "n1",
    property: "sticky",
    expected: "off",
    next: "off",
  })
})

test("E:offpage 程序读写 position + positionStickyTop", () => {
  const write = buildOffpageWriteProgram({
    batchId: BATCH,
    items: [
      { nodeId: "a", property: "sticky", expected: "off", next: "12px" },
      { nodeId: "b", property: "sticky", expected: "12px", next: "off" },
    ],
  })
  assert.match(write, /positionStickyTop/)
  assert.match(write, /update\.position = "relative"/)
  assert.match(write, /update\.position = "sticky"/)

  const read = buildOffpageSnapshotProgram({ nodeIds: ["a"], primaryBreakpointNames: [] })
  assert.match(read, /positionStickyTop/)
  assert.match(read, /values\.sticky/)
})

test("E:offpage 快照的副本能进 buildBindPlan,并按 position 拒绝", () => {
  const snapshot: OffpageSnapshot = {
    format: "caliper-offpage-snapshot",
    version: 1,
    nodes: [
      {
        requestedId: "x",
        id: "x_desktop",
        name: "Nav",
        scope: { id: "S", kind: "component", name: "Nav" },
        variantId: "d",
        variantName: "Desktop",
        isMainVariant: true,
        breakpointName: null,
        position: "absolute",
        values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
        framerVariables: [],
      },
    ],
  }
  const nodes = offpageBindNodes(snapshot, "x")
  assert.equal(nodes[0]?.position, "absolute")

  const plan = buildBindPlan({
    doc: doc(),
    index: emptyBindingIndex("9.9.9"),
    nodes,
    property: "sticky",
    slot: "top",
    variableId: "v_sticky",
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending.length, 0)
  assert.match(plan.skipped[0]?.reason ?? "", /absolute or fixed/)
})

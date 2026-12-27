/**
 * 第 4a 期 A / D:`caliper sync` 的规划层测试(纯函数)。
 *
 * 覆盖:逐断点副本按自己的断点解析、现值已是目标就跳过、待合流盖索引、
 * Framer 原生变量绑定列为 framer-variable 不写、--var 过滤、索引外图层不报错。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, setPendingBindings, type PendingBinding } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { buildSyncPlan, syncBindingSnapshots } from "./sync.ts"
import { CliError } from "./errors.ts"
import type { RawNode } from "./scripts.ts"

const BATCH = "20261115T101530-ab12"
const T = "2026-11-15T10:15:30.000Z"

function doc(): CaliperDocument {
  return {
    schema: 4,
    breakpoints: [
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
    ],
    variables: [
      { id: "v_space", name: "space.card", category: "spacing", values: { desktop: 24, tablet: 16 } },
      { id: "v_other", name: "space.section", category: "spacing", values: { "*": 40 } },
    ],
    presets: [],
  }
}

function node(overrides: Partial<RawNode> = {}): RawNode {
  return {
    exists: true,
    name: "Card",
    breakpointName: "Desktop",
    values: { padding: "0px", gap: "30px 30px", borderRadius: null , sticky: null},
    ...overrides,
  }
}

function indexWith(nodes: Record<string, Record<string, (string | null)[]>>) {
  return { ...emptyBindingIndex("9.9.9"), nodes }
}

function pending(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "n_desktop",
    property: "gap",
    slot: "vertical",
    variable: "v_other",
    batchId: BATCH,
    at: T,
    ...overrides,
  }
}

test("逐断点副本按自己的断点解析,只写变得不一样的分量", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({ n_desktop: { gap: ["v_space", null] }, n_tablet: { gap: ["v_space", null] } }),
    nodes: {
      n_desktop: node(),
      n_tablet: node({ name: "Card", breakpointName: "Tablet" }),
    },
    vars: [],
  })

  assert.deepEqual(plan.canvas, [
    { nodeId: "n_desktop", property: "gap", expected: "30px 30px", next: "24px 30px" },
    { nodeId: "n_tablet", property: "gap", expected: "30px 30px", next: "16px 30px" },
  ])
})

test("现值已是目标 → unchanged,不写", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({ n_desktop: { gap: ["v_space", null] } }),
    nodes: { n_desktop: node({ values: { padding: null, gap: "24px 30px", borderRadius: null , sticky: null} }) },
    vars: [],
  })

  assert.equal(plan.canvas.length, 0)
  assert.equal(plan.items[0]?.status, "unchanged")
})

test("待合流条目盖在索引上(规则 1)", () => {
  const index = setPendingBindings(
    indexWith({ n_desktop: { gap: ["v_space", null] } }),
    [pending({ variable: "v_other" })],
    T
  )
  const plan = buildSyncPlan({ doc: doc(), index, nodes: { n_desktop: node() }, vars: [] })

  assert.deepEqual(plan.canvas, [
    { nodeId: "n_desktop", property: "gap", expected: "30px 30px", next: "40px 30px" },
  ])
})

test("待合流墓碑 → 这个分量不再有绑定,不动画布", () => {
  const index = setPendingBindings(
    indexWith({ n_desktop: { gap: ["v_space", null] } }),
    [pending({ variable: null })],
    T
  )
  const plan = buildSyncPlan({ doc: doc(), index, nodes: { n_desktop: node() }, vars: [] })
  assert.equal(plan.canvas.length, 0)
})

test("Framer 原生变量绑定 → framer-variable,不写、不算失败", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({ n_comp: { gap: ["v_space", null] } }),
    nodes: { n_comp: node({ name: "GlKuMwr9Y", framerVariables: ["gap"] }) },
    vars: [],
  })

  assert.equal(plan.canvas.length, 0)
  assert.equal(plan.skipped.length, 0)
  assert.equal(plan.items[0]?.status, "framer-variable")
  assert.match(plan.items[0]?.reason ?? "", /Framer variable/)
})

test("--var 只同步点名的 variable", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({
      n_desktop: { gap: ["v_space", null], padding: ["v_other", null, null, null] },
    }),
    nodes: { n_desktop: node() },
    vars: ["v_other"],
  })

  assert.deepEqual(plan.canvas, [
    { nodeId: "n_desktop", property: "padding", expected: "0px", next: "40px 0px 0px 0px" },
  ])
})

test("未知 --var → VARIABLE_NOT_FOUND", () => {
  assert.throws(
    () =>
      buildSyncPlan({
        doc: doc(),
        index: indexWith({}),
        nodes: {},
        vars: ["v_missing"],
      }),
    (error: unknown) => error instanceof CliError && error.code === "VARIABLE_NOT_FOUND"
  )
})

test("索引里的节点已经不在 → 跳过并点名,不报错;索引外图层给一句提示", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({ n_gone: { gap: ["v_space", null] } }),
    nodes: {},
    vars: [],
  })

  assert.equal(plan.canvas.length, 0)
  assert.match(plan.skipped[0] ?? "", /no longer exists/)
  assert.match(plan.notes[0] ?? "", /not visible to the CLI/)
})

test("留底:每个写入的「节点 + 属性」一条 canvasOnly 记录,前后值成对", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({ n_desktop: { gap: ["v_space", null] } }),
    nodes: { n_desktop: node() },
    vars: [],
  })
  const snapshots = syncBindingSnapshots(plan, BATCH, T)

  assert.equal(snapshots.length, 1)
  assert.deepEqual(snapshots[0], {
    nodeId: "n_desktop",
    property: "gap",
    slot: "*",
    beforeVariable: null,
    afterVariable: null,
    beforePending: null,
    afterPending: null,
    canvasBefore: "30px 30px",
    canvasAfter: "24px 30px",
    canvasOnly: true,
  })
})

test("第 4a 期 组件 / 页面模板里的节点 → 跳过并说清 Server API 够不着", () => {
  const plan = buildSyncPlan({
    doc: doc(),
    index: indexWith({ n_comp: { gap: ["v_space", null] } }),
    nodes: { n_comp: { exists: false, offPage: true, name: "Card" } },
    vars: [],
  })

  assert.equal(plan.canvas.length, 0)
  assert.match(plan.skipped[0] ?? "", /component or page template/)
})

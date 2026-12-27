import { test } from "node:test"
import assert from "node:assert/strict"

import type { RawNode, RawSnapshot } from "./scripts.ts"
import { CliError } from "./errors.ts"
import {
  INDEX_HINT,
  buildAudit,
  buildBindingsGet,
  buildStatus,
  buildVariablesList,
} from "./report.ts"

const DOCUMENT = `// header
export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
    { id: "phone", name: "Phone", order: 390, isPrimary: false },
  ],
  variables: [
    { id: "v_space", name: "spacing.16", category: "spacing", values: { desktop: 16, phone: 12 } },
    { id: "v_radius", name: "radius.sm", category: "radius", values: { "*": 4 } },
  ],
  presets: [],
  retired: [],
})} as const
`

function indexText(options: { fullScanAt?: string | null; nodes?: Record<string, unknown> } = {}): string {
  return `// header
export const caliperBindings = ${JSON.stringify({
  schemaVersion: 1,
  updatedAt: "2026-11-09T10:00:00.000Z",
  fullScanAt: options.fullScanAt === undefined ? "2026-11-09T10:00:00.000Z" : options.fullScanAt,
  pluginVersion: "1.0.1",
  nodes: options.nodes ?? {
    nodeA: { padding: ["v_space"] },
    nodeB: { gap: [null, "v_space"] },
    nodeC: { borderRadius: ["v_missing"] },
    nodeD: { padding: ["v_space"] },
    nodeE: { padding: ["v_space"] },
    nodeF: { padding: ["v_space"] },
    nodeG: { borderRadius: [4] },
  },
})} as const
`
}

function canvas(padding: string | null, gap: string | null, borderRadius: string | null) {
  return { padding, gap, borderRadius, sticky: null }
}

function node(overrides: Partial<RawNode> = {}): RawNode {
  return { exists: true, values: canvas(null, null, null), ...overrides }
}

const NODES: Record<string, RawNode> = {
  nodeA: node({ name: "Card", breakpointName: "Phone", values: canvas("12px", null, null) }),
  nodeB: node({ name: "Row", breakpointName: "Desktop", values: canvas(null, "16px 20px", null) }),
  nodeC: node({ name: "Chip", breakpointName: "Desktop", values: canvas(null, null, "4px") }),
  nodeE: node({ name: "Broken", breakpointName: "Desktop", values: null, error: "attribute read failed" }),
  nodeF: node({ name: "Auto", breakpointName: "Phone", values: canvas("auto", null, null) }),
  nodeG: node({ name: "Literal", breakpointName: "Desktop", values: canvas(null, null, "4px") }),
}

function snapshot(overrides: Partial<RawSnapshot> = {}): RawSnapshot {
  return {
    codeFiles: ["CaliperVariables.ts", "CaliperBindings.ts"],
    codeFileErrors: [],
    document: DOCUMENT,
    index: indexText(),
    nodes: NODES,
    ...overrides,
  }
}

test("status:variable 按 category / namespace 分组,索引完整", () => {
  const body = buildStatus({ projectId: "p1", sessionId: "s1", snapshot: snapshot() })

  assert.equal(body.variables.count, 2)
  assert.deepEqual(body.variables.byCategory, [
    { category: "spacing", count: 1 },
    { category: "radius", count: 1 },
    { category: "layout", count: 0 },
    { category: "position", count: 0 },
    { category: "sticky", count: 0 },
    { category: "size", count: 0 },
  ])
  assert.deepEqual(body.variables.byNamespace, [
    { namespace: "radius", count: 1 },
    { namespace: "spacing", count: 1 },
  ])
  assert.equal(body.index.indexComplete, true)
  assert.equal(body.index.nodeCount, 7)
  assert.equal(body.hint, undefined)
  assert.equal(body.breakpoints.length, 3)
})

test("status:索引缺失时 indexComplete=false 并给英文提示", () => {
  const body = buildStatus({ projectId: "p1", sessionId: "s1", snapshot: snapshot({ index: null }) })

  assert.equal(body.index.present, false)
  assert.equal(body.indexComplete, false)
  assert.equal(body.hint, INDEX_HINT)
})

test("status:fullScanAt 为 null 也算索引不完整", () => {
  const body = buildStatus({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot({ index: indexText({ fullScanAt: null }) }),
  })
  assert.equal(body.index.present, true)
  assert.equal(body.indexComplete, false)
  assert.equal(body.hint, INDEX_HINT)
})

test("variables list:每个断点的值走共用解析链(继承 tablet ← desktop)", () => {
  const body = buildVariablesList({ snapshot: snapshot() })
  const spacing = body.variables.find(variable => variable.id === "v_space")
  assert.ok(spacing)
  assert.deepEqual(
    spacing.resolved.map(entry => [entry.breakpointId, entry.value]),
    [
      ["desktop", 16],
      ["tablet", 16],
      ["phone", 12],
    ]
  )
  const radius = body.variables.find(variable => variable.id === "v_radius")
  assert.ok(radius)
  assert.deepEqual(
    radius.resolved.map(entry => entry.value),
    [4, 4, 4]
  )
})

test("variables list:库文件不存在时返回空列表和提示", () => {
  const body = buildVariablesList({ snapshot: snapshot({ document: null }) })
  assert.equal(body.documentPresent, false)
  assert.deepEqual(body.variables, [])
  assert.ok(body.hint)
})

test("bindings get:变量绑定解码成名字,字面量单独标出,画布值按槽位拆开", () => {
  const body = buildBindingsGet({ snapshot: snapshot(), nodeId: "nodeB" })

  assert.equal(body.indexed, true)
  assert.equal(body.node.breakpointId, "desktop")
  assert.deepEqual(body.canvas?.gap, { raw: "16px 20px", slots: { vertical: 16, horizontal: 20 } })
  assert.deepEqual(body.bindings, [
    {
      property: "gap",
      slot: "horizontal",
      kind: "variable",
      variableId: "v_space",
      variableName: "spacing.16",
      resolvedPx: 16,
    },
  ])
})

test("bindings get:字面量绑定不查库", () => {
  const body = buildBindingsGet({ snapshot: snapshot(), nodeId: "nodeG" })
  assert.deepEqual(body.bindings, [{ property: "borderRadius", slot: "topLeft", kind: "literal", value: 4 }])
})

test("bindings get:索引里没有这个节点时给提示,不报错", () => {
  const body = buildBindingsGet({
    snapshot: snapshot({ nodes: { nodeZ: node({ name: "Z" }) } }),
    nodeId: "nodeZ",
  })
  assert.equal(body.indexed, false)
  assert.deepEqual(body.bindings, [])
  assert.ok(body.hint)
})

test("bindings get:索引缺失 / 节点不存在都报结构化错误", () => {
  assert.throws(
    () => buildBindingsGet({ snapshot: snapshot({ index: null }), nodeId: "nodeA" }),
    (error: unknown) => error instanceof CliError && error.code === "INDEX_MISSING"
  )
  assert.throws(
    () => buildBindingsGet({ snapshot: snapshot({ nodes: {} }), nodeId: "nodeA" }),
    (error: unknown) => error instanceof CliError && error.code === "NODE_NOT_FOUND"
  )
})

test("audit:孤儿、不一致、失效条目、读不到、跳过各归各的桶", () => {
  const body = buildAudit({ projectId: "p1", sessionId: "s1", snapshot: snapshot() })

  assert.equal(body.indexComplete, true)
  assert.deepEqual(body.summary, {
    nodesChecked: 7,
    variableBindingsChecked: 4,
    orphans: 1,
    drift: 1,
    staleEntries: 1,
    unreadable: 1,
    skipped: 1,
  })
  assert.deepEqual(body.orphans, [
    { nodeId: "nodeC", name: "Chip", property: "borderRadius", slot: "topLeft", variableId: "v_missing" },
  ])
  assert.deepEqual(body.drift, [
    {
      nodeId: "nodeB",
      name: "Row",
      property: "gap",
      slot: "horizontal",
      variableId: "v_space",
      variableName: "spacing.16",
      breakpointId: "desktop",
      breakpointName: "Desktop",
      canvasPx: 20,
      expectedPx: 16,
    },
  ])
  assert.deepEqual(body.staleEntries, [{ nodeId: "nodeD" }])
  assert.deepEqual(body.unreadable, [{ nodeId: "nodeE", name: "Broken", error: "attribute read failed" }])
  assert.deepEqual(body.skipped, [
    { nodeId: "nodeF", property: "padding", slot: "top", reason: "canvas_value_not_px" },
  ])
})

test("audit:索引缺失时不报错,给出提示和空汇总", () => {
  const body = buildAudit({ projectId: "p1", sessionId: "s1", snapshot: snapshot({ index: null }) })

  assert.equal(body.ok, true)
  assert.equal(body.indexComplete, false)
  assert.equal(body.index, null)
  assert.equal(body.summary.nodesChecked, 0)
  assert.deepEqual(body.orphans, [])
  assert.equal(body.hint, INDEX_HINT)
  assert.ok(body.note)
})

test("audit:单节点更新留下的索引标记为不完整", () => {
  const body = buildAudit({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot({ index: indexText({ fullScanAt: null }) }),
  })
  assert.equal(body.indexComplete, false)
  assert.equal(body.hint, INDEX_HINT)
})

// ── 第 2a 期:status 覆盖率(按逻辑图层、跨断点副本算 1)──────────────

test("status coverage:同一逻辑图层的断点副本只算 1 层", () => {
  const nodes: Record<string, unknown> = {
    nodeA: { padding: ["v_space"] },
    nodeA_phone: { padding: ["v_space"] },
  }
  const body = buildStatus({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot({
      index: indexText({ nodes }),
      nodes: {
        nodeA: node({ breakpointName: "Desktop", values: canvas("16px", null, null) }),
        nodeA_phone: node({
          breakpointName: "Phone",
          values: canvas("12px", null, null),
          originalId: "nodeA",
          isReplica: true,
        }),
      },
    }),
  })

  assert.deepEqual(body.coverage, { boundLayers: 1, totalLayers: 1, ratio: 1 })
})

test("status coverage:字面量 / 已删 variable / 同一槽指向不同 variable 都不算完整", () => {
  const nodes: Record<string, unknown> = {
    nodeA: { padding: ["v_space"] },
    nodeA_phone: { padding: ["v_radius"] }, // 同一槽两个副本指向不同 variable
    nodeB: { gap: [12] }, // 字面量
    nodeC: { borderRadius: ["v_missing"] }, // 指向已删除的 variable
  }
  const body = buildStatus({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot({
      index: indexText({ nodes }),
      nodes: {
        nodeA: node({ name: "Card", breakpointName: "Desktop", values: canvas("16px", null, null) }),
        nodeA_phone: node({
          name: "Card",
          breakpointName: "Phone",
          values: canvas("16px", null, null),
          originalId: "nodeA",
          isReplica: true,
        }),
        nodeB: node({ name: "Row", breakpointName: "Desktop", values: canvas(null, "12px", null) }),
        nodeC: node({ name: "Chip", breakpointName: "Desktop", values: canvas(null, null, "4px") }),
      },
    }),
  })

  assert.equal(body.coverage?.totalLayers, 3)
  assert.equal(body.coverage?.boundLayers, 0)
  assert.equal(body.coverage?.ratio, 0)
})

test("status coverage:索引不完整时为 null,不拿半份索引冒充覆盖率", () => {
  const body = buildStatus({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot({ index: indexText({ fullScanAt: null, nodes: { nodeA: { padding: ["v_space"] } } }) }),
  })
  assert.equal(body.coverage, null)
})

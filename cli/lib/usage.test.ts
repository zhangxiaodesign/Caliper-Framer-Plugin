import { test } from "node:test"
import assert from "node:assert/strict"

import { buildUsageIndex, buildVariablesUsage, usageSummary } from "./usage.ts"
import { parseBindingIndex } from "../../src/core/bindingIndex.ts"
import type { RawSnapshot } from "./scripts.ts"

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v_aaaaaa", name: "space.card", category: "spacing", values: { "*": 24 } },
    { id: "v_bbbbbb", name: "space.card-pad", category: "spacing", values: { "*": { ref: "variable", id: "v_aaaaaa" } } },
    { id: "v_cccccc", name: "space.unused", category: "spacing", values: { "*": 8 } },
  ],
  presets: [],
  retired: [],
})} as const
`

function indexText(nodes: Record<string, unknown>, fullScanAt: string | null = "2026-11-11T00:00:00.000Z"): string {
  return `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-11-11T00:00:00.000Z",
    fullScanAt,
    pluginVersion: "1.0.1",
    nodes,
  })} as const`
}

function snapshot(overrides: Partial<RawSnapshot> = {}): RawSnapshot {
  return {
    codeFiles: ["CaliperVariables.ts", "CaliperBindings.ts"],
    codeFileErrors: [],
    document: DOCUMENT,
    index: indexText({ n1: { gap: ["v_aaaaaa", "v_aaaaaa"] } }),
    nodes: {
      n1: { exists: true, name: "Card", breakpointName: "Desktop", values: null, isReplica: false, isBreakpoint: false },
    },
    ...overrides,
  }
}

test("usage:列出图层 / 属性 / 断点和被谁引用", () => {
  const body = buildVariablesUsage({ snapshot: snapshot() })
  assert.equal(body.documentPresent, true)
  assert.equal(body.indexComplete, true)

  const card = body.variables.find(variable => variable.id === "v_aaaaaa")
  assert.ok(card)
  assert.deepEqual(card.layers, [
    { nodeId: "n1", name: "Card", breakpointName: "Desktop", properties: [{ property: "gap", slots: ["vertical", "horizontal"] }] },
  ])
  assert.deepEqual(card.counts, { layers: 1, properties: 1, slots: 2 })
  assert.deepEqual(card.referencedBy, [{ id: "v_bbbbbb", name: "space.card-pad" }])

  const unused = body.variables.find(variable => variable.id === "v_cccccc")
  assert.deepEqual(unused?.layers, [])
  assert.deepEqual(unused?.referencedBy, [])
})

test("usage:--id 只回一个;索引不完整时带说明", () => {
  const body = buildVariablesUsage({ snapshot: snapshot({ index: indexText({ n1: { gap: ["v_aaaaaa"] } }, null) }), variableId: "v_aaaaaa" })
  assert.equal(body.variables.length, 1)
  assert.equal(body.indexComplete, false)
  assert.match(body.note ?? "", /incomplete/)
})

test("buildUsageIndex:按节点汇总,并记录 variable 引用", () => {
  const index = indexText({ n2: { padding: ["v_aaaaaa"], gap: ["v_bbbbbb"] }, n1: { gap: ["v_aaaaaa"] } })
  const body = buildVariablesUsage({ snapshot: snapshot({ index }) })
  const parsed = parseBindingIndex(index, "test")
  const usage = buildUsageIndex(
    { schema: 4, breakpoints: [], variables: [], presets: [] },
    parsed
  )
  assert.equal(usage.uses.get("v_aaaaaa")?.length, 2)
  assert.equal(usage.uses.get("v_aaaaaa")?.[0]?.nodeId, "n1")
  assert.equal(usage.uses.get("v_aaaaaa")?.[1]?.property, "padding")
  assert.equal(body.variables.length, 3)
})

test("usageSummary 给出图层 / 绑定 / 引用计数", () => {
  const index = parseBindingIndex(indexText({ n1: { gap: ["v_aaaaaa"], padding: ["v_aaaaaa"] } }), "test")
  const usage = buildUsageIndex(
    {
      schema: 4,
      breakpoints: [],
      variables: [
        { id: "v_aaaaaa", name: "a", category: "spacing", values: { "*": 1 } },
        { id: "v_bbbbbb", name: "b", category: "spacing", values: { "*": { ref: "variable", id: "v_aaaaaa" } } },
      ],
      presets: [],
    },
    index
  )
  assert.deepEqual(usageSummary(usage, "v_aaaaaa"), { layers: 1, bindings: 2, referencedBy: 1 })
})

test("库文件缺失时 usage 仍返回空列表", () => {
  const body = buildVariablesUsage({ snapshot: snapshot({ document: null, index: null }) })
  assert.equal(body.documentPresent, false)
  assert.deepEqual(body.variables, [])
})

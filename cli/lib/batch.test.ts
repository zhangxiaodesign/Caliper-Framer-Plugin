import { test } from "node:test"
import assert from "node:assert/strict"

import { buildBatch, type BatchContext, type BatchSuccess } from "./batch.ts"
import { buildUsageIndex } from "./usage.ts"
import { parseBindingIndex } from "../../src/core/bindingIndex.ts"
import type { WriteOp } from "./plan.ts"
import type { CaliperDocument, DesignVariable } from "../../src/core/types.ts"
import { emptyDocument } from "../../src/core/types.ts"
import { planGroupRename } from "../../src/core/groupRename.ts"

const BREAKPOINTS: CaliperDocument["breakpoints"] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
]

function doc(variables: DesignVariable[], scale?: number): CaliperDocument {
  return {
    ...emptyDocument(),
    breakpoints: BREAKPOINTS,
    variables,
    ...(scale === undefined ? {} : { scale: { base: scale } }),
  }
}

function variable(id: string, name: string, values: DesignVariable["values"], category: DesignVariable["category"] = "spacing"): DesignVariable {
  return { id, name, category, values }
}

function context(input: CaliperDocument, indexText: string | null = null): BatchContext {
  return {
    usage: buildUsageIndex(input, parseBindingIndex(indexText, "test")),
    breakpoints: input.breakpoints,
    rand: () => 0.5,
  }
}

function apply(input: CaliperDocument, ops: WriteOp[], indexText: string | null = null): BatchSuccess {
  const outcome = buildBatch(input, ops, context(input, indexText))
  if (!outcome.ok) assert.fail(`batch failed at step ${outcome.step}: ${outcome.message}`)
  return outcome
}

function indexText(nodes: Record<string, unknown>): string {
  return `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-11-11T00:00:00.000Z",
    fullScanAt: "2026-11-11T00:00:00.000Z",
    pluginVersion: "1.0.1",
    nodes,
  })} as const`
}

test("create:没给名字用自动名;给了名字保留", () => {
  const base = doc([])
  const auto = apply(base, [
    { op: "variables.create", name: null, category: "spacing", assignments: [{ breakpointId: "*", value: 24 }] },
  ])
  assert.equal(auto.doc.variables.length, 1)
  assert.equal(auto.doc.variables[0]?.name, "spacing.24")
  assert.equal(auto.created.length, 1)

  const named = apply(base, [
    { op: "variables.create", name: "space.card", category: "spacing", assignments: [{ breakpointId: "*", value: 24 }] },
  ])
  assert.equal(named.doc.variables[0]?.name, "space.card")
})

test("create:刻度引用用 space.倍数", () => {
  const result = apply(doc([], 4), [
    {
      op: "variables.create",
      name: null,
      category: "spacing",
      assignments: [{ breakpointId: "*", value: { ref: "scale", step: 6 } }],
    },
  ])
  assert.equal(result.doc.variables[0]?.name, "space.6")
})

test("set:记录前值后值;inherit 删掉该断点", () => {
  const base = doc([variable("v_1", "space.card", { desktop: 24, tablet: 16 })])
  const result = apply(base, [
    {
      op: "variables.set",
      id: "v_1",
      assignments: [
        { breakpointId: "desktop", value: 28 },
        { breakpointId: "tablet", inherit: true },
      ],
    },
  ])
  assert.deepEqual(result.doc.variables[0]?.values, { desktop: 28 })
  assert.deepEqual(result.changes, [
    { op: "variables.set", variableId: "v_1", variableName: "space.card", breakpoint: "desktop", from: 24, to: 28 },
    { op: "variables.set", variableId: "v_1", variableName: "space.card", breakpoint: "tablet", from: 16, to: null },
  ])
})

test("改值不动入参(纯函数)", () => {
  const base = doc([variable("v_1", "spacing.24", { "*": 24 })])
  const before = JSON.stringify(base)
  apply(base, [{ op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 28 }] }])
  assert.equal(JSON.stringify(base), before)
})

test("自动名跟随值变;改过名的不跟随", () => {
  const auto = apply(doc([variable("v_1", "spacing.24", { "*": 24 })]), [
    { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 28 }] },
  ])
  assert.equal(auto.doc.variables[0]?.name, "spacing.28")
  assert.deepEqual(auto.renames, [{ variableId: "v_1", from: "spacing.24", to: "spacing.28", reason: "auto" }])

  const custom = apply(doc([variable("v_1", "space.section", { "*": 24 })]), [
    { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 28 }] },
  ])
  assert.equal(custom.doc.variables[0]?.name, "space.section")
  assert.equal(custom.renames.length, 0)
})

test("撞名保留旧名,不报错", () => {
  const base = doc([
    variable("v_1", "spacing.24", { "*": 24 }),
    variable("v_2", "spacing.28", { "*": 28 }),
  ])
  const result = apply(base, [
    { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 28 }] },
  ])
  assert.equal(result.doc.variables[0]?.name, "spacing.24")
  assert.ok(result.notes.some(note => note.includes("already taken")))
})

test("rename 之后名字不再跟随值", () => {
  const base = doc([variable("v_1", "spacing.24", { "*": 24 })])
  const result = apply(base, [
    { op: "variables.rename", id: "v_1", name: "space.card" },
    { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 32 }] },
  ])
  assert.equal(result.doc.variables[0]?.name, "space.card")
})

test("删除:被绑定或引用时拒绝;--force 才删并点名", () => {
  const base = doc([variable("v_1", "space.card", { "*": 24 }), variable("v_2", "space.ref", { "*": { ref: "variable", id: "v_1" } })])
  const index = indexText({ n1: { gap: ["v_1"] } })

  const refused = buildBatch(base, [{ op: "variables.delete", id: "v_1", force: false }], context(base, index))
  assert.equal(refused.ok, false)
  if (!refused.ok) {
    assert.equal(refused.code, "DELETE_IN_USE")
    assert.match(refused.message, /binding/)
    assert.match(refused.message, /v_2/)
  }
  assert.equal(base.variables.length, 2)

  const forced = apply(base, [{ op: "variables.delete", id: "v_1", force: true }], index)
  assert.equal(forced.doc.variables.length, 1)
  assert.ok((forced.doc.retired ?? []).some(entry => entry.id === "v_1"))
  assert.ok(forced.notes.some(note => note.includes("still in use")))
})

test("批内第 N 步失败时整批不返回文档,并指出失败步骤", () => {
  const base = doc([variable("v_1", "spacing.24", { "*": 24 })])
  const outcome = buildBatch(
    base,
    [
      { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 28 }] },
      { op: "variables.rename", id: "v_missing", name: "x" },
      { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: 32 }] },
    ],
    context(base)
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.step, 1)
    assert.equal(outcome.code, "VARIABLE_NOT_FOUND")
  }
  assert.equal(base.variables[0]?.values["*"], 24)
})

test("scale:设置 / 转引用 / 关掉全部定格", () => {
  const base = doc([variable("v_1", "layout.24", { "*": 24 }, "layout")], 4)
  const refs = apply(base, [{ op: "scale.convert", to: "refs" }])
  assert.deepEqual(refs.doc.variables[0]?.values, { "*": { ref: "scale", step: 6 } })
  assert.equal(refs.doc.variables[0]?.name, "layout.6")
  assert.deepEqual(refs.changes[0]?.to, { ref: "scale", step: 6 })

  const off = apply(refs.doc, [{ op: "scale.off" }])
  assert.equal(off.doc.scale, undefined)
  assert.deepEqual(off.doc.variables[0]?.values, { "*": 24 })

  const set = apply(base, [{ op: "scale.set", base: 8 }])
  assert.deepEqual(set.doc.scale, { base: 8 })
})

test("转引用:除不尽的保留数字并列进 skipped", () => {
  const base = doc([variable("v_1", "spacing.10", { "*": 10 })], 4)
  const result = apply(base, [{ op: "scale.convert", to: "refs" }])
  assert.deepEqual(result.doc.variables[0]?.values, { "*": 10 })
  assert.match(result.skipped[0]?.reason ?? "", /not-divisible/)
})

test("off 只能给 sticky", () => {
  const base = doc([variable("v_1", "spacing.24", { "*": 24 })])
  const outcome = buildBatch(
    base,
    [{ op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: "off" }] }],
    context(base)
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.equal(outcome.code, "INVALID_VALUE")

  const sticky = apply(doc([variable("v_1", "sticky.on", { "*": 24 }, "sticky")]), [
    { op: "variables.set", id: "v_1", assignments: [{ breakpointId: "*", value: "off" }] },
  ])
  assert.equal(sticky.doc.variables[0]?.values["*"], "off")
})

test("改名超过 NAME_MAX 报错", () => {
  const base = doc([variable("v_1", "a", { "*": 1 })])
  const outcome = buildBatch(
    base,
    [{ op: "variables.rename", id: "v_1", name: "x".repeat(65) }],
    context(base)
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.equal(outcome.code, "INVALID_VALUE")
})

test("路线图 B2:改组名后自动名不再随值变(和单个改名同一判定)", () => {
  const auto = variable("v1", "spacing.16", { desktop: 16 }, "spacing")
  const plan = planGroupRename([auto], { from: "spacing", to: "space" })
  if (!plan.ok) assert.fail(plan.message)
  const renamed = apply(
    doc([auto]),
    plan.changes.map(change => ({ op: "variables.rename", id: change.id, name: change.to }) as WriteOp)
  )
  assert.equal(renamed.doc.variables[0]?.name, "space.16")
  assert.deepEqual(renamed.renames, [
    { variableId: "v1", from: "spacing.16", to: "space.16", reason: "requested" },
  ])

  const next = apply(renamed.doc, [
    { op: "variables.set", id: "v1", assignments: [{ breakpointId: "desktop", value: 32 }] },
  ])
  assert.equal(next.doc.variables[0]?.name, "space.16", "改完名后不再跟着值变")
  assert.equal(next.renames.length, 0)
})

test("路线图 B2:新组名恰好等于按值算出的自动名时,仍算自动名(同一判据)", () => {
  const custom = variable("v1", "s.16", { desktop: 16 }, "spacing")
  const plan = planGroupRename([custom], { from: "s", to: "spacing" })
  if (!plan.ok) assert.fail(plan.message)
  const renamed = apply(
    doc([custom]),
    plan.changes.map(change => ({ op: "variables.rename", id: change.id, name: change.to }) as WriteOp)
  )
  assert.equal(renamed.doc.variables[0]?.name, "spacing.16")

  const next = apply(renamed.doc, [
    { op: "variables.set", id: "v1", assignments: [{ breakpointId: "desktop", value: 32 }] },
  ])
  assert.equal(next.doc.variables[0]?.name, "spacing.32", "名字仍等于自动名 → 继续跟随值")
})

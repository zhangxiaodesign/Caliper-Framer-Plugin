/**
 * 待同步清单的纯函数测试 —— 见 pendingChanges.ts。
 *
 * 覆盖:值改 / 新建 / 删除 / 改分类 / 只改名不算 / 刻度基准带出引用刻度的 /
 * 基线为空 / 和画布无关的文档变化不算。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  changedVariables,
  pendingChangeNames,
  PENDING_NAME_LIMIT,
} from "./pendingChanges.ts"
import type { CaliperDocument, DesignVariable, VariableValue } from "./types.ts"

function variable(
  id: string,
  values: DesignVariable["values"],
  overrides: Partial<DesignVariable> = {}
): DesignVariable {
  return { id, name: id, category: "spacing", values, ...overrides }
}

function doc(
  variables: DesignVariable[],
  overrides: Partial<CaliperDocument> = {}
): CaliperDocument {
  return { schema: 4, breakpoints: [], variables, presets: [], retired: [], ...overrides }
}

function ids(list: ReturnType<typeof changedVariables>): string[] | null {
  return list === null ? null : list.map(change => change.id)
}

test("baseline 为 null → 返回 null(不知道 ≠ 0 个)", () => {
  assert.equal(changedVariables(null, doc([variable("a", { "*": 8 })])), null)
})

test("没有任何变化 → 空清单", () => {
  const baseline = doc([variable("a", { "*": 8 }), variable("b", { desktop: 12 })])
  const current = doc([variable("a", { "*": 8 }), variable("b", { desktop: 12 })])
  assert.deepEqual(ids(changedVariables(baseline, current)), [])
})

test("改值命中,名字用当前文档的", () => {
  const baseline = doc([variable("a", { "*": 8 })])
  const current = doc([variable("a", { "*": 12 }, { name: "spacing.md" })])
  const changes = changedVariables(baseline, current)
  assert.deepEqual(changes, [{ id: "a", name: "spacing.md" }])
})

test("只加 / 删某个断点的值也算改值", () => {
  const baseline = doc([variable("a", { desktop: 8 })])
  const current = doc([variable("a", { desktop: 8, phone: 4 })])
  assert.deepEqual(ids(changedVariables(baseline, current)), ["a"])
})

test("新建命中", () => {
  const baseline = doc([variable("a", { "*": 8 })])
  const current = doc([variable("a", { "*": 8 }), variable("b", { "*": 24 })])
  assert.deepEqual(ids(changedVariables(baseline, current)), ["b"])
})

test("删除命中,名字取基线里的", () => {
  const baseline = doc([variable("a", { "*": 8 }, { name: "spacing.md" })])
  const current = doc([])
  assert.deepEqual(changedVariables(baseline, current), [{ id: "a", name: "spacing.md" }])
})

test("分类变化命中", () => {
  const baseline = doc([variable("a", { "*": 8 }, { category: "spacing" })])
  const current = doc([variable("a", { "*": 8 }, { category: "radius" })])
  assert.deepEqual(ids(changedVariables(baseline, current)), ["a"])
})

test("只改名不算 —— 画布上的值没变", () => {
  const baseline = doc([variable("a", { "*": 8 }, { name: "spacing.md" })])
  const current = doc([variable("a", { "*": 8 }, { name: "spacing.body" })])
  assert.deepEqual(ids(changedVariables(baseline, current)), [])
})

test("改刻度基准 → 引用刻度的 variable 全算上,没用刻度的不算", () => {
  const vars = [
    variable("scaled", { "*": { ref: "scale", step: 6 } }),
    variable("inExpr", { "*": { expr: [{ coef: 1, ref: { ref: "scale", step: 2 } }] } }),
    variable("plain", { "*": 16 }),
  ]
  const baseline = doc(vars.map(v => ({ ...v })), { scale: { base: 4 } })
  const current = doc(vars.map(v => ({ ...v })), { scale: { base: 6 } })
  assert.deepEqual(ids(changedVariables(baseline, current)), ["scaled", "inExpr"])
})

test("刻度基准没变时,引用刻度的 variable 不算待同步", () => {
  const vars = [variable("scaled", { "*": { ref: "scale", step: 6 } })]
  const baseline = doc(vars.map(v => ({ ...v })), { scale: { base: 4 } })
  const current = doc(vars.map(v => ({ ...v })), { scale: { base: 4 } })
  assert.deepEqual(ids(changedVariables(baseline, current)), [])
})

test("断点表 / 预设 / revision 变化不算 —— 只比 variable 的值、分类、存亡", () => {
  const vars = [variable("a", { "*": 8 })]
  const baseline = doc(vars.map(v => ({ ...v })), { revision: 1 })
  const current = doc(vars.map(v => ({ ...v })), {
    breakpoints: [{ id: "desktop", name: "Desktop", order: 800, isPrimary: true }],
    presets: [{ id: "p1", name: "Card", bindings: [] }],
    revision: 7,
  })
  assert.deepEqual(ids(changedVariables(baseline, current)), [])
})

test("值的对象字段顺序不同不算变化(结构化比较)", () => {
  const baseline = doc([variable("a", { "*": { ref: "scale", step: 6 } })])
  const shuffled = { step: 6, ref: "scale" } as unknown as VariableValue
  const current = doc([variable("a", { "*": shuffled })])
  assert.deepEqual(ids(changedVariables(baseline, current)), [])
})

test("同一 id 只出现一次(改值 + 刻度基准一起变)", () => {
  const vars = [variable("scaled", { "*": { ref: "scale", step: 6 } })]
  const baseline = doc([variable("scaled", { "*": { ref: "scale", step: 2 } })], {
    scale: { base: 4 },
  })
  const current = doc(vars, { scale: { base: 6 } })
  assert.deepEqual(ids(changedVariables(baseline, current)), ["scaled"])
})

test("清单最多列 10 个名字,其余折成计数", () => {
  const many = Array.from({ length: 13 }, (_, i) => ({ id: `v${i}`, name: `v${i}` }))
  const { names, rest } = pendingChangeNames(many)
  assert.equal(names.length, PENDING_NAME_LIMIT)
  assert.equal(rest, 3)
})

test("不超过 10 个时全列,不写「等 N 个」", () => {
  const few = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, name: `v${i}` }))
  assert.deepEqual(pendingChangeNames(few), { names: few.map(v => v.name), rest: 0 })
})

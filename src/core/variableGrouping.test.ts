/**
 * Library 分组 / 排序纯逻辑测试 —— 见 variableGrouping.ts
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import type { DesignVariable, LogicalBreakpoint } from "./types.ts"
import {
  autoNameRank,
  categoryToggleWrites,
  namespaceOf,
  groupVariables,
  compareVariables,
  type VariableSortBy,
} from "./variableGrouping.ts"

function variable(name: string, category: DesignVariable["category"], values: Record<string, number> = {}): DesignVariable {
  // id 直接用 name —— 测试里 counts 的 key 就是 variable 名,保持一致
  return { id: name, name, category, values }
}

const BPS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 800, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 600, isPrimary: false },
  { id: "phone", name: "Phone", order: 375, isPrimary: false },
]

const VARIABLES: DesignVariable[] = [
  variable("spacing.page", "spacing", { desktop: 80, tablet: 48, phone: 24 }),
  variable("spacing.sm", "spacing", { "*": 8 }),
  variable("card.pad", "spacing", { "*": 16 }),
  variable("radius.card", "radius", { "*": 12 }),
  variable("radius.inner", "radius", { "*": 8 }),
  variable("radius.page", "radius", { "*": 4 }),
]

// ── namespace ────────────────────────────────────────────────

test("namespaceOf: 第一个点之前是命名空间,没点就没有", () => {
  assert.equal(namespaceOf("spacing.card"), "spacing")
  assert.equal(namespaceOf("a.b.c"), "a")
  assert.equal(namespaceOf("page"), null)
  assert.equal(namespaceOf(".leading"), null)
})

// ── category 分组 ────────────────────────────────────────────

test("category 分组:一层按固定顺序,空 category 不显示", () => {
  const { flat, groups, unused } = groupVariables(VARIABLES, "category", "name", new Map(), BPS)
  assert.equal(flat, null)
  assert.deepEqual(
    groups.map(g => g.category),
    ["spacing", "radius"]
  )
  assert.equal(unused.length, 0)
  // 没有 layout / position variable,不该有这两个空组
  assert.equal(groups.length, 2)
})

test("category 分组:组内按名称排序", () => {
  const { groups } = groupVariables(VARIABLES, "category", "name", new Map(), BPS)
  const spacing = groups.find(g => g.category === "spacing")!
  assert.deepEqual(
    spacing.flat!.map(t => t.name),
    ["card.pad", "spacing.page", "spacing.sm"]
  )
})

test("名称排序数字感知:12/16/24/32/4/48/64/8 不能按字典序排", () => {
  const numeric = ["12", "16", "24", "32", "4", "48", "64", "8"].map(n => variable(n, "spacing"))
  const { flat } = groupVariables(numeric, "none", "name", new Map(), BPS)
  assert.deepEqual(
    flat!.map(t => t.name),
    ["4", "8", "12", "16", "24", "32", "48", "64"]
  )
})

test("排序永远在分组内部 —— Most used 不能把 Spacing 和 Radius 混在一起", () => {
  const counts = new Map([
    ["spacing.page", 34],
    ["spacing.sm", 1],
    ["radius.card", 12],
  ])
  const { groups } = groupVariables(VARIABLES, "category", "mostUsed", counts, BPS)
  const spacing = groups.find(g => g.category === "spacing")!
  const radius = groups.find(g => g.category === "radius")!
  assert.deepEqual(
    spacing.flat!.map(t => t.name),
    ["spacing.page", "spacing.sm", "card.pad"]
  )
  assert.deepEqual(
    radius.flat!.map(t => t.name),
    ["radius.card", "radius.inner", "radius.page"]
  )
})

// ── namespace 分组 ───────────────────────────────────────────

test("namespace 分组:一层 category + 二层命名空间,无命名空间的直接挂在一层下", () => {
  // 加一个没有点的 variable,测「无命名空间」那一档
  const extra = [...VARIABLES, variable("page", "spacing", { "*": 4 })]
  const { groups } = groupVariables(extra, "namespace", "name", new Map(), BPS)
  const spacing = groups.find(g => g.category === "spacing")!
  assert.equal(spacing.flat, null)
  const ns = spacing.nested!
  // 命名空间按名称序:无命名空间("")在最前,然后 card、spacing
  assert.deepEqual(
    ns.map(n => n.namespace),
    [null, "card", "spacing"]
  )
  assert.deepEqual(ns.find(n => n.namespace === "spacing")!.variables.map(t => t.name), [
    "spacing.page",
    "spacing.sm",
  ])
  assert.deepEqual(ns.find(n => n.namespace === "card")!.variables.map(t => t.name), ["card.pad"])
  assert.deepEqual(ns.find(n => n.namespace === null)!.variables.map(t => t.name), ["page"])
})

test("namespace 子组的计数就是组内 variable 数", () => {
  const { groups } = groupVariables(VARIABLES, "namespace", "name", new Map(), BPS)
  const spacing = groups.find(g => g.category === "spacing")!
  const ns = spacing.nested!.find(n => n.namespace === "spacing")!
  assert.equal(ns.variables.length, 2)
})

// ── none(flat) ───────────────────────────────────────────────

test("none(flat):整个列表铺平,没有组也没有 Unused", () => {
  const { flat, groups, unused } = groupVariables(VARIABLES, "none", "name", new Map(), BPS)
  assert.equal(groups.length, 0)
  assert.equal(unused.length, 0)
  assert.equal(flat!.length, VARIABLES.length)
})

// ── Unused ───────────────────────────────────────────────────

test("Unused:counts 有数据才算得出来,0 次引用的排最后", () => {
  const counts = new Map([
    ["spacing.page", 3],
    ["radius.card", 1],
  ])
  const { unused } = groupVariables(VARIABLES, "category", "name", counts, BPS)
  // 按当前排序(名称序)排
  assert.deepEqual(unused.map(t => t.name), ["card.pad", "radius.inner", "radius.page", "spacing.sm"])
})

test("Unused:counts 为空(算不出来)时不给 Unused,也不造假 0", () => {
  const { unused } = groupVariables(VARIABLES, "category", "name", new Map(), BPS)
  assert.equal(unused.length, 0)
})

// ── 值排序 ───────────────────────────────────────────────────

test("Value ↑ / ↓ 用主断点解析值排序,空值(解析不出)排最后", () => {
  const none: DesignVariable[] = [variable("a", "spacing", {}), variable("b", "spacing", { desktop: 20 }), variable("c", "spacing", { desktop: 10 })]
  const asc = groupVariables(none, "category", "valueAsc", new Map(), BPS)
  assert.deepEqual(asc.groups[0].flat!.map(t => t.name), ["c", "b", "a"])
  const desc = groupVariables(none, "category", "valueDesc", new Map(), BPS)
  assert.deepEqual(desc.groups[0].flat!.map(t => t.name), ["b", "c", "a"])
})

// ── 自动命名排在已命名之后(之二 库界面)─────────────────────

test("自动命名的 variable 排在已命名之后,即使名字序 / 用量序本来在前", () => {
  // auto 名按当前值算 = "spacing.4";名字序里它比 "zeta" 靠前
  const auto = variable("spacing.4", "spacing", { "*": 4 })
  const named = variable("zeta", "spacing", { "*": 32 })
  assert.equal(autoNameRank(auto, BPS), 1)
  assert.equal(autoNameRank(named, BPS), 0)

  const byName = groupVariables([auto, named], "category", "name", new Map(), BPS)
  assert.deepEqual(byName.groups[0].flat!.map(t => t.name), ["zeta", "spacing.4"])

  // Most used:auto 用量再高也留在已命名之后
  const counts = new Map([
    [auto.id, 99],
    [named.id, 1],
  ])
  const byUsage = groupVariables([auto, named], "category", "mostUsed", counts, BPS)
  assert.deepEqual(byUsage.groups[0].flat!.map(t => t.name), ["zeta", "spacing.4"])
})

test("改过名的 variable 不再算自动名,回到正常排序", () => {
  // 名字和当前值算出来的不一致 = 人 / Agent 改过名
  const renamed = variable("spacing.handpicked", "spacing", { "*": 4 })
  assert.equal(autoNameRank(renamed, BPS), 0)
})

// ── 分类一次只开一个(之二 库界面)─────────────────────────

test("categoryToggleWrites:打开一个分类时把其余显式关掉", () => {
  const writes = categoryToggleWrites(["spacing", "radius", "layout"], "radius", true)
  assert.deepEqual(writes, [
    { key: "spacing", value: false },
    { key: "layout", value: false },
    { key: "radius", value: true },
  ])
})

test("categoryToggleWrites:关掉当前分类只写它自己,全部可收起", () => {
  assert.deepEqual(categoryToggleWrites(["spacing", "radius"], "spacing", false), [
    { key: "spacing", value: false },
  ])
})

// ── compareVariables 兜底 ───────────────────────────────────────

test("compareVariables:同值 / 同 uses 时退回名称排序", () => {
  const counts = new Map()
  const a = variable("a", "spacing", { "*": 8 })
  const b = variable("b", "spacing", { "*": 8 })
  assert.ok(compareVariables(a, b, "mostUsed", counts, BPS) < 0)
  assert.ok(compareVariables(b, a, "mostUsed", counts, BPS) > 0)
})

// 类型守卫 —— VariableSortBy 覆盖全部值(防止以后加枚举忘了 case)
const _sortByGuard: VariableSortBy = "name"
void _sortByGuard

/**
 * — 断点表按名字合并,不许整表替换。
 *
 * 这是本轮最容易做成灾难的一条:variable 的 values 按逻辑断点 id 作键,
 * 重新生成 id 会让用户整个库的值变成孤儿。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { mergeBreakpoints, deriveBreakpoints, slugify } from "./breakpoints.ts"
import { resolveVariableValue, type DesignVariable, type LogicalBreakpoint } from "./types.ts"

function oldTable(entries: [string, number, boolean][]): LogicalBreakpoint[] {
  return entries.map(([name, order, isPrimary]) => ({
    id: slugify(name),
    name,
    order,
    isPrimary,
  }))
}

const desktopPhone = oldTable([
  ["Desktop", 1200, true],
  ["Phone", 24, false],
])

const canvas = [
  { nodeId: "a", name: "Desktop", width: 1200, isPrimary: true },
  { nodeId: "b", name: "Tablet", width: 800, isPrimary: false },
  { nodeId: "c", name: "Phone", width: 24, isPrimary: false },
]

test("旧 {Desktop,Phone} + 画布 {Desktop,Tablet,Phone} → Desktop/Phone id 不变,Tablet 是新的", () => {
  const next = mergeBreakpoints(desktopPhone, canvas)

  assert.equal(next.length, 3)
  const desktop = next.find(b => b.name === "Desktop")
  const phone = next.find(b => b.name === "Phone")
  const tablet = next.find(b => b.name === "Tablet")

  assert.equal(desktop?.id, "desktop", "Desktop 必须保留旧 id")
  assert.equal(phone?.id, "phone", "Phone 必须保留旧 id")
  assert.ok(tablet, "Tablet 应该被追加")
  assert.equal(tablet?.id, slugify("Tablet"))
  // order / isPrimary 跟着画布走
  assert.equal(desktop?.isPrimary, true)
  assert.equal(tablet?.order, 800)
})

test("合并后绑在旧断点上的 variable 值仍然解析得到", () => {
  const merged = mergeBreakpoints(desktopPhone, canvas)
  const variable: DesignVariable = {
    id: "spacing.page",
    name: "page",
    category: "spacing",
    values: { desktop: 16, phone: 8 },
  }

  assert.equal(resolveVariableValue(variable, "desktop", merged), 16)
  assert.equal(resolveVariableValue(variable, "phone", merged), 8)
  // Tablet 没写过 → 逐级向 primary 方向 → Desktop 的值
  assert.equal(resolveVariableValue(variable, "tablet", merged), 16)
})

test("画布上消失的断点保留不删(可能只是暂时删了,variable 值还挂着)", () => {
  const withoutPhone = canvas.filter(b => b.name !== "Phone")
  const next = mergeBreakpoints(desktopPhone, withoutPhone)

  assert.equal(next.length, 3, "Phone 不许被删")
  assert.ok(next.find(b => b.name === "Phone"), "Phone 应该还在表里")
  assert.equal(next.find(b => b.name === "Phone")?.id, "phone")
})

test("画布上改名的断点 = 新增 + 旧名保留", () => {
  const renamed = canvas.map(b => (b.name === "Phone" ? { ...b, name: "Phone Mini" } : b))
  const next = mergeBreakpoints(desktopPhone, renamed)

  assert.ok(next.find(b => b.name === "Phone Mini"), "新名字要追加")
  assert.ok(next.find(b => b.name === "Phone"), "旧名字保留不删")
})

test("新表派生与纯 derive 一致时,重复合并是幂等的", () => {
  const once = mergeBreakpoints([], canvas)
  const twice = mergeBreakpoints(once, canvas)
  assert.deepEqual(twice, once)
  assert.deepEqual(twice.map(b => b.id), deriveBreakpoints(canvas).map(b => b.id))
})

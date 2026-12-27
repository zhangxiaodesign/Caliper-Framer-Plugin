import { test } from "node:test"
import assert from "node:assert/strict"

import { autoNamePrefix, autoVariableName, isAutoVariableName } from "./autoName.ts"
import type { LogicalBreakpoint } from "./types.ts"

const BREAKPOINTS: LogicalBreakpoint[] = [
  { id: "desktop-xl", name: "Desktop XL", order: 1500, isPrimary: false },
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

test("纯数字:分类 + 各断点值,断点从宽到窄", () => {
  assert.equal(
    autoVariableName({ category: "spacing", values: { tablet: 20, desktop: 24, phone: 16 } }, BREAKPOINTS),
    "spacing.24-20-16"
  )
})

test("只有 * 时名字只有一个值", () => {
  assert.equal(autoVariableName({ category: "radius", values: { "*": 8 } }, BREAKPOINTS), "radius.8")
})

test("刻度引用用分类前缀 + 倍数,spacing 写成 space", () => {
  assert.equal(autoNamePrefix("spacing"), "spacing")
  assert.equal(autoNamePrefix("spacing", "scale"), "space")
  assert.equal(autoNamePrefix("radius"), "radius")
  assert.equal(
    autoVariableName({ category: "spacing", values: { "*": { ref: "scale", step: 6 } } }, BREAKPOINTS),
    "space.6"
  )
  assert.equal(
    autoVariableName({ category: "layout", values: { desktop: { ref: "scale", step: 3 } } }, BREAKPOINTS),
    "layout.3"
  )
})

test("sticky 的 off 和引用 variable 也有稳定 token", () => {
  assert.equal(autoVariableName({ category: "sticky", values: { "*": "off" } }, BREAKPOINTS), "sticky.off")
  assert.equal(
    autoVariableName({ category: "radius", values: { "*": { ref: "variable", id: "v_abcdef" } } }, BREAKPOINTS),
    "radius.var"
  )
})

test("* 与具体断点同时存在时,* 排在最后", () => {
  assert.equal(
    autoVariableName({ category: "spacing", values: { tablet: 12, "*": 24 } }, BREAKPOINTS),
    "spacing.12-24"
  )
})

test("断点表里没有的旧键按 id 排序,名字仍然确定", () => {
  assert.equal(
    autoVariableName({ category: "spacing", values: { zeta: 4, alpha: 2 } }, BREAKPOINTS),
    "spacing.2-4"
  )
})

test("空值只用分类前缀", () => {
  assert.equal(autoVariableName({ category: "position", values: {} }, BREAKPOINTS), "position")
})

test("isAutoVariableName 只认当前值算出的名字", () => {
  const values = { desktop: 24, tablet: 20 }
  assert.equal(isAutoVariableName("spacing.24-20", { category: "spacing", values }, BREAKPOINTS), true)
  assert.equal(isAutoVariableName("space.section", { category: "spacing", values }, BREAKPOINTS), false)
})

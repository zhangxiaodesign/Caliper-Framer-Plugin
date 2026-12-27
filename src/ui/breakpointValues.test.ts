/**
 * 生效阶梯 / 断点详情条的数据层测试 —— 纯函数在 variableValueSummary.ts,
 * 渲染组件(breakpointValues.tsx)只有薄薄一层,规则全在这里验证。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import type { DesignVariable, LogicalBreakpoint } from "../core/types.ts"
import { breakpointDetailText, effectiveLadder, breakpointValues } from "./variableValueSummary.ts"

function variable(values: Record<string, number>): DesignVariable {
  return { id: "spacing.page", name: "spacing.page", category: "spacing", values }
}

const BPS: LogicalBreakpoint[] = [
  { id: "xl", name: "Desktop XL", order: 1000, isPrimary: false },
  { id: "desktop", name: "Desktop", order: 800, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 600, isPrimary: false },
  { id: "phone", name: "Phone", order: 375, isPrimary: false },
]

function shownValues(ladder: ReturnType<typeof effectiveLadder>) {
  if (ladder.single) return [ladder.single.value]
  return ladder.items
    .filter(i => i.kind === "value")
    .map(i => (i.kind === "value" ? i.value : null))
}

function shownIds(ladder: ReturnType<typeof effectiveLadder>) {
  if (ladder.single) return [ladder.single.bp.id]
  return ladder.items.filter(i => i.kind === "value").map(i => (i.kind === "value" ? i.bp.id : null))
}

test("生效阶梯:4 档项目位置完整,{desktop:80, phone:24} 是 4 位(继承来的照常占位)", () => {
  const ladder = effectiveLadder(variable({ desktop: 80, phone: 24 }), BPS, "desktop")
  assert.equal(ladder.single, null)
  // XL 继承 desktop 80;Tablet 继承 desktop 80;Phone 24
  assert.deepEqual(shownValues(ladder), [80, 80, 80, 24])
  // 位置与断点一一对应,从宽到窄
  assert.deepEqual(shownIds(ladder), ["xl", "desktop", "tablet", "phone"])
})

test("生效阶梯:当前档 = 只标传进来的那一档", () => {
  const ladder = effectiveLadder(variable({ xl: 120, desktop: 80, tablet: 48, phone: 24 }), BPS, "phone")
  const cur = ladder.items.filter(i => i.kind === "value" && i.current)
  assert.equal(cur.length, 1)
  assert.equal(cur[0].kind === "value" && cur[0].bp.id, "phone")
})

test("生效阶梯:全档同值 → 一个数,不制造噪音", () => {
  const ladder = effectiveLadder(variable({ "*": 16 }), BPS, "desktop")
  assert.equal(ladder.single?.value, 16)
  assert.equal(ladder.items.length, 0)
})

test("生效阶梯:全部解析不出 → 单个 —(现状规则:全档同值给一个数)", () => {
  const ladder = effectiveLadder(variable({}), BPS, null)
  assert.equal(ladder.single?.value, null)
  assert.equal(ladder.items.length, 0)
})

test("生效阶梯:超过 4 档、当前档在最后一位时仍可见(V3)", () => {
  const five: LogicalBreakpoint[] = [
    ...BPS,
    { id: "watch", name: "Watch", order: 200, isPrimary: false },
  ]
  const ladder = effectiveLadder(
    variable({ xl: 120, desktop: 80, tablet: 48, phone: 24, watch: 12 }),
    five,
    "watch"
  )
  assert.ok(shownIds(ladder).includes("watch"), "当前档必须可见")
  // 两端用 … 补位,数字不超过 3 个
  const dots = ladder.items.filter(i => i.kind === "ellipsis").length
  assert.ok(dots >= 1)
  assert.ok(shownIds(ladder).length <= 3)
})

test("生效阶梯:超过 4 档、当前档在中间 → 以当前档为中心取 3 档 + 两端 …", () => {
  const five: LogicalBreakpoint[] = [
    ...BPS,
    { id: "watch", name: "Watch", order: 200, isPrimary: false },
  ]
  const ladder = effectiveLadder(
    variable({ xl: 120, desktop: 80, tablet: 48, phone: 24, watch: 12 }),
    five,
    "tablet"
  )
  assert.deepEqual(shownIds(ladder), ["desktop", "tablet", "phone"])
  const dots = ladder.items.filter(i => i.kind === "ellipsis").length
  assert.equal(dots, 2)
})

test("详情条字符串:全档一行,继承来的照常显示(★ 由渲染层加)", () => {
  const t = variable({ desktop: 80, phone: 24 })
  assert.equal(breakpointDetailText(t, BPS), "Desktop XL 80 · Desktop 80 · Tablet 80 · Phone 24")
})

test("详情条数据:own 标记区分写过 vs 继承", () => {
  const t = variable({ desktop: 80, phone: 24 })
  const parts = breakpointValues(t, BPS)
  const own = parts.filter(p => p.own).map(p => p.bp.id)
  assert.deepEqual(own, ["desktop", "phone"])
  const inherited = parts.filter(p => !p.own).map(p => p.bp.id)
  assert.deepEqual(inherited, ["xl", "tablet"])
})

// 2026-12-22 真机崩溃回归:BreakpointDetailBar 里 valueCharacters 首渲即调用 textOf,
// textOf 若声明在其后就是 const TDZ,浮层带候选变量时整面板进错误边界
// (ReferenceError: Cannot access 'textOf' before initialization,author 真机实测)。
test("渲染回归:textOf 必须先于 valueCharacters 声明(const TDZ)", async () => {
  const { readFileSync } = await import("node:fs")
  const source = readFileSync(new URL("./breakpointValues.tsx", import.meta.url), "utf8")
  const textOfDecl = source.indexOf("const textOf =")
  const valueChars = source.indexOf("const valueCharacters =")
  assert.ok(textOfDecl !== -1 && valueChars !== -1, "两个声明都应存在")
  assert.ok(
    textOfDecl < valueChars,
    "textOf 必须声明在 valueCharacters 之前,否则首渲 TDZ 崩溃"
  )
})

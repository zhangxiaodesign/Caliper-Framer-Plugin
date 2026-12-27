/**
 * 规范检查纯逻辑测试 —— 见 specCheck.ts
 *
 * 覆盖 BRIEF 里的每条验收:exact / near(2 推荐、3 不推荐)/ null /
 * 多断点里一个解析不出 / 平手按名字;漏改提示的窄 / 宽 / 单断点 / radius;
 * propertySummary 的 50% 保留单位。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { expand } from "./cssValue.ts"
import type { DesignVariable, LogicalBreakpoint, VariableValue } from "./types.ts"
import { missedChange, recommendVariable, summaryValuePart } from "./specCheck.ts"
import { formatPropertyRead } from "../ui/propertyRead.ts"

const BPS: LogicalBreakpoint[] = [
  { id: "xl", name: "Desktop XL", order: 1000, isPrimary: false },
  { id: "desktop", name: "Desktop", order: 800, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 600, isPrimary: false },
  { id: "phone", name: "Phone", order: 375, isPrimary: false },
]

function variable(
  name: string,
  values: Record<string, VariableValue>,
  category: DesignVariable["category"] = "spacing"
): DesignVariable {
  return { id: name, name, category, values }
}

// ── recommendVariable ───────────────────────────────────────

test("推荐:每个断点都相等 → exact", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24, tablet: 16 } }
  const rec = recommendVariable(
    entry,
    [
      variable("spacing.sm", { desktop: 24, tablet: 16 }),
      variable("spacing.lg", { desktop: 32, tablet: 24 }),
    ],
    BPS
  )
  assert.equal(rec?.variable.id, "spacing.sm")
  assert.equal(rec?.kind, "exact")
  assert.equal(rec?.maxDelta, 0)
})

test("推荐:差 2px 仍推荐 near,并带最大差值", () => {
  const entry = { property: "padding" as const, signature: { desktop: 26 } }
  const rec = recommendVariable(entry, [variable("spacing.sm", { desktop: 24 })], BPS)
  assert.equal(rec?.variable.id, "spacing.sm")
  assert.equal(rec?.kind, "near")
  assert.equal(rec?.maxDelta, 2)
})

test("推荐:差 3px 超出近似范围 → null", () => {
  const entry = { property: "padding" as const, signature: { desktop: 27 } }
  assert.equal(recommendVariable(entry, [variable("spacing.sm", { desktop: 24 })], BPS), null)
})

test("推荐:分类对不上 → null(和下拉同一个过滤)", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24 } }
  assert.equal(
    recommendVariable(entry, [variable("radius.card", { desktop: 24 }, "radius")], BPS),
    null
  )
})

test("推荐:多断点里有一个解析不出(引用失效)就排除这个候选 → null", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24, tablet: 16 } }
  const broken = variable("spacing.broken", {
    desktop: 24,
    tablet: { ref: "variable", id: "missing" },
  })
  assert.equal(recommendVariable(entry, [broken], BPS), null)
})

test("推荐:% / fit 等非 px 值解析不出 → 不算候选", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24 } }
  assert.equal(
    recommendVariable(entry, [variable("spacing.percent", { desktop: { unit: "%", value: 24 } })], BPS),
    null
  )
})

test("推荐:平手按 variable 名字排序取第一个,结果稳定", () => {
  const entry = { property: "padding" as const, signature: { desktop: 25 } }
  const rec = recommendVariable(
    entry,
    [
      variable("spacing.zz", { desktop: 24 }),
      variable("spacing.aa", { desktop: 26 }),
    ],
    BPS
  )
  assert.equal(rec?.variable.id, "spacing.aa")
  assert.equal(rec?.kind, "near")
  assert.equal(rec?.maxDelta, 1)
})

test("推荐:完全相等优先于总差更小的近似", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24, tablet: 16 } }
  const rec = recommendVariable(
    entry,
    [
      variable("spacing.near", { desktop: 24, tablet: 15 }), // 总差 1
      variable("spacing.exact", { desktop: 24, tablet: 16 }), // 总差 0,但名字靠后
    ],
    BPS
  )
  assert.equal(rec?.variable.id, "spacing.exact")
  assert.equal(rec?.kind, "exact")
})

test("推荐:近似取总差最小的(不按最大差挑)", () => {
  const entry = {
    property: "gap" as const,
    signature: { desktop: 20, tablet: 12, phone: 10 },
  }
  const rec = recommendVariable(
    entry,
    [
      variable("spacing.a", { desktop: 18, tablet: 12, phone: 10 }), // 总差 2,最大 2
      variable("spacing.b", { desktop: 19, tablet: 11, phone: 9 }), // 总差 3,最大 1
    ],
    BPS
  )
  assert.equal(rec?.variable.id, "spacing.a")
  assert.equal(rec?.maxDelta, 2)
})

test("推荐:签名里的 * 走全断点解析", () => {
  const entry = { property: "gap" as const, signature: { "*": 8 } }
  const rec = recommendVariable(entry, [variable("spacing.xs", { "*": 8 })], BPS)
  assert.equal(rec?.variable.id, "spacing.xs")
  assert.equal(rec?.kind, "exact")
})

// ── missedChange ────────────────────────────────────────────

test("漏改:padding 窄断点和主断点相同 → 提示这些断点", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24, tablet: 24, phone: 24 } }
  const hint = missedChange(entry, BPS)
  assert.equal(hint?.primary.id, "desktop")
  assert.deepEqual(hint?.narrower.map(bp => bp.id), ["tablet", "phone"])
})

test("漏改:比主断点宽的档相同 → 不提示", () => {
  const entry = { property: "gap" as const, signature: { xl: 12, desktop: 12, tablet: 8 } }
  assert.equal(missedChange(entry, BPS), null)
})

test("漏改:只有一个断点 → 不提示", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24 } }
  assert.equal(missedChange(entry, BPS), null)
})

test("漏改:radius 相同 → 不提示", () => {
  const entry = { property: "borderRadius" as const, signature: { desktop: 12, tablet: 12 } }
  assert.equal(missedChange(entry, BPS), null)
})

test("漏改:窄档不同 → 不提示", () => {
  const entry = { property: "padding" as const, signature: { desktop: 24, tablet: 16, phone: 8 } }
  assert.equal(missedChange(entry, BPS), null)
})

// ── propertySummary 的分量格式化 ────────────────────────────

test("propertySummary:50% 保留百分号,显示成 all 50%", () => {
  const parts = expand("borderRadius", "50%").map(summaryValuePart)
  assert.deepEqual(parts, ["50%", "50%", "50%", "50%"])
  assert.equal(formatPropertyRead("borderRadius", parts, true), "all 50%")
})

test("propertySummary:px 照旧去掉单位,fit / fill 原样", () => {
  assert.equal(summaryValuePart("24px"), "24")
  assert.equal(summaryValuePart("12.4px"), "12")
  assert.equal(summaryValuePart("fit"), "fit")
  assert.equal(summaryValuePart("fill"), "fill")
})

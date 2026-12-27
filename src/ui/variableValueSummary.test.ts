/**
 * Library 值列渲染规则测试 —— 见 variableValueSummary.ts 的 variableValueColumn。
 * 只列真正定义了的断点,继承来的不显示;超过 3 个折叠 + hover tip。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { resolveVariableValueSource, type DesignVariable, type LogicalBreakpoint } from "../core/types.ts"
import { variableValueColumn, conflictingBreakpointId } from "./variableValueSummary.ts"

function variable(values: Record<string, number>): DesignVariable {
  return { id: "spacing.page", name: "spacing.page", category: "spacing", values }
}

const BPS: LogicalBreakpoint[] = [
  { id: "xl", name: "Desktop XL", order: 1000, isPrimary: false },
  { id: "desktop", name: "Desktop", order: 800, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 600, isPrimary: false },
  { id: "phone", name: "Phone", order: 375, isPrimary: false },
]

test("只写了 * → 单个数字", () => {
  assert.deepEqual(variableValueColumn(variable({ "*": 16 }), BPS), { text: "16" })
})

test("定义了多个断点 → 按 order 从宽到窄列出,继承来的不显示;tip 恒有", () => {
  const t = variable({ desktop: 80, tablet: 48, phone: 24 })
  // tablet 没有值也不显示 —— 它继承 desktop,显示了就是重复
  assert.deepEqual(variableValueColumn(t, BPS), {
    text: "80 · 48 · 24",
    tip: "Desktop 80 · Tablet 48 · Phone 24",
  })
})

test("只定义一部分断点 → 只列真正定义的那几个;tip 恒有", () => {
  const t = variable({ desktop: 80, phone: 24 })
  assert.deepEqual(variableValueColumn(t, BPS), {
    text: "80 · 24",
    tip: "Desktop 80 · Phone 24",
  })
})

test("超过 3 个 → 前 2 个 + … ,完整映射交给 hover tip", () => {
  const t = variable({ xl: 120, desktop: 80, tablet: 48, phone: 24 })
  const col = variableValueColumn(t, BPS)
  assert.equal(col.text, "120 · 80 · …")
  assert.equal(col.tip, "Desktop XL 120 · Desktop 80 · Tablet 48 · Phone 24")
})

test("什么都没写 → —", () => {
  assert.deepEqual(variableValueColumn(variable({}), BPS), { text: "—" })
})

test("* 和具体断点并存 → 具体断点覆盖 *,只列覆盖后的", () => {
  const t = variable({ "*": 8, desktop: 80 })
  assert.deepEqual(variableValueColumn(t, BPS), {
    text: "80",
    tip: "Desktop 80",
  })
})

test("* 和非主断点覆盖并存 → 主断点那一档也要列出来", () => {
  const t = variable({ "*": 24, tablet: 30 })
  assert.deepEqual(variableValueColumn(t, BPS), {
    text: "24 · 30",
    tip: "Desktop 24 · Tablet 30",
  })
})


test("Modified:只定位绑定变量的当前冲突断点，包括继承值", () => {
  const v = variable({ desktop: 24 })
  assert.equal(conflictingBreakpointId(v, v.id, { id: "phone", mixed: false }, true, BPS), "phone")
  assert.equal(conflictingBreakpointId(v, v.id, { id: "phone", mixed: false }, false, BPS), null)
})

test("Modified:预览其他变量或丢失绑定不着色", () => {
  const v = variable({ desktop: 24 })
  assert.equal(conflictingBreakpointId(v, "other", { id: "desktop", mixed: false }, true, BPS), null)
  assert.equal(conflictingBreakpointId(null, v.id, { id: "desktop", mixed: false }, true, BPS), null)
})

test("Modified:无明确断点不猜测主断点", () => {
  const v = variable({ desktop: 24 })
  for (const selection of [{ id: null, mixed: false }, { id: "desktop", mixed: true }, { id: "removed", mixed: false }]) {
    assert.equal(conflictingBreakpointId(v, v.id, selection, true, BPS), null)
  }
})

test("继承提示来源与解析值一致，包括零值与主断点回退", () => {
  assert.deepEqual(resolveVariableValueSource(variable({ "*": 8 }), "phone", BPS), { value: 8, breakpointId: "desktop" })
  assert.deepEqual(resolveVariableValueSource(variable({ desktop: 8, tablet: 0 }), "phone", BPS), { value: 0, breakpointId: "tablet" })
  assert.deepEqual(resolveVariableValueSource(variable({ desktop: 8 }), "xl", BPS), { value: 8, breakpointId: "desktop" })
  assert.deepEqual(resolveVariableValueSource(variable({ phone: 25 }), "phone", BPS), { value: 25, breakpointId: "phone" })
  assert.equal(resolveVariableValueSource(variable({}), "phone", BPS), null)
})

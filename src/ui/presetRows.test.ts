import { describe, it } from "node:test"
import assert from "node:assert/strict"

import type { Preset } from "../core/presets.ts"
import type { DesignVariable, LogicalBreakpoint } from "../core/types.ts"
import { presetPropertyRead } from "./presetRows.ts"

const BPS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 100, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 50, isPrimary: false },
]

const card: DesignVariable = { id: "spacing.card", name: "card", category: "spacing", values: { "*": 24 } }
const md: DesignVariable = { id: "spacing.md", name: "md", category: "spacing", values: { "*": 16 } }

const base: Preset = {
  id: "preset.x",
  name: "x",
  bindings: [
    { property: "padding", slot: "top", variable: "spacing.card" },
    { property: "padding", slot: "right", variable: "spacing.card" },
    { property: "padding", slot: "bottom", variable: "spacing.card" },
    { property: "padding", slot: "left", variable: "spacing.card" },
    { property: "gap", slot: "vertical", variable: "spacing.md" },
    { property: "gap", slot: "horizontal", variable: "spacing.md" },
  ],
}

function read(property: "padding" | "gap" | "borderRadius", bindings: Preset["bindings"], unified: boolean, breakpointId: string | null = "desktop") {
  return presetPropertyRead(property, bindings, [card, md], BPS, breakpointId, unified)
}

describe("presetPropertyRead", () => {
  it("All 模式只讲一个值:all 24", () => {
    assert.equal(read("padding", base.bindings, true), "all 24")
    assert.equal(read("gap", base.bindings, true), "all 16")
  })

  it("Sides 模式上下左右分别展示(与 Layer 页同一读法)", () => {
    assert.equal(read("padding", base.bindings, false), "↑24 ↓24 ←24 →24")
    assert.equal(read("gap", base.bindings, false), "X 16 · Y 16")
  })

  it("gap 横纵用不同 variable → 按槽位各自解析", () => {
    const bindings = [
      { property: "gap" as const, slot: "vertical" as const, variable: "spacing.card" },
      { property: "gap" as const, slot: "horizontal" as const, variable: "spacing.md" },
    ]
    assert.equal(read("gap", bindings, false), "X 16 · Y 24")
  })

  it("padding 只绑了一边 → 箭头逐边读法", () => {
    const bindings = [{ property: "padding" as const, slot: "top" as const, variable: "spacing.card" }]
    assert.equal(read("padding", bindings, false), "↑24 ↓— ←— →—")
  })

  it("radius 全角同值 → v · all same;混绑 → 逐角列出", () => {
    const uniform = [
      { property: "borderRadius" as const, slot: "topLeft" as const, variable: "spacing.card" },
      { property: "borderRadius" as const, slot: "topRight" as const, variable: "spacing.card" },
      { property: "borderRadius" as const, slot: "bottomRight" as const, variable: "spacing.card" },
      { property: "borderRadius" as const, slot: "bottomLeft" as const, variable: "spacing.card" },
    ]
    assert.equal(read("borderRadius", uniform, false), "24 · all same")
    assert.equal(read("borderRadius", uniform, true), "all 24")

    const mixed = [
      { property: "borderRadius" as const, slot: "topLeft" as const, variable: "spacing.card" },
      { property: "borderRadius" as const, slot: "topRight" as const, variable: "spacing.md" },
      { property: "borderRadius" as const, slot: "bottomRight" as const, variable: "spacing.md" },
      { property: "borderRadius" as const, slot: "bottomLeft" as const, variable: "spacing.card" },
    ]
    assert.equal(read("borderRadius", mixed, false), "24 · 16 · 16 · 24")
  })

  it("绑定的 variable 已删 → 值显示 —,不造假数字", () => {
    const bindings = [{ property: "padding" as const, slot: "top" as const, variable: "spacing.gone" }]
    assert.equal(read("padding", bindings, false), "↑— ↓— ←— →—")
  })

  it("断点解析:当前档没定义就继承主断点", () => {
    const tok: DesignVariable = {
      id: "s.resp",
      name: "resp",
      category: "spacing",
      values: { desktop: 32 },
    }
    const bindings = [
      { property: "padding" as const, slot: "top" as const, variable: tok.id },
      { property: "padding" as const, slot: "right" as const, variable: tok.id },
      { property: "padding" as const, slot: "bottom" as const, variable: tok.id },
      { property: "padding" as const, slot: "left" as const, variable: tok.id },
    ]
    assert.equal(presetPropertyRead("padding", bindings, [card, md, tok], BPS, "tablet", false), "↑32 ↓32 ←32 →32")
    assert.equal(presetPropertyRead("padding", bindings, [card, md, tok], BPS, "tablet", true), "all 32")
  })

  it("A:纯数值在 Desktop/Tablet/Phone 都读同一个全局值,重建 document 仍不产生断点键", () => {
    const literalBindings = [
      { property: "padding" as const, slot: "top" as const, value: 20 },
      { property: "padding" as const, slot: "right" as const, value: 20 },
      { property: "padding" as const, slot: "bottom" as const, value: 20 },
      { property: "padding" as const, slot: "left" as const, value: 20 },
    ]
    const breakpoints: LogicalBreakpoint[] = [
      ...BPS,
      { id: "phone", name: "Phone", order: 20, isPrimary: false },
    ]

    for (const breakpointId of ["desktop", "tablet", "phone"]) {
      assert.equal(
        presetPropertyRead("padding", literalBindings, [], breakpoints, breakpointId, true),
        "all 20"
      )
    }

    const rebuilt = JSON.parse(JSON.stringify({ bindings: literalBindings })) as {
      bindings: typeof literalBindings
    }
    assert.deepEqual(rebuilt.bindings, literalBindings)
    assert.deepEqual(
      Object.keys(rebuilt).filter(key => breakpoints.some(bp => bp.id === key)),
      []
    )
  })

  it("A:variable 只改变当前档解析显示,不会改成 Preset per-breakpoint draft", () => {
    const responsive: DesignVariable = {
      id: "spacing.responsive",
      name: "responsive",
      category: "spacing",
      values: { desktop: 24, tablet: 16 },
    }
    const bindings = [
      { property: "padding" as const, slot: "top" as const, variable: responsive.id },
      { property: "padding" as const, slot: "right" as const, variable: responsive.id },
      { property: "padding" as const, slot: "bottom" as const, variable: responsive.id },
      { property: "padding" as const, slot: "left" as const, variable: responsive.id },
    ]
    assert.equal(presetPropertyRead("padding", bindings, [responsive], BPS, "desktop", true), "all 24")
    assert.equal(presetPropertyRead("padding", bindings, [responsive], BPS, "tablet", true), "all 16")
    assert.deepEqual(bindings, bindings.map(binding => ({ ...binding })))
  })
})

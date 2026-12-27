import { test } from "node:test"
import assert from "node:assert/strict"

import { computeSlotView, effectiveBinding, parseSlotPx, type SelectedNode } from "./slotView.ts"
import { ALL_SLOTS, SLOTS, oppositeSlot } from "./cssValue.ts"
import type { Binding } from "./types.ts"

const node = (padding: string | null, bindings: Binding[] = []): SelectedNode => ({
  values: { padding },
  bindings,
})

// ── 单选 ──────────────────────────────────────────────────────

test("单选:未绑定的边显示原始数值", () => {
  const view = computeSlotView([node("80px 40px 80px 40px")], "padding", "left")
  assert.equal(view.value, "40px")
  assert.equal(view.variable, null)
  assert.equal(view.mixed, false)
})

test("单选:绑了这条边就显示 variable", () => {
  const view = computeSlotView(
    [node("80px", [{ property: "padding", slot: "left", variable: "spacing.page" }])],
    "padding",
    "left"
  )
  assert.equal(view.variable, "spacing.page")
})

const fourSides = (variable: string): Binding[] =>
  (["top", "right", "bottom", "left"] as const).map(slot => ({
    property: "padding" as const,
    slot,
    variable,
  }))

test("「统一」= 四条相同的分量绑定,中间格由此推导", () => {
  const bindings = fourSides("spacing.page")
  for (const slot of ["top", "right", "bottom", "left"] as const) {
    assert.equal(computeSlotView([node("80px", bindings)], "padding", slot).variable, "spacing.page")
  }
  assert.equal(computeSlotView([node("80px", bindings)], "padding", ALL_SLOTS).variable, "spacing.page")
})

test("改一条边不影响其它边 —— 取消「all」数据概念就是为了这个", () => {
  const bindings: Binding[] = [
    ...fourSides("spacing.page").filter(b => b.slot !== "left"),
    { property: "padding", slot: "left", variable: "spacing.gutter" },
  ]
  assert.equal(computeSlotView([node("80px", bindings)], "padding", "left").variable, "spacing.gutter")
  assert.equal(computeSlotView([node("80px", bindings)], "padding", "top").variable, "spacing.page")
  // 不再是「统一」了
  assert.equal(computeSlotView([node("80px", bindings)], "padding", ALL_SLOTS).variable, null)
})

test("只绑了部分边时,中间格不算已绑定", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.page" }]
  assert.equal(computeSlotView([node("80px", bindings)], "padding", ALL_SLOTS).variable, null)
})

test("「全部」格:四边相同才有确定值,否则为 null", () => {
  assert.equal(computeSlotView([node("80px")], "padding", ALL_SLOTS).value, "80px")
  assert.equal(computeSlotView([node("80px 40px")], "padding", ALL_SLOTS).value, null)
})

// ── 偏离检测 ─────────────────────────────────────────────────

test("偏离:绑着 variable 但画布值对不上 → drifted", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.page" }]
  // variable 该是 80,画布上是 99
  const view = computeSlotView([node("99px", bindings)], "padding", "top", () => 80)
  assert.equal(view.drifted, true)
})

test("偏离:值对得上就不算偏离", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.page" }]
  assert.equal(computeSlotView([node("80px", bindings)], "padding", "top", () => 80).drifted, false)
})

test("偏离:没绑 variable 无所谓偏离", () => {
  assert.equal(computeSlotView([node("99px")], "padding", "top", () => 80).drifted, false)
})

test("偏离:不传 resolve 就不检测(默认关闭)", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.page" }]
  assert.equal(computeSlotView([node("99px", bindings)], "padding", "top").drifted, false)
})

test("偏离:variable 解析不出值时不误报", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.page" }]
  assert.equal(computeSlotView([node("99px", bindings)], "padding", "top", () => null).drifted, false)
})

// ── 多选 ──────────────────────────────────────────────────────

test("多选:值一致时显示该值,不算混合", () => {
  const view = computeSlotView([node("80px"), node("80px")], "padding", "top")
  assert.equal(view.value, "80px")
  assert.equal(view.mixed, false)
})

test("多选:值不一致 → 混合,value 为 null", () => {
  const view = computeSlotView([node("80px"), node("40px")], "padding", "top")
  assert.equal(view.value, null)
  assert.equal(view.mixed, true)
})

test("多选:值相同但绑定不同,也算混合", () => {
  const view = computeSlotView(
    [
      node("80px", [{ property: "padding", slot: "top", variable: "spacing.page" }]),
      node("80px"),
    ],
    "padding",
    "top"
  )
  assert.equal(view.variable, null)
  assert.equal(view.mixed, true)
})

test("多选:绑同一个 variable 就不算混合", () => {
  const b: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.page" }]
  const view = computeSlotView([node("80px", b), node("80px", b)], "padding", "top")
  assert.equal(view.variable, "spacing.page")
  assert.equal(view.mixed, false)
})

test("没有选中节点时不崩,全部为空", () => {
  const view = computeSlotView([], "padding", "top")
  assert.deepEqual(view, { value: null, variable: null, mixed: false, drifted: false })
})

// ── 杂项 ──────────────────────────────────────────────────────

test("effectiveBinding: 属性不匹配时不误命中", () => {
  const bindings: Binding[] = [{ property: "gap", slot: "horizontal", variable: "spacing.page" }]
  assert.equal(effectiveBinding(bindings, "padding", "left"), null)
})

test("oppositeSlot: padding 上下左右互为对面", () => {
  assert.equal(oppositeSlot("padding", "top"), "bottom")
  assert.equal(oppositeSlot("padding", "bottom"), "top")
  assert.equal(oppositeSlot("padding", "left"), "right")
  assert.equal(oppositeSlot("padding", "right"), "left")
})

test("oppositeSlot: 圆角没有成对概念 —— 对角圆角相等在设计上没意义", () => {
  for (const slot of SLOTS.borderRadius) {
    assert.equal(oppositeSlot("borderRadius", slot), null)
  }
})

test("oppositeSlot: gap 只有两分量,没有「对面」概念", () => {
  assert.equal(oppositeSlot("gap", "horizontal"), null)
})

test("oppositeSlot: 「全部」没有对面", () => {
  assert.equal(oppositeSlot("padding", ALL_SLOTS), null)
})

test("oppositeSlot: padding 的对面关系是对称的", () => {
  for (const slot of SLOTS.padding) {
    const other = oppositeSlot("padding", slot)
    assert.ok(other, `padding.${slot} 应该有对面`)
    assert.equal(oppositeSlot("padding", other), slot, `${slot}↔${other} 应对称`)
  }
})

test("parseSlotPx: 只认 px,其它返回 null", () => {
  assert.equal(parseSlotPx("80px"), 80)
  assert.equal(parseSlotPx("0px"), 0)
  assert.equal(parseSlotPx("-4px"), -4)
  assert.equal(parseSlotPx("50%"), null)
  assert.equal(parseSlotPx("auto"), null)
  assert.equal(parseSlotPx(null), null)
})

// ── All/Sides 分储显示(用户 2026-08-13)─────────────────────────

test("分别模式下,中间「统一」格显示暂存的统一值,不再因四周不同而变「—」", () => {
  const n: SelectedNode = {
    values: { padding: "10px 20px 30px 40px" },
    bindings: [],
    modes: { padding: "individual" },
    stash: {
      padding: { unified: { value: "24px", variable: "spacing.card" } },
    },
  }
  const view = computeSlotView([n], "padding", ALL_SLOTS)
  assert.equal(view.value, "24px")
  assert.equal(view.variable, "spacing.card")
  assert.equal(view.mixed, false)
})

test("统一模式下,四周格显示暂存的分别值,各自上次的数字不被覆盖", () => {
  const n: SelectedNode = {
    values: { padding: "20px" },
    bindings: fourSides("spacing.card"),
    modes: { padding: "unified" },
    stash: {
      padding: {
        individual: {
          value: "10px 20px 30px 40px",
          bindings: [{ property: "padding", slot: "top", variable: "spacing.gutter" }],
        },
      },
    },
  }
  assert.equal(computeSlotView([n], "padding", "left").value, "40px")
  assert.equal(computeSlotView([n], "padding", "left").variable, null)
  // 暂存里绑了 variable 的那条边,显示暂存的 variable
  assert.equal(computeSlotView([n], "padding", "top").value, "10px")
  assert.equal(computeSlotView([n], "padding", "top").variable, "spacing.gutter")
})

test("没有暂存时回退到原推导 —— 推导结果恰好等于切换后会发生的样子", () => {
  const n: SelectedNode = {
    values: { padding: "20px" },
    bindings: [],
    modes: { padding: "unified" },
    stash: {},
  }
  // 统一模式下四周格:无分别暂存 → 复制统一值(这就是切换会得到的结果)
  assert.equal(computeSlotView([n], "padding", "left").value, "20px")

  const n2: SelectedNode = {
    values: { padding: "10px 20px 30px 40px" },
    bindings: [],
    modes: { padding: "individual" },
    stash: {},
  }
  // 分别模式下中间格:无统一暂存 → 四周不同所以「—」
  assert.equal(computeSlotView([n2], "padding", ALL_SLOTS).value, null)
})

test("多选时不走暂存显示,保持原来的共同值/混合逻辑", () => {
  const a: SelectedNode = {
    values: { padding: "20px" },
    bindings: [],
    modes: { padding: "unified" },
    stash: { padding: { individual: { value: "10px 20px 30px 40px", bindings: [] } } },
  }
  const b: SelectedNode = { values: { padding: "20px" }, bindings: [] }
  const view = computeSlotView([a, b], "padding", "left")
  assert.equal(view.value, "20px") // 两节点共同值,不是暂存
})

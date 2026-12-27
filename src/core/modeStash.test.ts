import { test } from "node:test"
import assert from "node:assert/strict"

import {
  currentMode,
  replacePropertyBindings,
  restore,
  stashCurrent,
  type ModeStash,
} from "./modeStash.ts"
import type { Binding } from "./types.ts"

const SIDES = ["top", "right", "bottom", "left"] as const
const SIDE_LIST: readonly string[] = SIDES

const individualBindings: Binding[] = [
  { property: "padding", slot: "top", variable: "sp.a" },
  { property: "padding", slot: "right", variable: "sp.b" },
  { property: "padding", slot: "bottom", variable: "sp.a" },
  { property: "padding", slot: "left", variable: "sp.c" },
]

test("currentMode: 没记录过时按值的形式推断", () => {
  assert.equal(currentMode({}, "padding", "80px"), "unified")
  assert.equal(currentMode({}, "padding", "80px 40px 80px 40px"), "individual")
  assert.equal(currentMode({}, "padding", null), "unified")
})

test("currentMode: 记录过就以记录为准,不再看值", () => {
  // 分别态下四个值碰巧填成一样,也不该跳回统一
  assert.equal(currentMode({ padding: "individual" }, "padding", "80px"), "individual")
})

test("往返:分别态存进去再取出来,绑定原样回来", () => {
  let stash: ModeStash = {}
  stash = stashCurrent(stash, "padding", "individual", "10px 20px 30px 40px", individualBindings)

  const back = restore(stash, "padding", "individual", SIDE_LIST)
  assert.equal(back.value, "10px 20px 30px 40px")
  assert.deepEqual(back.bindings, individualBindings)
})

test("往返:统一态只记一个值和一个 variable,还原时铺回每个分量", () => {
  let stash: ModeStash = {}
  const unified: Binding[] = SIDES.map(slot => ({
    property: "padding" as const,
    slot,
    variable: "sp.page",
  }))
  stash = stashCurrent(stash, "padding", "unified", "80px", unified)

  const back = restore(stash, "padding", "unified", SIDE_LIST)
  assert.equal(back.value, "80px")
  assert.equal(back.bindings?.length, 4)
    // Binding 是联合类型 —— 统一态暂存还原出来的是 variable 引用
  assert.ok(
    back.bindings?.every(
      b => "variable" in b && b.variable === "sp.page"
    )
  )
})

test("两组互不干扰 —— 这正是这一层存在的理由", () => {
  let stash: ModeStash = {}
  stash = stashCurrent(stash, "padding", "individual", "10px 20px 30px 40px", individualBindings)
  stash = stashCurrent(
    stash,
    "padding",
    "unified",
    "80px",
    SIDES.map(slot => ({ property: "padding" as const, slot, variable: "sp.page" }))
  )

  // 存了统一态之后,分别态那一份必须还在
  const ind = restore(stash, "padding", "individual", SIDE_LIST)
  assert.equal(ind.value, "10px 20px 30px 40px")
  assert.deepEqual(ind.bindings, individualBindings)

  const uni = restore(stash, "padding", "unified", SIDE_LIST)
  assert.equal(uni.value, "80px")
})

test("没暂存过时返回 undefined,调用方保持现状", () => {
  const back = restore({}, "padding", "unified", SIDE_LIST)
  assert.equal(back.value, undefined)
  assert.equal(back.bindings, undefined)
})

test("暂存只收当前属性的绑定,不混入别的属性", () => {
  const mixed: Binding[] = [
    ...individualBindings,
    { property: "gap", slot: "horizontal", variable: "sp.gap" },
  ]
  const stash = stashCurrent({}, "padding", "individual", "10px", mixed)
  const back = restore(stash, "padding", "individual", SIDE_LIST)

  assert.equal(back.bindings?.length, 4)
  assert.ok(back.bindings?.every(b => b.property === "padding"))
})

test("统一态没绑 variable 时,还原出空绑定而不是崩", () => {
  const stash = stashCurrent({}, "padding", "unified", "80px", [])
  const back = restore(stash, "padding", "unified", SIDE_LIST)
  assert.equal(back.value, "80px")
  assert.deepEqual(back.bindings, [])
})

test("replacePropertyBindings: 只换该属性,别的原样保留", () => {
  const all: Binding[] = [
    ...individualBindings,
    { property: "gap", slot: "horizontal", variable: "sp.gap" },
    { property: "borderRadius", slot: "topLeft", variable: "r.card" },
  ]
  const next: Binding[] = [{ property: "padding", slot: "top", variable: "sp.new" }]
  const result = replacePropertyBindings(all, "padding", next)

  assert.equal(result.filter(b => b.property === "padding").length, 1)
  assert.equal(result.filter(b => b.property === "gap").length, 1)
  assert.equal(result.filter(b => b.property === "borderRadius").length, 1)
})

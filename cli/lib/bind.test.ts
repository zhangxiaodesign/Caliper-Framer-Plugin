/**
 * 第 3c 期:`bind` / `unbind` 的规划层测试(纯函数,不碰 Framer)。
 *
 * 覆盖:全部断点副本一起绑、各副本按自己的断点解析、没有值不写画布、
 * 分类不匹配拒绝、分量写法校验、解绑写墓碑且不写画布。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { buildBindPlan, parsePropertySlot } from "./bind.ts"
import { CliError } from "./errors.ts"

const BATCH = "20261111T101530-ab12"
const T = "2026-11-11T10:15:30.000Z"

function doc(variable: { id: string; category: "spacing" | "radius" | "sticky"; values: Record<string, number | "off"> }): CaliperDocument {
  return {
    schema: 4,
    breakpoints: [
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
    ],
    variables: [{ name: variable.id, ...variable }],
    presets: [],
  }
}

function nodes() {
  return [
    { id: "n_desktop", name: "Card", breakpointName: "Desktop", values: { padding: "8px", gap: "30px", borderRadius: null , sticky: null} },
    { id: "n_tablet", name: "Card", breakpointName: "Tablet", values: { padding: "8px", gap: "30px", borderRadius: null , sticky: null} },
    { id: "n_offpage", name: "Card", breakpointName: null, values: { padding: "8px", gap: "30px", borderRadius: null , sticky: null} },
  ]
}

test("全部副本一起绑,各副本按自己的断点解析", () => {
  const plan = buildBindPlan({
    doc: doc({ id: "v_gap", category: "spacing", values: { desktop: 24, tablet: 16 } }),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes(),
    property: "gap",
    slot: "vertical",
    variableId: "v_gap",
    batchId: BATCH,
    at: T,
  })

  assert.equal(plan.pending.length, 3, "每个副本一条待合流")
  assert.deepEqual(plan.canvas.map(item => item.px), [24, 16, 24], "没有断点的副本按主断点解析")
  assert.deepEqual(plan.canvas.map(item => item.next), ["24px 30px", "16px 30px", "24px 30px"])
  assert.equal(plan.skipped.length, 0)
})

test("某个断点解析不出数字 → 不写画布,列出原因,条目照写", () => {
  const plan = buildBindPlan({
    doc: doc({ id: "v_gap", category: "spacing", values: { tablet: 16 } }),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes().slice(0, 1),
    property: "gap",
    slot: "vertical",
    variableId: "v_gap",
    batchId: BATCH,
    at: T,
  })

  assert.equal(plan.pending.length, 1)
  assert.equal(plan.canvas.length, 0)
  assert.equal(plan.skipped[0]?.reason, "no value for this breakpoint")
})

test("分类不匹配 → CATEGORY_MISMATCH", () => {
  assert.throws(
    () =>
      buildBindPlan({
        doc: doc({ id: "v_radius", category: "radius", values: { "*": 8 } }),
        index: emptyBindingIndex("9.9.9"),
        nodes: nodes(),
        property: "gap",
        slot: "vertical",
        variableId: "v_radius",
        batchId: BATCH,
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  )
})

test("variable 不存在 → VARIABLE_NOT_FOUND", () => {
  assert.throws(
    () =>
      buildBindPlan({
        doc: doc({ id: "v_gap", category: "spacing", values: { "*": 24 } }),
        index: emptyBindingIndex("9.9.9"),
        nodes: nodes(),
        property: "gap",
        slot: "vertical",
        variableId: "v_missing",
        batchId: BATCH,
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "VARIABLE_NOT_FOUND"
  )
})

test("解绑:写墓碑条目,不写画布", () => {
  const plan = buildBindPlan({
    doc: doc({ id: "v_gap", category: "spacing", values: { "*": 24 } }),
    index: emptyBindingIndex("9.9.9"),
    nodes: nodes(),
    property: "gap",
    slot: "vertical",
    variableId: null,
    batchId: BATCH,
    at: T,
  })
  assert.deepEqual(plan.pending.map(entry => entry.variable), [null, null, null])
  assert.equal(plan.canvas.length, 0)
})

test("分量写法:合法通过,未知属性 / 未知分量拒绝", () => {
  assert.deepEqual(parsePropertySlot("borderRadius.topLeft"), { property: "borderRadius", slot: "topLeft" })
  assert.throws(() => parsePropertySlot("gap.middle"), (error: unknown) => error instanceof CliError)
  assert.throws(() => parsePropertySlot("margin.top"), (error: unknown) => error instanceof CliError)
  assert.throws(() => parsePropertySlot("gap"), (error: unknown) => error instanceof CliError)
})

test("第 4a 期 Framer 原生变量绑着的属性不写、不算失败", () => {
  const plan = buildBindPlan({
    doc: doc({ id: "v_gap", category: "spacing", values: { "*": 24 } }),
    index: emptyBindingIndex("9.9.9"),
    nodes: [{ ...nodes()[0]!, framerVariables: ["gap"] }],
    property: "gap",
    slot: "vertical",
    variableId: "v_gap",
    batchId: BATCH,
    at: T,
  })

  assert.equal(plan.pending.length, 0, "连待合流条目都不写,免得面板换掉原生绑定")
  assert.equal(plan.canvas.length, 0)
  assert.equal(plan.skipped.length, 1)
  assert.equal(plan.skipped[0]?.status, "framer-variable")
})

test("第 4a 期 E.2:条目记下写时的索引基线(有绑定 / 无绑定)", () => {
  const index = {
    ...emptyBindingIndex("9.9.9"),
    nodes: { n_desktop: { gap: ["v_old", null] } },
  }
  const plan = buildBindPlan({
    doc: doc({ id: "v_gap", category: "spacing", values: { "*": 24 } }),
    index,
    nodes: nodes(),
    property: "gap",
    slot: "vertical",
    variableId: "v_gap",
    batchId: BATCH,
    at: T,
  })

  assert.deepEqual(
    plan.pending.map(entry => entry.baseline),
    ["v_old", null, null],
    "索引里有旧绑定就记下来,没有就是 null(不是缺字段)"
  )
})

test("第 4a 期:主断点最后写,副本先写(先给副本自己的值)", () => {
  const plan = buildBindPlan({
    doc: doc({ id: "v_gap", category: "spacing", values: { desktop: 24, tablet: 16 } }),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      { id: "n_main", name: "Card", breakpointName: "Desktop", values: { padding: null, gap: "30px", borderRadius: null , sticky: null}, isReplica: false },
      { id: "n_copy", name: "Card", breakpointName: "Tablet", values: { padding: null, gap: "30px", borderRadius: null , sticky: null}, isReplica: true },
    ],
    property: "gap",
    slot: "vertical",
    variableId: "v_gap",
    batchId: BATCH,
    at: T,
  })

  assert.deepEqual(plan.canvas.map(item => item.nodeId), ["n_copy", "n_main"])
})

/**
 * 第 4a 期 B:预设套用的展开层测试(纯函数)。
 *
 * 覆盖:逐个分量展开成 bind;预设里出现 CLI 不支持的属性(字面量 / 未知属性 /
 * 指向不存在的 variable)时整批停并点名。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import type { Binding } from "../../src/core/types.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { presetBindingOps } from "./bind.ts"
import { CliError } from "./errors.ts"

function doc(bindings: Binding[]): CaliperDocument {
  return {
    schema: 4,
    breakpoints: [],
    variables: [
      { id: "v_pad", name: "space.card", category: "spacing", values: { "*": 16 } },
      { id: "v_gap", name: "space.compact", category: "spacing", values: { "*": 8 } },
    ],
    presets: [{ id: "p_card", name: "Card", bindings }],
  }
}

test("按预设的属性分量逐个 bind,顺序保持", () => {
  const ops = presetBindingOps(
    doc([
      { property: "padding", slot: "top", variable: "v_pad" },
      { property: "padding", slot: "left", variable: "v_pad" },
      { property: "gap", slot: "vertical", variable: "v_gap" },
    ]),
    "p_card"
  )

  assert.deepEqual(ops, [
    { target: "padding.top", variableId: "v_pad" },
    { target: "padding.left", variableId: "v_pad" },
    { target: "gap.vertical", variableId: "v_gap" },
  ])
})

test("预设里的字面量槽 → 整批停,点名是哪个分量", () => {
  assert.throws(
    () =>
      presetBindingOps(
        doc([
          { property: "padding", slot: "top", variable: "v_pad" },
          { property: "borderRadius", slot: "topLeft", value: 12 },
        ]),
        "p_card"
      ),
    (error: unknown) =>
      error instanceof CliError &&
      error.code === "PRESET_UNSUPPORTED" &&
      /borderRadius\.topLeft/.test(error.message)
  )
})

test("预设指向不存在的 variable → VARIABLE_NOT_FOUND,点名分量", () => {
  assert.throws(
    () => presetBindingOps(doc([{ property: "gap", slot: "vertical", variable: "v_gone" }]), "p_card"),
    (error: unknown) =>
      error instanceof CliError &&
      error.code === "VARIABLE_NOT_FOUND" &&
      /gap\.vertical/.test(error.message)
  )
})

test("预设不存在 → PRESET_NOT_FOUND", () => {
  assert.throws(
    () => presetBindingOps(doc([{ property: "gap", slot: "vertical", variable: "v_gap" }]), "p_missing"),
    (error: unknown) => error instanceof CliError && error.code === "PRESET_NOT_FOUND"
  )
})

test("空预设 → PRESET_UNSUPPORTED", () => {
  assert.throws(
    () => presetBindingOps(doc([]), "p_card"),
    (error: unknown) => error instanceof CliError && error.code === "PRESET_UNSUPPORTED"
  )
})

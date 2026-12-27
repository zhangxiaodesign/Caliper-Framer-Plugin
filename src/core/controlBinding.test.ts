/**
 * ：组件实例控件绑定的存储 / 值形态测试。
 *
 * 重点：独立 plugin data 键的往返与超限拒绝、动态 key 不污染固定属性编码、
 * number / padding 的规范值与写入值。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  CONTROL_SCHEMA_VERSION,
  cleanControlBindings,
  controlIndexKey,
  controlKeyFromProperty,
  controlPlanValue,
  controlWriteValue,
  decodeControlBindings,
  decodeControlBindingsCompact,
  encodeControlBindings,
  encodeControlBindingsCompact,
  normalizeControlCanvasValue,
  supportedControlType,
} from "./controlBinding.ts"

const BINDINGS = [
  { controlKey: "B_4UPsru0", variable: "v_a1b2c3" },
  { controlKey: "YyuwtPdKq", variable: "v_d4e5f6" },
]

test("控件 plugin data：往返、去重、空列表删键", () => {
  const encoded = encodeControlBindings(BINDINGS)
  assert.equal(encoded.ok, true)
  if (!encoded.ok) return
  assert.equal(encoded.payload, `{"v":${CONTROL_SCHEMA_VERSION},"c":{"B_4UPsru0":"v_a1b2c3","YyuwtPdKq":"v_d4e5f6"}}`)
  assert.deepEqual(decodeControlBindings(encoded.payload), BINDINGS)

  assert.deepEqual(
    cleanControlBindings([
      { controlKey: " k ", variable: " v1 " },
      { controlKey: "k", variable: "v2" },
      { controlKey: "", variable: "v3" },
      { controlKey: "x", variable: "" },
    ]),
    [{ controlKey: "k", variable: "v2" }]
  )
  const empty = encodeControlBindings([])
  assert.deepEqual(empty, { ok: true, payload: null, bytes: 0 })
})

test("控件 plugin data：超 2048 B 在写前拒绝", () => {
  const result = encodeControlBindings(BINDINGS, 10)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.bytes > 10)
  assert.equal(result.limit, 10)
})

test("控件 plugin data：坏 JSON / 未知版本 / 引用对象按没有绑定处理", () => {
  assert.deepEqual(decodeControlBindings(null), [])
  assert.deepEqual(decodeControlBindings("not json"), [])
  assert.deepEqual(decodeControlBindings(`{"v":99,"c":{"k":"v"}}`), [])
  assert.deepEqual(decodeControlBindings(`{"v":1,"c":{"k":3}}`), [])
})

test("动态 key：只认 control.<key>，固定属性 key 原样忽略", () => {
  assert.equal(controlKeyFromProperty("control.B_4UPsru0"), "B_4UPsru0")
  assert.equal(controlKeyFromProperty("control."), null)
  assert.equal(controlKeyFromProperty("padding.top"), null)
  assert.equal(controlIndexKey("B_4UPsru0"), "control.B_4UPsru0")

  const compact = encodeControlBindingsCompact(BINDINGS)
  assert.deepEqual(compact, {
    "control.B_4UPsru0": ["v_a1b2c3"],
    "control.YyuwtPdKq": ["v_d4e5f6"],
  })
  assert.deepEqual(
    decodeControlBindingsCompact({
      padding: ["v_z9y8x7"],
      "control.B_4UPsru0": ["v_a1b2c3"],
      "control.empty": [null],
      "control.bad": "not-an-array",
    }),
    [{ controlKey: "B_4UPsru0", variable: "v_a1b2c3" }]
  )
})

test("值形态：只认 number / padding；规范值与写入值", () => {
  assert.equal(supportedControlType("number"), "number")
  assert.equal(supportedControlType("padding"), "padding")
  assert.equal(supportedControlType("gap"), null)
  assert.equal(supportedControlType("borderRadius"), null)

  assert.equal(normalizeControlCanvasValue("number", 64), "64")
  assert.equal(normalizeControlCanvasValue("number", 64.5), "64.5")
  assert.equal(normalizeControlCanvasValue("number", "64"), null)
  assert.equal(normalizeControlCanvasValue("padding", " 64px "), "64px")
  assert.equal(normalizeControlCanvasValue("padding", 64), null)
  assert.equal(normalizeControlCanvasValue("padding", null), null)

  assert.equal(controlWriteValue("number", 64), 64)
  assert.equal(controlWriteValue("padding", 64), "64px")
  assert.equal(controlPlanValue("number", 64), "64")
  assert.equal(controlPlanValue("padding", 64), "64px")
})

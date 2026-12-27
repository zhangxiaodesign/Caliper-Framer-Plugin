import { test } from "node:test"
import assert from "node:assert/strict"

import { isDesignVariable, isVariableList, isRecord } from "./validate.ts"

const validVariable = {
  id: "spacing.page",
  name: "Page",
  category: "spacing",
  values: { "*": 8, desktop: 80 },
}

test("isDesignVariable:合法 variable 通过", () => {
  assert.equal(isDesignVariable(validVariable), true)
  // values 为空对象也是合法的(还没设值)
  assert.equal(isDesignVariable({ id: "a", name: "A", category: "spacing", values: {} }), true)
})

test("isDesignVariable:非对象 / null / 数组一律拒绝", () => {
  for (const bad of [null, undefined, 0, 1, "x", true, [], ["x"]]) {
    assert.equal(isDesignVariable(bad), false, `${JSON.stringify(bad)} 不该算合法 variable`)
  }
})

test("isDesignVariable:id 必须是非空 string", () => {
  assert.equal(isDesignVariable({ ...validVariable, id: "" }), false)
  assert.equal(isDesignVariable({ ...validVariable, id: 1 }), false)
  assert.equal(isDesignVariable({ ...validVariable, id: null }), false)
})

test("isDesignVariable:name 必须是 string", () => {
  assert.equal(isDesignVariable({ ...validVariable, name: undefined }), false)
  assert.equal(isDesignVariable({ ...validVariable, name: 7 }), false)
})

test("isDesignVariable:values 必须是 non-null、非数组 object", () => {
  for (const values of [null, undefined, "8", 8, [], true]) {
    assert.equal(
      isDesignVariable({ ...validVariable, values }),
      false,
      `values=${JSON.stringify(values)} 不该通过`
    )
  }
})

test("isDesignVariable:未知额外字段不影响 forward compatibility", () => {
  assert.equal(
    isDesignVariable({ ...validVariable, future: { anything: true }, retired: false }),
    true
  )
  // 缺 category 也不算结构损坏(不会崩,未知新分类要放行)
  assert.equal(isDesignVariable({ id: "a", name: "A", values: {} }), true)
})

test("isVariableList:空数组合法,任一项 malformed 则整表不合法", () => {
  assert.equal(isVariableList([]), true)
  assert.equal(isVariableList([validVariable, { ...validVariable, id: "radius.card" }]), true)
  assert.equal(isVariableList([validVariable, null]), false)
  assert.equal(isVariableList([{}]), false)
  assert.equal(isVariableList(null), false)
  assert.equal(isVariableList({}), false)
})

test("isRecord:只认普通对象", () => {
  assert.equal(isRecord({}), true)
  assert.equal(isRecord({ a: 1 }), true)
  assert.equal(isRecord([]), false)
  assert.equal(isRecord(null), false)
  assert.equal(isRecord("x"), false)
})

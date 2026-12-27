import { test } from "node:test"
import assert from "node:assert/strict"

import { shouldAutoFocusLayerSelection } from "./autoFocusLayer.ts"

test("E:新出现的非空 selection 只允许自动切换一次", () => {
  assert.equal(shouldAutoFocusLayerSelection("layer-1", ""), true)
  assert.equal(shouldAutoFocusLayerSelection("layer-1", "layer-1"), false)
})

test("E:初始空 selection 与清空 selection 都不触发自动切 Layer", () => {
  assert.equal(shouldAutoFocusLayerSelection("", ""), false)
  assert.equal(shouldAutoFocusLayerSelection("", "layer-1"), false)
})

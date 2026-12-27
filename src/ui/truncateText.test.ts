import { test } from "node:test"
import assert from "node:assert/strict"
import { truncateText } from "./truncateText.ts"
const measure = (value: string) => Array.from(value).length

test("slot text fits unchanged or retains complete end/start words", () => {
  assert.equal(truncateText("Small", 5, measure), "Small")
  assert.equal(truncateText("Alpha Beta Gamma", 12, measure), "…Beta Gamma")
  assert.equal(truncateText("Alpha Beta Gamma", 12, measure, "start"), "Alpha Beta…")
  assert.equal(truncateText("Spacing.ThisIsALongName Test Test", 9, measure), "…Test")
})
test("long words and numbers fit either retention direction", () => {
  assert.equal(truncateText("123456789", 5, measure), "…6789")
  assert.equal(truncateText("123456789", 5, measure, "start"), "1234…")
  assert.equal(truncateText("Supercalifragilistic", 6, measure), "…istic")
  assert.equal(truncateText("中文名称测试", 4, measure), "…称测试")
  assert.equal(truncateText("😀😀😀😀", 3, measure), "…😀😀")
  assert.equal(truncateText("value", 0, measure), "")
})

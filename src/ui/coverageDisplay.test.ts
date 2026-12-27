import { test } from "node:test"
import assert from "node:assert/strict"

import { coverageDisplay } from "./coverageDisplay.ts"
import type { CoverageReadResult } from "../services/coverageService.ts"

const ok = (bound: number, total: number): CoverageReadResult => ({
  status: "ok",
  rootKind: "web-page",
  coverage: { bound, total, slots: { bound, total }, issues: [] },
})

// S6:unsupported 根绝不能投影出数字,UI 便不可能渲染成 `0% · 0 of 0`。
test("unsupported root yields no numbers, only the unavailable key", () => {
  const display = coverageDisplay({ status: "unsupported-root", rootKind: "unknown" })
  assert.equal(display.percent, null)
  assert.equal(display.bound, null)
  assert.equal(display.total, null)
  assert.equal(display.unavailable, "coverage.unsupportedRoot")
})

test("error is distinct from unsupported and also yields no numbers", () => {
  const display = coverageDisplay({ status: "error" })
  assert.equal(display.percent, null)
  assert.equal(display.bound, null)
  assert.equal(display.total, null)
  assert.equal(display.unavailable, "coverage.unavailable")
})

// supported 空结果是合法数字,必须仍然渲染成真实的 0/0。
test("supported empty result renders as a legitimate 0/0", () => {
  const display = coverageDisplay(ok(0, 0))
  assert.equal(display.percent, 0)
  assert.equal(display.bound, 0)
  assert.equal(display.total, 0)
  assert.equal(display.unavailable, null)
})

test("supported non-empty result keeps the existing percentage", () => {
  const display = coverageDisplay(ok(1, 7))
  assert.equal(display.percent, 14)
  assert.equal(display.bound, 1)
  assert.equal(display.total, 7)
  assert.equal(display.unavailable, null)
})

test("not scanned yet yields no numbers and no message override", () => {
  const display = coverageDisplay(null)
  assert.equal(display.percent, null)
  assert.equal(display.bound, null)
  assert.equal(display.total, null)
  assert.equal(display.unavailable, null)
})

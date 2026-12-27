/**
 * — 断点输入框行为纯函数测试。
 * 覆盖任务书那四条 + 写键规则的补充。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { decideValueWrite, writeKeyForBreakpoint } from "./breakpointValueWrite.ts"

test("#1 继承态,聚焦后原样离开 → 不产生任何写入", () => {
  const d = decideValueWrite(false, false, "")
  assert.deepEqual(d, { kind: "none" })
})

test("#2 继承态,输入的数字和继承值相同 → 写成自有值(不是保持继承)", () => {
  // 继承值是 24,用户原样打 24 —— 仍然产生 change 事件,写自有值
  const d = decideValueWrite(false, false, "24")
  assert.deepEqual(d, { kind: "write", value: 24 })
})

test("#3 自有态,清空 → 删档回继承", () => {
  const d = decideValueWrite(true, false, "")
  assert.deepEqual(d, { kind: "write", value: null })
})

test("#4 主断点,清空 → 写 0", () => {
  const d = decideValueWrite(true, true, "")
  assert.deepEqual(d, { kind: "setZero" })
})

test("自有态输入数字 → 照写", () => {
  const d = decideValueWrite(true, false, "32")
  assert.deepEqual(d, { kind: "write", value: 32 })
})

test("主断点继承态(全库无值)原样离开 → 不写", () => {
  const d = decideValueWrite(false, true, "")
  assert.deepEqual(d, { kind: "none" })
})

test("主断点输入数字 → 照写", () => {
  const d = decideValueWrite(true, true, "16")
  assert.deepEqual(d, { kind: "write", value: 16 })
})

test("非数字(半截负号)→ 不写", () => {
  const d = decideValueWrite(false, false, "-")
  assert.deepEqual(d, { kind: "none" })
})

// ── writeKeyForBreakpoint(的写回 * 规则)─────────────────

test("值住在 * 且主断点没单独写 → 写回 *", () => {
  assert.equal(writeKeyForBreakpoint(true, "desktop", { "*": 80 }), "*")
})

test("值住在 * 但主断点单独写过 → 写主断点 id", () => {
  assert.equal(writeKeyForBreakpoint(true, "desktop", { "*": 80, desktop: 64 }), "desktop")
})

test("非主断点 → 永远写自己的 id", () => {
  assert.equal(writeKeyForBreakpoint(false, "tablet", { "*": 80 }), "tablet")
})

/**
 * 第 4b 期:小条状态选择的优先级与 4 秒窗口。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { STRIP_APPLIED_MS, stripStatusFor, type StripStatusInput } from "./stripStatus.ts"

const base = (patch: Partial<StripStatusInput> = {}): StripStatusInput => ({
  status: null,
  waiting: 0,
  applied: null,
  now: 10_000,
  ...patch,
})

test("4b:平时显示已同步", () => {
  assert.deepEqual(stripStatusFor(base()), { kind: "sync" })
})

test("4b:出错压过待写入和刚应用", () => {
  const state = stripStatusFor(
    base({
      status: { key: "err.libraryTooLarge", vars: { bytes: 800, limit: 900 } },
      waiting: 3,
      applied: { n: 2, at: 9_999 },
    })
  )
  assert.deepEqual(state, {
    kind: "error",
    key: "err.libraryTooLarge",
    vars: { bytes: 800, limit: 900 },
  })
})

test("4b:待写入压过刚应用", () => {
  const state = stripStatusFor(base({ waiting: 2, applied: { n: 1, at: 9_999 } }))
  assert.deepEqual(state, { kind: "waiting", n: 2 })
})

test("4b:刚应用只显示 4 秒", () => {
  const applied = { n: 5, at: 10_000 }
  assert.deepEqual(stripStatusFor(base({ applied, now: 10_000 })), { kind: "applied", n: 5 })
  assert.deepEqual(stripStatusFor(base({ applied, now: 10_000 + STRIP_APPLIED_MS - 1 })), {
    kind: "applied",
    n: 5,
  })
  assert.deepEqual(stripStatusFor(base({ applied, now: 10_000 + STRIP_APPLIED_MS })), {
    kind: "sync",
  })
})

test("4b:非错误的状态条文案不上小条(只有出错才占用)", () => {
  const state = stripStatusFor(base({ status: { key: "status.agentBindingsApplied", vars: { n: 3 } } }))
  assert.deepEqual(state, { kind: "sync" })
})

test("4b:时钟倒流时不显示「刚应用」", () => {
  const state = stripStatusFor(base({ applied: { n: 1, at: 20_000 }, now: 10_000 }))
  assert.deepEqual(state, { kind: "sync" })
})

/**
 * 验收:断点合并在没写库权限时只更新内存,不落盘、不通知。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { resyncBreakpoints } from "./breakpointResync.ts"
import { mergeBreakpoints, type PhysicalBreakpoint } from "./breakpoints.ts"
import { SCHEMA_VERSION, type CaliperDocument } from "./types.ts"

const emptyDoc: CaliperDocument = {
  schema: SCHEMA_VERSION,
  breakpoints: [],
  variables: [],
  presets: [],
  retired: [],
}

const physical: PhysicalBreakpoint[] = [
  { nodeId: "n1", name: "Desktop", width: 1200, isPrimary: true },
  { nodeId: "n2", name: "Phone", width: 390, isPrimary: false },
]

function spies() {
  const calls = { persist: 0, memoryOnly: 0, notify: 0, persistedBreakpoints: 0 }
  return {
    calls,
    io: {
      persist: (doc: CaliperDocument) => {
        calls.persist++
        calls.persistedBreakpoints = doc.breakpoints.length
      },
      memoryOnly: () => {
        calls.memoryOnly++
      },
      notify: () => {
        calls.notify++
      },
    },
  }
}

test("无写库权限 → 只更新内存,不 submit、不 notify", () => {
  const { calls, io } = spies()
  const changed = resyncBreakpoints(emptyDoc, physical, false, io)
  assert.equal(changed, true, "断点表变了")
  assert.equal(calls.memoryOnly, 1, "只更新内存")
  assert.equal(calls.persist, 0, "不落盘(→ 不 submit)")
  assert.equal(calls.notify, 0, "不通知")
})

test("有写库权限 → 行为不变,真正落盘", () => {
  const { calls, io } = spies()
  const changed = resyncBreakpoints(emptyDoc, physical, true, io)
  assert.equal(changed, true)
  assert.equal(calls.persist, 1)
  assert.equal(calls.memoryOnly, 0)
  assert.equal(calls.notify, 0)
  assert.equal(calls.persistedBreakpoints, 2, "落盘的是合并后的断点表")
})

test("断点表没变化时两种权限都不写", () => {
  // 用 mergeBreakpoints 先算出「已经是最新」的那张表,再喂回去 → 无变化
  const docWithBreakpoints: CaliperDocument = {
    ...emptyDoc,
    breakpoints: mergeBreakpoints([], physical),
  }
  for (const canWrite of [true, false]) {
    const { calls, io } = spies()
    const changed = resyncBreakpoints(docWithBreakpoints, physical, canWrite, io)
    assert.equal(changed, false)
    assert.equal(calls.persist, 0)
    assert.equal(calls.memoryOnly, 0)
  }
})

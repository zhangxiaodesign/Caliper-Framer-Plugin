/**
 * ：控件绑定在派生账本里的条目 / 待合流 / 合并行为。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  emptyBindingIndex,
  mergeBindingIndexes,
  overlayPendingBindings,
  overlayPendingControls,
  parseBindingIndex,
  pendingEntryKey,
  replaceAllBindings,
  serializeBindingIndex,
  setNodeBindings,
  setNodeControls,
  setNodeState,
  setPendingBindings,
  type BindingIndex,
  type PendingBinding,
} from "./bindingIndex.ts"
import type { Binding } from "./types.ts"

const V = "9.9.9"
const T = "2026-12-02T10:00:00.000Z"

const fixed: Binding[] = [{ property: "gap", slot: "horizontal", variable: "v_fixed1" }]
const controls = [{ controlKey: "B_4UPsru0", variable: "v_ctrl01" }]

function empty(): BindingIndex {
  return emptyBindingIndex(V)
}

function pending(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "node-a",
    property: "control",
    slot: "B_4UPsru0",
    variable: "v_ctrl02",
    batchId: "b1",
    at: T,
    ...overrides,
  }
}

test("账本：固定属性与控件互不覆盖，序列化往返保留两者", () => {
  let index = setNodeBindings(empty(), "node-a", fixed, T)
  index = setNodeControls(index, "node-a", controls, T)
  assert.deepEqual(index.nodes["node-a"], {
    gap: [null, "v_fixed1"],
    "control.B_4UPsru0": ["v_ctrl01"],
  })

  // 只改固定属性：控件必须保留
  index = setNodeBindings(index, "node-a", [{ property: "gap", slot: "horizontal", value: 8 }], T)
  assert.deepEqual(index.nodes["node-a"], {
    gap: [null, 8],
    "control.B_4UPsru0": ["v_ctrl01"],
  })

  const parsed = parseBindingIndex(serializeBindingIndex(index), V)
  assert.deepEqual(parsed.nodes, index.nodes)
})

test("账本：setNodeState 一次写固定 + 控件；清空两者才删节点", () => {
  let index = setNodeState(empty(), "node-a", fixed, controls, T)
  assert.deepEqual(index.nodes["node-a"], {
    gap: [null, "v_fixed1"],
    "control.B_4UPsru0": ["v_ctrl01"],
  })
  index = setNodeState(index, "node-a", [], [], T)
  assert.equal(index.nodes["node-a"], undefined)
})

test("待合流：控件条目可解析；固定属性路径跳过，控件路径只处理控件", () => {
  const controlEntry = pending()
  const fixedEntry = pending({ property: "gap", slot: "horizontal", variable: "v_fixed2" })
  const index = setPendingBindings(empty(), [controlEntry, fixedEntry], T)
  const parsed = parseBindingIndex(serializeBindingIndex(index), V)
  assert.deepEqual(parsed.pending, [controlEntry, fixedEntry])

  const fixedOverlay = overlayPendingBindings(fixed, parsed.pending ?? [])
  assert.deepEqual(fixedOverlay.bindings, [{ property: "gap", slot: "horizontal", variable: "v_fixed2" }])
  assert.deepEqual(fixedOverlay.applied, [fixedEntry])

  const controlOverlay = overlayPendingControls(controls, parsed.pending ?? [])
  assert.deepEqual(controlOverlay.controls, [{ controlKey: "B_4UPsru0", variable: "v_ctrl02" }])
  assert.deepEqual(controlOverlay.applied, [controlEntry])
})

test("待合流：控件墓碑删掉条目；坏控件条目读盘时丢弃", () => {
  const tombstone = pending({ variable: null })
  const parsed = parseBindingIndex(
    serializeBindingIndex(setPendingBindings(empty(), [tombstone], T)),
    V
  )
  assert.deepEqual(overlayPendingControls(controls, parsed.pending ?? []).controls, [])

  const bad = serializeBindingIndex(
    setPendingBindings(empty(), [pending()], T)
  ).replace('"slot":"B_4UPsru0"', '"slot":""')
  assert.deepEqual(parseBindingIndex(bad, V).pending, [])
})

test("合并：控件条目和固定条目一起做条目级三方合并", () => {
  const base = setPendingBindings(empty(), [pending({ variable: "v_old" })], T)
  const mine = setPendingBindings(base, [pending({ variable: "v_mine", at: "2026-12-02T10:00:02.000Z" })], T)
  const theirs = setPendingBindings(base, [pending({ variable: "v_theirs", at: "2026-12-02T10:00:01.000Z" })], T)
  const merged = mergeBindingIndexes(base, mine, theirs)
  assert.equal(merged.index.pending?.[0]?.variable, "v_mine")
  assert.equal(merged.report.conflicts.length, 1)
  assert.equal(merged.report.conflicts[0]?.property, "control")
})

test("全站替换：看不到的节点保留控件条目，清掉固定属性条目", () => {
  let index = setNodeState(empty(), "instance-a", fixed, controls, T)
  index = setNodeState(index, "frame-b", [{ property: "gap", slot: "horizontal", value: 4 }], [], T)
  const replaced = replaceAllBindings(
    index,
    new Map([["frame-b", [{ property: "gap", slot: "horizontal", value: 8 } as Binding]]]),
    T,
    T
  )
  assert.deepEqual(replaced.nodes["instance-a"], { "control.B_4UPsru0": ["v_ctrl01"] })
  assert.deepEqual(replaced.nodes["frame-b"], { gap: [null, 8] })
})

test("B3 回归:pending 控件 slot 入库即 trim,和 cleanControlBindings 的 key 同一身份", () => {
  const text = `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-12-02T00:00:00.000Z",
    fullScanAt: null,
    pluginVersion: "9.9.9",
    nodes: {},
    pending: [
      {
        nodeId: "inst1",
        property: "control",
        slot: " B_4UPsru0 ",
        variable: "v_ctl",
        batchId: "20261202T000000-0000",
        at: "2026-12-02T00:00:00.000Z",
        baseline: null,
      },
    ],
  })} as const\n`
  const index = parseBindingIndex(text, "9.9.9")
  const pending = index.pending ?? []
  assert.equal(pending.length, 1)
  assert.equal(pending[0]?.slot, "B_4UPsru0")
  // 身份键和写入侧(cleanControlBindings)一致:按 trim 后的 key 能对上
  assert.equal(pendingEntryKey(pending[0]!), pendingEntryKey({ ...pending[0]!, slot: "B_4UPsru0" }))
})

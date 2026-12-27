/**
 * ：面板合流控件条目。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import type { PendingBinding } from "./bindingIndex.ts"
import { confirmedPendingEntries, planPendingMerge } from "./pendingMerge.ts"
import type { NodeData } from "./types.ts"

const T = "2026-12-02T10:00:00.000Z"

const emptyData: NodeData = { bindings: [], controls: [], links: {}, modes: {}, stash: {}, presetId: null }

function entry(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "inst",
    property: "control",
    slot: "B_4UPsru0",
    variable: "v_new",
    batchId: "b1",
    at: T,
    ...overrides,
  }
}

test("控件待合流合进 NodeData.controls，固定属性原样保留", () => {
  const plan = planPendingMerge([entry()], () => ({
    exists: true,
    name: "test 1",
    data: {
      ...emptyData,
      bindings: [{ property: "gap", slot: "horizontal", variable: "v_fixed" }],
      controls: [{ controlKey: "YyuwtPdKq", variable: "v_pad" }],
    },
  }))
  assert.equal(plan.writes.length, 1)
  assert.deepEqual(plan.writes[0]?.data.controls, [
    { controlKey: "YyuwtPdKq", variable: "v_pad" },
    { controlKey: "B_4UPsru0", variable: "v_new" },
  ])
  assert.deepEqual(plan.writes[0]?.data.bindings, [
    { property: "gap", slot: "horizontal", variable: "v_fixed" },
  ])
})

test("控件墓碑删掉条目；读回确认按身份判断", () => {
  const entryWithTombstone = entry({ variable: null })
  const plan = planPendingMerge([entryWithTombstone], () => ({
    exists: true,
    name: "test 1",
    data: { ...emptyData, controls: [{ controlKey: "B_4UPsru0", variable: "v_old" }] },
  }))
  assert.deepEqual(plan.writes[0]?.data.controls, [])

  assert.deepEqual(
    confirmedPendingEntries({ ...emptyData, controls: [] }, [entryWithTombstone]),
    [entryWithTombstone]
  )
  assert.deepEqual(
    confirmedPendingEntries({ ...emptyData, controls: [{ controlKey: "B_4UPsru0", variable: "v_new" }] }, [entry()]),
    [entry()]
  )
  assert.deepEqual(
    confirmedPendingEntries({ ...emptyData, controls: [] }, [entry()]),
    []
  )
})

test("人改过：节点现值不是基线、也不是这次要写值时点名", () => {
  const plan = planPendingMerge([entry({ baseline: "v_old" })], () => ({
    exists: true,
    name: "test 1",
    data: { ...emptyData, controls: [{ controlKey: "B_4UPsru0", variable: "v_human" }] },
  }))
  assert.deepEqual(plan.kept, [{ nodeId: "inst", name: "test 1" }])
})

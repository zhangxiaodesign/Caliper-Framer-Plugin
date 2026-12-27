/**
 * P3 / P4(同步性能):定向规划层单测。
 *
 * 规划层只读账本、算「哪些节点 / 哪些页要碰」,不碰 framer ——
 * 这里把「前提不满足就回退全扫」的每条规则钉死:定向是优化,不是新语义。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { buildUsageIndex, pagesCoverIndex, planAllPages, planCurrentPage } from "./syncTargeting.ts"
import type { BindingIndex, PendingBinding } from "../core/bindingIndex.ts"
import { encodeBindingsCompact, type EncodedBindings } from "../core/nodeDataCodec.ts"

function anchorBinding(variable: string) {
  return encodeBindingsCompact([{ property: "anchor", slot: "top", variable }])!
}

function makeIndex(opts: {
  nodes?: Record<string, EncodedBindings>
  pages?: Record<string, string>
  pending?: PendingBinding[]
}): BindingIndex {
  const nodes: Record<string, EncodedBindings> = {}
  for (const [id, entry] of Object.entries(opts.nodes ?? {})) nodes[id] = entry
  return {
    schemaVersion: 1,
    updatedAt: null,
    fullScanAt: null,
    pluginVersion: "test",
    nodes,
    ...(opts.pages ? { pages: opts.pages } : {}),
    ...(opts.pending ? { pending: opts.pending } : {}),
  }
}

function pending(nodeId: string, variable: string | null): PendingBinding {
  return { nodeId, property: "anchor", slot: "top", variable, batchId: "b1", at: "2026-01-01T00:00:00Z" }
}

const COVERED = {
  a1: anchorBinding("v1"),
  a2: anchorBinding("v2"),
  b1: anchorBinding("v1"),
}
const COVER_PAGES = { a1: "p1", a2: "p1", b1: "p2" }

test("buildUsageIndex:变量 → 节点;字面量不进索引", () => {
  const index = makeIndex({
    nodes: {
      a1: { anchor: ["v1"] },
      a2: { anchor: [24] },
      b1: { anchor: ["v1", null] },
    },
  })
  const usage = buildUsageIndex(index)
  assert.deepEqual([...usage.get("v1") ?? []].sort(), ["a1", "b1"])
  assert.equal(usage.get("v2"), undefined)
  assert.equal(usage.size, 1)
})

test("pagesCoverIndex:缺表 / 有缺口都不许定向", () => {
  assert.equal(pagesCoverIndex(makeIndex({ nodes: COVERED })), false, "没有 pages 表")
  assert.equal(
    pagesCoverIndex(makeIndex({ nodes: { a1: COVERED.a1! }, pages: { a1: "p1" } })),
    true,
    "全覆盖"
  )
  assert.equal(
    pagesCoverIndex(makeIndex({ nodes: COVERED, pages: { a1: "p1", b1: "p2" } })),
    false,
    "a2 查不到归属 = 有缺口"
  )
})

test("planCurrentPage:正常定向 —— 只给本页节点与本页受影响节点", () => {
  const index = makeIndex({ nodes: COVERED, pages: COVER_PAGES })
  const plan = planCurrentPage(
    index,
    { changedVariableIds: ["v1"], nonVariableChanges: false },
    "p1",
    []
  )
  assert.ok(plan)
  assert.deepEqual([...plan.pageNodes].sort(), ["a1", "a2"])
  assert.deepEqual([...plan.pageTargets].sort(), ["a1"])
})

test("planCurrentPage:待合流条目在本页 → 也算目标", () => {
  const index = makeIndex({
    nodes: COVERED,
    pages: COVER_PAGES,
    pending: [pending("a2", null)],
  })
  const plan = planCurrentPage(
    index,
    { changedVariableIds: ["v1"], nonVariableChanges: false },
    "p1",
    index.pending!
  )
  assert.ok(plan)
  assert.ok(plan.pageTargets.has("a2"), "本页待合流条目必须进目标")
})

test("planCurrentPage:待合流条目查不到页归属 → 全扫(不猜)", () => {
  const index = makeIndex({
    nodes: COVERED,
    pages: COVER_PAGES,
    pending: [pending("x9", "v1")],
  })
  const plan = planCurrentPage(
    index,
    { changedVariableIds: ["v1"], nonVariableChanges: false },
    "p1",
    index.pending!
  )
  assert.equal(plan, null)
})

test("planCurrentPage:前提不满足一律 null", () => {
  const base = { changedVariableIds: ["v1"], nonVariableChanges: false }
  const index = makeIndex({ nodes: COVERED, pages: COVER_PAGES })

  assert.equal(
    planCurrentPage(index, { changedVariableIds: [], nonVariableChanges: false }, "p1", []),
    null,
    "空改动集不定向"
  )
  assert.equal(
    planCurrentPage(index, { changedVariableIds: ["v1"], nonVariableChanges: true }, "p1", []),
    null,
    "有变量以外的文档改动不定向"
  )
  assert.equal(
    planCurrentPage(makeIndex({ nodes: {}, pages: {} }), base, "p1", []),
    null,
    "空索引不定向"
  )
  assert.equal(
    planCurrentPage(makeIndex({ nodes: COVERED }), base, "p1", []),
    null,
    "没有 pages 表不定向"
  )
  assert.equal(
    planCurrentPage(index, base, "p9", []),
    null,
    "归属表里没有当前页不定向"
  )
})

test("planAllPages:只扫受影响节点所在页", () => {
  const index = makeIndex({ nodes: COVERED, pages: COVER_PAGES })
  const plan = planAllPages(
    index,
    { changedVariableIds: ["v2"], nonVariableChanges: false },
    []
  )
  assert.ok(plan)
  assert.deepEqual([...plan.pagesToVisit], ["p1"], "v2 只在 p1 被引用")
  assert.deepEqual([...plan.affectedNodes], ["a2"])
})

test("planAllPages:待合流条目所在页也要扫", () => {
  const index = makeIndex({
    nodes: COVERED,
    pages: COVER_PAGES,
    pending: [pending("b1", "v1")],
  })
  const plan = planAllPages(
    index,
    { changedVariableIds: ["v2"], nonVariableChanges: false },
    index.pending!
  )
  assert.ok(plan)
  assert.deepEqual([...plan.pagesToVisit].sort(), ["p1", "p2"])
})

test("planAllPages:任何涉及节点查不到归属 → 全扫", () => {
  const index = makeIndex({ nodes: COVERED, pages: COVER_PAGES })
  assert.equal(
    planAllPages(
      index,
      { changedVariableIds: ["v9"], nonVariableChanges: false },
      []
    )?.pagesToVisit.size,
    0,
    "v9 没人引用 → 空访问集(全部跳过,如实报)"
  )
  assert.equal(
    planAllPages(
      makeIndex({ nodes: { a1: COVERED.a1! }, pages: {} }),
      { changedVariableIds: ["v1"], nonVariableChanges: false },
      []
    ),
    null,
    "归属缺口 → 全扫"
  )
  assert.equal(
    planAllPages(
      index,
      { changedVariableIds: ["v1"], nonVariableChanges: false },
      [pending("x9", "v1")]
    ),
    null,
    "待合流条目查不到归属 → 全扫"
  )
})

test("planAllPages:前提不满足一律 null", () => {
  const index = makeIndex({ nodes: COVERED, pages: COVER_PAGES })
  assert.equal(
    planAllPages(index, { changedVariableIds: [], nonVariableChanges: false }, []),
    null
  )
  assert.equal(
    planAllPages(makeIndex({ nodes: COVERED }), { changedVariableIds: ["v1"], nonVariableChanges: false }, []),
    null,
    "没有 pages 表"
  )
})

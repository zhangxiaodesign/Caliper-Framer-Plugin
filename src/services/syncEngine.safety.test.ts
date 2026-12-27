/**
 * Sync Site 安全合流回归。
 *
 * 证明四件事：
 * · 每页先合流本页的待合流条目，再读节点数据 / 同步画布；
 * · 合流失败、节点读失败、子树扫描不完整 → 这页不算完成；
 * · 扫描不完整时绝不整体替换派生索引（不推进 fullScanAt）；
 * · 完整扫描才刷新索引，且控件条目也以本次扫描为准。
 *
 * 全部通过注入的 SyncDeps 跑，不碰 Framer。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import type { AnyNode } from "@framer/plugin"

import { runSync, type SyncDeps } from "./syncEngine.ts"
import type { BindableNodeScan, PageInfo } from "../adapters/framerAdapter.ts"
import type { ControlBinding } from "../core/controlBinding.ts"
import { emptyDocument, type Binding, type NodeData } from "../core/types.ts"
import type { PendingMergeResult } from "./pendingBindingService.ts"

const PAGES: PageInfo[] = [
  { id: "p1", name: "Alpha" },
  { id: "p2", name: "Beta" },
]

function fakeNode(id: string, name = id): AnyNode {
  return { id, name } as unknown as AnyNode
}

function nodeData(): NodeData {
  return { bindings: [], links: {}, modes: {}, stash: {}, presetId: null }
}

function scan(nodes: AnyNode[], complete = true): BindableNodeScan {
  return { nodes, complete, failures: complete ? [] : [{ parentId: "broken", message: "children failed" }] }
}

function emptyMerge(): PendingMergeResult {
  return { applied: 0, attempted: 0, dropped: 0, kept: [], failed: [] }
}

interface HarnessOptions {
  pages?: PageInfo[]
  scans?: Map<string, BindableNodeScan>
  goToPage?: (pageId: string) => boolean
  merge?: (pageId: string, nodeIds: ReadonlySet<string>) => PendingMergeResult
  unreadable?: ReadonlySet<string>
}

function harness(options: HarnessOptions = {}) {
  const pages = options.pages ?? PAGES
  const scans = options.scans ?? new Map<string, BindableNodeScan>()
  const unreadable = options.unreadable ?? new Set<string>()
  const events: string[] = []
  const mergedCalls: { pageId: string; nodeIds: string[] }[] = []
  const indexCalls: { nodes: ReadonlyMap<string, readonly Binding[]>; controls?: ReadonlyMap<string, readonly ControlBinding[]> }[] = []
  let current = pages[0]?.id ?? ""

  const deps = {
    listPages: async () => pages,
    currentPageId: async () => current,
    goToPage: async (pageId: string) => {
      events.push(`switch:${pageId}`)
      const arrived = options.goToPage ? options.goToPage(pageId) : true
      if (arrived) current = pageId
      return arrived
    },
    withPreservedView: async <T>(work: () => Promise<T>) => work(),
    scanNodes: async () => {
      events.push(`scan:${current}`)
      return scans.get(current) ?? scan([])
    },
    getPairingMap: async () => ({ map: new Map<string, string[]>(), pageBreakpoints: [], buildMs: 0 }),
    readPresetId: async () => null,
    readNodeData: async (node: AnyNode) => {
      events.push(`read:${node.id}`)
      if (unreadable.has(node.id)) throw new Error(`cannot read ${node.id}`)
      return nodeData()
    },
    writeNodeData: async () => {},
    writePresetId: async () => {},
    mergePending: async (nodeIds: ReadonlySet<string>) => {
      events.push(`merge:${current}:${[...nodeIds].join(",")}`)
      mergedCalls.push({ pageId: current, nodeIds: [...nodeIds] })
      return options.merge ? options.merge(current, nodeIds) : emptyMerge()
    },
    refreshIndex: (
      nodes: ReadonlyMap<string, readonly Binding[]>,
      controls?: ReadonlyMap<string, readonly ControlBinding[]>
    ) => {
      events.push("index")
      indexCalls.push({ nodes, controls })
    },
    suppressCanvasEvents: async <T>(work: () => Promise<T>) => work(),
    applyAdapter: {
      readBindings: async () => [] as Binding[],
      findBreakpointAncestor: async () => null,
      nodeName: (node: AnyNode) => (node as unknown as { name?: string }).name ?? node.id,
      readSizeContext: async () => ({ state: {}, isCopy: false, primary: null }),
      readAnchorCanvas: () => ({ top: null, right: null, bottom: null, left: null }),
      writeNode: async () => {},
    },
  } as unknown as SyncDeps

  return { deps, events, mergedCalls, indexCalls }
}

const doc = emptyDocument()

test("Sync Site：每页先合流本页条目，再读节点并同步", async () => {
  const a1 = fakeNode("a1")
  const b1 = fakeNode("b1")
  const scans = new Map([
    ["p1", scan([a1])],
    ["p2", scan([b1])],
  ])
  const h = harness({ scans })

  await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.deepEqual(
    h.mergedCalls.map(call => ({ pageId: call.pageId, nodeIds: call.nodeIds })),
    [
      { pageId: "p1", nodeIds: ["a1"] },
      { pageId: "p2", nodeIds: ["b1"] },
    ],
    "合流只处理当前页的节点，不跨页乱清"
  )
  for (const page of ["p1", "p2"]) {
    const mergeAt = h.events.indexOf(`merge:${page}:${page === "p1" ? "a1" : "b1"}`)
    const readAt = h.events.indexOf(`read:${page === "p1" ? "a1" : "b1"}`)
    assert.ok(mergeAt >= 0 && readAt > mergeAt, `${page} 必须先合流再读节点`)
  }
})

test("Sync Site：合流失败 → 页面不完整、保留旧索引、终态部分完成", async () => {
  const a1 = fakeNode("a1")
  const h = harness({
    scans: new Map([["p1", scan([a1])]]),
    pages: [PAGES[0]!],
    merge: pageId => ({
      applied: 0,
      attempted: 1,
      dropped: 0,
      kept: [],
      failed: [{ nodeId: "a1", name: "a1", message: `merge failed on ${pageId}` }],
    }),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.deepEqual(report.incompletePages, ["Alpha"])
  assert.equal(report.pendingFailed, 1)
  assert.equal(report.indexUpdated, false)
  assert.equal(report.status, "partial")
  assert.equal(h.indexCalls.length, 0, "不完整扫描不能整体替换索引")
  assert.ok(h.events.includes("read:a1"), "合流失败后仍继续读节点，安全失败")
})

test("Sync Site：节点数据读失败 → 计数、保留旧索引、终态部分完成", async () => {
  const a1 = fakeNode("a1")
  const h = harness({
    scans: new Map([["p1", scan([a1])]]),
    pages: [PAGES[0]!],
    unreadable: new Set(["a1"]),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.equal(report.nodesUnreadable, 1)
  assert.deepEqual(report.incompletePages, ["Alpha"])
  assert.equal(report.errors.length, 1)
  assert.equal(report.indexUpdated, false)
  assert.equal(report.status, "partial")
  assert.equal(h.indexCalls.length, 0)
})

test("Sync Site：子树扫描不完整 → 保留旧索引，不推进全站完成时间", async () => {
  const a1 = fakeNode("a1")
  const h = harness({
    scans: new Map([["p1", scan([a1], false)]]),
    pages: [PAGES[0]!],
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.deepEqual(report.incompletePages, ["Alpha"])
  assert.equal(report.indexUpdated, false)
  assert.equal(report.status, "partial")
  assert.equal(h.indexCalls.length, 0)
})

test("Sync Site：完整扫描才刷新索引，空控件列表也作为权威结果写进索引", async () => {
  const a1 = fakeNode("a1")
  const a2 = fakeNode("a2")
  const h = harness({
    scans: new Map([["p1", scan([a1, a2])]]),
    pages: [PAGES[0]!],
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.equal(report.status, "complete")
  assert.equal(report.indexUpdated, true)
  assert.equal(h.indexCalls.length, 1)
  const controls = h.indexCalls[0]!.controls
  assert.ok(controls, "新版扫描必须把控件结果交给索引")
  assert.deepEqual(controls!.get("a1"), [])
  assert.deepEqual(controls!.get("a2"), [])
})

test("Sync Site：全部页面都切不过去 → 失败，不刷新索引", async () => {
  const h = harness({
    scans: new Map(),
    goToPage: () => false,
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.equal(report.pagesVisited, 0)
  assert.deepEqual(report.pagesFailed, ["Alpha", "Beta"])
  assert.equal(report.indexUpdated, false)
  assert.equal(report.status, "failed")
  assert.equal(h.indexCalls.length, 0)
})

test("Sync Site：保留条目按本页 attempted - applied - dropped 计数", async () => {
  const a1 = fakeNode("a1")
  const h = harness({
    scans: new Map([["p1", scan([a1])]]),
    pages: [PAGES[0]!],
    merge: () => ({ applied: 1, attempted: 3, dropped: 1, kept: [], failed: [] }),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.equal(report.pendingApplied, 1)
  assert.equal(report.pendingKept, 1)
  assert.equal(report.pendingFailed, 0)
  assert.equal(report.status, "complete")
})

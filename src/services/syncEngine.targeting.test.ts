/**
 * P3 / P4(同步性能):引擎层定向同步集成测试。
 *
 * 全部通过注入的 SyncDeps 跑,不碰 Framer。证明四件事:
 * · P3:改动集小且账本完整时,当前页只读 / 只写受影响节点,不整页扫;
 * · P3:任何前提不满足(没归属表 / 归属缺口 / 改动集空 / 账本读不出)一律回退全扫;
 * · P4:全站定向只访问受影响页,跳过的页如实进 skippedPages、不整体替换索引;
 * · P1:扫描给了父链 / 节点表时,断点上溯不再走适配层,每节点只读一次 plugin data。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import type { AnyNode } from "@framer/plugin"

import { runSync, type SyncDeps } from "./syncEngine.ts"
import type { BindableNodeScan, PageInfo } from "../adapters/framerAdapter.ts"
import { emptyDocument, type Binding, type CaliperDocument, type NodeData } from "../core/types.ts"
import type { ControlBinding } from "../core/controlBinding.ts"
import type { BindingIndex, PendingBinding } from "../core/bindingIndex.ts"
import { encodeBindingsCompact, type EncodedBindings } from "../core/nodeDataCodec.ts"
import type { PendingMergeResult } from "./pendingBindingService.ts"

const PAGES: PageInfo[] = [
  { id: "p1", name: "Alpha" },
  { id: "p2", name: "Beta" },
  { id: "p3", name: "Gamma" },
]

const doc: CaliperDocument = {
  ...emptyDocument(),
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v1", name: "anchor.top.24", category: "position", values: { desktop: 24 } },
    { id: "v2", name: "anchor.top.32", category: "position", values: { desktop: 32 } },
    { id: "v3", name: "anchor.top.40", category: "position", values: { desktop: 40 } },
  ],
}

function fakeNode(id: string): AnyNode {
  return {
    id,
    name: id,
    position: "absolute",
    top: null,
    padding: null,
    gap: null,
    borderRadius: null,
    layout: null,
  } as unknown as AnyNode
}

function anchorData(variable: string): NodeData {
  return {
    bindings: [{ property: "anchor", slot: "top", variable }],
    links: {},
    modes: {},
    stash: {},
    presetId: null,
  }
}

function emptyMerge(): PendingMergeResult {
  return { applied: 0, attempted: 0, dropped: 0, kept: [], failed: [] }
}

/** 测试用账本:nodes(nodeId → variable)和 pages(nodeId → pageId)分别显式给,
 * 才能精确造出「有归属 / 有缺口 / 没表」三种前提 */
function anchorIndex(opts: {
  nodes: Record<string, string>
  pages?: Record<string, string>
  pending?: PendingBinding[]
}): BindingIndex {
  const nodes: Record<string, EncodedBindings> = {}
  for (const [nodeId, variable] of Object.entries(opts.nodes)) {
    nodes[nodeId] = encodeBindingsCompact([{ property: "anchor", slot: "top", variable }])!
  }
  return {
    schemaVersion: 1,
    updatedAt: null,
    fullScanAt: null,
    pluginVersion: "test",
    nodes,
    ...(opts.pages ? { pages: opts.pages } : {}),
    ...(opts.pending && opts.pending.length > 0 ? { pending: opts.pending } : {}),
  }
}

function pendingEntry(nodeId: string): PendingBinding {
  return { nodeId, property: "anchor", slot: "top", variable: "v1", batchId: "b1", at: "2026-01-01T00:00:00Z" }
}

interface HarnessOptions {
  pages?: PageInfo[]
  scans?: Map<string, BindableNodeScan>
  data?: Map<string, NodeData>
  nodesById?: Map<string, AnyNode>
  index?: BindingIndex
  indexThrows?: boolean
  goToPage?: (pageId: string) => boolean
  merge?: (pageId: string, nodeIds: ReadonlySet<string>) => PendingMergeResult
}

function harness(options: HarnessOptions = {}) {
  const pages = options.pages ?? PAGES
  const events: string[] = []
  const mergedCalls: { pageId: string; nodeIds: string[] }[] = []
  const indexCalls: {
    nodes: ReadonlyMap<string, readonly Binding[]>
    controls?: ReadonlyMap<string, readonly ControlBinding[]>
    pages?: ReadonlyMap<string, string>
  }[] = []
  const writes: { nodeId: string; update: Record<string, unknown> }[] = []
  const adapterCalls = { findBreakpointAncestor: 0, readSizeContext: 0 }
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
      return options.scans?.get(current) ?? { nodes: [], complete: true, failures: [] }
    },
    getPairingMap: async () => ({ map: new Map<string, string[]>(), pageBreakpoints: [], buildMs: 0 }),
    readPresetId: async () => {
      events.push("readPresetId")
      return null
    },
    readNodeData: async (node: AnyNode) => {
      events.push(`read:${node.id}`)
      const data = options.data?.get(node.id)
      if (!data) throw new Error(`no data for ${node.id}`)
      return data
    },
    writeNodeData: async () => {},
    writePresetId: async () => {},
    mergePending: async (nodeIds: ReadonlySet<string>) => {
      mergedCalls.push({ pageId: current, nodeIds: [...nodeIds] })
      return options.merge ? options.merge(current, nodeIds) : emptyMerge()
    },
    refreshIndex: (
      nodes: ReadonlyMap<string, readonly Binding[]>,
      controls?: ReadonlyMap<string, readonly ControlBinding[]>,
      pageMap?: ReadonlyMap<string, string>
    ) => {
      events.push("index")
      indexCalls.push({ nodes, controls, pages: pageMap })
    },
    suppressCanvasEvents: async <T>(work: () => Promise<T>) => work(),
    applyAdapter: {
      readBindings: async () => [] as Binding[],
      findBreakpointAncestor: async () => {
        adapterCalls.findBreakpointAncestor++
        return null
      },
      nodeName: (node: AnyNode) => (node as unknown as { name?: string }).name ?? node.id,
      readSizeContext: async () => {
        adapterCalls.readSizeContext++
        return { state: {}, isCopy: false, primary: null }
      },
      readAnchorCanvas: () => ({ top: null, right: null, bottom: null, left: null }),
      writeNode: async (nodeId: string, update: Record<string, unknown>) => {
        writes.push({ nodeId, update })
      },
    },
    readTargetingIndex: options.indexThrows
      ? async () => {
          throw new Error("index unreadable")
        }
      : async () =>
          options.index ??
          ({
            schemaVersion: 1,
            updatedAt: null,
            fullScanAt: null,
            pluginVersion: "test",
            nodes: {},
          } as BindingIndex),
    getNode: async (nodeId: string) => options.nodesById?.get(nodeId) ?? null,
    recordTiming: false,
  } as unknown as SyncDeps

  return { deps, events, mergedCalls, indexCalls, writes, adapterCalls }
}

// ─────────────────────────────────────────────────────────────
// P3:定向当前页
// ─────────────────────────────────────────────────────────────

test("定向当前页 —— 只读只写受影响节点,不整页扫描", async () => {
  const h = harness({
    pages: [PAGES[0]!],
    data: new Map([
      ["a1", anchorData("v1")],
      ["b1", anchorData("v2")],
    ]),
    nodesById: new Map([
      ["a1", fakeNode("a1")],
      ["b1", fakeNode("b1")],
    ]),
    index: anchorIndex({ nodes: { a1: "v1", b1: "v2" }, pages: { a1: "p1", b1: "p1" } }),
  })

  const report = await runSync(doc, "current-page", undefined, undefined, h.deps, {
    changedVariableIds: ["v1"],
    nonVariableChanges: false,
  })

  assert.equal(report.targeted, true)
  assert.equal(report.nodesScanned, 1, "只扫受影响的那一个节点")
  assert.equal(report.nodesUpdated, 1)
  assert.deepEqual(h.writes, [{ nodeId: "a1", update: { top: "24px" } }], "只写受影响节点")
  assert.ok(!h.events.includes("scan:p1"), "定向模式不做整页遍历")
  assert.ok(!h.events.includes("read:b1"), "没受影响的节点连读都不读")
  // 合流交的是本页全部节点(待合流条目可能指向本页任何节点,逐个判);
  // 但「读 / 写」只碰受影响节点 —— 上面两条断言已经钉死了
  assert.deepEqual(h.mergedCalls, [{ pageId: "p1", nodeIds: ["a1", "b1"] }], "合流交本页节点集")
})

test("定向当前页 —— 待合流条目在本页也先合流", async () => {
  const h = harness({
    pages: [PAGES[0]!],
    data: new Map([["a1", anchorData("v1")]]),
    nodesById: new Map([["a1", fakeNode("a1")]]),
    index: anchorIndex({ nodes: { a1: "v1" }, pages: { a1: "p1" }, pending: [pendingEntry("a1")] }),
    merge: () => ({ applied: 1, attempted: 1, dropped: 0, kept: [], failed: [] }),
  })

  const report = await runSync(doc, "current-page", undefined, undefined, h.deps, {
    changedVariableIds: ["v1"],
    nonVariableChanges: false,
  })

  assert.equal(report.targeted, true)
  assert.equal(report.pendingApplied, 1)
  assert.deepEqual(h.mergedCalls, [{ pageId: "p1", nodeIds: ["a1"] }])
})

test("前提不满足一律回退全扫", async () => {
  const fullScan = { nodes: [fakeNode("a1")], complete: true, failures: [] }
  const cases: {
    name: string
    options: HarnessOptions
    targeting?: { changedVariableIds: readonly string[]; nonVariableChanges: boolean }
  }[] = [
    {
      name: "没有 pages 归属表",
      options: {
        data: new Map([["a1", anchorData("v1")]]),
        scans: new Map([["p1", fullScan]]),
        index: anchorIndex({ nodes: { a1: "v1" } }),
      },
      targeting: { changedVariableIds: ["v1"], nonVariableChanges: false },
    },
    {
      name: "归属表有缺口",
      options: {
        data: new Map([["a1", anchorData("v1")]]),
        scans: new Map([["p1", fullScan]]),
        index: anchorIndex({ nodes: { a1: "v1", b1: "v2" }, pages: { a1: "p1" } }),
      },
      targeting: { changedVariableIds: ["v1"], nonVariableChanges: false },
    },
    {
      name: "改动集为空",
      options: {
        data: new Map([["a1", anchorData("v1")]]),
        scans: new Map([["p1", fullScan]]),
        index: anchorIndex({ nodes: { a1: "v1" }, pages: { a1: "p1" } }),
      },
      targeting: { changedVariableIds: [], nonVariableChanges: false },
    },
    {
      name: "有变量以外的文档改动",
      options: {
        data: new Map([["a1", anchorData("v1")]]),
        scans: new Map([["p1", fullScan]]),
        index: anchorIndex({ nodes: { a1: "v1" }, pages: { a1: "p1" } }),
      },
      targeting: { changedVariableIds: ["v1"], nonVariableChanges: true },
    },
    {
      name: "账本读不出",
      options: {
        data: new Map([["a1", anchorData("v1")]]),
        scans: new Map([["p1", fullScan]]),
        indexThrows: true,
      },
      targeting: { changedVariableIds: ["v1"], nonVariableChanges: false },
    },
    {
      name: "待合流条目查不到页归属",
      options: {
        data: new Map([["a1", anchorData("v1")]]),
        scans: new Map([["p1", fullScan]]),
        index: anchorIndex({ nodes: { a1: "v1" }, pages: { a1: "p1" }, pending: [pendingEntry("x9")] }),
      },
      targeting: { changedVariableIds: ["v1"], nonVariableChanges: false },
    },
  ]

  for (const item of cases) {
    const h = harness(item.options)
    const report = await runSync(doc, "current-page", undefined, undefined, h.deps, item.targeting)
    assert.equal(report.targeted, undefined, `${item.name}:不该进定向模式`)
    assert.ok(h.events.includes("scan:p1"), `${item.name}:应走整页扫描`)
  }
})

test("定向模式下取不到的节点跳过不报错", async () => {
  const h = harness({
    pages: [PAGES[0]!],
    data: new Map(),
    nodesById: new Map(),
    index: anchorIndex({ nodes: { a1: "v1" }, pages: { a1: "p1" } }),
  })

  const report = await runSync(doc, "current-page", undefined, undefined, h.deps, {
    changedVariableIds: ["v1"],
    nonVariableChanges: false,
  })

  assert.equal(report.targeted, true)
  assert.equal(report.nodesScanned, 0)
  assert.equal(report.errors.length, 0)
  assert.equal(report.status, "complete")
})

// ─────────────────────────────────────────────────────────────
// P4:全站定向跳页
// ─────────────────────────────────────────────────────────────

function fullScans(): Map<string, BindableNodeScan> {
  return new Map([
    ["p1", { nodes: [fakeNode("a1")], complete: true, failures: [] }],
    ["p2", { nodes: [fakeNode("b1")], complete: true, failures: [] }],
    ["p3", { nodes: [fakeNode("c1")], complete: true, failures: [] }],
  ])
}

function fullData(): Map<string, NodeData> {
  return new Map([
    ["a1", anchorData("v1")],
    ["b1", anchorData("v2")],
    ["c1", anchorData("v3")],
  ])
}

const THREE_PAGES = { a1: "p1", b1: "p2", c1: "p3" }
const THREE_NODES = { a1: "v1", b1: "v2", c1: "v3" }

test("全站定向 —— 只访问受影响页,跳过的页如实报告", async () => {
  const h = harness({
    scans: fullScans(),
    data: fullData(),
    index: anchorIndex({ nodes: THREE_NODES, pages: THREE_PAGES }),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps, {
    changedVariableIds: ["v2"],
    nonVariableChanges: false,
  })

  assert.deepEqual(report.skippedPages, ["Alpha", "Gamma"], "没受影响的页如实报跳过")
  assert.equal(report.pagesVisited, 1)
  assert.ok(!h.events.includes("scan:p1") && !h.events.includes("scan:p3"), "跳过的页不遍历")
  assert.ok(h.events.includes("scan:p2"), "受影响的页照常扫")
  assert.equal(report.indexUpdated, false, "有跳过就不整体替换索引")
  assert.equal(h.indexCalls.length, 0)
  assert.equal(report.status, "complete")
})

test("全站定向 —— 待合流条目所在页也要访问", async () => {
  const h = harness({
    scans: fullScans(),
    data: fullData(),
    index: anchorIndex({ nodes: THREE_NODES, pages: THREE_PAGES, pending: [pendingEntry("a1")] }),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps, {
    changedVariableIds: ["v2"],
    nonVariableChanges: false,
  })

  assert.deepEqual(report.skippedPages, ["Gamma"])
  assert.ok(h.events.includes("scan:p1") && h.events.includes("scan:p2"))
  assert.ok(!h.events.includes("scan:p3"))
})

test("全扫(不定向)时索引刷新带上节点页归属", async () => {
  const h = harness({
    scans: fullScans(),
    data: fullData(),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps)

  assert.equal(report.indexUpdated, true)
  assert.equal(report.skippedPages, undefined)
  const pages = h.indexCalls[0]!.pages
  assert.ok(pages, "全扫覆盖完整 → 归属表写进账本")
  assert.deepEqual(
    [...(pages ?? [])],
    [
      ["a1", "p1"],
      ["b1", "p2"],
      ["c1", "p3"],
    ]
  )
})

test("归属表有缺口 → 全扫,不许跳页", async () => {
  const h = harness({
    scans: fullScans(),
    data: fullData(),
    // pages 表缺 a1 的归属
    index: anchorIndex({ nodes: THREE_NODES, pages: { b1: "p2", c1: "p3" } }),
  })

  const report = await runSync(doc, "all-pages", undefined, undefined, h.deps, {
    changedVariableIds: ["v2"],
    nonVariableChanges: false,
  })

  assert.equal(report.skippedPages, undefined)
  assert.equal(report.pagesVisited, 3)
  assert.ok(h.events.includes("scan:p1") && h.events.includes("scan:p2") && h.events.includes("scan:p3"))
})

// ─────────────────────────────────────────────────────────────
// P1:单遍历查表
// ─────────────────────────────────────────────────────────────

test("扫描给了父链 / 节点表 —— 断点上溯不走适配层,每节点只读一次", async () => {
  const a1 = fakeNode("a1")
  const a2 = fakeNode("a2")
  const root = fakeNode("root")
  const scan: BindableNodeScan = {
    nodes: [a1, a2],
    complete: true,
    failures: [],
    parents: new Map([
      [a1.id, root.id],
      [a2.id, a1.id],
    ]),
    nodeById: new Map([
      [root.id, root],
      [a1.id, a1],
      [a2.id, a2],
    ]),
    rootId: root.id,
  }
  const h = harness({
    pages: [PAGES[0]!],
    scans: new Map([["p1", scan]]),
    data: new Map([
      ["a1", anchorData("v1")],
      ["a2", anchorData("v1")],
    ]),
  })

  const report = await runSync(doc, "current-page", undefined, undefined, h.deps)

  assert.equal(h.adapterCalls.findBreakpointAncestor, 0, "查表替代了 getParent 上溯")
  assert.equal(h.adapterCalls.readSizeContext, 0)
  assert.deepEqual(
    h.events.filter(event => event.startsWith("read:")),
    ["read:a1", "read:a2"],
    "每节点只读一次 plugin data(老路径预设 / 绑定各读一遍)"
  )
  assert.equal(h.events.filter(event => event === "readPresetId").length, 0, "预设引用从同一份数据里取")
  assert.equal(report.nodesUpdated, 2)
  assert.deepEqual(
    h.writes.map(write => ({ nodeId: write.nodeId, update: write.update })),
    [
      { nodeId: "a1", update: { top: "24px" } },
      { nodeId: "a2", update: { top: "24px" } },
    ]
  )
})

test("扫描没给父链(假扫描)—— 走适配层原路径,行为不变", async () => {
  const h = harness({
    pages: [PAGES[0]!],
    scans: new Map([["p1", { nodes: [fakeNode("a1")], complete: true, failures: [] }]]),
    data: new Map([["a1", anchorData("v1")]]),
  })

  const report = await runSync(doc, "current-page", undefined, undefined, h.deps)

  assert.equal(h.adapterCalls.findBreakpointAncestor, 1, "没有查表就用原适配层")
  assert.equal(report.nodesUpdated, 1)
})

test("recordTiming 打开时报告带分阶段计时", async () => {
  const h = harness({
    pages: [PAGES[0]!],
    scans: new Map([["p1", { nodes: [fakeNode("a1")], complete: true, failures: [] }]]),
    data: new Map([["a1", anchorData("v1")]]),
  })
  ;(h.deps as { recordTiming?: boolean }).recordTiming = true

  const report = await runSync(doc, "current-page", undefined, undefined, h.deps)

  assert.ok(report.timing, "打开计时开关应有 timing")
  const timing = report.timing!
  assert.ok(timing.totalMs >= 0)
  assert.ok(timing.readMs >= 0 && timing.writeMs >= 0 && timing.scanMs >= 0 && timing.mergeMs >= 0)
})

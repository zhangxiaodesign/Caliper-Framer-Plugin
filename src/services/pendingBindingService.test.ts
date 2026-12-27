/**
 * 第 3c 期:面板合流编排的测试(读回成功才清条目;读回失败留着)。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, setPendingBindings, type BindingIndex, type PendingBinding } from "../core/bindingIndex.ts"
import type { Binding, NodeData } from "../core/types.ts"
import {
  backfillMissingLayers,
  mergePendingBindings,
  type PendingMergeDeps,
} from "./pendingBindingService.ts"

const T = "2026-11-11T10:15:30.000Z"
const BATCH = "20261111T101530-ab12"

function entry(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "n1",
    property: "gap",
    slot: "vertical",
    variable: "v_agent",
    batchId: BATCH,
    at: T,
    ...overrides,
  }
}

function harness(options: {
  pending: PendingBinding[]
  nodes: Record<string, { name: string; data: NodeData }>
  /** 写入后读回时返回什么;默认返回写入的数据 */
  readback?: (nodeId: string, written: NodeData) => NodeData
  writeFails?: (nodeId: string) => boolean
}) {
  const writes: { nodeId: string; data: NodeData }[] = []
  const cleared: PendingBinding[] = []
  const deps: PendingMergeDeps = {
    readIndex: async () => setPendingBindings(emptyBindingIndex("9.9.9"), options.pending, T),
    getBindableNode: async nodeId => {
      const node = options.nodes[nodeId]
      return node ? { id: nodeId, name: node.name } : null
    },
    readNodeData: async nodeId => {
      const node = options.nodes[nodeId]
      if (!node) throw new Error("missing")
      const last = writes.filter(write => write.nodeId === nodeId).pop()
      return last ? options.readback?.(nodeId, last.data) ?? last.data : node.data
    },
    writeNodeData: async (nodeId, data) => {
      if (options.writeFails?.(nodeId)) throw new Error("write failed")
      writes.push({ nodeId, data })
    },
    clearPending: entries => {
      cleared.push(...entries)
    },
    suppressCanvasEvents: fn => fn(),
  }
  return { deps, writes, cleared }
}

function data(overrides: Partial<NodeData> = {}): NodeData {
  return { bindings: [], links: {}, modes: {}, stash: {}, presetId: null, ...overrides }
}

test("合流成功:写入节点、读回确认、清掉确认的条目", async () => {
  const h = harness({ pending: [entry()], nodes: { n1: { name: "Card", data: data() } } })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.applied, 1)
  assert.equal(result.attempted, 1)
  assert.equal(h.writes.length, 1)
  assert.deepEqual(h.writes[0]?.data.bindings, [{ property: "gap", slot: "vertical", variable: "v_agent" }])
  assert.equal(h.cleared.length, 1)
})

test("清条目传的是条目本身(带批次 / 时间),不是 key —— 只删确认过的那一条", async () => {
  const confirmed = entry()
  const h = harness({ pending: [confirmed], nodes: { n1: { name: "Card", data: data() } } })
  await mergePendingBindings(h.deps)

  assert.deepEqual(h.cleared, [confirmed], "要能按 batchId / at / variable 认出同一条")
})

test("读回不一致:条目留在账本里,下次重试,并报失败", async () => {  const h = harness({
    pending: [entry()],
    nodes: { n1: { name: "Card", data: data() } },
    readback: () => data(),
  })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.applied, 0)
  assert.equal(h.cleared.length, 0)
  assert.equal(result.failed.length, 1)
  assert.match(result.failed[0]?.message ?? "", /readback/)
})

test("写失败:不确认、不清条目,其它节点照常处理", async () => {
  const h = harness({
    pending: [entry(), entry({ nodeId: "n2", variable: "v_b" })],
    nodes: { n1: { name: "A", data: data() }, n2: { name: "B", data: data() } },
    writeFails: nodeId => nodeId === "n1",
  })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.applied, 1)
  assert.equal(result.failed.length, 1)
  assert.equal(h.cleared.length, 1)
})

test("节点已不存在:条目清掉并计数,不写任何节点", async () => {
  const h = harness({ pending: [entry({ nodeId: "gone" })], nodes: {} })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.dropped, 1)
  assert.equal(h.writes.length, 0)
  assert.equal(h.cleared.length, 1)
})

test("冲突点名:节点上原本是另一个 variable 时把图层名带出来", async () => {
  const node = data({ bindings: [{ property: "gap", slot: "vertical", variable: "v_node" }] })
  const h = harness({ pending: [entry()], nodes: { n1: { name: "Hero", data: node } } })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.applied, 1)
  assert.deepEqual(result.kept, [{ nodeId: "n1", name: "Hero" }])
})

test("复制图层:节点有绑定、账本没有 → 补进索引;空节点和已在索引的不动", async () => {
  const index: BindingIndex = {
    ...setPendingBindings(emptyBindingIndex("9.9.9"), [], T),
    nodes: {},
  }
  const recorded: { nodeId: string; bindings: Binding[] }[] = []
  const added = await backfillMissingLayers({
    readIndex: async () => ({
      ...index,
      nodes: { indexed: { gap: ["v_old"] } },
    }),
    listFrameIds: async () => ["indexed", "copied", "empty", "unreadable"],
    readBindings: async nodeId => {
      if (nodeId === "unreadable") throw new Error("not on this page")
      if (nodeId === "empty") return []
      return [{ property: "gap", slot: "vertical", variable: "v_copy" }]
    },
    recordNode: (nodeId, bindings) => recorded.push({ nodeId, bindings: [...bindings] }),
  })

  assert.equal(added, 1)
  assert.deepEqual(recorded.map(item => item.nodeId), ["copied"])
  assert.deepEqual(recorded[0]?.bindings, [{ property: "gap", slot: "vertical", variable: "v_copy" }])
})

// ─────────────────────────────────────────────────────────────
// 复核回归(A1/A2/A3):读失败 ≠ 删除,确认不存在才清
// ─────────────────────────────────────────────────────────────

test("A1 回归:节点读取异常不当删除 —— 条目保留重试,一条不清", async () => {
  const h = harness({ pending: [entry()], nodes: { n1: { name: "Card", data: data() } } })
  const deps: PendingMergeDeps = {
    ...h.deps,
    getBindableNode: async () => {
      throw new Error("Node not found")
    },
  }
  const result = await mergePendingBindings(deps)

  assert.equal(result.dropped, 0)
  assert.equal(result.applied, 0)
  assert.equal(h.cleared.length, 0)
  assert.equal(result.failed.length, 1)
  assert.match(result.failed[0]?.message ?? "", /could not be read/)
})

test("A1 回归:getBindableNode 确认返回 null 才算节点已删,清条目", async () => {
  const h = harness({ pending: [entry()], nodes: {} })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.dropped, 1)
  assert.equal(h.cleared.length, 1)
})

test("A2 回归:写入后读回失败 —— 不确认、不清,留着下次重试", async () => {
  const h = harness({
    pending: [entry()],
    nodes: { n1: { name: "Card", data: data() } },
    readback: () => {
      throw new Error("getPluginData Node not found")
    },
  })
  const result = await mergePendingBindings(h.deps)

  assert.equal(result.applied, 0)
  assert.equal(h.cleared.length, 0)
  assert.equal(result.failed.length, 1)
})

test("Sync Site 逐页合流:只碰本页节点,其它页条目既不写也不算失败", async () => {
  const h = harness({
    pending: [entry({ nodeId: "n1" }), entry({ nodeId: "n2", variable: "v_b" })],
    nodes: { n1: { name: "A", data: data() }, n2: { name: "B", data: data() } },
  })
  const result = await mergePendingBindings(h.deps, new Set(["n1"]))

  assert.equal(result.attempted, 1, "只统计本页条目")
  assert.equal(result.applied, 1)
  assert.equal(h.writes.length, 1)
  assert.equal(h.writes[0]?.nodeId, "n1")
  assert.deepEqual(
    h.cleared.map(item => item.nodeId),
    ["n1"],
    "另一页的条目原样留在账本里"
  )
})

test("A3 回归:解绑墓碑读回失败不确认;读回可靠才清", async () => {
  // 读回失败:墓碑不许确认
  const kept = harness({
    pending: [entry({ variable: null })],
    nodes: {
      n1: {
        name: "Card",
        data: data({ bindings: [{ property: "gap", slot: "vertical", variable: "v_agent" }] as Binding[] }),
      },
    },
    readback: () => {
      throw new Error("read failed")
    },
  })
  const keptResult = await mergePendingBindings(kept.deps)
  assert.equal(kept.cleared.length, 0)
  assert.equal(keptResult.failed.length, 1)

  // 读回可靠:墓碑确认清除
  const cleared = harness({
    pending: [entry({ variable: null })],
    nodes: {
      n1: {
        name: "Card",
        data: data({ bindings: [{ property: "gap", slot: "vertical", variable: "v_agent" }] as Binding[] }),
      },
    },
  })
  const clearedResult = await mergePendingBindings(cleared.deps)
  assert.equal(clearedResult.applied, 1)
  assert.equal(cleared.cleared.length, 1)
})

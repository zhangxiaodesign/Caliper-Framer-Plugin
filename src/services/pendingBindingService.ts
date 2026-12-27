/**
 * 第 3c 期:面板合流 —— 把账本里的待合流条目写进节点 plugin data。
 *
 * 顺序:
 * 读账本 → 读节点 → 成批写 → **读回确认** → 只清掉确认的条目。
 * 没确认的留着下次重试;节点已不存在的条目清掉并计数。
 *
 * 依赖注入只为一件事:单测能模拟「读回失败 / 节点不存在」而不碰 Framer。
 */

import type { BindingIndex, PendingBinding } from "../core/bindingIndex.ts"
import { planPendingMerge, confirmedPendingEntries, type PendingNodeState } from "../core/pendingMerge.ts"
import type { Binding, NodeData } from "../core/types.ts"
import * as framerAdapter from "../adapters/framerAdapter.ts"

export interface PendingMergeDeps {
  readIndex(): Promise<BindingIndex>
  /**
   * 节点取不到 / 不可绑定时返回 null(= 已确认不存在,可清条目);
   * **读取失败必须抛错** —— 读失败 ≠ 删除,条目要留着重试(复核 A1)。
   */
  getBindableNode(nodeId: string): Promise<{ id: string; name: string } | null>
  readNodeData(nodeId: string): Promise<NodeData>
  writeNodeData(nodeId: string, data: NodeData): Promise<void>
  clearPending(entries: readonly PendingBinding[]): void
  suppressCanvasEvents<T>(fn: () => Promise<T>): Promise<T>
}

export interface PendingMergeResult {
  /** 读回确认的条目数(= 真正生效的改动) */
  applied: number
  /** 账本里这次读到的条目数 */
  attempted: number
  /** 节点已不存在、被清掉的条目数 */
  dropped: number
  /** 节点上原本绑着别的 variable、按规则采用 Agent 版本的图层 */
  kept: { nodeId: string; name: string }[]
  /** 写失败 / 读回不一致,留着下次重试的图层 */
  failed: { nodeId: string; name: string; message: string }[]
}

/**
 * @param onlyNodeIds 只处理这些节点上的条目（Sync Site 逐页合流用）。
 * 不传 = 处理账本里的全部条目（面板启动 / 空闲合流）。
 * 过滤掉的条目**不算失败、也不算 dropped**，只是这次不碰它们。
 */
export async function mergePendingBindings(
  deps: PendingMergeDeps,
  onlyNodeIds?: ReadonlySet<string>
): Promise<PendingMergeResult> {
  const empty: PendingMergeResult = { applied: 0, attempted: 0, dropped: 0, kept: [], failed: [] }
  const index = await deps.readIndex()
  const pending =
    onlyNodeIds === undefined
      ? (index.pending ?? [])
      : (index.pending ?? []).filter(entry => onlyNodeIds.has(entry.nodeId))
  if (pending.length === 0) return empty

  const states = new Map<string, PendingNodeState>()
  for (const nodeId of new Set(pending.map(entry => entry.nodeId))) {
    // 复核 A1:读取异常 ≠ 节点已删。异常按「读不出」保留条目下次重试;
    // 只有 deps 明确返回 null(= 已确认不存在)才走「清掉」那条路。
    let node: { id: string; name: string } | null = null
    let readFailed = false
    try {
      node = await deps.getBindableNode(nodeId)
    } catch {
      readFailed = true
    }
    if (readFailed) {
      states.set(nodeId, { exists: true, name: nodeId, data: null })
      continue
    }
    if (!node) {
      states.set(nodeId, { exists: false, name: nodeId, data: null })
      continue
    }
    let data: NodeData | null = null
    try {
      data = await deps.readNodeData(nodeId)
    } catch {
      data = null
    }
    states.set(nodeId, { exists: true, name: node.name, data })
  }

  const plan = planPendingMerge(pending, nodeId => states.get(nodeId) ?? { exists: false, name: nodeId, data: null })

  // 节点已不存在 —— 条目没有去处,清掉并计数(不算失败)
  if (plan.dropped.length > 0) {
    deps.clearPending(plan.dropped)
  }

  const confirmedEntries: PendingBinding[] = []
  const failed: PendingMergeResult["failed"] = []
  const failedSeen = new Set<string>()
  for (const entry of plan.unreadable) {
    if (failedSeen.has(entry.nodeId)) continue
    failedSeen.add(entry.nodeId)
    failed.push({
      nodeId: entry.nodeId,
      name: states.get(entry.nodeId)?.name ?? entry.nodeId,
      message: "node data could not be read; the entry stays in the ledger for the next attempt",
    })
  }
  const writtenNodes = new Set<string>()

  if (plan.writes.length > 0) {
    await deps.suppressCanvasEvents(async () => {
      for (const write of plan.writes) {
        try {
          await deps.writeNodeData(write.nodeId, write.data)
          const readback = await deps.readNodeData(write.nodeId)
          const confirmed = confirmedPendingEntries(readback, write.applied)
          confirmedEntries.push(...confirmed)
          if (confirmed.length === write.applied.length) writtenNodes.add(write.nodeId)
          else if (confirmed.length < write.applied.length) {
            failed.push({
              nodeId: write.nodeId,
              name: write.name,
              message: "readback did not match; the entry stays in the ledger for the next attempt",
            })
          }
        } catch (error) {
          failed.push({
            nodeId: write.nodeId,
            name: write.name,
            message: error instanceof Error ? error.message : String(error),
          })
        }
      }
    })
  }

  if (confirmedEntries.length > 0) deps.clearPending(confirmedEntries)

  return {
    applied: confirmedEntries.length,
    attempted: pending.length,
    dropped: plan.dropped.length,
    kept: plan.kept.filter(item => writtenNodes.has(item.nodeId)),
    failed,
  }
}

// ─────────────────────────────────────────────────────────────
// 规则 5:节点有数据、账本没有 → 补进索引(复制图层)
// ─────────────────────────────────────────────────────────────

export interface BackfillDeps {
  readIndex(): Promise<BindingIndex>
  /** 当前页全部可绑定 Frame 的 id(顺序不重要) */
  listFrameIds(): Promise<string[]>
  readBindings(nodeId: string): Promise<Binding[]>
  /** 只记一条,不抛错(索引是派生副本) */
  recordNode(nodeId: string, bindings: readonly Binding[]): void
}

/**
 * 把「节点上有绑定、账本里没有」的图层补进索引。
 *
 * 复制图层(Cmd+D)会把 plugin data 一起复制,新节点 id 还没进账本 ——
 * 面板没开时 Agent 看不到这些副本。绑定本身还在图层上,不会丢;
 * 这里只是让 CLI 下次能读到。
 *
 * 只在面板打开时跑一次 / 合流后跑一次;扫的是当前页(和其它扫描同一口径)。
 */
export async function backfillMissingLayers(deps: BackfillDeps): Promise<number> {
  const index = await deps.readIndex()
  const frameIds = await deps.listFrameIds()
  let added = 0
  for (const nodeId of frameIds) {
    if (index.nodes[nodeId]) continue
    let bindings: Binding[] = []
    try {
      bindings = await deps.readBindings(nodeId)
    } catch {
      continue
    }
    if (bindings.length === 0) continue
    deps.recordNode(nodeId, bindings)
    added++
  }
  return added
}

/** 生产依赖 —— 唯一碰 framer 的地方在这里收口 */export function realPendingMergeDeps(): PendingMergeDeps {
  return {
    readIndex: async () => {
      // 控件 pending 在独立账本 CaliperControls.ts；合流计划要同时看见两边。
      const [fixed, control] = await Promise.all([
        framerAdapter.readBindingIndex(),
        framerAdapter.readControlIndex(),
      ])
      return { ...fixed, pending: [...(fixed.pending ?? []), ...(control.pending ?? [])] }
    },
    getBindableNode: async nodeId => {
      // 固定属性图层和组件实例都要能合流；只认 FrameNode 会把控件条目当成节点已删。
      const node = await framerAdapter.getBindableAnyNode(nodeId)
      return node ? { id: node.id, name: framerAdapter.nodeName(node) } : null
    },
    readNodeData: async nodeId => {
      const node = await framerAdapter.getBindableAnyNode(nodeId)
      if (!node) throw new Error(`Node ${nodeId} is not available`)
      return framerAdapter.readNodeData(node)
    },
    writeNodeData: (nodeId, data) => framerAdapter.writeNodeData(nodeId, data),
    clearPending: entries => {
      const control = entries.filter(entry => entry.property === "control")
      const fixed = entries.filter(entry => entry.property !== "control")
      if (fixed.length > 0) framerAdapter.clearPendingBindingEntries(fixed)
      if (control.length > 0) framerAdapter.clearPendingControlEntries(control)
    },
    suppressCanvasEvents: fn => framerAdapter.suppressCanvasEvents(fn),
  }
}

/** 生产依赖:回填用(当前页全部 Frame + 节点绑定) */
export function realBackfillDeps(): BackfillDeps {
  return {
    readIndex: () => framerAdapter.readBindingIndex(),
    listFrameIds: async () => (await framerAdapter.framesFromCurrentRoot()).map(frame => frame.id),
    readBindings: async nodeId => {
      const node = await framerAdapter.getBindableNode(nodeId)
      return node ? framerAdapter.readBindings(node) : []
    },
    recordNode: (nodeId, bindings) => framerAdapter.recordIndexedBindings(nodeId, bindings),
  }
}

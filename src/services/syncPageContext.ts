/**
 * P1(同步性能):单遍历页内查表。
 *
 * `bindableNodesFromCurrentRoot` 本来就为取节点把整页递归了一遍 —— 这个模块
 * 把那一趟顺手记录的父链(nodeId → parentId)和访问过的节点做成查询表,把
 * 「每个绑定节点逐层 getParent 上溯断点」「每个 size 绑定逐节点 getParent 读父级布局」
 * 变成纯查表,一次 Framer 往返都不多花。
 *
 * 为什么查表是安全的(不是猜):
 * · 扫描按子树推进,`getChildren` 失败的那棵子树根本不会被访问 ——
 * 所以收进 `nodes` 的节点,父链必然完整记录到画布根;
 * · 节点对象就是扫描当时 `getChildren` 返回的那些引用,和 applyNodeBindings
 * 现在直接读 `frame.padding` 等属性是同一份数据(一趟里没人再改树);
 * · 配对表(副本 → 主图层)沿用 syncEngine 每页取的那一份,主图层查不到时
 * 才退回注入的 `getNode` —— 口径不变,只是先查表。
 *
 * 测试假扫描不提供这些字段 → `buildPageContext` 返回 null → 调用方走原适配层路径。
 */

import { isBreakpoint, type AnyNode } from "@framer/plugin"

import type { BindableNodeScan } from "../adapters/framerAdapter.ts"
import { describeNodePairing } from "../adapters/framerAdapter.ts"
import { normalizeSizeCanvasValue, type SizeCanvas } from "../core/size.ts"

export interface PageContext {
  /** 本次扫描的画布根 id —— 父链走到它就到头 */
  rootId: string
  /** nodeId → parentId(扫描同一趟记录) */
  parents: Map<string, string>
  /** 扫描访问过的全部节点(含不可绑定的分组)—— 祖先查询要用 */
  nodeById: Map<string, AnyNode>
}

export function buildPageContext(scan: BindableNodeScan): PageContext | null {
  if (!scan.parents || !scan.nodeById || !scan.rootId) return null
  return { rootId: scan.rootId, parents: scan.parents, nodeById: scan.nodeById }
}

/**
 * 从任意节点上溯找它所属的断点 —— 查表版,替代 `framer.getParent` 逐层往返。
 *
 * 和适配层 `findBreakpointAncestor` 同口径:从节点自己开始查(通常 1 层命中),
 * 最多 100 层;走到画布根(父链到头)还没有断点就返回 null。
 */
export function breakpointAncestorInPage(node: AnyNode, context: PageContext): AnyNode | null {
  let current: AnyNode | undefined = node
  let depth = 0
  while (current && depth < 100) {
    if (isBreakpoint(current)) return current
    const parentId = context.parents.get(current.id)
    // 父链到头 = 已到画布根(扫描完整时每个收进来的节点都记得到根);
    // 查不到父级条目是不可能出现的路径,按「没有断点」处理,不猜。
    if (parentId === undefined) return null
    const parent = context.nodeById.get(parentId)
    if (!parent) return null
    current = parent
    depth++
  }
  return null
}

/** 一个节点的尺寸六字段 + 父级布局 —— 查表版,父级布局不再走 getParent */
export function sizeCanvasInPage(node: AnyNode, context: PageContext): SizeCanvas {
  const rec = node as unknown as Record<string, unknown>
  const parentId = context.parents.get(node.id)
  const parent = parentId ? context.nodeById.get(parentId) : undefined
  return {
    parentIsStack: (parent as unknown as { layout?: unknown } | undefined)?.layout === "stack",
    width: normalizeSizeCanvasValue(rec.width),
    height: normalizeSizeCanvasValue(rec.height),
    maxWidth: normalizeSizeCanvasValue(rec.maxWidth),
    minWidth: normalizeSizeCanvasValue(rec.minWidth),
    maxHeight: normalizeSizeCanvasValue(rec.maxHeight),
    minHeight: normalizeSizeCanvasValue(rec.minHeight),
  }
}

export interface SizeContext {
  state: SizeCanvas
  isCopy: boolean
  primary: SizeCanvas | null
}

/**
 * size 的副本上下文 —— 查表版,和适配层 `readSizeContext` 同口径:
 * 主图层 / 副本按同一套配对规则;副本要用主图层对应分量的当前值。
 *
 * `pairingMap` 用 syncEngine 每页已经取过的那一份(不重复建表);
 * `getPrimary` 只在查表落空时兜底(正常不会发生 —— 配对只在同一页内成立,
 * 主图层必在扫描访问过的节点里)。
 */
export async function sizeContextInPage(
  node: AnyNode,
  context: PageContext,
  pairingMap: ReadonlyMap<string, readonly string[]> | null,
  getPrimary: (nodeId: string) => Promise<AnyNode | null>
): Promise<SizeContext> {
  const state = sizeCanvasInPage(node, context)
  const descriptor = describeNodePairing(node)
  if (!descriptor.isReplica) return { state, isCopy: false, primary: null }
  try {
    let primaryId: string | null = null
    if (pairingMap) {
      for (const [key, ids] of pairingMap) {
        if (ids.includes(node.id)) {
          primaryId = key
          break
        }
      }
    }
    if (primaryId === null || primaryId === node.id) return { state, isCopy: true, primary: null }
    const primaryNode = context.nodeById.get(primaryId) ?? (await getPrimary(primaryId))
    return {
      state,
      isCopy: true,
      primary: primaryNode ? sizeCanvasInPage(primaryNode, context) : null,
    }
  } catch {
    return { state, isCopy: true, primary: null }
  }
}

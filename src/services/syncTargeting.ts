/**
 * P3 / P4(同步性能):定向同步规划 —— 「变量 → 节点」使用索引 + 账本 pages 归属表。
 *
 * 纯规划层:只读账本、算出「哪些节点 / 哪些页要碰」,不碰 framer、不写任何东西。
 * 任何前提不满足都返回 null,调用方一律回退全扫 —— 定向是优化,不是新语义。
 *
 * 前提(逐条硬校验,有一条不过就全扫):
 * 1. 账本有 nodes 索引且非空;
 * 2. 账本有 pages 归属表(全站同步整体替换时写入)且**覆盖索引里全部节点** ——
 * 任何一个索引节点查不到页归属(刚绑定 / 刚复制、还没进过全站扫描的图层),
 * 就证明不了「受影响的节点都在已知页里」,直接全扫;
 * 3. 文档除了变量值没有别的会影响画布的改动(预设 / 断点 / 刻度基准)——
 * 那些改动要整页重套预设,定向覆盖不了;
 * 4. 变量改动集非空(空集 = 没变量可定向,走全扫,也顺带覆盖「上次部分失败后
 * 手动再点一次」的重试路径);
 * 5. 本次决策涉及的每个节点(受影响 ∪ 待合流)都有页归属。
 *
 * 口径说明:
 * · 使用索引只认**固定属性绑定**。控件绑定(control.*)不走同步写值路径
 * (合流 / 面板写入时生效),Sync 全站扫也只为收集、不写控件值 ——
 * 所以「改变量要不要重扫某页」不由控件引用决定。
 * · 待合流条目两本账都算(固定 + 控件):条目所在页不扫,合流就落空。
 */

import { decodeBindingsCompact } from "../core/nodeDataCodec.ts"
import type { BindingIndex } from "../core/bindingIndex.ts"

/** variable id → 引用它的节点 id 集合(固定属性绑定;控件绑定见文件头说明) */
export type UsageIndex = Map<string, Set<string>>

export function buildUsageIndex(index: BindingIndex): UsageIndex {
  const usage: UsageIndex = new Map()
  const add = (variable: string, nodeId: string) => {
    if (!variable || !nodeId) return
    let set = usage.get(variable)
    if (!set) {
      set = new Set()
      usage.set(variable, set)
    }
    set.add(nodeId)
  }
  for (const [nodeId, entry] of Object.entries(index.nodes)) {
    for (const binding of decodeBindingsCompact(entry)) {
      if ("variable" in binding && typeof binding.variable === "string") {
        add(binding.variable, nodeId)
      }
    }
  }
  return usage
}

/** pages 归属表是否覆盖索引里的全部节点(有缺口 = 定向不可信) */
export function pagesCoverIndex(index: BindingIndex): boolean {
  if (!index.pages) return false
  const pages = index.pages
  for (const nodeId of Object.keys(index.nodes)) {
    if (typeof pages[nodeId] !== "string") return false
  }
  return true
}

export interface TargetingRequest {
  /** 基线以来会影响画布的 variable id;空数组 = 不定向 */
  changedVariableIds: readonly string[]
  /** 文档有变量以外的画布影响改动(预设 / 断点 / 刻度基准)= 不定向 */
  nonVariableChanges: boolean
}

export interface CurrentPagePlan {
  /** 这一页的节点(账本归属表口径) */
  pageNodes: Set<string>
  /** 这一页上需要重套的节点(受影响 ∪ 本页待合流) */
  pageTargets: Set<string>
}

export interface AllPagesPlan {
  /** 要访问的页(id 集合);不在里面的页整页跳过 */
  pagesToVisit: Set<string>
  /** 受影响的节点(日志 / 诊断用) */
  affectedNodes: Set<string>
}

/**
 * 公共校验:返回 null = 全扫。
 * `nodesOfPage` 由调用方给(归属表反查)。
 */
function validate(request: TargetingRequest, index: BindingIndex): UsageIndex | null {
  if (request.nonVariableChanges) return null
  if (request.changedVariableIds.length === 0) return null
  if (Object.keys(index.nodes).length === 0) return null
  if (!pagesCoverIndex(index)) return null
  return buildUsageIndex(index)
}

/**
 * P3:当前页定向。
 *
 * @param currentPageId 当前画布根 id(归属表的 value 口径)
 * @param pendingPageIds 待合流条目里、能查到页归属的条目按页分组之外的兜底:
 * 查不到页归属的待合流条目一律视为「可能在任何一页」→ 全扫。
 */
export function planCurrentPage(
  index: BindingIndex,
  request: TargetingRequest,
  currentPageId: string,
  pendingEntries: readonly { nodeId: string }[]
): CurrentPagePlan | null {
  const usage = validate(request, index)
  if (!usage) return null
  const pages = index.pages as Record<string, string>

  // 这一页的节点集合(归属表口径)
  const pageNodes = new Set<string>()
  for (const [nodeId, pageId] of Object.entries(pages)) {
    if (pageId === currentPageId) pageNodes.add(nodeId)
  }
  if (pageNodes.size === 0) return null // 新页 / 归属表没这页 —— 不猜,全扫

  // 受影响节点:引用了改动变量的
  const affected = new Set<string>()
  for (const variableId of request.changedVariableIds) {
    for (const nodeId of usage.get(variableId) ?? []) affected.add(nodeId)
  }

  // 待合流条目:查得到归属且在本页的才算本页目标;查不到归属的一律全扫
  for (const entry of pendingEntries) {
    const pageId = pages[entry.nodeId]
    if (pageId === undefined) return null
    if (pageId === currentPageId) affected.add(entry.nodeId)
  }

  const pageTargets = new Set<string>()
  for (const nodeId of affected) {
    if (pageNodes.has(nodeId)) pageTargets.add(nodeId)
  }
  // 受影响节点查不到归属(不在 pages 里)→ 全扫(覆盖规则已挡,这里再兜一层)
  for (const nodeId of affected) {
    if (pages[nodeId] === undefined) return null
  }
  return { pageNodes, pageTargets }
}

/**
 * P4:全站定向。返回要访问的页;其余页跳过。
 *
 * 跳过的前提是「没有受影响节点且没有待合流」—— 受影响 = 引用了改动变量的节点
 * ∪ 待合流条目所在节点;任何一个查不到页归属 → 全扫。
 */
export function planAllPages(
  index: BindingIndex,
  request: TargetingRequest,
  pendingEntries: readonly { nodeId: string }[]
): AllPagesPlan | null {
  const usage = validate(request, index)
  if (!usage) return null
  const pages = index.pages as Record<string, string>

  const affected = new Set<string>()
  for (const variableId of request.changedVariableIds) {
    for (const nodeId of usage.get(variableId) ?? []) affected.add(nodeId)
  }
  for (const entry of pendingEntries) {
    affected.add(entry.nodeId)
  }

  const pagesToVisit = new Set<string>()
  for (const nodeId of affected) {
    const pageId = pages[nodeId]
    // 查不到归属 → 证明不了它在哪页 → 全扫
    if (pageId === undefined) return null
    pagesToVisit.add(pageId)
  }
  return { pagesToVisit, affectedNodes: affected }
}

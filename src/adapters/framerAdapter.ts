/**
 * Framer API 适配层。
 *
 * **全项目唯一 import framer 的地方。** core/ 和 storage/ 都是纯逻辑,
 * 所以 Framer API 一变只用改这个文件。
 *
 * 这里的每个函数都对应 FINDINGS.md 里的一条实测结论,注释写了「为什么要这样绕」。
 */

import { framer, isBreakpoint, type AnyNode, type FrameNode } from "@framer/plugin"

import { classifyCanvasRoot, type CanvasRootKind } from "../core/canvasRoot.ts"
import type { PhysicalBreakpoint } from "../core/breakpoints.ts"
import type { FusedProperty } from "../core/cssValue.ts"
import type { NodeDescriptor } from "../core/breakpointPairing.ts"
import {
  buildPairingMap,
  type NodePairDescriptor,
} from "../core/breakpointOriginalPairing.ts"
import type { NodeUpdate } from "../core/sync.ts"
import { stickyAttributes, stickyCanvasValue, type StickyParentLayout } from "../core/sticky.ts"
import { gridAttributes, isGridSlot, type GridCanvas } from "../core/grid.ts"
import {
  SIZE_SLOTS,
  isSizeSlot,
  normalizeSizeCanvasValue,
  type SizeCanvas,
  type SizeSlot,
} from "../core/size.ts"
import {
  ANCHOR_PLAN_INHERIT,
  ANCHOR_SLOTS,
  isAnchorSlot,
  normalizeAnchorCanvasValue,
  type AnchorCanvas,
  type AnchorSlot,
} from "../core/anchor.ts"
import type { StorageIssue } from "../storage/serialize.ts"
import {
  STORAGE_KEYS,
  emptyDocument,
  isVariableBinding,
  type Binding,
  type CaliperDocument,
  type NodeData,
} from "../core/types.ts"
import {
  controlBindingsBytes,
  encodeControlBindings,
  parseControlBindings,
  type ControlBinding,
} from "../core/controlBinding.ts"
import { HISTORY_FILE } from "../core/caliperHistory.ts"
import { decodeNodeData, encodeNodeData } from "../core/nodeDataCodec.ts"
import { parse, serialize, type ParseStatus } from "../storage/serialize.ts"
import { createBindingIndexStore } from "../storage/bindingIndexStore.ts"
import type { BindingIndex, PendingBinding } from "../core/bindingIndex.ts"
import { APP_VERSION } from "../version.ts"

/** 带错误码的运行时错误 —— UI 层用 t(code, vars) 组装文案 */
export class CaliperError extends Error {
  readonly code: string
  readonly vars?: Record<string, string | number>
  constructor(code: string, vars?: Record<string, string | number>) {
    super(code)
    this.code = code
    this.vars = vars
  }
}

// ─────────────────────────────────────────────────────────────
// 节点读取
// ─────────────────────────────────────────────────────────────

/** 一个节点在 Caliper 眼里的样子 */
export interface NodeSnapshot {
  id: string
  name: string
  /** 融合属性的当前值 */
  values: Partial<Record<FusedProperty, string | null>>
  /**
   * 有没有开布局。实测:padding 和 gap **只在 layout 非 null 时生效**,
   * UI 必须能告诉用户「绑了没反应是因为这个」。
   */
  hasLayout: boolean
  /** 布局类型(标题行右侧 `Desktop · Stack` 的 Stack 部分);没开布局为 null */
  layoutType: "stack" | "grid" | null
  /** 所属断点的名字;不在响应式页面里时为 null */
  breakpointName: string | null
  /** 原生 position —— sticky 分区据此判断「只对在流里的图层开放」 */
  position: string
  /**
   * sticky 会不会被祖先裁掉(祖先 overflow 是 hidden / auto)。
   * null = 判断不了(读不到祖先),这时界面不显示提示。
   */
  stickyTrapped: boolean | null
  /**
   * 父级的布局读数 —— 「这个断点是不是单列上下叠排」要看它。
   * null = 读不到(界面不提示;CLI 记 stickyParentUnknown)。
   */
  stickyParent: StickyParentLayout | null
  /** grid 的四个原生数字字段 + 两个类型字段(BRIEF A / C) */
  gridState: GridCanvas
  /** size 的六个原生字段 + 父级布局(第 7 行) */
  sizeState: SizeCanvas
  /** 这个图层是断点副本吗(副本上的「关闭」不能写 null) */
  sizeIsCopy: boolean
  /** 副本对应的主图层的尺寸字段(主图层自己为 null) */
  sizePrimary: SizeCanvas | null
  /** 四条 pin 的规范值(anchor;各是一个独立原生字段) */
  anchorState: AnchorCanvas
}

export function supportsBinding(node: AnyNode): node is FrameNode {
  return "padding" in node
}

/**
 * 这个节点能不能承载 Caliper 数据。
 *
 * 固定属性绑定只对 Frame 开放；但尺寸 / 粘性 / 锚点和组件实例控件还存在于
 * TextNode（富文本）与 ComponentInstanceNode 上。安全合流和全站扫描必须能
 * 认出这两类节点，否则它们上面的待合流条目会被误判成「节点已删」。
 */
export function supportsCaliperData(node: AnyNode): boolean {
  return supportsBinding(node) || "typedControls" in node || "getText" in node
}

/** 按 id 取一个支持固定属性绑定的节点;不在当前页面或类型不对时返回 null */
export async function getBindableNode(nodeId: string): Promise<FrameNode | null> {
  try {
    const node = await framer.getNode(nodeId)
    return node && supportsBinding(node) ? node : null
  } catch {
    return null
  }
}

/**
 * 按 id 取一个「Caliper 有数据可读」的节点：Frame、富文本或组件实例。
 *
 * 组件实例没有 padding，但有自己的 `typedControls` 和 plugin data；
 * 面板合流控件条目要用这个入口，不能用只认 FrameNode 的 getBindableNode
 * （否则控件条目会被当成「节点已不存在」清掉）。
 *
 * 语义（复核 A1 / Sync Site 安全合流）：
 * · 读取异常**向上传** —— 读失败 ≠ 节点没了，调用方按「读不出」保留待合流条目；
 * · getNode 返空也**不等于**没了（跨页 / 组件内的节点就够不着）——
 * 只有全局枚举里也找不到才算确认消失，才返回 null；
 * · 节点在、但不是 Caliper 认得的类型 → 抛错，条目留在账本里等人工处理；
 * · 返回 null = 已确认不存在，调用方可以清条目。
 */
export async function getBindableAnyNode(nodeId: string): Promise<AnyNode | null> {
  const node = await framer.getNode(nodeId)
  if (node) {
    if (supportsCaliperData(node)) return node
    throw new Error(`Node ${nodeId} is not a supported Caliper node`)
  }
  if (await nodeKnownSomewhere(nodeId)) {
    throw new Error(`Node ${nodeId} exists but is not reachable right now`)
  }
  return null
}

/** 节点是否在项目里任何一页 / 组件里出现过 —— 「取不到」与「已删」的唯一可靠区分 */
async function nodeKnownSomewhere(nodeId: string): Promise<boolean> {
  try {
    const [frames, texts, instances] = await Promise.all([
      framer.getNodesWithType("FrameNode"),
      framer.getNodesWithType("TextNode"),
      framer.getNodesWithType("ComponentInstanceNode"),
    ])
    return (
      frames.some(candidate => candidate.id === nodeId) ||
      texts.some(candidate => candidate.id === nodeId) ||
      instances.some(candidate => candidate.id === nodeId)
    )
  } catch {
    // 枚举都读不出：按「存在」处理,宁可留着条目重试,也不误删
    return true
  }
}

export async function readNode(node: AnyNode): Promise<NodeSnapshot | null> {
  if (!supportsBinding(node)) return null

  const breakpoint = await findBreakpointAncestor(node)
  const sizeContext = await readSizeContext(node)

  return {
    id: node.id,
    name: nodeName(node),
    values: {
      padding: node.padding,
      gap: node.gap,
      borderRadius: node.borderRadius,
      sticky: stickyCanvasValue(node.position, node.top),
    },
    hasLayout: node.layout !== null,
    layoutType: node.layout,
    breakpointName: breakpoint ? nodeName(breakpoint) : null,
    position: node.position,
    stickyTrapped: await stickyTrappedByAncestor(node),
    stickyParent: await stickyParentLayout(node),
    gridState: {
      layout: node.layout,
      columnCount: node.gridColumnCount,
      columnWidthType: node.gridColumnWidthType,
      columnWidth: node.gridColumnWidth,
      columnMinWidth: node.gridColumnMinWidth,
      rowHeightType: node.gridRowHeightType,
      rowHeight: node.gridRowHeight,
    },
    sizeState: sizeContext.state,
    sizeIsCopy: sizeContext.isCopy,
    sizePrimary: sizeContext.primary,
    anchorState: readAnchorCanvas(node),
  }
}

/**
 * 四条 pin 的画布读数 —— 各是一个独立原生字段,只认 px。
 * 未固定(null)/ 读不出都是 null,不猜成 0。
 */
export function readAnchorCanvas(node: AnyNode): AnchorCanvas {
  const rec = node as unknown as Record<string, unknown>
  return {
    top: normalizeAnchorCanvasValue(rec.top),
    right: normalizeAnchorCanvasValue(rec.right),
    bottom: normalizeAnchorCanvasValue(rec.bottom),
    left: normalizeAnchorCanvasValue(rec.left),
  }
}

/** 一个图层当前六个尺寸字段 + 父级布局(Fill 写法要用) */
export async function readSizeCanvas(node: AnyNode): Promise<SizeCanvas> {
  const rec = node as unknown as Record<string, unknown>
  let parentIsStack = false
  try {
    const parent = await framer.getParent(node.id)
    parentIsStack = (parent as unknown as { layout?: unknown } | null)?.layout === "stack"
  } catch {
    parentIsStack = false
  }
  return {
    parentIsStack,
    width: normalizeSizeCanvasValue(rec.width),
    height: normalizeSizeCanvasValue(rec.height),
    maxWidth: normalizeSizeCanvasValue(rec.maxWidth),
    minWidth: normalizeSizeCanvasValue(rec.minWidth),
    maxHeight: normalizeSizeCanvasValue(rec.maxHeight),
    minHeight: normalizeSizeCanvasValue(rec.minHeight),
  }
}

/**
 * size 的副本上下文。
 *
 * 主图层 / 副本按现有配对规则判断(core/breakpointOriginalPairing.ts);
 * 副本要用主图层对应分量的当前值来决定「关闭」能不能表达 ——
 * 主图层有值、副本写 null 会变成继承,等于没关。
 */
export async function readSizeContext(node: AnyNode): Promise<{
  state: SizeCanvas
  isCopy: boolean
  primary: SizeCanvas | null
}> {
  const state = await readSizeCanvas(node)
  const descriptor = describeNodePairing(node)
  if (!descriptor.isReplica) return { state, isCopy: false, primary: null }
  try {
    const { map } = await getPairingMap()
    let primaryId: string | null = null
    for (const [key, ids] of map) {
      if (ids.includes(node.id)) {
        primaryId = key
        break
      }
    }
    if (primaryId === null || primaryId === node.id) return { state, isCopy: true, primary: null }
    const primaryNode = await framer.getNode(primaryId)
    return {
      state,
      isCopy: true,
      primary: primaryNode ? await readSizeCanvas(primaryNode) : null,
    }
  } catch {
    return { state, isCopy: true, primary: null }
  }
}

/**
 * 锚点的副本上下文:副本这条边是不是继承主图层(撤销用)。
 * 和 size 的 readSizeContext 同一套配对规则,只是读四条 pin。
 */
export async function readAnchorContext(node: AnyNode): Promise<{
  isReplica: boolean
  primary: AnchorCanvas | null
}> {
  const descriptor = describeNodePairing(node)
  if (!descriptor.isReplica) return { isReplica: false, primary: null }
  try {
    const { map } = await getPairingMap()
    let primaryId: string | null = null
    for (const [key, ids] of map) {
      if (ids.includes(node.id)) {
        primaryId = key
        break
      }
    }
    if (primaryId === null || primaryId === node.id) return { isReplica: true, primary: null }
    const primaryNode = await framer.getNode(primaryId)
    return {
      isReplica: true,
      primary: primaryNode ? readAnchorCanvas(primaryNode) : null,
    }
  } catch {
    return { isReplica: true, primary: null }
  }
}

export function nodeName(node: AnyNode): string {
  return ("name" in node && node.name) || node.id
}

/** 从任意节点上溯找它所属的断点(实测可行,通常 1 层就命中) */
export async function findBreakpointAncestor(node: AnyNode): Promise<AnyNode | null> {
  let current: AnyNode | null = node
  let depth = 0
  while (current && depth < 100) {
    if (isBreakpoint(current)) return current
    current = await framer.getParent(current.id)
    depth++
  }
  return null
}

/**
 * 祖先有没有把滚动裁掉(overflow 为 hidden / auto)—— 有的话 sticky 不生效。
 *
 * 只上溯到断点节点为止(再往上是页面脚手架,和这个图层的滚动容器无关)。
 * 读不到任何一层就返回 null —— 界面「判断不了就不显示提示」。
 */
export async function stickyTrappedByAncestor(node: AnyNode): Promise<boolean | null> {
  try {
    let current: AnyNode | null = node
    let depth = 0
    while (current && depth < 100) {
      const overflow = (current as unknown as { overflow?: unknown }).overflow
      if (overflow === "hidden" || overflow === "auto") return true
      if (isBreakpoint(current)) return false
      current = await framer.getParent(current.id)
      depth++
    }
    return false
  } catch {
    return null
  }
}

/**
 * 父级的布局读数 —— 单列提示(`stickySingleColumnRisk`)要看。
 *
 * 和 `readSizeCanvas` 读父级的写法一致:`getParent` + 容错,读不到返回 null
 * (界面不提示,CLI 记 `stickyParentUnknown`,都不猜)。
 */
export async function stickyParentLayout(node: AnyNode): Promise<StickyParentLayout | null> {
  try {
    const parent = await framer.getParent(node.id)
    if (!parent) return null
    const rec = parent as unknown as {
      layout?: unknown
      stackDirection?: unknown
      gridColumnCount?: unknown
    }
    let childCount = 0
    try {
      childCount = (await framer.getChildren(parent.id)).length
    } catch {
      // 子图层数读不到就按 0 算:判定会落在「不提示」这一侧
      childCount = 0
    }
    return {
      layout: typeof rec.layout === "string" ? rec.layout : null,
      stackDirection: typeof rec.stackDirection === "string" ? rec.stackDirection : null,
      gridColumnCount:
        typeof rec.gridColumnCount === "number"
          ? rec.gridColumnCount
          : rec.gridColumnCount === "auto-fill"
            ? "auto-fill"
            : null,
      childCount,
    }
  } catch {
    return null
  }
}

// ─────────────────────────────────────────────────────────────
// 节点写入
// ─────────────────────────────────────────────────────────────

/**
 * 把算好的更新写回节点。
 *
 * 传进来的 `update` 必须已经是**按节点聚合过**的结果(见 core/sync.ts)——
 * 因为 padding 是一整个字符串,分开写会互相覆盖。
 */
export async function writeNode(nodeId: string, update: NodeUpdate): Promise<void> {
  if (Object.keys(update).length === 0) return
  const node = await framer.getNode(nodeId)
  if (!node) return
  // TextNode / ComponentInstanceNode 也能写 size / sticky / anchor；
  // 固定属性仍然只有 Frame 有，但那些键不会出现在它们的 update 里。
  await node.setAttributes(update as never)
}

// ─────────────────────────────────────────────────────────────
// 绑定(节点级 plugin data)
// ─────────────────────────────────────────────────────────────

/** 节点上存的全部 Caliper 数据 —— 起定义在 core/types.ts(编解码在 core/nodeDataCodec.ts) */
export type { NodeData }

export async function readNodeData(node: AnyNode): Promise<NodeData> {
  let raw: string | null
  let controlRaw: string | null
  try {
    raw = await node.getPluginData(STORAGE_KEYS.nodeBindings)
  } catch (error) {
    // 复核 A2:读失败 ≠「没有数据」。抛给调用方按「读不出」处理,
    // 绝不返回空底座 —— 空底座一旦被写回就是整份覆盖既有绑定。
    throw error instanceof Error ? error : new Error(`plugin data read failed for ${node.id ?? "node"}`)
  }
  try {
    controlRaw = await node.getPluginData(STORAGE_KEYS.nodeControls)
  } catch (error) {
    // 半份读数同样不可信(复核 A3 的墓碑确认要可靠读回):两把键任一读失败都算读失败
    throw error instanceof Error ? error : new Error(`control plugin data read failed for ${node.id ?? "node"}`)
  }
  const controlData = parseControlBindings(controlRaw)
  return {
    ...decodeNodeData(raw),
    controls: controlData.bindings,
    // 复核 F2:非空但读不懂的控件键要带着标记走完读写路径,写回时原样保留
    ...(controlData.unreadable ? { controlsUnreadable: true as const } : {}),
  }
}

/** 只读控件绑定（组件实例没有固定属性绑定也能用） */
export async function readControlBindings(node: AnyNode): Promise<ControlBinding[]> {
  return (await readNodeData(node)).controls ?? []
}

export async function readBindings(node: AnyNode): Promise<Binding[]> {
  return (await readNodeData(node)).bindings
}

/** 节点用的是哪个预设;没套过返回 null */
export async function readPresetId(node: AnyNode): Promise<string | null> {
  return (await readNodeData(node)).presetId
}

/** 只改预设引用,保留节点上其它状态(绑定 / 联动 / 模式 / 暂存) */
export async function writePresetId(nodeId: string, presetId: string | null): Promise<void> {
  const node = await framer.getNode(nodeId)
  if (!node) return
  const existing = await readNodeData(node)
  await writeNodeData(nodeId, { ...existing, presetId })
}

/**
 * 写节点数据。
 *
 * **先编码、再动手** —— 编码放不下就抛 `err.bindingTooLarge`,整个动作不做。
 * 旧的「先丢暂存再抛错」逻辑已删除:暂存永远不丢,放不下就明确拒绝。
 */
export async function writeNodeData(nodeId: string, data: NodeData): Promise<void> {
  const node = await framer.getNode(nodeId)
  if (!node) {
    // 复核 E1:取不到节点不是成功 —— 静默返回会让调用方以为写进了,读回确认也会被跳过
    throw new Error(`Node ${nodeId} is not available; nothing was written`)
  }

  const result = encodeNodeData(data)
  if (!result.ok) {
    throw new CaliperError("err.bindingTooLarge", { bytes: result.bytes, limit: result.limit })
  }
  // 控件是独立的 plugin data 键（旧插件不会碰它）。两份都先编码、都放得下才动手，
  // 避免「固定绑定写进去、控件超限」的半截状态。
  const controlsUnreadable = data.controlsUnreadable === true
  const controls = data.controls ?? []
  const controlResult = controlsUnreadable ? null : encodeControlBindings(controls)
  if (controlResult !== null && !controlResult.ok) {
    throw new CaliperError("err.bindingTooLarge", { bytes: controlResult.bytes, limit: controlResult.limit })
  }
  // 先写控件键、再写固定绑定键；任一步失败待合流条目仍在账本里，下次幂等重放。
  // 复核 F2:读不懂的旧控件原文不能被一次普通固定属性编辑删掉 —— 跳过这把键。
  if (controlsUnreadable) {
    // 保留节点上的原始 caliper.controls 原文，不读、不写、不重建派生索引
  } else if (controls.length > 0 && controlResult?.payload != null) {
    await node.setPluginData(STORAGE_KEYS.nodeControls, controlResult.payload)
  } else {
    await node.setPluginData(STORAGE_KEYS.nodeControls, null)
  }
  // payload null = 全空 → 删掉键,别留垃圾
  await node.setPluginData(STORAGE_KEYS.nodeBindings, result.payload)
  // 节点写成功之后才更新派生索引 —— 索引写失败由 store 内部吞掉并记日志,
  // 绝不反过来让绑定失败(BRIEF )。
  bindingIndexStore.recordNode(nodeId, data.bindings)
  if (!controlsUnreadable) {
    controlIndexStore.recordNode(nodeId, [], data.controls ?? [])
  }
}

/** 预检:不改任何东西,只回答「这份节点数据放不放得下」(固定 + 控件两把键) */
export function preflightNodeData(data: NodeData): { ok: true } | { ok: false; bytes: number; limit: number } {
  const result = encodeNodeData(data)
  if (!result.ok) return { ok: false, bytes: result.bytes, limit: result.limit }
  const controls = controlBindingsBytes(data.controls ?? [])
  if (!controls.ok) return { ok: false, bytes: controls.bytes, limit: controls.limit }
  return { ok: true }
}

/** 只改绑定,保留节点上其它状态 */
export async function writeBindings(nodeId: string, bindings: Binding[]): Promise<void> {
  const node = await framer.getNode(nodeId)
  const existing = node ? await readNodeData(node) : { bindings: [], links: {}, modes: {}, stash: {}, presetId: null }
  await writeNodeData(nodeId, { ...existing, bindings })
}

// ─────────────────────────────────────────────────────────────
// 断点发现
// ─────────────────────────────────────────────────────────────

/**
 * 扫出当前可见范围内的所有物理断点节点。
 *
 * 注意:实测 `getNodesWithType` 枚举**整个项目**,但其它页面的节点读属性会抛错,
 * 所以这里逐个兜住。归纳成逻辑断点交给 core/breakpoints.ts。
 */
export async function readPhysicalBreakpoints(): Promise<PhysicalBreakpoint[]> {
  const frames = await framer.getNodesWithType("FrameNode")
  const result: PhysicalBreakpoint[] = []

  for (const frame of frames) {
    try {
      if (!frame.isBreakpoint) continue
      result.push({
        nodeId: frame.id,
        name: nodeName(frame),
        width: parsePx(frame.width),
        isPrimary: frame.isPrimaryBreakpoint === true,
      })
    } catch {
      // 不在当前页面,读不到 —— 跳过
    }
  }

  return result
}

/** Framer 的 width 是 `"1200px"` 这种字符串,也可能是 "fit-content" 之类 */
function parsePx(value: unknown): number | null {
  if (typeof value !== "string") return null
  const match = /^(-?[\d.]+)px$/.exec(value.trim())
  return match ? Number(match[1]) : null
}

// ─────────────────────────────────────────────────────────────
// 页面(跨页 Sync 用)
// ─────────────────────────────────────────────────────────────

export interface PageInfo {
  id: string
  name: string
}

export async function listPages(): Promise<PageInfo[]> {
  const pages = await framer.getNodesWithType("WebPageNode")
  return pages.map(p => ({ id: p.id, name: nodeName(p) }))
}

export async function currentPageId(): Promise<string> {
  return (await framer.getCanvasRoot()).id
}

/**
 * 当前画布根的类别。
 *
 * Framer 的 `CanvasRootNode` 可能是插件 API 不认识的 `UnknownNode`(Page Template
 * 即此类),其 `getChildren` 恒为空。Coverage 用它区分「真的空页」与「根不可枚举」。
 */
export async function currentCanvasRootKind(): Promise<CanvasRootKind> {
  const root = await framer.getCanvasRoot()
  return classifyCanvasRoot(root.__class)
}

/**
 * 切换页面并等它真的切完。
 *
 * 实测:`navigateTo` 返回后画布根可能还没更新,必须轮询等。
 * 这是跨页 Sync 唯一的办法 —— 只有当前页面的节点可寻址。
 *
 * 默认 `select:false, zoomIntoView:false` —— 遍历途中的每一页都不要抢选中、不要缩放,
 * 否则用户会看到画布疯狂跳动和缩放。
 */
export async function goToPage(pageId: string, timeoutMs = 5000): Promise<boolean> {
  const from = await currentPageId()
  if (from === pageId) return true

  await framer.navigateTo(pageId, { select: false, zoomIntoView: false })

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await currentPageId()) === pageId) return true
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  return false
}

/**
 * 记录跑之前用户在看什么,跑完尽量还原。
 *
 * ⚠️ **不能完全还原。** Framer 的视口 API 是只写的 —— 有 `zoomIntoView`,
 * 但整个 API 里没有任何读取当前缩放比例 / 平移位置的接口,
 * 所以精确的「缩放 87%、滚到某个坐标」拿不到也就还原不了。
 *
 * 能做到的最好程度:
 * - 记住**当前选中的图层**,回来时重新选中并居中到它
 * - 没有选中任何东西时,至少切回原来那一页(不缩放不选中,保持原样)
 * - 中间过程的每一次跳页都关掉 select / zoom,减少视觉干扰
 *
 * 实际效果:如果你跑之前选着某个图层(通常都会),回来时视野会回到那个图层附近,
 * 缩放比例则由 Framer 决定,不保证和之前一模一样。
 */
export async function withPreservedView<T>(work: () => Promise<T>): Promise<T> {
  const pageId = await currentPageId()
  const selection = await framer.getSelection()
  const anchorIds = selection.map(n => n.id)

  try {
    return await work()
  } finally {
    // 无论成败都要把用户送回去,别扔在半路的某个页面上
    try {
      if (anchorIds.length > 0) {
        // 导航到原先选中的图层 —— 一步同时回到正确的页面并居中
        await framer.navigateTo(anchorIds[0], {
          select: true,
          // 别放得太大,尽量接近原来的观感
          zoomIntoView: { maxZoom: 1 },
        })
        if (anchorIds.length > 1) await framer.setSelection(anchorIds)
      } else {
        // 没有锚点可用,只能切回原页面
        await goToPage(pageId)
      }
    } catch {
      // 还原失败不该把整个操作判为失败,静默兜住
    }
  }
}

/**
 * 当前页面上所有支持绑定的 Frame。
 *
 * ⚠️ 原来走 `getNodesWithType("FrameNode")` —— 实测它返回**全局**缓存列表,
 * 不随 `navigateTo` 刷新,导致「每页都扫到同一批帧、
 * 后几页一个都写不进」。直接委托 `framesFromCurrentRoot()`(从当前页根递归),
 * 这才是「这一页」的可靠取法。把产品路径全部换到这边。
 */
export async function readableFrames(): Promise<FrameNode[]> {
  return framesFromCurrentRoot()
}

/**
 * 从当前页根递归取全部 Frame —— 绕开 `getNodesWithType` 的全局缓存。
 *
 * P14 实测:`getNodesWithType("FrameNode")` 返回**全局**缓存列表,
 * 不随 `navigateTo` 刷新(P14 三层诊断查实:切到第二页后它仍返回第一页的帧列表)。
 * 跨页按页取帧必须从当前页根递归,这是 的对照基准。
 */
export async function framesFromCurrentRoot(strict = false): Promise<FrameNode[]> {
  const root = await framer.getCanvasRoot()
  const out: FrameNode[] = []
  const stack: AnyNode[] = [root]
  while (stack.length > 0) {
    const n = stack.pop()!
    try {
      const kids = await framer.getChildren(n.id)
      for (const k of kids) {
        // Frame 才有 padding —— 拿这个当「是不是 Frame」的试金石,
        // CanvasNode 类型上没有 type 字段,不能走 type === "FRAME"
        if ((k as FrameNode).padding !== undefined) {
          out.push(k as FrameNode)
        }
        stack.push(k)
      }
    } catch (error) {
      // Coverage must not present an incomplete traversal as a complete page scan.
      if (strict) throw error
      // 某一层的读取失败不影响整体
    }
  }
  return out
}

/**
 * 当前页里所有能承载 Caliper 数据的节点（Frame / 富文本 / 组件实例）。
 *
 * 和 `framesFromCurrentRoot` 同一套递归取法，但：
 * · 不只收 Frame —— 组件实例和富文本也有 size / sticky / anchor / 控件数据；
 * · **不吞掉子树读取失败**：把失败的父节点和消息带回去，调用方据此判断
 * 「这次全站扫描覆盖是否完整」，不完整时不许推进 fullScanAt、不许整体替换索引。
 */
export interface BindableNodeScan {
  nodes: AnyNode[]
  /** 所有子树的 getChildren 都读成功了吗 */
  complete: boolean
  failures: { parentId: string; message: string }[]
  /**
   * P1(同步性能):同一趟遍历顺手记的父链(nodeId → parentId)和全部访问过的节点。
   * 断点上溯、父级布局读数因此改成查表,不再逐节点 getParent。
   * 只有真实扫描提供;测试假扫描不给 → 调用方走原路径。
   */
  parents?: Map<string, string>
  nodeById?: Map<string, AnyNode>
  /** 本次扫描的画布根 id */
  rootId?: string
}

export async function bindableNodesFromCurrentRoot(): Promise<BindableNodeScan> {
  let root: AnyNode
  try {
    root = await framer.getCanvasRoot()
  } catch (error) {
    return {
      nodes: [],
      complete: false,
      failures: [{ parentId: "canvas-root", message: error instanceof Error ? error.message : String(error) }],
    }
  }

  const nodes: AnyNode[] = []
  const failures: BindableNodeScan["failures"] = []
  const parents = new Map<string, string>()
  const nodeById = new Map<string, AnyNode>([[root.id, root]])
  const stack: AnyNode[] = [root]
  while (stack.length > 0) {
    const n = stack.pop()!
    let kids: AnyNode[]
    try {
      kids = await framer.getChildren(n.id)
    } catch (error) {
      failures.push({
        parentId: n.id,
        message: error instanceof Error ? error.message : String(error),
      })
      continue
    }
    for (const k of kids) {
      // P1:访问即记录 —— 子树读取失败时这棵子树根本不会被访问,
      // 所以收进 nodes 的节点父链必然完整到根。
      parents.set(k.id, n.id)
      nodeById.set(k.id, k)
      if (supportsCaliperData(k)) nodes.push(k)
      stack.push(k)
    }
  }
  return { nodes, complete: failures.length === 0, failures, parents, nodeById, rootId: root.id }
}

/**
 * 当前页面上设置了某个属性的所有 Frame。
 *
 * 审计功能用它来统计高频硬编码值。
 *
 * ⚠️ 原来走 `getNodesWithAttributeSet` —— 和 `getNodesWithType` 一样是全局缓存,
 * 会把别页的节点带进来。
 * 改为从当前页根递归过滤,和 readableFrames 同一来源。
 */
/** 插件自己写画布时压制「画布根变化」回调 —— 见 。
 * 回调是异步到达的,同步复位会漏掉自己写入触发的那一波。
 *
 * 改成**引用计数**,修掉「重叠写 A 先完成、把 B 还运行时抑制提前解除」的并发缺陷。
 * 进一步把**释放改成有上限的 settle 状态**:宿主(Framer)画布根回调不是在我们
 * 的 promise 结束时就到齐 —— qa 真机实测一波写回执可以晚到 ~3s。固定“最后 promise + 300ms”
 * 会在这个迟到波到来前解除抑制,把插件自己的写回执误当成外部编辑 → Audit 错标 Outdated。
 * 同时又不能把窗口拉得无限长(会吞掉用户紧接着的真实编辑)。
 *
 * 现在的策略:
 * · 只要有活跃写(activeWrites > 0)就绝不释放(引用计数),任何进/复入都清掉挂起的释放计时器;
 * · 最后一个活跃写结束 → 进入 settle:保持抑制,直到
 * a) 收到一次画布根回调(touch 确认波已开始)+ 又静默 SETTLE_QUIET_MS → 释放;或
 * b) 硬上限 SETTLE_DEADLINE_MS 到期 → 释放(有界,永不永久吞用户编辑);
 * · 一个迟到回调到达且在 deadline 内 → 被当作“尚未稳定的插件写波” → 续静默并自动重算。 */
let canvasSuppressed = false
let activeWrites = 0
let settleTimer: ReturnType<typeof setTimeout> | null = null
let settleDeadline = 0
let confirmSeenInSettle = false

/** 收到确认回调后,静默间隙达到它就认为插件写波已收尾(释放)。 */
let settleQuietMs = 400
/** 硬上限:最后一次活跃写结束后,最多保持抑制这么久;须 ≥ 宿主回调延迟(~3s)。 */
let settleDeadlineMs = 6000

/** 测试钩子:收紧静默/上限,免得单测真的等 6 秒。生产路径不调用。 */
export function __setSettleTimingForTests(quietMs: number, deadlineMs: number): void {
  settleQuietMs = quietMs
  settleDeadlineMs = deadlineMs
}

export function suppressCanvasEvents<T>(fn: () => Promise<T>): Promise<T> {
  activeWrites++
  canvasSuppressed = true
  // 进入/复入立刻清掉挂起的释放计时器 —— 上一个操作结尾开的窗不能打断仍在运行的后续写。
  if (settleTimer) {
    clearTimeout(settleTimer)
    settleTimer = null
  }
  // 新写推进代际:重算 settle 的期限与确认状态
  settleDeadline = Date.now() + settleDeadlineMs
  confirmSeenInSettle = false
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      activeWrites--
      // 还有活跃写 —— 保持抑制,等最后一个完成再进 settle
      if (activeWrites > 0) return
      scheduleSettleRelease(settleQuietMs)
    })
}

/**
 * 画布根回调到达且当前正被抑制时,由 App 层调用:确认“这是插件写波的回声”,
 * 并续一段静默(波还在来就一直续,静默间隙够了才放)。在 deadline 之外调用无效。 */
export function touchCanvasSettling(): void {
  if (!canvasSuppressed || Date.now() >= settleDeadline) return
  confirmSeenInSettle = true
  scheduleSettleRelease(settleQuietMs)
}

function scheduleSettleRelease(delay: number): void {
  if (settleTimer) clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    settleTimer = null
    if (activeWrites > 0) return // 新一轮写开始了,释放权交还给它
    // 还没确认收到过波、且未到硬上限 → 继续守在静默窗口里等迟到回调(桥接宿主延迟)不释放
    if (!confirmSeenInSettle && Date.now() < settleDeadline) {
      scheduleSettleRelease(settleQuietMs)
      return
    }
    // 确认波已收尾(静默间隙到)或已到硬上限 → 释放
    canvasSuppressed = false
  }, delay)
}

export function isCanvasSuppressed(): boolean {
  return canvasSuppressed
}

/** 订阅画布根变化 —— 审计 refresh 三态的「检测到画布编辑」 */
export function subscribeCanvasRoot(cb: () => void): () => void {
  return framer.subscribeToCanvasRoot(() => cb())
}

/** 当前画布根的 id —— 断点配对 walk 的起点 */
export async function currentRootId(): Promise<string> {
  return (await framer.getCanvasRoot()).id
}

// ─────────────────────────────────────────────────────────────
// 跨断点配对(原生 originalId / isReplica)
// ─────────────────────────────────────────────────────────────

/**
 * 枚举当前页全部布局 Frame,读配对所需字段(originalId / isReplica / isBreakpoint)。
 *
 * 走 `getNodesWithType`(P8 实测 483 帧枚举只要 41ms),而且**不读 plugin data**
 * (那 25ms 不需要)。getNodesWithType 返回全局列表,不在当前页的节点读属性会抛,
 * 逐个兜住 —— 和 readPhysicalBreakpoints 同一策略,留下的就是当前页可寻址的帧。
 */
export async function describePairingNodes(): Promise<{
  nodes: NodePairDescriptor[]
  /** 当前页断点节点名字(状态条「no match in X」要用) */
  breakpointNames: string[]
}> {
  const frames = await framer.getNodesWithType("FrameNode")
  const nodes: NodePairDescriptor[] = []
  const breakpointNames = new Set<string>()

  for (const f of frames) {
    try {
      const rec = f as unknown as Record<string, unknown>
      // 🔴 断点节点自己也带 originalId(指向主断点容器),不是图层配对 —— 排除
      if (rec.isBreakpoint === true) {
        breakpointNames.add(nodeName(f))
        continue
      }
      const originalId =
        typeof rec.originalId === "string" && rec.originalId !== ""
          ? rec.originalId
          : null
      nodes.push({
        id: f.id,
        originalId,
        isReplica: rec.isReplica === true,
        isBreakpoint: false,
      })
    } catch {
      // 不在当前页,读不到 —— 跳过
    }
  }

  return { nodes, breakpointNames: [...breakpointNames] }
}

/** 单个选中节点的配对描述 —— 反查配对组用(规则见 core/breakpointOriginalPairing.ts) */
export function describeNodePairing(node: AnyNode): NodePairDescriptor {
  const rec = node as unknown as Record<string, unknown>
  const originalId =
    typeof rec.originalId === "string" && rec.originalId !== ""
      ? rec.originalId
      : null
  return {
    id: node.id,
    originalId,
    isReplica: rec.isReplica === true,
    isBreakpoint: rec.isBreakpoint === true,
  }
}

let pairingCache: {
  rootId: string
  map: Map<string, string[]>
  pageBreakpoints: string[]
  buildMs: number
} | null = null

/**
 * 当前页配对映射(primaryId → 全部配对 node id)。
 *
 * 缓存按画布根版本(root id)键控;画布根一变必须调 invalidatePairingCache()
 * (App 层复用现有 subscribeToCanvasRoot 回调)—— 同一页里用户增删图层也会
 * 触发画布根回调,不清缓存会把新图层漏在配对集合外。
 */
export async function getPairingMap(): Promise<{
  map: Map<string, string[]>
  pageBreakpoints: string[]
  buildMs: number
}> {
  const rootId = await currentRootId()
  if (pairingCache && pairingCache.rootId === rootId) {
    return {
      map: pairingCache.map,
      pageBreakpoints: pairingCache.pageBreakpoints,
      buildMs: pairingCache.buildMs,
    }
  }

  const t0 = performance.now()
  const { nodes, breakpointNames } = await describePairingNodes()
  const map = buildPairingMap(nodes)
  const buildMs = Math.round(performance.now() - t0)
  pairingCache = { rootId, map, pageBreakpoints: breakpointNames, buildMs }
  return { map, pageBreakpoints: breakpointNames, buildMs }
}

/** 画布根一变就清掉配对缓存 */
export function invalidatePairingCache(): void {
  pairingCache = null
}

/**
 * 把 Framer 子节点描述成配对 walk 认识的 NodeDescriptor。
 *
 * 只读 child 元数据,不取孙层 —— 递归由 core/breakpointPairing.ts 负责。
 */
export async function describeChildren(nodeId: string): Promise<NodeDescriptor[]> {
  const kids = await framer.getChildren(nodeId)
  return kids.map(k => ({
    id: k.id,
    name: nodeName(k),
    isBreakpoint: isBreakpoint(k),
    isFrame: (k as FrameNode).padding !== undefined,
    position: (k as FrameNode).position ?? null,
    values: {
      padding: (k as FrameNode).padding ?? null,
      gap: (k as FrameNode).gap ?? null,
      borderRadius: (k as FrameNode).borderRadius ?? null,
      sticky: stickyCanvasValue((k as FrameNode).position, (k as FrameNode).top),
      // 审计 / 覆盖率按「每个尺寸分量当普通分量」读:六个分量拼成一条,
      // 由 cssValue.expand 的六分量分支再拆开(和 grid 一样不进 applyPatch)。
      size: sizeAuditString(k as unknown as Record<string, unknown>),
      // 锚点同理:未固定的边记成 0px(0 不收编,等价于「未固定不计」),
      // 但四个位置不能因为空串塌掉。
      anchor: anchorAuditString(k as unknown as Record<string, unknown>),
    },
  }))
}

/**
 * 四条 pin → 审计用的一条字符串。
 *
 * 未固定写 `unset` 占位:位置不能因为空串塌掉,而 `unset` 解析不出 px,
 * 审计 / 覆盖率自然把它当「没有这个分量」;固定的 0px 仍是真实值。
 */
export function anchorAuditString(node: Record<string, unknown>): string {
  return ANCHOR_SLOTS.map(slot => normalizeAnchorCanvasValue(node[slot]) ?? "unset").join(" ")
}

/** 六个尺寸字段 → 审计用的一条字符串(px 之外的值得解析不出,审计自然跳过) */
export function sizeAuditString(node: Record<string, unknown>): string {
  return SIZE_SLOTS.map(slot => normalizeSizeCanvasValue(node[slot]) ?? "").join(" ")
}

/** 在画布上选中一组节点(审计 entry 的 ⌖ 用) */
export async function selectNodes(nodeIds: readonly string[]): Promise<void> {
  await framer.setSelection([...nodeIds])
}

export async function nodesWithAttributeSet(attribute: "padding" | "gap" | "borderRadius") {
  const frames = await framesFromCurrentRoot()
  return frames.filter(f => f[attribute] !== undefined)
}

// ─────────────────────────────────────────────────────────────
// variable library(code file)
// ─────────────────────────────────────────────────────────────

export interface LoadedDocument {
  doc: CaliperDocument
  warnings: StorageIssue[]
  /** 文件还不存在 —— 第一次用,还没建库 */
  isNew: boolean
  /** 原始文件内容 —— corrupt / newer-schema 硬只读时,Library 的 Export raw 用 */
  rawContent: string | null
  /** 可用性状态(规格 ):empty = 首次使用,corrupt / newer-schema = 硬只读,
   * older-schema= 可写,不锁插件 */
  status: ParseStatus
}

export async function loadDocument(): Promise<LoadedDocument> {
  const files = await framer.getCodeFiles()
  const file = files.find(f => f.name === STORAGE_KEYS.documentFile)

  if (!file) return { doc: emptyDocument(), warnings: [], isNew: true, rawContent: null, status: "empty" }

  const { doc, warnings, status } = parse(file.content)
  return { doc, warnings, isNew: false, rawContent: file.content, status }
}

/**
 * 第 2 期:只读当前库文件原文 —— 写前比对用。文件不存在返回 null。
 *
 * 和 loadDocument 分开:这里不解释、不告警,调用方要自己决定「读不回来就不写」。
 */
export async function readDocumentContent(): Promise<string | null> {
  const files = await framer.getCodeFiles()
  return files.find(f => f.name === STORAGE_KEYS.documentFile)?.content ?? null
}

/** 订阅里用的最小形状 —— 不把 Framer 的 CodeFile 类型漏给 UI 层 */
export interface CodeFileSnapshot {
  name: string
  content: string
}

/**
 * 第 2 期:订阅项目代码文件变化。
 *
 * 回调收到的是**全项目代码文件**;调用方按名字过滤 `CaliperVariables.ts`。
 * 绑定索引 `CaliperBindings.ts` 也在同一批回调里 —— 别每次变化都重解析整份状态。
 */
export function subscribeToCodeFiles(cb: (files: readonly CodeFileSnapshot[]) => void): () => void {
  return framer.subscribeToCodeFiles(files =>
    cb(files.map(file => ({ name: file.name, content: file.content })))
  )
}

/**
 * 最近一次由本插件写进库文件的原文 —— 订阅回声判定(防自己写的那次触发重载)。
 *
 * 只记一份、只比原文:revision 相同的写法挡住的是「别人写的同版本号」,
 * 原文相同挡住的是「我们自己刚写出去的回调」。
 */
let lastWrittenDocumentContent: string | null = null

export function wasWrittenByUs(content: string): boolean {
  return lastWrittenDocumentContent === content
}

/**
 * 按名字写项目代码文件。
 *
 * 变量库(`CaliperVariables.ts`)和派生索引(`CaliperBindings.ts`)共用这一条路径——
 * 创建锁、权限判断只此一份,不许复制。
 *
 * 权限在执行时再查一次:没权限就抛 `perm.needLibrary`,由调用方决定
 * 提示还是静默跳过(索引那边会吞掉)。
 */
const codeFileLocks = new Map<string, Promise<void>>()

async function writeCodeFile(name: string, content: string): Promise<void> {
  const files = await framer.getCodeFiles()
  const existing = files.find(f => f.name === name)

  if (existing) {
    if (!framer.isAllowedTo("CodeFile.setFileContent")) {
      throw new CaliperError("perm.needLibrary")
    }
    await existing.setFileContent(content)
    return
  }

  if (!framer.isAllowedTo("createCodeFile")) {
    throw new CaliperError("perm.needLibrary")
  }

  // 首次创建的锁按文件名分开:库和索引并发首次创建互不阻塞,同一个文件仍只建一次。
  const inflight = codeFileLocks.get(name)
  if (inflight) {
    await inflight
    const after = (await framer.getCodeFiles()).find(f => f.name === name)
    if (after) {
      if (!framer.isAllowedTo("CodeFile.setFileContent")) {
        throw new CaliperError("perm.needLibrary")
      }
      await after.setFileContent(content)
    }
    return
  }

  const creating = framer
    .createCodeFile(name, content)
    .then(() => {})
    .finally(() => {
      codeFileLocks.delete(name)
    })
  codeFileLocks.set(name, creating)
  await creating
}

export async function saveDocument(doc: CaliperDocument): Promise<void> {
  const content = serialize(doc)
  await writeCodeFile(STORAGE_KEYS.documentFile, content)
  // 写成功才记:失败的内容不该被当成「自己写的回声」
  lastWrittenDocumentContent = content
}

// ─────────────────────────────────────────────────────────────
// 派生绑定索引(只写不读;节点 plugin data 仍是唯一真相)
// ─────────────────────────────────────────────────────────────

const bindingIndexStore = createBindingIndexStore({
  io: {
    read: async () => {
      const files = await framer.getCodeFiles()
      return files.find(f => f.name === STORAGE_KEYS.bindingIndexFile)?.content ?? null
    },
    write: content => writeCodeFile(STORAGE_KEYS.bindingIndexFile, content),
  },
  pluginVersion: APP_VERSION,
  log: (event, detail) => {
    // 现有 DEV 日志口径:正式包里整段被摇掉,用户看不到、也不弹提示。
    if (import.meta.env.DEV) console.warn(`[Caliper] binding index ${event}`, detail ?? "")
  },
})

/**
 * 控件派生账本 `CaliperControls.ts` —— 独立文件，旧版 CLI / 面板不读写它。
 *
 * 形状和 CaliperBindings.ts 相同（nodes 里 `control.<key>`、pending 里 property:"control"），
 * 所以复用同一个 store，只是 IO 指向另一个文件。
 */
const controlIndexStore = createBindingIndexStore({
  io: {
    read: async () => {
      const files = await framer.getCodeFiles()
      return files.find(f => f.name === STORAGE_KEYS.controlLedgerFile)?.content ?? null
    },
    write: content => writeCodeFile(STORAGE_KEYS.controlLedgerFile, content),
  },
  pluginVersion: APP_VERSION,
  log: (event, detail) => {
    if (import.meta.env.DEV) console.warn(`[Caliper] control ledger ${event}`, detail ?? "")
  },
})

/** 控件账本现读一次（含待合流条目） */
export function readControlIndex(): Promise<BindingIndex> {
  return controlIndexStore.readIndex()
}

/** 面板关闭前把控件账本的防抖写入落盘 */
export function flushControlIndex(): Promise<void> {
  return controlIndexStore.flush()
}

/** 控件合流 / 写入后记一条（固定属性传空，只更新控件侧） */
export function recordIndexedControls(nodeId: string, controls: readonly ControlBinding[]): void {
  controlIndexStore.recordNode(nodeId, [], controls)
}

/** 清掉已确认合流的控件条目（按身份匹配） */
export function clearPendingControlEntries(entries: readonly PendingBinding[]): void {
  controlIndexStore.clearPending(entries)
}

/** 复核 F5:控件账本里一次替换「本批条目 → 上一批条目」 */
export function replacePendingControlEntries(
  remove: readonly PendingBinding[],
  add: readonly PendingBinding[]
): Promise<boolean> {
  return controlIndexStore.replacePending(remove, add)
}

/** 全站同步完成:用本次扫描到的全部绑定整体替换索引(写 fullScanAt;pages = 归属表,P4) */
export function refreshBindingIndexFromScan(
  nodes: ReadonlyMap<string, readonly Binding[]>,
  controls?: ReadonlyMap<string, readonly ControlBinding[]>,
  pages?: ReadonlyMap<string, string>
): void {
  bindingIndexStore.replaceAll(nodes, controls, pages)
}

/** 面板关闭前把防抖里的索引写入落盘(尽力而为,失败照常吞掉) */
export function flushBindingIndex(): Promise<void> {
  return bindingIndexStore.flush()
}

/** 第 3c 期:现读账本(含待合流条目)—— 每次都重读文件,CLI 可能刚写过 */
export function readBindingIndex(): Promise<BindingIndex> {
  return bindingIndexStore.readIndex()
}

/** 第 3c 期:把节点上的绑定补进派生索引(复制图层的回填,不改节点数据) */
export function recordIndexedBindings(
  nodeId: string,
  bindings: readonly Binding[],
  controls?: readonly ControlBinding[]
): void {
  bindingIndexStore.recordNode(nodeId, bindings, controls)
}

/** 第 3c 期:清掉已确认合流的条目(入队、重新读文件再删;按条目身份匹配) */
export function clearPendingBindingEntries(entries: readonly PendingBinding[]): void {
  bindingIndexStore.clearPending(entries)
}

/** 复核 F5:固定账本里一次替换「本批条目 → 上一批条目」 */
export function replacePendingBindingEntries(
  remove: readonly PendingBinding[],
  add: readonly PendingBinding[]
): Promise<boolean> {
  return bindingIndexStore.replacePending(remove, add)
}

/**
 * 第 5 期:导入文件里的绑定 → 待合流条目(和 Agent 写绑定的同一个入口)。
 *
 * 返回 false = 账本没写成;调用方不能假装导入成功。
 */
export function addPendingBindingEntries(entries: readonly PendingBinding[]): Promise<boolean> {
  return bindingIndexStore.addPending(entries)
}

// ─────────────────────────────────────────────────────────────
// 第 6 期:撤销历史(项目代码文件 `CaliperHistory.ts`)
// ─────────────────────────────────────────────────────────────

/** 读历史原文。文件不存在返回 null(和 CLI 一样:第一次用 = 空历史)。 */
export async function readHistoryContent(): Promise<string | null> {
  const files = await framer.getCodeFiles()
  return files.find(file => file.name === HISTORY_FILE)?.content ?? null
}

/** 读控件历史原文(E2:面板 undo 要同时看两份历史)。文件不存在返回 null。 */
export async function readControlHistoryContent(): Promise<string | null> {
  const files = await framer.getCodeFiles()
  return files.find(file => file.name === STORAGE_KEYS.controlHistoryFile)?.content ?? null
}

/**
 * 写控件历史原文(与 saveHistoryContent 同款串行,防自己这边重叠)。
 * 控件批次的留底写在这份文件里 —— 旧版只看主历史,语义隔离。
 */
let controlHistoryWriteChain: Promise<void> = Promise.resolve()

export function saveControlHistoryContent(content: string): Promise<void> {
  const run = controlHistoryWriteChain.then(() =>
    writeCodeFile(STORAGE_KEYS.controlHistoryFile, content)
  )
  controlHistoryWriteChain = run.catch(() => {})
  return run
}

/**
 * 写历史原文。
 *
 * 串行:面板连续记两批时,后一次写必须等前一次落盘,否则后写的会拿旧原文
 * 覆盖掉前一批。CLI 也在写同一个文件 —— 我们只保证自己这边不重叠。
 */
let historyWriteChain: Promise<void> = Promise.resolve()

export function saveHistoryContent(content: string): Promise<void> {
  const run = historyWriteChain.then(() => writeCodeFile(HISTORY_FILE, content))
  historyWriteChain = run.catch(() => {})
  return run
}

// ─────────────────────────────────────────────────────────────
// 第 6 期:图层快照 / 恢复(面板记一批、Cmd+Z 用)
// ─────────────────────────────────────────────────────────────

export interface CapturedFrameState {
  id: string
  name: string
  /** 融合属性的画布原值 */
  canvas: Partial<Record<FusedProperty, string | null>>
  /** grid 每个分量的规范值(各是一个独立原生字段) */
  gridCanvas: Partial<Record<string, string | null>>
  /** size 每个分量的规范值(各是一个独立原生字段;第 7 行) */
  sizeCanvas: Partial<Record<string, string | null>>
  /** anchor 每条 pin 的规范值(各是一个独立原生字段) */
  anchorCanvas?: Partial<Record<string, string | null>>
  /** 这个图层是断点副本吗(锚点撤销判「继承 vs 自己的覆盖」) */
  isReplica?: boolean
  /** 副本对应的主图层四条 pin(读不到 = null) */
  anchorPrimary?: AnchorCanvas | null
  /** 每个分量当前绑的 variable;字面量槽不在这里 */
  bindings: { property: string; slot: string; variable: string }[]
  /** 控件 key → 当前画布值(规范字符串;复核 E4:撤销判「现值没被别人改过」用) */
  controlCanvas?: Partial<Record<string, string | null>>
}

/** 按 id 拍一组图层的当前样子;读不到的(不在当前页 / 已删除)不出现 */
export async function captureNodeStates(nodeIds: readonly string[]): Promise<Map<string, CapturedFrameState>> {
  const out = new Map<string, CapturedFrameState>()
  for (const nodeId of nodeIds) {
    // 复核 F8:一个节点读不到（瞬时异常 / 当前不可达）不能让整份快照 reject。
    // 把它当成不可寻址跳过，其余健康节点照常恢复。
    try {
      // 复核 E4:组件实例也要能观察 —— 控件批次的撤销判「现值没被别人改过」要看它
      const node = await getBindableAnyNode(nodeId)
      if (!node) continue
      // 实例也带同名原生字段;类型上这些字段只在 FrameNode 声明,读数时按 FrameNode 视图
      const frame = node as unknown as FrameNode
      const data = await readNodeData(node)
      const anchorContext = await readAnchorContext(node)
      out.set(nodeId, {
        id: nodeId,
        name: nodeName(node),
        isReplica: anchorContext.isReplica,
        anchorPrimary: anchorContext.primary,
        canvas: {
          padding: frame.padding ?? null,
          gap: frame.gap ?? null,
          borderRadius: frame.borderRadius ?? null,
          sticky: stickyCanvasValue(frame.position, frame.top),
        },
        gridCanvas: {
          columns: frame.gridColumnCount === "auto-fill" ? "auto-fill" : frame.gridColumnCount === null ? null : String(frame.gridColumnCount),
          columnWidth: frame.gridColumnWidth === null ? null : String(frame.gridColumnWidth),
          columnMinWidth: frame.gridColumnMinWidth === null ? null : String(frame.gridColumnMinWidth),
          rowHeight: frame.gridRowHeight === null ? null : String(frame.gridRowHeight),
        },
        sizeCanvas: {
          width: normalizeSizeCanvasValue(frame.width),
          height: normalizeSizeCanvasValue(frame.height),
          maxWidth: normalizeSizeCanvasValue(frame.maxWidth),
          minWidth: normalizeSizeCanvasValue(frame.minWidth),
          maxHeight: normalizeSizeCanvasValue(frame.maxHeight),
          minHeight: normalizeSizeCanvasValue(frame.minHeight),
        },
        anchorCanvas: {
          top: normalizeAnchorCanvasValue(frame.top),
          right: normalizeAnchorCanvasValue(frame.right),
          bottom: normalizeAnchorCanvasValue(frame.bottom),
          left: normalizeAnchorCanvasValue(frame.left),
        },
        bindings: [
          ...data.bindings
            .filter(isVariableBinding)
            .map(binding => ({ property: binding.property, slot: binding.slot, variable: binding.variable })),
          // 控件绑定和固定属性同列(按 property="control" + slot=控件 key 认)
          ...(data.controls ?? []).map(control => ({
            property: "control" as const,
            slot: control.controlKey,
            variable: control.variable,
          })),
        ],
        controlCanvas: readControlCanvas(node),
      })
    } catch {
      // 读不到就当这个图层不可寻址;撤销时会被点名跳过,不会覆盖
    }
  }
  return out
}

/** 控件画布值(规范字符串:number→String、padding→原始 CSS、引用/读不出→null) */
function readControlCanvas(node: AnyNode): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  let controls: Record<string, unknown> | null = null
  try {
    controls = (node as { typedControls?: unknown }).typedControls as Record<string, unknown> | null
  } catch {
    controls = null
  }
  if (!controls || typeof controls !== "object") return out
  for (const [key, raw] of Object.entries(controls)) {
    const value = raw && typeof raw === "object" ? (raw as { value?: unknown }).value : undefined
    out[key] =
      typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : typeof value === "string" && value.trim() !== ""
          ? value.trim()
          : null
  }
  return out
}

export interface NodeBindingRestore {
  nodeId: string
  property: string
  slot: string
  /** null = 解绑 */
  variable: string | null
}

/** 把若干分量写回节点(只动点的名的那几个,其它绑定原样保留) */
export async function restoreNodeBindings(restores: readonly NodeBindingRestore[]): Promise<void> {
  const byNode = new Map<string, NodeBindingRestore[]>()
  for (const item of restores) {
    const list = byNode.get(item.nodeId) ?? []
    list.push(item)
    byNode.set(item.nodeId, list)
  }

  for (const [nodeId, items] of byNode) {
    // 复核 E4:组件实例也有要恢复的控件绑定,不能只认 FrameNode
    const node = await getBindableAnyNode(nodeId)
    if (!node) continue
    const data = await readNodeData(node)
    let bindings = [...data.bindings]
    for (const item of items.filter(entry => entry.property !== "control")) {
      const rest = bindings.filter(binding => !(binding.property === item.property && binding.slot === item.slot))
      bindings =
        item.variable === null
          ? rest
          : [...rest, { property: item.property, slot: item.slot, variable: item.variable } as Binding]
    }
    // 控件绑定写的是独立键 caliper.controls —— 不是固定属性表,绝不能混进 bindings
    // (encodeBindingsCompact 按 SLOTS 白名单会把它静默丢掉,复核 E4)
    let controls = [...(data.controls ?? [])]
    for (const item of items.filter(entry => entry.property === "control")) {
      const rest = controls.filter(control => control.controlKey !== item.slot)
      controls =
        item.variable === null ? rest : [...rest, { controlKey: item.slot, variable: item.variable }]
    }
    await writeNodeData(nodeId, { ...data, bindings, controls })
  }
}

/** 把整段画布值写回(属性级;一次写完一个节点的全部属性,减少撤销步数) */
export async function writeCanvasValues(
  items: readonly { nodeId: string; property: FusedProperty | "control"; slot?: string; value: string }[]
): Promise<void> {
  const byNode = new Map<string, NodeUpdate>()
  const controlByNode = new Map<string, Map<string, string>>()
  for (const item of items) {
    if (item.property === "control") {
      // 控件画布值走 setAttributes({controls:{key:value}})(B3 写脚本同款);
      // 值形态按控件类型:number 控件写数字,padding 控件写 CSS 字符串
      const controls = controlByNode.get(item.nodeId) ?? new Map<string, string>()
      if (item.slot !== undefined) controls.set(item.slot, item.value)
      controlByNode.set(item.nodeId, controls)
      continue
    }
    const update = byNode.get(item.nodeId) ?? {}
    if (item.property === "sticky") {
      // sticky 的规范值 → position + top 两条原生属性
      Object.assign(update, stickyAttributes(item.value))
    } else if (item.property === "grid" && item.slot && isGridSlot(item.slot)) {
      // grid 每个分量一个原生数字字段(BRIEF A:只改这一个数字,不动类型字段)
      const written = gridAttributes(item.slot, item.value)
      update[written.field] = written.value
    } else if (item.property === "size" && item.slot && isSizeSlot(item.slot)) {
      // size 每个分量一个原生字符串字段;规范值原样写回(px / % / fr / vh / fit-content)。
      // 留底里的 "off" 是「不限制」的哨兵,画布上写 null。
      update[item.slot as SizeSlot] =
        item.value === "off" ? null : normalizeSizeCanvasValue(item.value)
    } else if (item.property === "anchor" && item.slot && isAnchorSlot(item.slot)) {
      // 「恢复继承」哨兵 → 写 null = 删掉副本的覆盖值、回到继承主图层(11-15 实测);
      // 其余情况只写 px,绝不写 null。
      update[item.slot as AnchorSlot] =
        item.value === ANCHOR_PLAN_INHERIT
          ? null
          : normalizeAnchorCanvasValue(item.value) ?? item.value
    } else {
      update[item.property] = item.value
    }
    byNode.set(item.nodeId, update)
  }
  for (const [nodeId, update] of byNode) {
    await writeNode(nodeId, update)
  }
  for (const [nodeId, controls] of controlByNode) {
    const node = await getBindableAnyNode(nodeId)
    if (!node) continue
    const patch: Record<string, number | string> = {}
    let typed = (node as { typedControls?: Record<string, { type?: string; value?: unknown }> }).typedControls
    if (!typed || typeof typed !== "object") typed = {}
    for (const [key, value] of controls) {
      const type = typed[key]?.type
      const numeric = Number(value)
      patch[key] = type === "number" && Number.isFinite(numeric) ? numeric : value
    }
    try {
      await node.setAttributes({ controls: patch })
    } catch (error) {
      throw error instanceof Error ? error : new Error(`control canvas write failed for ${nodeId}`)
    }
  }
}

/** 第 5 期:当前项目 id —— 导入时判断绑定属于哪个项目 */
export async function getProjectId(): Promise<string> {
  const info = await framer.getProjectInfo()
  return info.id
}

// ─────────────────────────────────────────────────────────────
// 杂项
// ─────────────────────────────────────────────────────────────

export async function notify(message: string, variant: "success" | "error" | "info" = "info") {
  await framer.notify(message, { variant })
}

export async function revealNode(nodeId: string): Promise<void> {
  await framer.setSelection([nodeId])
  await framer.zoomIntoView([nodeId])
}

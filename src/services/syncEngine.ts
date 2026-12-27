/**
 * 同步与查找引用。
 *
 * 这一层负责「编排」:遍历页面 → 读绑定 → 解析断点 → 算更新 → 写回。
 * 具体的算法在 core/,具体的 Framer 调用在 adapters/,这里只管顺序和进度。
 *
 * 最重要的约束(实测,见 FINDINGS.md P12):
 * **一次只能看见一个页面。** 所以「全站同步」= 逐页 navigateTo 后处理。
 */

import type { AnyNode } from "@framer/plugin"

import { matchLogical } from "../core/breakpoints.ts"
import { applyPreset } from "../core/presets.ts"
import { computeNodeUpdate, type RadiusSkip, type SizeSkip, type UnresolvedBinding } from "../core/sync.ts"
import { countLayersWhere, countUsageFromFrames, createLogicalIndex } from "../core/logicalCount.ts"
import { isVariableBinding, type Binding, type CaliperDocument } from "../core/types.ts"
import type { ControlBinding } from "../core/controlBinding.ts"
import type { FusedProperty } from "../core/cssValue.ts"
import { resolveVariable, resolvedNumber } from "../core/valueModel.ts"
import { stickyCanvasValue } from "../core/sticky.ts"
import { GRID_SLOTS, gridCanvasValue, type GridSlot } from "../core/grid.ts"
import { SIZE_SLOTS, sizeCanvasValue, sizePlanSnapshot, type SizeSlot } from "../core/size.ts"
import {
  ANCHOR_SLOTS,
  anchorCanvasValue,
  type AnchorCanvas,
  type AnchorSlot,
} from "../core/anchor.ts"
import * as framerAdapter from "../adapters/framerAdapter.ts"
import { mergePendingBindings, realPendingMergeDeps, type PendingMergeResult } from "./pendingBindingService.ts"
import {
  buildPageContext,
  breakpointAncestorInPage,
  sizeContextInPage,
  type PageContext,
} from "./syncPageContext.ts"
import {
  planAllPages,
  planCurrentPage,
  type AllPagesPlan,
  type CurrentPagePlan,
} from "./syncTargeting.ts"
import type { BindingIndex } from "../core/bindingIndex.ts"

export type SyncScope = "current-page" | "all-pages"

/** 同步进度当前处在哪个阶段 —— 长时间没有新数字时告诉用户「在等什么」 */
export type SyncStep = "switch" | "merge" | "scan" | "finish"

export interface SyncProgress {
  pageName: string | null
  pageIndex: number
  pageCount: number
  nodesScanned: number
  nodesUpdated: number
  /** 当前阶段（旧调用方可以不带） */
  step?: SyncStep
  /** 本页一共要处理多少节点（含没有绑定的节点） */
  pageNodes?: number
  /** 本页已经读到第几个节点 */
  pageDone?: number
}

export type SyncStatus = "complete" | "partial" | "failed"

export interface SyncReport {
  /** 这次跑的入口：全站才更新派生索引 */
  scope: SyncScope
  pagesVisited: number
  nodesScanned: number
  /** 有绑定的节点数 */
  nodesBound: number
  nodesUpdated: number
  unresolved: UnresolvedBinding[]
  /** 没能切过去的页面 —— 必须报出来,否则用户以为全站都同步了 */
  pagesFailed: string[]
  /**
   * 切过去了、但子树读取 / 节点数据读取 / 待合流不完整的页面。
   * 这类页面不算「扫描完成」：不许推进 fullScanAt，也不许整体替换派生索引。
   */
  incompletePages: string[]
  /** 节点 plugin data 读取失败、按「未确认」处理的节点数 */
  nodesUnreadable: number
  /** 逐页先合流待合流条目：本次确认写进节点的条数 */
  pendingApplied: number
  /** 到期但没确认 / 读不出，留在账本里的条目数 */
  pendingKept: number
  /** 合流失败的节点数（读回不一致 / 写入报错） */
  pendingFailed: number
  /** 本次是否整体替换了派生索引（写 fullScanAt） */
  indexUpdated: boolean
  /** 完成 / 部分完成 / 失败 —— UI 结束态只看这一个字段 */
  status: SyncStatus
  /** 写入时报错的节点 */
  errors: { nodeId: string; message: string }[]
  /** 因为预设有变动而被重新套用的图层数 */
  presetsReapplied: number
  /**
   * 预设已删除、被顺手清掉的失效 preset 引用数。
   * 挂在 Sync site 已有的逐页遍历上(操作规范 之三),不另造全站入口。
   */
  stalePresetsCleared: number
  /**
   * 节点 plugin data 放不下、被跳过的节点数。
   * 在短码 id + 紧凑格式下几乎不可能发生;真发生时要单独报出来(绝不静默)。
   */
  skippedTooLarge: number
  /**
   * 跨页诊断:每页的取帧路径对照。
   * 只在 DEV 下填充;生产构建里这个字段整条被摇掉。
   */
  pageFrameDiagnostics?: {
    pageName: string
    readableFramesCount: number
    fromRootCount: number
    /** syncCurrentPage 里 readableFrames() 返回的长度(scanned 增量) */
    actuallyProcessed: number
    /** 真的写成功几个(nodesUpdated 增量)—— 判读的第三个数 */
    actuallyWritten: number
  }[]
  /**
   * P4:本次全站跑里被定向跳过的页 —— 如实报出来,
   * 不许把「没扫」说成「扫过且没变化」。
   */
  skippedPages?: string[]
  /** P3:本次是定向同步(只碰了受影响节点),不是整页扫 */
  targeted?: boolean
  /** P5:分阶段计时(deps.recordTiming 打开时填;诊断视图展示) */
  timing?: SyncTiming
}

/** P5:一次同步的分阶段墙钟耗时(毫秒,跨页累计) */
export interface SyncTiming {
  /** goToPage 切页合计(全站才有) */
  switchMs: number
  /** 页树扫描 + 配对表合计 */
  scanMs: number
  /** 节点数据读(plugin data)合计 */
  readMs: number
  /** 画布 / plugin data 写合计 */
  writeMs: number
  /** 待合流合计 */
  mergeMs: number
  /** 全程墙钟 */
  totalMs: number
}

function emptyReport(): SyncReport {
  return {
    scope: "current-page",
    pagesVisited: 0,
    nodesScanned: 0,
    nodesBound: 0,
    nodesUpdated: 0,
    unresolved: [],
    pagesFailed: [],
    incompletePages: [],
    nodesUnreadable: 0,
    pendingApplied: 0,
    pendingKept: 0,
    pendingFailed: 0,
    indexUpdated: false,
    status: "complete",
    errors: [],
    presetsReapplied: 0,
    stalePresetsCleared: 0,
    skippedTooLarge: 0,
  }
}

/** 第 6 期:一次画布写入的前后值 —— 面板记一批用 */
export interface CanvasWriteNotice {
  nodeId: string
  property: FusedProperty
  /** grid 专用:写的是哪一个分量(其余属性按整条属性记一次) */
  slot?: string
  before: string | null
  after: string
}

export interface ApplyResult {
  /** 真的写了东西 */
  updated: boolean
  unresolved: UnresolvedBinding[]
  /** 列数不是正整数的绑定(BRIEF A:这个断点跳过并点名) */
  invalidCount: Binding[]
  /** size 被跳过的分量(属性不接受这个值 / 副本上无法关闭) */
  sizeSkipped: SizeSkip[]
  /** 圆角被跳过的断点(四角不全相同的百分比) */
  radiusSkipped: RadiusSkip[]
  /** 锚点被跳过的分量(值不是像素 / 图层不在绝对或固定定位) */
  anchorSkipped: import("../core/sync.ts").AnchorSkip[]
}

/**
 * P2(同步性能):并行预读的结果 —— 读阶段(chunk 内 Promise.all)算好的查找结果。
 * 传了就不再在本函数里重做这两次查找;查找口径和适配层完全一致(同一实现换查表)。
 */
export interface ApplyPrecomputed {
  /** findBreakpointAncestor 的结果(null = 不在任何断点下) */
  breakpointNode: AnyNode | null
  /** readSizeContext 的结果;null = 没有 size 绑定、不需要读 */
  sizeContext: { state: import("../core/size.ts").SizeCanvas; isCopy: boolean; primary: import("../core/size.ts").SizeCanvas | null } | null
}

/**
 * applyNodeBindings 用到的适配层函数 —— 只为测试能真跑这条写入路径。
 * 生产调用一律用默认值(framerAdapter),不另写一份算法。
 */
export interface ApplyAdapter {
  readBindings: typeof framerAdapter.readBindings
  findBreakpointAncestor: typeof framerAdapter.findBreakpointAncestor
  nodeName: typeof framerAdapter.nodeName
  readSizeContext: typeof framerAdapter.readSizeContext
  readAnchorCanvas: typeof framerAdapter.readAnchorCanvas
  writeNode: typeof framerAdapter.writeNode
}

/** 非 Frame 节点没有 padding / gap / borderRadius —— 读到 undefined 一律按 null 处理 */
function canvasRecord(node: AnyNode): Record<string, unknown> {
  return node as unknown as Record<string, unknown>
}

function canvasString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function canvasNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** 从 Frame / Text / ComponentInstance 上读同一份画布状态（缺的字段就是 null） */
function readCanvasState(node: AnyNode): {
  padding: string | null
  gap: string | null
  borderRadius: string | null
  sticky: string | null
  position: string | null
  top: string | null
  gridState: {
    layout: "stack" | "grid" | null
    columnCount: number | "auto-fill" | null
    columnWidthType: "fixed" | "minmax" | null
    columnWidth: number | null
    columnMinWidth: number | null
    rowHeightType: "fixed" | "auto" | "fit" | null
    rowHeight: number | null
  }
} {
  const rec = canvasRecord(node)
  const layout = rec.layout === "stack" || rec.layout === "grid" ? rec.layout : null
  const position = canvasString(rec.position)
  return {
    padding: canvasString(rec.padding),
    gap: canvasString(rec.gap),
    borderRadius: canvasString(rec.borderRadius),
    sticky: stickyCanvasValue(position, canvasString(rec.top)),
    position,
    top: canvasString(rec.top),
    gridState: {
      layout,
      columnCount: rec.gridColumnCount === "auto-fill" ? "auto-fill" : canvasNumber(rec.gridColumnCount),
      columnWidthType:
        rec.gridColumnWidthType === "fixed" || rec.gridColumnWidthType === "minmax"
          ? rec.gridColumnWidthType
          : null,
      columnWidth: canvasNumber(rec.gridColumnWidth),
      columnMinWidth: canvasNumber(rec.gridColumnMinWidth),
      rowHeightType:
        rec.gridRowHeightType === "fixed" || rec.gridRowHeightType === "auto" || rec.gridRowHeightType === "fit"
          ? rec.gridRowHeightType
          : null,
      rowHeight: canvasNumber(rec.gridRowHeight),
    },
  }
}

/**
 * 把一个节点的绑定解析成实际值并写回去。
 *
 * **「绑定即生效」和「批量同步」共用这一个函数** —— 两条路径算出来的结果
 * 必须永远一致,所以只能有一份实现。
 *
 * 传 `bindings` 可以省掉一次读取(调用方刚写完绑定,手上已经有了)。
 */
export async function applyNodeBindings(
  doc: CaliperDocument,
  frame: AnyNode,
  bindings?: readonly Binding[],
  /** 第 6 期:每次真要写画布前报一次前后值(面板记一批 / Cmd+Z 用) */
  onWrite?: (notice: CanvasWriteNotice) => void,
  /** 测试口子;生产不传,默认走 framerAdapter */
  adapter: ApplyAdapter = framerAdapter,
  /** P2:读阶段并行预读的结果;不传 = 在本函数里现查(老路径) */
  precomputed?: ApplyPrecomputed
): Promise<ApplyResult> {
  const list = bindings ?? (await adapter.readBindings(frame))
  if (list.length === 0) {
    return {
      updated: false,
      unresolved: [],
      invalidCount: [],
      sizeSkipped: [],
      radiusSkipped: [],
      anchorSkipped: [],
    }
  }

  // 只对**有绑定**的节点才去解析断点 —— 上溯是异步的,没必要对全部节点做;
  // P2:读阶段已经并行查好的话,这里直接用,不再往返
  const breakpointNode = precomputed
    ? precomputed.breakpointNode
    : await adapter.findBreakpointAncestor(frame)
  const logical = breakpointNode
    ? matchLogical(adapter.nodeName(breakpointNode), doc.breakpoints)
    : null

  const canvas = readCanvasState(frame)
  const gridState = canvas.gridState
  // size 的副本上下文只在真的绑了 size 时读(要多走一次配对表 / 主图层)
  const sizeBound = list.some(binding => binding.property === "size")
  const size = precomputed ? precomputed.sizeContext : sizeBound ? await adapter.readSizeContext(frame) : null
  // 锚点只在真的绑了 anchor 时读四条 pin
  const anchorBound = list.some(binding => binding.property === "anchor")
  const anchorState: AnchorCanvas | null = anchorBound ? adapter.readAnchorCanvas(frame) : null
  const { update, unresolved, invalidCount, sizeSkipped, radiusSkipped, anchorSkipped } = computeNodeUpdate(
    list,
    {
      padding: canvas.padding,
      gap: canvas.gap,
      borderRadius: canvas.borderRadius,
      sticky: canvas.sticky,
      gridState,
      ...(size ? { sizeState: size.state, sizeIsCopy: size.isCopy, sizePrimary: size.primary } : {}),
      ...(anchorState ? { anchorState, anchorPosition: canvas.position } : {}),
    },
    variableId => {
      const variable = doc.variables.find(t => t.id === variableId)
      // undefined = variable 不存在;null = 在,但这个断点解析不出数字
      // (`"off"` / 失效 / 没值都按「不写画布、保持原值」处理,由 unresolved 报告)
      if (!variable) return undefined
      return resolvedNumber(resolveVariable(doc, variable, logical?.id ?? null))
    },
    variableId => {
      const variable = doc.variables.find(t => t.id === variableId)
      if (!variable) return undefined
      const resolution = resolveVariable(doc, variable, logical?.id ?? null)
      if (resolution.kind === "value") return { kind: "on" as const, top: resolution.value }
      // `"off"` = 关闭(relative);其余失效 / 没值按「不写」处理
      return resolution.kind === "off" ? { kind: "off" as const } : null
    },
    variableId => {
      const variable = doc.variables.find(t => t.id === variableId)
      if (!variable) return undefined
      return resolveVariable(doc, variable, logical?.id ?? null)
    },
    variableId => {
      const variable = doc.variables.find(t => t.id === variableId)
      if (!variable) return undefined
      return resolveVariable(doc, variable, logical?.id ?? null)
    },
    variableId => {
      const variable = doc.variables.find(t => t.id === variableId)
      if (!variable) return undefined
      return resolveVariable(doc, variable, logical?.id ?? null)
    }
  )

  if (Object.keys(update).length === 0) {
    return { updated: false, unresolved, invalidCount, sizeSkipped, radiusSkipped, anchorSkipped }
  }

  if (onWrite) {
    // sticky 在 NodeUpdate 里是 position + top 两条;留底按「一个 sticky 分量」记一次。
    // 只看 position:anchor 也写 top,不能把锚点的 top 记成 sticky。
    if (update.position !== undefined) {
      onWrite({
        nodeId: frame.id,
        property: "sticky",
        before: canvas.sticky,
        after: stickyCanvasValue(update.position, update.top) ?? "",
      })
    }
    // grid:每个分量一个独立原生字段,按分量记一条(撤销按分量比画布值)
    for (const slot of GRID_SLOTS) {
      const field = slot === "columns" ? "gridColumnCount" : slot === "columnWidth" ? "gridColumnWidth" : slot === "columnMinWidth" ? "gridColumnMinWidth" : "gridRowHeight"
      const after = update[field]
      if (after === undefined) continue
      onWrite({
        nodeId: frame.id,
        property: "grid",
        slot,
        before: gridCanvasValue(gridState, slot as GridSlot),
        after: String(after),
      })
    }
    // size:六个分量各是一个原生字段,按分量记一条(值为 null 时记空串,表示关闭)
    if (size) {
      for (const slot of SIZE_SLOTS) {
        const after = update[slot as SizeSlot]
        if (after === undefined) continue
        onWrite({
          nodeId: frame.id,
          property: "size",
          slot,
          before: sizePlanSnapshot(sizeCanvasValue(size.state, slot)),
          after: sizePlanSnapshot(after),
        })
      }
    }
    // anchor:四条 pin 各是一个原生字段,按分量记一条(未固定时记 null)。
    // sticky 已写 position 时 top 归 sticky,不重复记成 anchor。
    if (anchorState && update.position === undefined) {
      for (const slot of ANCHOR_SLOTS) {
        const after = update[slot as AnchorSlot]
        if (after === undefined || after === null) continue
        onWrite({
          nodeId: frame.id,
          property: "anchor",
          slot,
          before: anchorCanvasValue(anchorState, slot),
          after,
        })
      }
    }
    for (const [property, after] of Object.entries(update)) {
      if (property === "position" || property === "top") continue
      if (property === "right" || property === "bottom" || property === "left") continue
      if (property === "gridColumnCount" || property === "gridColumnWidth" || property === "gridColumnMinWidth" || property === "gridRowHeight") continue
      if (property === "grid") continue
      if ((SIZE_SLOTS as readonly string[]).includes(property)) continue
      const key = property as Exclude<FusedProperty, "grid" | "size">
      onWrite({
        nodeId: frame.id,
        property: key,
        before:
          key === "sticky"
            ? canvas.sticky
            : canvasString(canvasRecord(frame)[key]),
        after: String(after),
      })
    }
  }

  // update 已经是按节点聚合过的 —— 一次 setAttributes 写完所有属性
  await adapter.writeNode(frame.id, update)
  return { updated: true, unresolved, invalidCount, sizeSkipped, radiusSkipped, anchorSkipped }
}

/**
 * 同步引擎依赖 —— 生产用 framerAdapter，测试可以注入假实现。
 *
 * 这一层必须能证明三件事（Sync Site 安全合流 BRIEF）：
 * · 每页先合流待合流条目，再读节点绑定；
 * · 跨页空查 / 读取异常不清条目；
 * · 扫描不完整时不整体替换索引（不推进 fullScanAt）。
 */
export interface SyncDeps {
  listPages: typeof framerAdapter.listPages
  goToPage: typeof framerAdapter.goToPage
  withPreservedView: typeof framerAdapter.withPreservedView
  currentPageId: typeof framerAdapter.currentPageId
  scanNodes: () => Promise<framerAdapter.BindableNodeScan>
  getPairingMap: typeof framerAdapter.getPairingMap
  readPresetId: typeof framerAdapter.readPresetId
  readNodeData: typeof framerAdapter.readNodeData
  writeNodeData: typeof framerAdapter.writeNodeData
  writePresetId: typeof framerAdapter.writePresetId
  /** 只合流这一页上的节点（nodeIds 来自本页扫描） */
  mergePending: (nodeIds: ReadonlySet<string>) => Promise<PendingMergeResult>
  refreshIndex: typeof framerAdapter.refreshBindingIndexFromScan
  suppressCanvasEvents: typeof framerAdapter.suppressCanvasEvents
  applyAdapter: ApplyAdapter
  /** dev 诊断要额外整页遍历两次；只有真实构建打开，单测默认关 */
  devDiagnostics?: boolean
  /**
   * P3/P4:现读派生账本(含两本账的待合流条目)。没注入 = 定向同步不可用,
   * 一律全扫 —— 定向是优化,账本读不到时不许猜。
   */
  readTargetingIndex?: () => Promise<BindingIndex>
  /**
   * P3:定向模式按 id 取节点。返回 null = 取不到(已删 / 够不着),跳过不报错。
   * 没注入 = 定向不可用。
   */
  getNode?: (nodeId: string) => Promise<AnyNode | null>
  /** P5:分阶段计时开关(几次 performance.now,开销可忽略;报告里只在诊断视图展示) */
  recordTiming?: boolean
}

export function realSyncDeps(): SyncDeps {
  return {
    listPages: framerAdapter.listPages,
    goToPage: framerAdapter.goToPage,
    withPreservedView: framerAdapter.withPreservedView,
    currentPageId: framerAdapter.currentPageId,
    scanNodes: framerAdapter.bindableNodesFromCurrentRoot,
    getPairingMap: framerAdapter.getPairingMap,
    readPresetId: framerAdapter.readPresetId,
    readNodeData: framerAdapter.readNodeData,
    writeNodeData: framerAdapter.writeNodeData,
    writePresetId: framerAdapter.writePresetId,
    mergePending: nodeIds => mergePendingBindings(realPendingMergeDeps(), nodeIds),
    refreshIndex: framerAdapter.refreshBindingIndexFromScan,
    suppressCanvasEvents: framerAdapter.suppressCanvasEvents,
    applyAdapter: framerAdapter,
    devDiagnostics: true,
    readTargetingIndex: () => realPendingMergeDeps().readIndex(),
    getNode: async nodeId => {
      try {
        return await framerAdapter.getBindableAnyNode(nodeId)
      } catch {
        // 取不到 / 不可达 → null,定向同步跳过这个节点,留给下次
        return null
      }
    },
    recordTiming: true,
  }
}

function markPageIncomplete(report: SyncReport, pageName: string): void {
  if (!report.incompletePages.includes(pageName)) report.incompletePages.push(pageName)
}

/** P2:读并行的 chunk 大小 —— 再大插件 API 并发上限没实测,不猜 */
const READ_CHUNK = 16

/**
 * P1:把适配层包成「查表版」—— 断点上溯和 size 副本上下文改读扫描页内表,
 * 其余函数原样透传。扫描没给表(测试假扫描)时调用方直接用原适配层。
 */
function withPageContext(
  adapter: ApplyAdapter,
  context: PageContext,
  pairingMap: ReadonlyMap<string, readonly string[]>
): ApplyAdapter {
  return {
    ...adapter,
    findBreakpointAncestor: node => Promise.resolve(breakpointAncestorInPage(node, context)),
    readSizeContext: node =>
      sizeContextInPage(node, context, pairingMap, async nodeId => {
        try {
          return await framerAdapter.getBindableAnyNode(nodeId)
        } catch {
          return null
        }
      }),
  }
}

function reasonOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/**
 * 同步一个页面上的所有绑定。调用方负责先切到这一页。
 *
 * P1/P2(同步性能)后的结构:
 * · 扫描一趟顺手建页内查表(父链 + 节点表),断点上溯 / size 上下文不再逐节点往返;
 * · 节点数据读按 chunk(16)并行,预设 / 写入仍逐节点按顺序 ——
 * 写顺序不变,suppressCanvasEvents 窗内语义不变;
 * · 每节点只读一次 plugin data(预设 / 绑定 / 控件共用这一份,写完更新缓存)。
 */
async function syncCurrentPage(
  doc: CaliperDocument,
  report: SyncReport,
  deps: SyncDeps,
  pageName: string,
  onProgress?: (
    partial: Pick<SyncProgress, "nodesScanned" | "nodesUpdated" | "step" | "pageNodes" | "pageDone">
  ) => void,
  /** 全站同步时收集「nodeId → 本次扫描到的绑定」,完成后整体刷新派生索引 */
  scanBindings?: Map<string, Binding[]>,
  /** 全站同步时收集「nodeId → 控件绑定」 */
  scanControls?: Map<string, ControlBinding[]>,
  /** 第 6 期:本次同步真的改了哪些画布值 */
  onWrite?: (notice: CanvasWriteNotice) => void,
  /** P4:全站定向同步时记录「nodeId → pageId」归属(整页扫才记) */
  scanPages?: Map<string, string>,
  /** 当前页 id(scanPages 的 value;不传则不记归属) */
  currentPageIdForScan?: string,
  /** P5:分阶段计时累加器(recordTiming 关时传 undefined) */
  timing?: SyncTiming
): Promise<void> {
  // 取节点必须从当前页根递归 —— 不能走 getNodesWithType 的全局缓存。
  // Sync Site 安全合流起还包含富文本和组件实例（它们也能带 size / sticky / anchor / 控件）。
  const tScan = deps.recordTiming ? performance.now() : 0
  const scan = await deps.scanNodes()
  const total = scan.nodes.length
  report.nodesScanned += total
  if (!scan.complete) markPageIncomplete(report, pageName)
  if (scanPages && currentPageIdForScan !== undefined) {
    for (const node of scan.nodes) scanPages.set(node.id, currentPageIdForScan)
  }

  // 本页的各计数按逻辑图层 key 去重(跨页相加,key 只在页内成立)
  const boundLayers = new Set<string>()
  const updatedLayers = new Set<string>()
  const presetLayers = new Set<string>()
  const staleLayers = new Set<string>()
  const skippedLayers = new Set<string>()
  const errorLayers = new Set<string>()
  const unresolvedSeen = new Set<string>()

  const progress = (step: SyncProgress["step"], pageDone: number) =>
    onProgress?.({
      nodesScanned: report.nodesScanned,
      nodesUpdated: report.nodesUpdated + updatedLayers.size,
      step,
      pageNodes: total,
      pageDone,
    })

  progress("merge", 0)

  // 规则：到每页先合流该页的待合流条目，再读节点绑定 / 同步画布。
  // 只把本页 nodeId 交给合流层 —— 其它页的条目现在够不着，不能在这一页反复试。
  if (total > 0) {
    const tMerge = deps.recordTiming ? performance.now() : 0
    try {
      const merged = await deps.mergePending(new Set(scan.nodes.map(node => node.id)))
      report.pendingApplied += merged.applied
      report.pendingKept += Math.max(0, merged.attempted - merged.applied - merged.dropped)
      report.pendingFailed += merged.failed.length
      if (merged.failed.length > 0) markPageIncomplete(report, pageName)
    } catch {
      // 账本 / 节点读取失败：条目没清，留给下次；这页不按「扫描完成」处理。
      report.pendingFailed++
      markPageIncomplete(report, pageName)
    }
    if (timing) timing.mergeMs += performance.now() - tMerge
  }

  progress("scan", 0)

  // 本页的跨断点配对表 —— 所有面向用户的图层数字按逻辑图层去重
  const { map } = await deps.getPairingMap()
  const index = createLogicalIndex(map)
  if (timing) timing.scanMs += performance.now() - tScan

  // P1:扫描同一趟记的父链 / 节点表 → 断点上溯、size 上下文改查表。
  // 假扫描没给表 → context 为 null → 用原适配层(老路径)。
  const context = buildPageContext(scan)
  const pageAdapter = context ? withPageContext(deps.applyAdapter, context, map) : deps.applyAdapter

  // P2:分块并行读 —— 读是独立的(插件 data / 配对查询互不依赖),按 chunk 并发;
  // 写(预设推平 / setAttributes)仍逐节点按顺序,suppressCanvasEvents 窗内语义不变。
  for (let start = 0; start < total; start += READ_CHUNK) {
    const chunk = scan.nodes.slice(start, start + READ_CHUNK)
    const tRead = deps.recordTiming ? performance.now() : 0
    const reads = await Promise.allSettled(
      chunk.map(async node => {
        const data = await deps.readNodeData(node)
        let breakpointNode: AnyNode | null = null
        let sizeContext: ApplyPrecomputed["sizeContext"] = null
        if (data.bindings.length > 0) {
          // 只对**有绑定**的节点才去解析断点 / 读 size 副本上下文(和老路径同一条件)
          breakpointNode = await pageAdapter.findBreakpointAncestor(node)
          if (data.bindings.some(binding => binding.property === "size")) {
            sizeContext = await pageAdapter.readSizeContext(node)
          }
        }
        return { node, data, breakpointNode, sizeContext }
      })
    )
    if (timing) timing.readMs += performance.now() - tRead

    for (let i = 0; i < chunk.length; i++) {
      const node = chunk[i]
      const position = start + i
      const logical = index.keyOf(node.id)
      const settled = reads[i]

      if (settled.status === "rejected") {
        // 读失败 ≠ 节点没有数据：这页不算完整扫描；条目 / 索引都保持未证实状态。
        report.nodesUnreadable++
        markPageIncomplete(report, pageName)
        if (!errorLayers.has(logical)) {
          errorLayers.add(logical)
          report.errors.push({ nodeId: node.id, message: reasonOf(settled.reason) })
        }
        progress("scan", position + 1)
        continue
      }

      // 每节点只读一次:预设引用 / 绑定 / 控件共用这一份(老路径要读三遍)
      const data = settled.value.data

      // 先把预设的变更推下去 —— 图层记着自己用哪个预设,预设改了这里补上
      const tWrite = deps.recordTiming ? performance.now() : 0
      try {
        const presetId = data.presetId
        if (presetId) {
          const preset = doc.presets.find(p => p.id === presetId)
          if (preset) {
            const next = applyPreset(data.bindings, preset)
            // 只在真的变了的时候写,免得每次同步都无谓地动 plugin data
            if (JSON.stringify(next) !== JSON.stringify(data.bindings)) {
              try {
                await deps.writeNodeData(node.id, {
                  ...data,
                  bindings: next,
                  links: preset.links ?? data.links,
                })
                // 写成功后节点上的数据就是这份 —— 更新手头的副本,
                // 后面不再重读(老路径这里会再读一次)
                data.bindings = next
                data.links = preset.links ?? data.links
                presetLayers.add(logical)
              } catch (e) {
                if (e instanceof framerAdapter.CaliperError && e.code === "err.bindingTooLarge") {
                  // 单节点放不下 → 跳过这个节点并计数,其它节点照常处理
                  skippedLayers.add(logical)
                } else {
                  throw e
                }
              }
            }
          } else {
            // 预设已被删除 —— 顺手清掉这条失效引用
            await deps.writePresetId(node.id, null)
            data.presetId = null
            staleLayers.add(logical)
          }
        }
      } catch (e) {
        if (!errorLayers.has(logical)) {
          errorLayers.add(logical)
          report.errors.push({ nodeId: node.id, message: reasonOf(e) })
        }
      }

      const controls = data.controls ?? []
      // 即使没有控件也要写进 map：全站扫描是权威列表，空的就表示这个节点没有控件绑定。
      scanControls?.set(node.id, [...controls])
      if (controls.length > 0) boundLayers.add(logical)

      const bindings = data.bindings
      if (bindings.length === 0) {
        if (timing) timing.writeMs += performance.now() - tWrite
        progress("scan", position + 1)
        continue
      }

      scanBindings?.set(node.id, [...bindings])
      boundLayers.add(logical)

      try {
        const result = await applyNodeBindings(
          doc,
          node,
          bindings,
          onWrite,
          pageAdapter,
          { breakpointNode: settled.value.breakpointNode, sizeContext: settled.value.sizeContext }
        )
        // 同一逻辑图层的同一种 unresolved 只记一次(数字按逻辑图层计)
        for (const item of result.unresolved) {
          const key = `${logical}:${item.reason}`
          if (!unresolvedSeen.has(key)) {
            unresolvedSeen.add(key)
            report.unresolved.push(item)
          }
        }
        if (result.updated) updatedLayers.add(logical)
      } catch (e) {
        if (e instanceof framerAdapter.CaliperError && e.code === "err.bindingTooLarge") {
          // 放不下 → 跳过这个节点并计数
          skippedLayers.add(logical)
        } else if (!errorLayers.has(logical)) {
          errorLayers.add(logical)
          report.errors.push({ nodeId: node.id, message: reasonOf(e) })
        }
      }
      if (timing) timing.writeMs += performance.now() - tWrite

      progress("scan", position + 1)
    }
  }

  progress("finish", total)

  // 本页累计(全部按逻辑图层计)
  report.nodesBound += boundLayers.size
  report.nodesUpdated += updatedLayers.size
  report.presetsReapplied += presetLayers.size
  report.stalePresetsCleared += staleLayers.size
  report.skippedTooLarge += skippedLayers.size
}

/** 失败页 / 读取失败 / 写入失败 → 部分完成；一页都没到 → 失败。 */
function finalizeReport(report: SyncReport): SyncReport {
  const incomplete =
    report.pagesFailed.length > 0 ||
    report.incompletePages.length > 0 ||
    report.errors.length > 0 ||
    report.unresolved.length > 0 ||
    report.skippedTooLarge > 0
  if (report.pagesVisited === 0 && (report.pagesFailed.length > 0 || report.incompletePages.length > 0)) {
    report.status = "failed"
  } else {
    report.status = incomplete ? "partial" : "complete"
  }
  return report
}

/**
 * P3/P4:定向同步的输入 —— 调用方(面板)从基线 diff 算出来。
 * 不传 / 字段不满足前提 → 引擎一律全扫,定向只是加速手段。
 */
export interface SyncTargetingInput {
  /** 基线以来会影响画布的 variable id(空集 = 不定向,走全扫) */
  changedVariableIds: readonly string[]
  /** 文档有变量以外的画布影响改动(预设 / 断点 / 刻度基准)= 不定向 */
  nonVariableChanges: boolean
}

/**
 * 跑同步。
 *
 * `all-pages` 会逐页切换画布 —— 全程包在 `withPreservedView` 里,
 * 跑完(或中途抛错)都会把用户送回开跑前的位置。
 *
 * `targeting` 是 P3/P4 的定向输入:账本完整且改动集小时只碰受影响节点 /
 * 跳过无关节。任何前提不满足都回退全扫,语义和以前逐字节一致。
 */
export async function runSync(
  doc: CaliperDocument,
  scope: SyncScope,
  onProgress?: (progress: SyncProgress) => void,
  /** 第 6 期:把真正写了的画布值报给调用方(面板记一批) */
  onWrite?: (notice: CanvasWriteNotice) => void,
  /** 测试口子;生产不传,默认走 framerAdapter */
  deps: SyncDeps = realSyncDeps(),
  /** P3/P4:定向输入;不传 = 全扫(老行为) */
  targeting?: SyncTargetingInput
): Promise<SyncReport> {
  return deps.suppressCanvasEvents(() => runSyncInner(doc, scope, onProgress, onWrite, deps, targeting))
}

async function runSyncInner(
  doc: CaliperDocument,
  scope: SyncScope,
  onProgress?: (progress: SyncProgress) => void,
  onWrite?: (notice: CanvasWriteNotice) => void,
  deps: SyncDeps = realSyncDeps(),
  targeting?: SyncTargetingInput
): Promise<SyncReport> {
  const report = emptyReport()
  report.scope = scope
  const timing: SyncTiming | undefined = deps.recordTiming
    ? { switchMs: 0, scanMs: 0, readMs: 0, writeMs: 0, mergeMs: 0, totalMs: 0 }
    : undefined
  const totalT0 = performance.now()

  if (scope === "current-page") {
    const pageName = await currentPageName(deps)
    onProgress?.({
      pageName,
      pageIndex: 0,
      pageCount: 1,
      nodesScanned: 0,
      nodesUpdated: 0,
      step: "merge",
      pageNodes: 0,
      pageDone: 0,
    })

    // P3:定向当前页 —— 改动集小且账本完整时只重套受影响节点,不整页扫。
    const plan = await planCurrentPageTargeting(deps, targeting)
    if (plan) {
      await syncTargetedCurrentPage(
        doc,
        report,
        deps,
        pageName ?? "",
        plan,
        partial => onProgress?.({ pageName, pageIndex: 0, pageCount: 1, ...partial }),
        onWrite,
        timing
      )
      report.targeted = true
      report.pagesVisited = 1
      if (timing) {
        timing.totalMs = performance.now() - totalT0
        report.timing = timing
      }
      return finalizeReport(report)
    }

    await syncCurrentPage(doc, report, deps, pageName ?? "", partial =>
      onProgress?.({ pageName, pageIndex: 0, pageCount: 1, ...partial }), undefined, undefined, onWrite, undefined, undefined, timing
    )
    report.pagesVisited = 1
    if (timing) {
      timing.totalMs = performance.now() - totalT0
      report.timing = timing
    }
    return finalizeReport(report)
  }

  const pages = await deps.listPages()
  // 全站同步的派生索引数据:本次扫描到的全部绑定(逐页写入,最后整体替换)
  const scanBindings = new Map<string, Binding[]>()
  const scanControls = new Map<string, ControlBinding[]>()
  // P4:本次全站扫的节点页归属 —— 整页替换索引时一并写进账本
  const scanPages = new Map<string, string>()

  // P4:全站定向 —— 只扫「受影响节点所在页 ∪ 有待合流条目的页」,其余页跳过。
  const pagePlan = await planAllPagesTargeting(deps, targeting)

  return deps.withPreservedView(async () => {
    for (const [index, page] of pages.entries()) {
      onProgress?.({
        pageName: page.name,
        pageIndex: index,
        pageCount: pages.length,
        nodesScanned: report.nodesScanned,
        nodesUpdated: report.nodesUpdated,
        step: "switch",
        pageNodes: 0,
        pageDone: 0,
      })

      if (pagePlan && !pagePlan.pagesToVisit.has(page.id)) {
        // 定向跳过的页如实记下来 —— 不许把「没扫」说成「扫过且没变化」
        report.skippedPages ??= []
        report.skippedPages.push(page.name)
        continue
      }

      const tSwitch = deps.recordTiming ? performance.now() : 0
      const arrived = await deps.goToPage(page.id)
      if (timing) timing.switchMs += performance.now() - tSwitch
      if (!arrived) {
        // 切不过去就如实记下来,绝不假装同步过了
        report.pagesFailed.push(page.name)
        continue
      }

      report.pagesVisited++
      const beforeScanned = report.nodesScanned
      const beforeUpdated = report.nodesUpdated
      await syncCurrentPage(
        doc,
        report,
        deps,
        page.name,
        partial =>
          onProgress?.({
            pageName: page.name,
            pageIndex: index,
            pageCount: pages.length,
            ...partial,
          }),
        scanBindings,
        scanControls,
        onWrite,
        // 访问过的页都记下节点页归属:定向模式只记访问过的页(跳过的页
        // 进不了表,索引就不会声称没扫的页扫过);全扫时所有页都访问,归属表自然完整
        scanPages,
        page.id,
        timing
      )

      // / 跨页诊断:对照「readableFrames() 返回几个」vs
      // 「从当前页根递归取几个」vs「实际写成功几个」。
      // 起 readableFrames() 委托给 framesFromCurrentRoot(),两数必然相等;
      // 若未来有人把 readableFrames 改回 getNodesWithType,这里立刻能看出它俩分家 ——
      // 是「每页都扫同一批帧」这个 bug 的回归探针。
      // 只跑在 DEV —— 生产构建里 `import.meta.env.DEV` 恒为 false,整条被摇掉。
      if (deps.devDiagnostics && import.meta.env.DEV) {
        const [readable, fromRoot] = await Promise.all([
          framerAdapter.readableFrames(),
          framerAdapter.framesFromCurrentRoot(),
        ])
        report.pageFrameDiagnostics ??= []
        report.pageFrameDiagnostics.push({
          pageName: page.name,
          readableFramesCount: readable.length,
          fromRootCount: fromRoot.length,
          // nodesScanned 的增量 = syncCurrentPage 里本次扫描到的节点数
          actuallyProcessed: report.nodesScanned - beforeScanned,
          // nodesUpdated 的增量 = 真的写成功几个 —— 这是判读的第三个数
          actuallyWritten: report.nodesUpdated - beforeUpdated,
        })
      }
    }

    // 全站扫描**覆盖完整**才整体替换派生索引并写 fullScanAt。
    // 有页面切不过去 / 子树 / 节点数据读失败时，整体替换会把未证实的条目误删，
    // 所以这时保留旧索引，只把「没有推进」如实报给 UI。
    // P4:定向跳过的页同样不算覆盖完整 —— 整体替换会把没扫过的页的条目全删掉。
    if (
      report.pagesFailed.length === 0 &&
      report.incompletePages.length === 0 &&
      (report.skippedPages?.length ?? 0) === 0
    ) {
      // 归属表只收「本次真的访问过」的页:定向有跳过时上面已经不进这里;
      // 走到这说明覆盖完整,scanPages 就是全量
      deps.refreshIndex(scanBindings, scanControls, scanPages)
      report.indexUpdated = true
    }

    if (timing) {
      timing.totalMs = performance.now() - totalT0
      report.timing = timing
    }
    return finalizeReport(report)
  })
}

/**
 * P3:定向规划(当前页)。任何前提不满足 → null → 调用方全扫。
 * 账本读不到 / deps 没注入定向能力时同样 null —— 定向是优化,不是新语义。
 */
async function planCurrentPageTargeting(
  deps: SyncDeps,
  targeting: SyncTargetingInput | undefined
): Promise<CurrentPagePlan | null> {
  if (!targeting || !deps.readTargetingIndex || !deps.getNode) return null
  if (targeting.nonVariableChanges || targeting.changedVariableIds.length === 0) return null
  try {
    const index = await deps.readTargetingIndex()
    const currentPageId = await deps.currentPageId()
    return planCurrentPage(
      index,
      {
        changedVariableIds: targeting.changedVariableIds,
        nonVariableChanges: targeting.nonVariableChanges,
      },
      currentPageId,
      index.pending ?? []
    )
  } catch {
    // 账本读不出 → 不猜,全扫
    return null
  }
}

/** P4:定向规划(全站)。任何前提不满足 → null → 逐页全扫 */
async function planAllPagesTargeting(
  deps: SyncDeps,
  targeting: SyncTargetingInput | undefined
): Promise<AllPagesPlan | null> {
  if (!targeting || !deps.readTargetingIndex) return null
  if (targeting.nonVariableChanges || targeting.changedVariableIds.length === 0) return null
  try {
    const index = await deps.readTargetingIndex()
    return planAllPages(
      index,
      {
        changedVariableIds: targeting.changedVariableIds,
        nonVariableChanges: targeting.nonVariableChanges,
      },
      index.pending ?? []
    )
  } catch {
    return null
  }
}

/**
 * P3:定向同步当前页 —— 只重套受影响节点,不整页扫描。
 *
 * 语义对齐(和整页扫同规则):
 * · 先合流本页待合流条目,再读节点(节点集合来自账本归属表,
 * 规划层已保证「查不到归属的条目一律全扫」,这里不会漏);
 * · 写入路径还是 applyNodeBindings 那一份实现;
 * · 计数口径:scanned/bound/updated 按逻辑图层去重,和整页扫同一套。
 * 没扫的节点不计入 —— 「只碰受影响节点」要能在数字上看出来。
 */
async function syncTargetedCurrentPage(
  doc: CaliperDocument,
  report: SyncReport,
  deps: SyncDeps,
  pageName: string,
  plan: CurrentPagePlan,
  onProgress?: (
    partial: Pick<SyncProgress, "nodesScanned" | "nodesUpdated" | "step" | "pageNodes" | "pageDone">
  ) => void,
  onWrite?: (notice: CanvasWriteNotice) => void,
  timing?: SyncTiming
): Promise<void> {
  const { pageNodes, pageTargets } = plan
  const progress = (step: SyncProgress["step"], pageDone: number) =>
    onProgress?.({
      nodesScanned: report.nodesScanned,
      nodesUpdated: report.nodesUpdated,
      step,
      pageNodes: pageTargets.size,
      pageDone,
    })

  progress("merge", 0)
  if (pageNodes.size > 0) {
    const tMerge = deps.recordTiming ? performance.now() : 0
    try {
      const merged = await deps.mergePending(pageNodes)
      report.pendingApplied += merged.applied
      report.pendingKept += Math.max(0, merged.attempted - merged.applied - merged.dropped)
      report.pendingFailed += merged.failed.length
      if (merged.failed.length > 0) markPageIncomplete(report, pageName)
    } catch {
      report.pendingFailed++
      markPageIncomplete(report, pageName)
    }
    if (timing) timing.mergeMs += performance.now() - tMerge
  }

  progress("scan", 0)
  // 计数按逻辑图层去重 —— 和整页扫同一口径(配对表有缓存,不额外往返)
  const { map } = await deps.getPairingMap()
  const index = createLogicalIndex(map)
  const boundLayers = new Set<string>()
  const updatedLayers = new Set<string>()
  const errorLayers = new Set<string>()
  const unresolvedSeen = new Set<string>()
  const skippedLayers = new Set<string>()

  let done = 0
  for (const nodeId of pageTargets) {
    const logical = index.keyOf(nodeId)
    const tRead = deps.recordTiming ? performance.now() : 0
    try {
      const node = await deps.getNode!(nodeId)
      if (!node) {
        // 取不到(已删 / 够不着)—— 不报错不计数,账本条目由合流层处置
        done++
        progress("scan", done)
        continue
      }
      const data = await deps.readNodeData(node)
      if (timing) timing.readMs += performance.now() - tRead
      // 读成功就计入 scanned(和整页扫同一口径:apply 失败也计)
      report.nodesScanned++

      const controls = data.controls ?? []
      if (controls.length > 0) boundLayers.add(logical)
      const bindings = data.bindings
      if (bindings.length > 0) {
        boundLayers.add(logical)
        try {
          const tWrite = deps.recordTiming ? performance.now() : 0
          const result = await applyNodeBindings(doc, node, bindings, onWrite, deps.applyAdapter)
          for (const item of result.unresolved) {
            const key = `${logical}:${item.reason}`
            if (!unresolvedSeen.has(key)) {
              unresolvedSeen.add(key)
              report.unresolved.push(item)
            }
          }
          if (result.updated) updatedLayers.add(logical)
          if (timing) timing.writeMs += performance.now() - tWrite
        } catch (e) {
          if (e instanceof framerAdapter.CaliperError && e.code === "err.bindingTooLarge") {
            skippedLayers.add(logical)
          } else if (!errorLayers.has(logical)) {
            errorLayers.add(logical)
            report.errors.push({ nodeId, message: reasonOf(e) })
          }
        }
      }
    } catch (e) {
      if (timing) timing.readMs += performance.now() - tRead
      // 读失败 ≠ 节点没有数据:如实报,这页不算完整
      report.nodesUnreadable++
      markPageIncomplete(report, pageName)
      if (!errorLayers.has(logical)) {
        errorLayers.add(logical)
        report.errors.push({ nodeId, message: reasonOf(e) })
      }
    }
    done++
    progress("scan", done)
  }

  progress("finish", done)
  report.nodesBound += boundLayers.size
  report.nodesUpdated += updatedLayers.size
  report.skippedTooLarge += skippedLayers.size
}

async function currentPageName(deps: SyncDeps = realSyncDeps()): Promise<string | null> {
  const id = await deps.currentPageId()
  const pages = await deps.listPages()
  return pages.find(p => p.id === id)?.name ?? null
}

// ─────────────────────────────────────────────────────────────
// Find Usage
// ─────────────────────────────────────────────────────────────

export interface Usage {
  nodeId: string
  nodeName: string
  pageName: string
  /** 这个节点上引用该 variable 的绑定 */
  bindings: { property: string; slot: string }[]
  /** 在当前页面上 —— 只有这种才能点击跳转 */
  reachable: boolean
}

/**
 * 找出所有引用某个 variable 的节点。
 *
 * P8 实测全扫只要 66ms,所以不做索引缓存,每次直接扫。
 *
 * `all-pages` 同样要逐页切换 —— 这是唯一能看到其它页面节点的办法。
 */
export async function findUsage(
  variableId: string,
  scope: SyncScope
): Promise<{ usages: Usage[]; pagesFailed: string[] }> {
  const usages: Usage[] = []
  const pagesFailed: string[] = []

  async function scanCurrentPage(pageName: string): Promise<void> {
    for (const frame of await framerAdapter.framesFromCurrentRoot()) {
      const bindings = await framerAdapter.readBindings(frame)
      // 字面量槽不引用 variable —— 不计入某个 variable 的使用
      const matching = bindings.filter(b => isVariableBinding(b) && b.variable === variableId)
      if (matching.length === 0) continue

      usages.push({
        nodeId: frame.id,
        nodeName: framerAdapter.nodeName(frame),
        pageName,
        bindings: matching.map(b => ({ property: b.property, slot: String(b.slot) })),
        reachable: true,
      })
    }
  }

  if (scope === "current-page") {
    await scanCurrentPage((await currentPageName()) ?? "")
    return { usages, pagesFailed }
  }

  const pages = await framerAdapter.listPages()

  await framerAdapter.withPreservedView(async () => {
    for (const page of pages) {
      if (!(await framerAdapter.goToPage(page.id))) {
        pagesFailed.push(page.name)
        continue
      }
      await scanCurrentPage(page.name)
    }
  })

  // 扫完切回原页面后,别的页面上的节点就又寻址不到了。
  // 如实标注,UI 不该给它们做「点击跳转」。
  const nowPageId = await framerAdapter.currentPageId()
  const nowPageName = pages.find(p => p.id === nowPageId)?.name

  return {
    usages: usages.map(u => ({ ...u, reachable: u.pageName === nowPageName })),
    pagesFailed,
  }
}

/**
 * 每个 variable 在当前页被几个图层引用 —— 一遍扫完,不逐 variable 调 findUsage。
 *
 * 口径:一个图层对同一个 variable 只计一次(四条边绑同一个 variable 也算 1 处使用)。
 * 只算当前页 —— 跨页必须逐页 navigateTo,为 UI 上「N uses」这个数字逐页跳不值得;
 * 作用域由 UI 文案写明(和 O11 的 `· Desktop` 同一个道理)。
 */
export async function countUsageOnPage(
  variables: readonly { id: string }[]
): Promise<Map<string, number>> {
  const ids = new Set(variables.map(t => t.id))
  if (ids.size === 0) return new Map()

  // 按逻辑图层计 —— 同一图层跨断点的副本算 1
  const { map } = await framerAdapter.getPairingMap()
  const frames: { nodeId: string; variables: string[] }[] = []
  for (const frame of await framerAdapter.framesFromCurrentRoot()) {
    const bindings = await framerAdapter.readBindings(frame)
    frames.push({
      nodeId: frame.id,
      variables: bindings
        // 字面量槽不引用 variable —— 不计入「N uses」
        .filter(isVariableBinding)
        .map(b => b.variable)
        .filter(v => ids.has(v)),
    })
  }
  return countUsageFromFrames(frames, map)
}

/**
 * 当前页有多少个**逻辑图层**有绑定指向**已删除**的 variable(孤儿绑定)。
 *
 * 从「按 slot 计」改成按逻辑图层计 —— 一个图层四条边都指向已删除 variable 只算 1。
 * Library 顶部 banner 的数字来源 —— 只在数字 > 0 时才显示 banner。
 */
export async function countUnresolvedOnPage(
  variableIds: readonly string[]
): Promise<number> {
  const valid = new Set(variableIds)
  const { map } = await framerAdapter.getPairingMap()
  const frames: { nodeId: string; matched: boolean }[] = []
  for (const frame of await framerAdapter.framesFromCurrentRoot()) {
    const bindings = await framerAdapter.readBindings(frame)
    // 字面量槽不是「指向已删除 variable 的孤儿」—— 只有 variable 引用才算
    frames.push({
      nodeId: frame.id,
      matched: bindings.some(b => isVariableBinding(b) && !valid.has(b.variable)),
    })
  }
  return countLayersWhere(frames, map)
}

/**
 * 当前页有多少个**逻辑图层**套了某个预设(节点 plugin data 的 caliper.preset)。
 *
 * 删除预设的确认弹窗要用它当影响面数字;和 countUsageOnPage 同一遍历模式。
 */
export async function countPresetUsageOnPage(presetId: string): Promise<number> {
  const { map } = await framerAdapter.getPairingMap()
  const frames: { nodeId: string; matched: boolean }[] = []
  for (const frame of await framerAdapter.framesFromCurrentRoot()) {
    frames.push({ nodeId: frame.id, matched: (await framerAdapter.readPresetId(frame)) === presetId })
  }
  return countLayersWhere(frames, map)
}

/**
 * 当前页有多少个**逻辑图层**的绑定指向某个**已退休**的 id。
 *
 * 撞名对话的「{n} layers on this page still point to it」数字来源。
 * 从「按 slot 计」改成按逻辑图层计(同一图层四条边都指向它只算 1)。
 * 只算当前页 —— `on this page` 的字面必须保留(诚实作用域,规格-删除交互 )。
 */
export async function countOrphansForVariableOnPage(variableId: string): Promise<number> {
  const { map } = await framerAdapter.getPairingMap()
  const frames: { nodeId: string; matched: boolean }[] = []
  for (const frame of await framerAdapter.framesFromCurrentRoot()) {
    const bindings = await framerAdapter.readBindings(frame)
    // 字面量槽不指向任何 variable id
    frames.push({
      nodeId: frame.id,
      matched: bindings.some(b => isVariableBinding(b) && b.variable === variableId),
    })
  }
  return countLayersWhere(frames, map)
}

/**
 * 其它页(不含当前页)还有多少个**逻辑图层**套着某个预设。
 *
 * 删 preset 后提示「跑 Sync site 清理」的数字来源 —— 和 Sync site 同一个
 * 逐页 navigateTo 遍历 + withPreservedView(跑完回原位),不另造全站入口。
 *
 * 配对只在同一页内成立 —— 每一页各自用自己的配对表计数,再相加。
 */
export async function countPresetUsageOnOtherPages(presetId: string): Promise<number> {
  const currentId = await framerAdapter.currentPageId()
  let n = 0
  await framerAdapter.withPreservedView(async () => {
    for (const page of await framerAdapter.listPages()) {
      if (page.id === currentId) continue
      if (!(await framerAdapter.goToPage(page.id))) continue
      const { map } = await framerAdapter.getPairingMap()
      const frames: { nodeId: string; matched: boolean }[] = []
      for (const frame of await framerAdapter.framesFromCurrentRoot()) {
        frames.push({ nodeId: frame.id, matched: (await framerAdapter.readPresetId(frame)) === presetId })
      }
      n += countLayersWhere(frames, map)
    }
  })
  return n
}

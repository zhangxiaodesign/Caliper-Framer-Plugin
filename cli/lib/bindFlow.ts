/**
 * 第 3c 期:`bind` / `unbind` 的编排 —— 读快照 → 算计划 → 留底 → 写账本 → 写画布。
 *
 * 写顺序按规格(之一 规则 2):**先写待合流条目,再写画布 px**。
 * 画布写失败不丢绑定:条目还在账本里,面板打开后会合流并重算。
 *
 * 所有写入都遵守 3b 的规则:写前比对期望原文 / 原值,写后读回,失败不重写。
 */

import { buildPairingMap, pairedNodeIds } from "../../src/core/breakpointOriginalPairing.ts"
import {
  parseBindingIndex,
  pendingEntryKey,
  serializeBindingIndex,
  setPendingBindings,
  type BindingIndex,
} from "../../src/core/bindingIndex.ts"
import type { FusedProperty } from "../../src/core/cssValue.ts"
import { anchorBindableAt } from "../../src/core/anchor.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { STORAGE_KEYS } from "../../src/core/types.ts"
import { sizePlanSnapshot } from "../../src/core/size.ts"
import type { StickyParentLayout } from "../../src/core/sticky.ts"
import { parse as parseDocument, type ParseStatus } from "../../src/storage/serialize.ts"
import type { CanvasValues, RawNode, RawSnapshot } from "./scripts.ts"
import { buildSnapshotScript, parseSnapshot } from "./scripts.ts"
import { buildPairingScript, buildCanvasWriteScript, parseCanvasWrite, parsePairing } from "./bindScripts.ts"
import {
  bindOperationLabel,
  buildBindPlan,
  indexedVariableAt,
  parseBindTarget,
  type BindPlan,
  type PlannedCanvasWrite,
} from "./bind.ts"
import { buildControlBindPlan } from "./controlPlan.ts"
import {
  buildControlReadScript,
  buildControlWriteScript,
  parseControlRead,
  parseControlWrite,
  type ControlNodeRecord,
  type ControlWriteItem,
} from "./controlScripts.ts"
import { CliError } from "./errors.ts"
import type { ErrorCode } from "./errors.ts"
import type { CliDeps, SessionInfo } from "./framer.ts"
import {
  CONTROL_HISTORY_FILE,
  HISTORY_FILE,
  appendBatch,
  emptyHistory,
  findBatch,
  newBatchId,
  parseHistory,
  serializeHistory,
  type BatchRecord,
  type BindingSnapshot,
} from "./history.ts"
import {
  buildOffpageWriteProgram,
  offpageBindNodes,
  type OffpageSnapshot,
} from "./offpage.ts"
import { appendHistorySafely, readProjectFileStrict, writeLedger } from "./ledgerWrite.ts"

export interface BindRequest {
  action: "bind" | "unbind"
  nodeId: string
  target: string
  variableId: string | null
}

export interface BindNodeView {
  id: string
  name: string
  breakpointName: string | null
  values: CanvasValues
  isReplica?: boolean
  framerVariables?: readonly FusedProperty[]
  /** 原生 position —— sticky 只对在流里的图层开放 */
  position?: string | null
  /**
   * 父级布局读数 —— 单列提示要看。没有这个字段 = 快照读不到
   * (例如 off-page 快照),check 记 `stickyParentUnknown`,不猜。
   */
  parentLayout?: StickyParentLayout | null
}

export interface CanvasItemView {
  nodeId: string
  name: string
  breakpointName: string | null
  breakpointId: string | null
  property: string
  /** grid / size / anchor / control 专用:写的是哪一个分量或控件 key */
  slot?: string
  from: string | null
  to: string | null
  px: number | null
  status: "write" | "unchanged"
  /** 控件专用：计划时读到的类型（写时改型就拒绝） */
  controlType?: string
  /** 第 4c 期:这一笔由 MCP 程序写,不是插件 API */
  offpage?: boolean
}

export interface BindWork {
  request: BindRequest
  batchId: string
  at: string
  /** 固定属性名，或 `"control"` */
  property: string
  slot: string
  variableId: string | null
  variableName: string | null
  target: BindNodeView
  /** 同一逻辑图层、这次一起写的节点(含主动节点) */
  copies: BindNodeView[]
  plan: BindPlan
  /** 真正改变了内容的待合流条目数(变量不同才计) */
  effectivePending: number
  /** 真正要写画布的节点数 */
  effectiveCanvas: number
  index: BindingIndex
  indexContent: string | null
  nextIndexContent: string
  /** 控件账本（CaliperControls.ts）原文；固定属性批次为 null */
  controlIndexContent: string | null
  /** 这一批是不是控件批次（文件可能还不存在，不能只看 content 是否为 null） */
  controlBatch: boolean
  nextControlIndexContent: string | null
  /** 这一批的留底写到哪个历史文件 */
  historyFileName: string
  historyContent: string | null
  /** 第 8 期:historyContent 是真读来的(false = 调用方统一留底,这里没读) */
  historyRead: boolean
  history: BatchRecord
  nextHistoryContent: string
  /** 第 4c 期:目标在组件 / 模板 / 其它页,画布写走 MCP 程序 */
  offpage?: {
    snapshotPath: string | null
    nodeIds: string[]
  }
}

function snapshotFor(deps: CliDeps, session: SessionInfo, nodeIds: readonly string[]): Promise<RawSnapshot> {
  return deps.exec(session.id, buildSnapshotScript(nodeIds)).then(parseSnapshot)
}

/** 读不到快照的副本名字 —— 报告里点名用 */
function restSnapshotName(snapshot: RawSnapshot, nodeId: string): string {
  return snapshot.nodes[nodeId]?.name ?? nodeId
}

function nodeView(nodeId: string, node: RawNode | undefined): BindNodeView | null {
  if (!node || !node.exists || node.values === undefined || node.values === null) return null
  return {
    id: nodeId,
    name: node.name ?? nodeId,
    breakpointName: node.breakpointName ?? null,
    values: node.values,
    isReplica: node.isReplica === true,
    position: node.position ?? null,
    ...(node.parentLayout !== undefined ? { parentLayout: node.parentLayout } : {}),
    ...(node.framerVariables && node.framerVariables.length > 0
      ? { framerVariables: node.framerVariables }
      : {}),
  }
}

function withCanvasOverrides(
  node: BindNodeView,
  overrides: ReadonlyMap<string, string> | undefined
): BindNodeView {
  if (!overrides || overrides.size === 0) return node
  const values = { ...node.values }
  for (const property of ["padding", "gap", "borderRadius", "sticky"] as const) {
    const next = overrides.get(`${node.id}\u0000${property}`)
    if (next !== undefined) values[property] = next
  }
  // size:六个分量各有自己的值,覆盖键必须带分量
  const sizeOverrides = [...overrides.entries()].filter(([key]) => key.startsWith(`${node.id}\u0000size\u0000`))
  if (sizeOverrides.length > 0) {
    const size = {
      ...(values.sizeState ?? {
        parentIsStack: false,
        width: null,
        height: null,
        maxWidth: null,
        minWidth: null,
        maxHeight: null,
        minHeight: null,
      }),
    }
    for (const [key, value] of sizeOverrides) {
      const slot = key.slice(key.lastIndexOf("\u0000") + 1)
      size[slot as "width" | "height" | "maxWidth" | "minWidth" | "maxHeight" | "minHeight"] = value
    }
    values.sizeState = size
  }
  // anchor:每条 pin 各有自己的值,覆盖键必须带分量
  const anchorOverrides = [...overrides.entries()].filter(([key]) => key.startsWith(`${node.id}\u0000anchor\u0000`))
  if (anchorOverrides.length > 0) {
    const anchor = {
      ...(values.anchorState ?? { top: null, right: null, bottom: null, left: null }),
    }
    for (const [key, value] of anchorOverrides) {
      const slot = key.slice(key.lastIndexOf("\u0000") + 1)
      anchor[slot as "top" | "right" | "bottom" | "left"] = value
    }
    values.anchorState = anchor
  }
  // grid:每个分量各有自己的值,覆盖键必须带分量
  const gridOverrides = [...overrides.entries()].filter(([key]) => key.startsWith(`${node.id}\u0000grid\u0000`))
  if (gridOverrides.length > 0) {
    const grid = { ...(values.gridState ?? { layout: null, columnCount: null, columnWidthType: null, columnWidth: null, columnMinWidth: null, rowHeightType: null, rowHeight: null }) }
    for (const [key, value] of gridOverrides) {
      const slot = key.slice(key.lastIndexOf("\u0000") + 1)
      if (slot === "columns") grid.columnCount = Number(value)
      else if (slot === "columnWidth") grid.columnWidth = Number(value)
      else if (slot === "columnMinWidth") grid.columnMinWidth = Number(value)
      else if (slot === "rowHeight") grid.rowHeight = Number(value)
    }
    values.gridState = grid
  }
  return { ...node, values }
}

function materialise(work: {
  plan: BindPlan
  copies: readonly BindNodeView[]
  offpage?: { nodeIds: readonly string[] }
}): CanvasItemView[] {
  const byNode = new Map(work.copies.map(copy => [copy.id, copy]))
  const offpage = new Set(work.offpage?.nodeIds ?? [])
  return work.plan.canvas.map(item => ({
    nodeId: item.nodeId,
    name: byNode.get(item.nodeId)?.name ?? item.name,
    breakpointName: item.breakpointName,
    breakpointId: item.breakpointId,
    property: item.property,
    ...(item.slot !== undefined ? { slot: item.slot } : {}),
    from: item.current,
    to: item.next,
    px: item.px,
    status: item.next === null ? ("unchanged" as const) : ("write" as const),
    ...(item.controlType !== undefined ? { controlType: item.controlType } : {}),
    ...(offpage.has(item.nodeId) ? { offpage: true as const } : {}),
  }))
}

/**
 * 一批绑定操作的留底(纯函数)。
 *
 * 画布前/后值按「节点 + 属性」取 —— 同一图层在同一批里绑多个属性时
 * (如 `gap.vertical` + `padding.top`),只按节点找会拿到别的属性的值。
 */
export function bindingSnapshotsFor(
  plan: BindPlan,
  index: BindingIndex,
  offpageIds: ReadonlySet<string> = new Set()
): BindingSnapshot[] {
  return plan.pending.map(entry => {
    const previous = (index.pending ?? []).find(
      candidate => pendingEntryKey(candidate) === pendingEntryKey(entry)
    )
    const matchesCanvas = (item: PlannedCanvasWrite): boolean =>
      item.nodeId === entry.nodeId &&
      item.property === entry.property &&
      (entry.property === "grid" ||
      entry.property === "size" ||
      entry.property === "anchor" ||
      entry.property === "control"
        ? item.slot === entry.slot
        : true)
    // P1:控件副本 same-as-main 跳写不在 canvas 里，但在 historyCanvas 里 ——
    // 留底必须覆盖逻辑组每个副本，撤销才能逐副本恢复（或点名继承限制）。
    const canvas = plan.canvas.find(matchesCanvas) ?? plan.historyCanvas?.find(matchesCanvas)
    // 锚点:副本这条边原来继承主图层(主图层同一分量有 pin)→ 撤销写回继承,不写显式 pin。
    // 和 size 的 sizeIsCopy / sizePrimary 同一口径;off-page 走 MCP,不在这里判(BRIEF 4)。
    const mainNodeId = canvas?.mainNodeId
    const anchorInherited =
      entry.property === "anchor" &&
      mainNodeId !== undefined &&
      plan.canvas.some(
        item =>
          item.nodeId === mainNodeId &&
          item.property === "anchor" &&
          item.slot === entry.slot &&
          item.current !== null
      )
    return {
      nodeId: entry.nodeId,
      property: entry.property,
      slot: entry.slot,
      beforeVariable: indexedVariableAt(index, entry.nodeId, entry.property, entry.slot),
      afterVariable: entry.variable,
      beforePending: previous ?? null,
      afterPending: entry,
      // size 的「不限制」在留底里写 "off"(和计划同一口径,不留 null)
      canvasBefore: canvas && entry.property === "size" ? sizePlanSnapshot(canvas.current) : (canvas?.current ?? null),
      canvasAfter: canvas && entry.property === "size" ? sizePlanSnapshot(canvas.next) : (canvas?.next ?? null),
      ...(anchorInherited && !offpageIds.has(entry.nodeId) ? { anchorInherited: true as const } : {}),
      ...(entry.property === "control" && canvas?.controlSameAsMain === true
        ? { controlSameAsMain: true as const }
        : {}),
      ...(entry.property === "control" &&
      (canvas?.controlType === "number" || canvas?.controlType === "padding")
        ? { controlType: canvas.controlType }
        : {}),
      ...(offpageIds.has(entry.nodeId) ? { offpage: true as const } : {}),
    }
  })
}

async function readCodeFile(deps: CliDeps, session: SessionInfo, fileName: string): Promise<string | null> {
  // 第 8 期:和账本写入共用同一个「严格读」,读失败不静默当空文件
  const { content } = await readProjectFileStrict(deps, session.id, fileName)
  return content
}

export interface CollectedLayer {
  /** 主动节点(off-page 时来自 MCP 快照) */
  target: BindNodeView
  /** 同一逻辑图层的全部断点副本(含主动节点) */
  copies: BindNodeView[]
  /** 画布值读不到的副本 —— 不写,但报告里点名(不静默丢掉) */
  unreadable: { id: string; name: string }[]
  offpageNodeIds: Set<string>
  offpagePath: string | null
  /** 同一次快照里读到的库文件和索引原文 */
  documentContent: string | null
  indexContent: string | null
}

/**
 * 按 nodeId 收集同一逻辑图层的全部断点副本和画布值(只读)。
 *
 * 页面图层:`snapshotFor` + 断点配对(和面板同一套规则);组件 / 模板 / 其它页:
 * 用 MCP 快照。`bind` 和 `check` 共用这一段,免得两处各写一遍配对和 off-page 判定。
 */
export async function collectLayerCopies(input: {
  deps: CliDeps
  session: SessionInfo
  projectId: string
  nodeId: string
  offpageSnapshot?: OffpageSnapshot | null
  offpageSnapshotPath?: string | null
}): Promise<CollectedLayer> {
  const snapshot = await snapshotFor(input.deps, input.session, [input.nodeId])
  let target = nodeView(input.nodeId, snapshot.nodes[input.nodeId])
  let copies: BindNodeView[] = []
  const unreadable: { id: string; name: string }[] = []
  let offpageNodeIds: Set<string> = new Set()
  let offpagePath: string | null = null

  if (!target) {
    const raw = snapshot.nodes[input.nodeId]
    if (raw?.offPage && input.offpageSnapshot) {
      // 第 4c 期:副本列表和原值来自 MCP 快照;计算仍走 buildBindPlan
      const views = offpageBindNodes(input.offpageSnapshot, input.nodeId)
      offpageNodeIds = new Set(views.map(view => view.id))
      offpagePath = input.offpageSnapshotPath ?? null
      copies = views.map(view => ({
        id: view.id,
        name: view.name,
        breakpointName: view.breakpointName,
        values: view.values,
        isReplica: view.isReplica,
        position: view.position,
        ...(view.framerVariables.length > 0 ? { framerVariables: view.framerVariables } : {}),
      }))
      const found = copies.find(copy => copy.id === input.nodeId) ?? copies[0]
      if (!found) {
        throw new CliError(
          "SNAPSHOT_INVALID",
          `The snapshot has no copies for ${input.nodeId}`,
          `Run \`caliper offpage snapshot ${input.nodeId} --project ${input.projectId}\` again.`
        )
      }
      target = found
    } else if (raw?.offPage) {
      throw new CliError(
        "NODE_OFF_PAGE",
        `${raw.name ?? input.nodeId} is inside a component or page template, and Framer's Server API cannot address it from the open canvas.`,
        `Run \`caliper offpage snapshot ${input.nodeId} --project ${input.projectId}\`, run that program in the Framer MCP, then pass the saved result with --offpage-snapshot <file>.`
      )
    } else {
      throw new CliError(
        "NODE_NOT_FOUND",
        raw && !raw.exists
          ? `Node ${input.nodeId} does not exist in this project.`
          : `Node ${input.nodeId} cannot be bound: it has no padding / gap / borderRadius.`,
        "Pick a Frame on the current page; run `caliper bindings get <nodeId>` to check."
      )
    }
  } else {
    // 同一逻辑图层的全部断点副本(和面板同一套配对规则)
    const pairing = parsePairing(
      await input.deps.exec(input.session.id, buildPairingScript(input.nodeId))
    )
    const descriptor = pairing.nodes.find(node => node.id === input.nodeId)
    if (!descriptor) {
      throw new CliError(
        "NODE_NOT_FOUND",
        `Node ${input.nodeId} was not found in the current page's layer list.`,
        "Switch Framer to the page that contains this layer, then retry."
      )
    }
    const copyIds = pairedNodeIds(descriptor, buildPairingMap(pairing.nodes))
    const restIds = copyIds.filter(id => id !== input.nodeId)
    const restSnapshot = restIds.length > 0 ? await snapshotFor(input.deps, input.session, restIds) : snapshot

    copies = [target]
    for (const id of restIds) {
      const view = nodeView(id, restSnapshot.nodes[id])
      if (view) copies.push(view)
      else {
        // 读不到画布值的副本不能被静默丢掉:不写它,但要在报告里点名
        unreadable.push({ id, name: restSnapshotName(snapshot, id) })
      }
    }
  }

  return {
    target,
    copies,
    unreadable,
    offpageNodeIds,
    offpagePath,
    documentContent: snapshot.document,
    indexContent: snapshot.index,
  }
}

/**
 * 准备一次绑定:读快照 / 配对 / 算计划 / 组装留底与新账本。
 *
 * 只读 —— 不写任何东西。`applyBind()` 才落盘。
 */
export async function prepareBind(input: {
  deps: CliDeps
  session: SessionInfo
  projectId: string
  request: BindRequest
  /** 计划里多个操作共用一批:外部传同一个批次 id / 时间 */
  batchId?: string
  at?: string
  /** false = 由调用方统一留底(apply 计划),不再单独读历史文件 */
  withHistory?: boolean
  /** apply 计划:变量改动已经算完的文档 —— 画布值按改后的解析值写 */
  doc?: CaliperDocument
  /**
   * 第 4a 期 E.3:同一批里先写的画布值(按「节点 + 属性」记)。
   * 同一属性的第二个分量要以第一笔写后的值为基准,否则会把第一笔覆盖掉。
   */
  canvasOverrides?: ReadonlyMap<string, string>
  /**
   * 第 4c 期:目标在组件 / 模板 / 其它页时,CLI 用这份由 MCP 程序读回的快照
   * 算计划(和页面图层同一套计算),画布写改成给 MCP 的程序。
   */
  offpageSnapshot?: OffpageSnapshot | null
  /** 写进报告,告诉人这份快照来自哪个文件 */
  offpageSnapshotPath?: string | null
  now?: () => Date
  rand?: () => number
}): Promise<BindWork> {
  const { request } = input
  const parsedTarget = parseBindTarget(request.target)
  if (parsedTarget.kind === "control") {
    return prepareControlBind({ ...input, controlKey: parsedTarget.controlKey })
  }
  const { property, slot } = parsedTarget
  const now = input.now ?? (() => new Date())
  const at = input.at ?? now().toISOString()
  const batchId = input.batchId ?? newBatchId(now().getTime(), input.rand)

  const collected = await collectLayerCopies({
    deps: input.deps,
    session: input.session,
    projectId: input.projectId,
    nodeId: request.nodeId,
    offpageSnapshot: input.offpageSnapshot ?? null,
    offpageSnapshotPath: input.offpageSnapshotPath ?? null,
  })
  const target = collected.target
  const copies = collected.copies
  // BRIEF B:锚点只对绝对定位 / 固定定位开放 —— bind 直接给出清楚的错误,
  // 不是「试运行里默默跳过」。sync 仍按逐断点跳过并点名(图层可能后来改成在流里)。
  if (property === "anchor" && input.request.variableId !== null && !anchorBindableAt(target.position)) {
    throw new CliError(
      "ANCHOR_NOT_POSITIONED",
      `${target.name} (${target.id}) is ${target.position ?? "not positioned"}; anchors only work on absolute or fixed layers`,
      "Set the layer to Absolute or Fixed in Framer, or bind a property that applies in the flow."
    )
  }
  const plannedCopies = copies.map(copy => withCanvasOverrides(copy, input.canvasOverrides))

  const document = input.doc ?? readLibraryDoc(collected.documentContent)
  const index = parseBindingIndex(collected.indexContent, "0.0.0-cli")
  const plan = buildBindPlan({
    doc: document,
    index,
    nodes: plannedCopies.map(copy => ({
      id: copy.id,
      name: copy.name,
      breakpointName: copy.breakpointName,
      values: copy.values,
      isReplica: copy.isReplica,
      position: copy.position,
      ...(copy.framerVariables ? { framerVariables: copy.framerVariables } : {}),
    })),
    property,
    slot,
    variableId: request.variableId,
    batchId,
    at,
  })

  for (const copy of collected.unreadable) {
    plan.skipped.push({
      nodeId: copy.id,
      name: copy.name,
      breakpointName: null,
      reason: "the canvas values could not be read; this copy was left alone",
    })
  }

  const variableName =
    request.variableId === null
      ? null
      : (document.variables.find(variable => variable.id === request.variableId)?.name ?? null)

  const nextIndex = setPendingBindings(index, plan.pending, at)
  const nextIndexContent = serializeBindingIndex(nextIndex)

  const existingPending = new Map((index.pending ?? []).map(entry => [pendingEntryKey(entry), entry]))
  const effectivePending = plan.pending.filter(
    entry => existingPending.get(pendingEntryKey(entry))?.variable !== entry.variable
  ).length
  const effectiveCanvas = plan.canvas.filter(item => item.next !== null).length

  // 留底:写之前先读现有历史文件(只读 exec);读不懂就中止 —— 不能覆盖别人的历史
  const withHistory = input.withHistory !== false
  const historyContent = withHistory
    ? await readCodeFile(input.deps, input.session, HISTORY_FILE)
    : null
  const history = withHistory && historyContent !== null ? parseHistory(historyContent) : emptyHistory()

  const offpage =
    collected.offpageNodeIds.size > 0
      ? { snapshotPath: collected.offpagePath, nodeIds: [...collected.offpageNodeIds] }
      : undefined
  const bindings: BindingSnapshot[] = bindingSnapshotsFor(plan, index, collected.offpageNodeIds)

  const record: BatchRecord = {
    version: 1,
    batchId,
    projectId: input.projectId,
    createdAt: at,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [
      bindOperationLabel({
        action: request.action,
        nodeId: request.nodeId,
        property,
        slot,
        variableId: request.variableId,
      }),
    ],
    ...(bindings.length > 0 ? { bindings } : {}),
  }
  const appended = appendBatch(history, record, { updatedAt: at })

  return {
    request,
    batchId,
    at,
    property,
    slot,
    variableId: request.variableId,
    variableName,
    target,
    copies,
    plan,
    effectivePending,
    effectiveCanvas,
    index,
    indexContent: collected.indexContent,
    nextIndexContent,
    controlIndexContent: null,
    nextControlIndexContent: null,
    controlBatch: false,
    historyFileName: HISTORY_FILE,
    historyContent,
    historyRead: withHistory,
    history: record,
    nextHistoryContent: serializeHistory(appended.history),
    ...(offpage ? { offpage } : {}),
  }
}

/**
 * 控件绑定的准备：只读库 / 索引 + 全部组件实例，算计划、留底、新账本。
 *
 * 不走固定属性的 `collectLayerCopies`：控件在 ComponentInstanceNode 上，
 * `getNode` 对非当前页实例拿不到，必须用 `getNodesWithType` 的专用脚本。
 */
async function prepareControlBind(
  input: Parameters<typeof prepareBind>[0] & { controlKey: string }
): Promise<BindWork> {
  const { request, controlKey } = input
  const now = input.now ?? (() => new Date())
  const at = input.at ?? now().toISOString()
  const batchId = input.batchId ?? newBatchId(now().getTime(), input.rand)

  const snapshot = await snapshotFor(input.deps, input.session, [])
  const document = input.doc ?? readLibraryDoc(snapshot.document)
  // 控件账本是独立 code file（旧版 CLI/面板不会重写它）。
  const controlIndexContent = await readCodeFile(
    input.deps,
    input.session,
    STORAGE_KEYS.controlLedgerFile
  )
  const index = parseBindingIndex(controlIndexContent, "0.0.0-cli")
  const read = parseControlRead(
    await input.deps.exec(input.session.id, buildControlReadScript())
  )
  const records: ControlNodeRecord[] = Object.values(read.instances).map(record => {
    if (!input.canvasOverrides) return record
    const control = record.controls[controlKey]
    const override = input.canvasOverrides.get(`${record.id}\u0000control\u0000${controlKey}`)
    if (!control || override === undefined) return record
    const numeric = control.type === "number" ? Number(override) : override
    return {
      ...record,
      controls: { ...record.controls, [controlKey]: { ...control, value: numeric } },
    }
  })
  if (read.errors.length > 0) {
    throw new CliError(
      "EXEC_FAILED",
      `Could not read component instances: ${read.errors.join("; ")}`,
      "This is a read failure, not an empty result. Check that Framer has the project open, then run the same command again."
    )
  }
  const targetRecord = records.find(record => record.id === request.nodeId)
  if (!targetRecord || !targetRecord.exists) {
    throw new CliError(
      "NODE_NOT_FOUND",
      `Component instance ${request.nodeId} was not found in this project.`,
      "Pass a component instance node id; `control.<key>` only works on ComponentInstanceNode."
    )
  }
  const plan = buildControlBindPlan({
    doc: document,
    index,
    records,
    targetId: request.nodeId,
    controlKey,
    variableId: request.variableId,
    batchId,
    at,
  })

  const variableName =
    request.variableId === null
      ? null
      : (document.variables.find(variable => variable.id === request.variableId)?.name ?? null)

  const nextIndex = setPendingBindings(index, plan.pending, at)
  const nextIndexContent = serializeBindingIndex(nextIndex)

  const existingPending = new Map((index.pending ?? []).map(entry => [pendingEntryKey(entry), entry]))
  const effectivePending = plan.pending.filter(
    entry => existingPending.get(pendingEntryKey(entry))?.variable !== entry.variable
  ).length
  const effectiveCanvas = plan.canvas.filter(item => item.next !== null).length

  const withHistory = input.withHistory !== false
  const historyContent = withHistory
    ? await readCodeFile(input.deps, input.session, CONTROL_HISTORY_FILE)
    : null
  const history = withHistory && historyContent !== null ? parseHistory(historyContent) : emptyHistory()
  const bindings: BindingSnapshot[] = bindingSnapshotsFor(plan, index)

  const record: BatchRecord = {
    version: 1,
    batchId,
    projectId: input.projectId,
    createdAt: at,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [
      bindOperationLabel({
        action: request.action,
        nodeId: request.nodeId,
        property: "control",
        slot: controlKey,
        variableId: request.variableId,
      }),
    ],
    ...(bindings.length > 0 ? { bindings } : {}),
  }
  const appended = appendBatch(history, record, { updatedAt: at })

  const toView = (record: ControlNodeRecord): BindNodeView => ({
    id: record.id,
    name: record.name ?? record.id,
    breakpointName: record.breakpointName,
    values: { padding: null, gap: null, borderRadius: null, sticky: null },
    isReplica: record.isReplica,
  })
  const logicalKey = targetRecord.originalId ?? targetRecord.id
  const copies = records
    .filter(record => record.exists && (record.originalId ?? record.id) === logicalKey)
    .map(toView)

  return {
    request,
    batchId,
    at,
    property: "control",
    slot: controlKey,
    variableId: request.variableId,
    variableName,
    target: toView(targetRecord),
    copies: copies.length > 0 ? copies : [toView(targetRecord)],
    plan,
    effectivePending,
    effectiveCanvas,
    index,
    indexContent: controlIndexContent,
    nextIndexContent,
    controlIndexContent,
    nextControlIndexContent: nextIndexContent,
    controlBatch: true,
    historyFileName: CONTROL_HISTORY_FILE,
    historyContent,
    historyRead: withHistory,
    history: record,
    nextHistoryContent: serializeHistory(appended.history),
  }
}

/** 库解析 —— 和 report.readLibrary 同一入口(storage/serialize),不重复实现 */
function readLibraryDoc(documentContent: string | null): CaliperDocument {
  return parseDocumentForBind(documentContent)
}

function parseDocumentForBind(content: string | null): CaliperDocument {
  if (content === null) return parseDocument("").doc
  const parsed: { doc: CaliperDocument; status: ParseStatus } = parseDocument(content)
  if (parsed.status !== "ok" && parsed.status !== "empty" && parsed.status !== "older-schema") {
    throw new CliError(
      "LIBRARY_UNREADABLE",
      `CaliperVariables.ts is ${parsed.status}; refusing to bind against an unreadable library`,
      "Fix or restore CaliperVariables.ts first."
    )
  }
  return parsed.doc
}

export interface BindReport {
  ok: true
  tool: "caliper"
  mode: "dry-run" | "applied" | "no-changes"
  action: "bind" | "unbind"
  batchId: string | null
  node: { id: string; name: string; breakpointName: string | null }
  property: string
  slot: string
  variable: { id: string; name: string | null } | null
  copies: { nodeId: string; name: string; breakpointName: string | null }[]
  canvas: CanvasItemView[]
  skipped: BindPlan["skipped"]
  pending: { entries: number; nodes: number }
  historyFile: string
  warnings: string[]
  /** 试运行 notes(例:grid 分量当前不生效;BRIEF C) */
  notes: string[]
  canvasFailures: { nodeId: string; property: string; status: string; detail: string | null }[]
  /** 第 4a 期:这些属性绑着 Framer 自己的变量,没有写(不算失败) */
  framerVariables: { nodeId: string; property: string }[]
  /** 第 4c 期:目标在组件 / 模板 / 其它页时,这份快照来自哪个文件 */
  offpageSnapshot?: string
  /**
   * 第 4c 期:把这段程序粘进 Framer MCP 的 exec,返回值用
   * `caliper offpage confirm <file>` 记进留底。
   */
  mcpProgram?: string
  mcpProgramHint?: string
  undoHint?: string
}

export function canvasItems(work: BindWork): CanvasItemView[] {
  return materialise({ plan: work.plan, copies: work.copies, ...(work.offpage ? { offpage: work.offpage } : {}) })
}

export function buildBindReport(
  work: BindWork,
  mode: BindReport["mode"],
  extra: {
    canvasFailures?: BindReport["canvasFailures"]
    warnings?: string[]
    framerVariables?: BindReport["framerVariables"]
    mcpProgram?: string | null
  } = {}
): BindReport {
  const pendingNodes = new Set(work.plan.pending.map(entry => entry.nodeId)).size
  return {
    ok: true,
    tool: "caliper",
    mode,
    action: work.request.action,
    batchId: mode === "applied" ? work.batchId : null,
    node: { id: work.target.id, name: work.target.name, breakpointName: work.target.breakpointName },
    property: work.property,
    slot: work.slot,
    variable: work.variableId === null ? null : { id: work.variableId, name: work.variableName },
    copies: work.copies.map(copy => ({ nodeId: copy.id, name: copy.name, breakpointName: copy.breakpointName })),
    canvas: canvasItems(work),
    skipped: work.plan.skipped,
    pending: { entries: work.plan.pending.length, nodes: pendingNodes },
    historyFile: HISTORY_FILE,
    warnings: extra.warnings ?? [],
    notes: [...work.plan.notes],
    canvasFailures: extra.canvasFailures ?? [],
    framerVariables:
      extra.framerVariables ??
      work.plan.skipped
        .filter(item => item.status === "framer-variable")
        .map(item => ({ nodeId: item.nodeId, property: work.property })),
    ...(work.offpage
      ? {
          offpageSnapshot: work.offpage.snapshotPath ?? "(in-memory snapshot)",
          ...(extra.mcpProgram
            ? {
                mcpProgram: extra.mcpProgram,
                mcpProgramHint:
                  "Run this in the Framer MCP exec, save the returned object, then run `caliper offpage confirm <file>`.",
              }
            : {}),
        }
      : {}),
    ...(mode === "applied" ? { undoHint: `caliper undo ${work.batchId} --apply` } : {}),
  }
}

/**
 * 落盘:留底 → 账本 → 画布。任何一步失败就停,后面的步骤不再执行。
 *
 * 返回错误文本;null = 账本已写入(画布失败单独列出)。
 */
export async function applyBind(input: {
  deps: CliDeps
  session: SessionInfo
  work: BindWork
}): Promise<{
  error: string | null
  code: ErrorCode | null
  canvasFailures: BindReport["canvasFailures"]
  framerVariables: BindReport["framerVariables"]
  /** 第 4c 期:off-page 副本的写入程序;没有 off-page 项时为 null */
  mcpProgram: string | null
  /** 第 8 期:账本写的时候别人也在写 —— 合并了什么要报给调用方 */
  mergeWarnings: string[]
}> {
  const { deps, session, work } = input
  const canvasFailures: BindReport["canvasFailures"] = []
  const framerVariables: BindReport["framerVariables"] = []
  const mergeWarnings: string[] = []
  /** 复核 F9:合并时输给对方的键 —— 对应画布项不得继续写 */
  const lostKeys = new Set<string>()
  // 复核 F9:账本条目总是带 slot(gap.vertical),画布项对不分量的属性没有 slot。
  // 只对 grid / size / anchor / control 把 slot 算进身份，否则 gap/padding 永远对不上。
  const perComponentLostKey = (property: string): boolean =>
    property === "grid" || property === "size" || property === "anchor" || property === "control"
  const lostKey = (nodeId: string, property: string, slot: string | undefined): string =>
    `${nodeId}\u0000${property}${perComponentLostKey(property) ? `\u0000${slot ?? ""}` : ""}`

  // 1. 留底(先写历史和它的读回确认;失败则整批不写)
  try {
    // 第 8 期:重读 → 追加到最新 → 写 → 读回;两条 CLI 线同时记两批不丢
    // 基线直接用计算这一批时读到的原文 —— 不再多一次只读 exec
    await appendHistorySafely({
      deps,
      sessionId: session.id,
      record: work.history,
      fileName: work.historyFileName,
      ...(work.historyRead ? { base: work.historyContent } : {}),
    })
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof CliError ? (error.code as ErrorCode) : "UNKNOWN_WRITE_STATE",
      canvasFailures,
      framerVariables,
      mcpProgram: null,
      mergeWarnings,
    }
  }

  // 2. 账本(待合流条目)—— 第 8 期:重读 + 条目级三方合并,不整份覆盖别人的条目
  if (work.nextIndexContent !== work.indexContent) {
    const ledgerFile = work.controlBatch ? STORAGE_KEYS.controlLedgerFile : undefined
    const ledgerBase = work.controlBatch ? work.controlIndexContent : work.indexContent
    const ledgerNext = work.controlBatch ? (work.nextControlIndexContent ?? "") : work.nextIndexContent
    try {
      const ledger = await writeLedger({
        deps,
        sessionId: session.id,
        base: ledgerBase,
        next: ledgerNext,
        ...(ledgerFile ? { fileName: ledgerFile } : {}),
      })
      // 第 8 期:并发写被合并时要让人看见(同键冲突取较新的那条)
      if (ledger.report.keptFromTheirs > 0) {
        mergeWarnings.push(
          "Another process was writing the binding ledger at the same time; " +
            ledger.report.keptFromTheirs +
            " of its pending entries were kept in the merge."
        )
      }
      // 第 9 期:两边都改过派生索引的 nodes —— 只能按 updatedAt 选一份,说清选了谁
      if (ledger.report.nodes) {
        const nodes = ledger.report.nodes
        const kept = nodes.winner === "mine" ? "this command's" : "the other process's"
        const keptAt = nodes.winner === "mine" ? nodes.mineUpdatedAt : nodes.theirsUpdatedAt
        mergeWarnings.push(
          "Another process changed the indexed layer bindings at the same time; " +
            kept +
            " copy (updatedAt " +
            (keptAt ?? "unknown") +
            ") was kept. Reopen the panel to rescan the canvas if its index looks stale."
        )
      }
      for (const conflict of ledger.report.conflicts) {
        const newerAt = conflict.winner === "mine" ? conflict.mineAt : conflict.theirsAt
        if (conflict.winner === "theirs") {
          lostKeys.add(lostKey(conflict.nodeId, conflict.property, conflict.slot))
        }
        mergeWarnings.push(
          "Two batches wrote " +
            conflict.nodeId +
            " " +
            conflict.property +
            "." +
            conflict.slot +
            " at the same time; the newer entry (at " +
            newerAt +
            ") was kept." +
            (conflict.winner === "theirs"
              ? " This command did not write that canvas value."
              : "")
        )
      }
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
        code: error instanceof CliError ? (error.code as ErrorCode) : "UNKNOWN_WRITE_STATE",
        canvasFailures,
        framerVariables,
        mcpProgram: null,
        mergeWarnings,
      }
    }
  }

  // 3. 画布 px —— 页面图层一次 exec 整批写;off-page 副本生成 MCP 程序
  const writable = canvasItems(work).filter(
    item =>
      item.status === "write" &&
      item.to !== null &&
      !lostKeys.has(lostKey(item.nodeId, item.property, item.slot))
  )
  const controlItems: ControlWriteItem[] = writable
    .filter(item => item.property === "control" && item.offpage !== true)
    .map(item => ({
      nodeId: item.nodeId,
      controlKey: item.slot ?? "",
      expected: item.from,
      next: item.to as string,
      controlType: item.controlType ?? "",
    }))
  // sticky 副本带主图层 id:写画布时允许「本批刚写到主图层的新值」(继承来的)
  const mainNodeIdFor = (nodeId: string, property: string, slot?: string): string | null =>
    work.plan.canvas.find(
      entry =>
        entry.nodeId === nodeId &&
        entry.property === property &&
        (property === "grid" ||
        property === "size" ||
        property === "anchor" ||
        property === "control"
          ? entry.slot === slot
          : true)
    )?.mainNodeId ?? null
  const writeItem = (item: CanvasItemView) => {
    const mainNodeId = mainNodeIdFor(item.nodeId, item.property, item.slot)
    return {
      nodeId: item.nodeId,
      property: item.property,
      ...(item.slot !== undefined ? { slot: item.slot } : {}),
      expected: item.from,
      next: item.to as string,
      ...(mainNodeId !== null ? { mainNodeId } : {}),
    }
  }
  const items = writable
    .filter(item => item.property !== "control" && item.offpage !== true)
    .map(writeItem)
  const offpageItems = writable.filter(item => item.offpage === true).map(writeItem)
  const mcpProgram =
    offpageItems.length > 0
      ? buildOffpageWriteProgram({ batchId: work.batchId, items: offpageItems })
      : null
  if (controlItems.length > 0) {
    const results = parseControlWrite(
      await deps.exec(session.id, buildControlWriteScript({ items: controlItems }))
    )
    for (const result of results) {
      if (result.status === "ok" || result.status === "written") continue
      if (result.status === "framer-variable") {
        framerVariables.push({ nodeId: result.nodeId, property: "control" })
        continue
      }
      canvasFailures.push({
        nodeId: result.nodeId,
        property: `control.${result.controlKey}`,
        status: result.status,
        detail: result.detail,
      })
    }
    const missing = controlItems.length - results.length
    if (missing > 0) {
      canvasFailures.push({
        nodeId: "",
        property: "control",
        status: "missing-report",
        detail: `${missing} control write(s) were not reported by Framer`,
      })
    }
  }
  if (items.length > 0) {
    const results = parseCanvasWrite(
      await deps.exec(session.id, buildCanvasWriteScript({ items }))
    )
    for (const result of results) {
      // written = sticky 显式写成功(现值已等于目标也写了一次),不算失败
      if (result.status === "ok" || result.status === "written") continue
      if (result.status === "framer-variable") {
        framerVariables.push({ nodeId: result.nodeId, property: result.property })
        continue
      }
      canvasFailures.push({
        nodeId: result.nodeId,
        property: result.property,
        status: result.status,
        detail: result.detail,
      })
    }
    const missing = items.length - results.length
    if (missing > 0) {
      canvasFailures.push({
        nodeId: "",
        property: "",
        status: "missing-report",
        detail: `${missing} canvas write(s) were not reported by Framer`,
      })
    }
  }

  return { error: null, code: null, canvasFailures, framerVariables, mcpProgram, mergeWarnings }
}

// ─────────────────────────────────────────────────────────────
// 撤销绑定 —— 第 6 期起正本在 src/core/undoPlan.ts(面板与 CLI 共用)
// ─────────────────────────────────────────────────────────────

export { applyBindingUndoToIndex, planBindingUndo } from "../../src/core/undoPlan.ts"
export type { BindingUndoPlan } from "../../src/core/undoPlan.ts"

export function findHistoryBatch(content: string | null, batchId: string): BatchRecord {
  const history = content === null ? emptyHistory() : parseHistory(content)
  const record = findBatch(history, batchId)
  if (!record) {
    throw new CliError(
      "HISTORY_NOT_FOUND",
      `No batch ${batchId} in ${HISTORY_FILE}`,
      `Read ${HISTORY_FILE} in the project to see batch ids.`
    )
  }
  return record
}

export { readCodeFile }

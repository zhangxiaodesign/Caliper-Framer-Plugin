/**
 * 四条命令的计算层:输入是库文件原文、索引文件原文和画布快照,输出是给 agent 的 JSON。
 *
 * 规则只有一份:库解析用 `storage/serialize.ts`、索引解析用 `core/bindingIndex.ts`、
 * 绑定解码用 `core/nodeDataCodec.ts`、值解析用 `resolveVariableValue`、
 * CSS 分量用 `core/cssValue.ts` —— 不复制插件里的任何逻辑。
 */

import { parseBindingIndex, overlayPendingBindings, pendingForNode } from "../../src/core/bindingIndex.ts"
import { matchLogical } from "../../src/core/breakpoints.ts"
import { SLOTS, expand, type FusedProperty } from "../../src/core/cssValue.ts"
import { stickyValueFromPx } from "../../src/core/sticky.ts"
import {
  ANCHOR_SLOTS,
  anchorCanvasValue,
  anchorWriteValue,
  isAnchorSlot,
  type AnchorSlot,
} from "../../src/core/anchor.ts"
import { gridCanvasValue, isGridSlot, type GridSlot } from "../../src/core/grid.ts"
import {
  SIZE_SLOTS,
  isSizeSlot,
  sizeCanvasMatches,
  sizeCanvasValue,
  sizeWriteValue,
  type SizeCanvas,
  type SizeSlot,
} from "../../src/core/size.ts"
import { resolvedLength } from "../../src/core/valueModel.ts"
import { decodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import { parseRadiusPart } from "../../src/core/radius.ts"
import { SUGGEST_MIN_VALUES, suggestScaleBase, type ScaleCandidate } from "../../src/core/scaleSuggest.ts"
import { parseSlotPx } from "../../src/core/slotView.ts"
import {
  emptyDocument,
  isExprValue,
  isScaleRef,
  isUnitValue,
  isVariableBinding,
  type Binding,
  type CaliperDocument,
  type LogicalBreakpoint,
  type VariableCategory,
  type VariableValue,
} from "../../src/core/types.ts"
import { formatExpression } from "../../src/core/expression.ts"
import { resolveVariable, resolvedNumber } from "../../src/core/valueModel.ts"
import { CATEGORY_ORDER, namespaceOf } from "../../src/core/variableGrouping.ts"
import { buildPairingMap } from "../../src/core/breakpointOriginalPairing.ts"
import { createLogicalIndex } from "../../src/core/logicalCount.ts"
import { parse, type StorageIssue } from "../../src/storage/serialize.ts"
import { APP_VERSION } from "../../src/version.ts"
import { CliError } from "./errors.ts"
import type { CanvasValues, CodeFileError, RawNode, RawSnapshot } from "./scripts.ts"

export const INDEX_HINT = "Open Caliper and run Sync site once to build the binding index."

export interface Library {
  present: boolean
  doc: CaliperDocument
  /** ParseStatus 或 "missing" */
  status: string
  warnings: StorageIssue[]
}

interface IndexState {
  present: boolean
  indexComplete: boolean
  index: ReturnType<typeof parseBindingIndex>
}

export function readLibrary(content: string | null): Library {
  if (content === null) {
    return { present: false, doc: emptyDocument(), status: "missing", warnings: [] }
  }
  const parsed = parse(content)
  return { present: true, doc: parsed.doc, status: parsed.status, warnings: parsed.warnings }
}

function readIndex(content: string | null): IndexState {
  const index = parseBindingIndex(content, APP_VERSION)
  return {
    present: content !== null,
    // fullScanAt 只在全站扫描成功后写入;单节点更新留下的索引不完整
    indexComplete: content !== null && index.fullScanAt !== null,
    index,
  }
}

/**
 * 覆盖率摘要。
 *
 * 口径和面板一致的部分:按**逻辑图层**计(跨断点副本算 1,配对规则复用
 * `core/breakpointOriginalPairing.ts` + `core/logicalCount.ts`)。
 *
 * 差别写在明处:索引里只有「有过绑定的节点」,所以
 * · `totalLayers` = 索引里出现过的逻辑图层数(完全没绑过的图层不在内);
 * · `boundLayers` = 这些图层里,记录到的每一条绑定都指向存在且在该断点能解析出值的
 * variable,且同一 property:slot 在各副本上指向同一个 variable。
 * 这是 CLI 在只有索引、没有整页画布枚举时能得到的最接近口径;`audit` 才是逐槽对的账。
 *
 * 索引不完整(`fullScanAt` 为 null)→ null:不拿半份索引冒充覆盖率。
 */
export interface CoverageSummary {
  boundLayers: number
  totalLayers: number
  /** 0–1;totalLayers 为 0 时为 0(和面板「0 / 0 显示 0%」一致) */
  ratio: number
}

function buildCoverage(
  indexState: IndexState,
  nodes: Record<string, RawNode>,
  doc: CaliperDocument
): CoverageSummary | null {
  if (!indexState.indexComplete) return null

  const nodeIds = Object.keys(indexState.index.nodes).sort()
  const map = buildPairingMap(
    nodeIds.map(nodeId => {
      const node = nodes[nodeId]
      return {
        id: nodeId,
        originalId: node?.originalId ?? null,
        isReplica: node?.isReplica === true,
        isBreakpoint: node?.isBreakpoint === true,
      }
    })
  )
  const logical = createLogicalIndex(map)
  const variables = new Map(doc.variables.map(variable => [variable.id, variable]))

  interface LayerState {
    ok: boolean
    /** property:slot → variable id —— 同一槽在各断点副本上必须指向同一个 variable */
    slots: Map<string, string>
  }
  const layers = new Map<string, LayerState>()

  for (const nodeId of nodeIds) {
    const layerKey = logical.keyOf(nodeId)
    let layer = layers.get(layerKey)
    if (!layer) {
      layer = { ok: true, slots: new Map() }
      layers.set(layerKey, layer)
    }

    const node = nodes[nodeId]
    const logicalBreakpoint =
      node?.breakpointName === undefined || node?.breakpointName === null
        ? null
        : matchLogical(node.breakpointName, doc.breakpoints)

    for (const binding of decodeBindingsCompact(indexState.index.nodes[nodeId])) {
      const slotKey = `${binding.property}:${binding.slot}`
      if (!isVariableBinding(binding)) {
        // 字面量绑定 = 这个槽没跟 variable 走
        layer.ok = false
        continue
      }
      const variable = variables.get(binding.variable)
      if (
        variable === undefined ||
        resolvedNumber(resolveVariable(doc, variable, logicalBreakpoint?.id ?? null)) === null
      ) {
        layer.ok = false
        continue
      }
      const previous = layer.slots.get(slotKey)
      if (previous !== undefined && previous !== binding.variable) layer.ok = false
      layer.slots.set(slotKey, binding.variable)
    }
  }

  let boundLayers = 0
  for (const layer of layers.values()) {
    if (layer.ok && layer.slots.size > 0) boundLayers++
  }
  const totalLayers = layers.size
  return {
    boundLayers,
    totalLayers,
    ratio: totalLayers > 0 ? Math.round((boundLayers / totalLayers) * 100) / 100 : 0,
  }
}

// ─────────────────────────────────────────────────────────────
// status
// ─────────────────────────────────────────────────────────────

export interface StatusBody {
  ok: true
  projectId: string
  sessionId: string
  codeFiles: string[]
  document: {
    present: boolean
    status: string
    schema: number
    warnings: StorageIssue[]
    codeFileErrors: CodeFileError[]
  }
  variables: {
    count: number
    byCategory: { category: VariableCategory; count: number }[]
    byNamespace: { namespace: string | null; count: number }[]
  }
  breakpoints: LogicalBreakpoint[]
  index: {
    present: boolean
    indexComplete: boolean
    updatedAt: string | null
    fullScanAt: string | null
    pluginVersion: string | null
    nodeCount: number
  }
  indexComplete: boolean
  /** 第 2a 期:按逻辑图层的覆盖率摘要;索引不完整时为 null */
  coverage: CoverageSummary | null
  hint?: string
  documentHint?: string
}

export interface StatusInput {
  projectId: string
  sessionId: string
  snapshot: RawSnapshot
  /**
   * 索引节点的画布快照(配对字段)→ 按逻辑图层算覆盖率。
   * 不传时退回 `snapshot.nodes`(单测 / 只有库文件时的只读查询)。
   */
  nodeSnapshot?: RawSnapshot
}

export function buildStatus(input: StatusInput): StatusBody {
  const library = readLibrary(input.snapshot.document)
  const indexState = readIndex(input.snapshot.index)

  const byCategory = CATEGORY_ORDER.map(category => ({
    category,
    count: library.doc.variables.filter(variable => variable.category === category).length,
  }))

  const namespaces = new Map<string, number>()
  for (const variable of library.doc.variables) {
    const namespace = namespaceOf(variable.name) ?? ""
    namespaces.set(namespace, (namespaces.get(namespace) ?? 0) + 1)
  }
  const byNamespace = [...namespaces.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([namespace, count]) => ({ namespace: namespace === "" ? null : namespace, count }))

  return {
    ok: true,
    projectId: input.projectId,
    sessionId: input.sessionId,
    codeFiles: input.snapshot.codeFiles,
    document: {
      present: library.present,
      status: library.status,
      schema: library.doc.schema,
      warnings: library.warnings,
      codeFileErrors: input.snapshot.codeFileErrors,
    },
    variables: {
      count: library.doc.variables.length,
      byCategory,
      byNamespace,
    },
    breakpoints: library.doc.breakpoints,
    index: {
      present: indexState.present,
      indexComplete: indexState.indexComplete,
      updatedAt: indexState.index.updatedAt,
      fullScanAt: indexState.index.fullScanAt,
      pluginVersion: indexState.present ? indexState.index.pluginVersion : null,
      nodeCount: Object.keys(indexState.index.nodes).length,
    },
    indexComplete: indexState.indexComplete,
    coverage: buildCoverage(indexState, (input.nodeSnapshot ?? input.snapshot).nodes, library.doc),
    ...(indexState.indexComplete ? {} : { hint: INDEX_HINT }),
    ...(library.present
      ? {}
      : {
          documentHint: "CaliperVariables.ts was not found in this project, so the variable library is empty.",
        }),
  }
}

// ─────────────────────────────────────────────────────────────
// variables list
// ─────────────────────────────────────────────────────────────

export interface VariableListEntry {
  id: string
  name: string
  category: VariableCategory
  /** 结构化存储值(算式是 `{ expr: [...] }`,不是字符串) */
  values: Record<string, VariableValue>
  /** 每个存储断点的文字形式 —— 算式给 `= ...`,引用给 `var:<id>` / `scale:n` */
  display: Record<string, string>
  /** value = 像素数(非 px 时为 null);text = 给人看的写法(带单位 / fit / fill / off) */
  resolved: {
    breakpointId: string
    breakpointName: string
    value: number | null
    text: string
  }[]
}

export interface VariablesListBody {
  ok: true
  documentPresent: boolean
  schema: number
  breakpoints: LogicalBreakpoint[]
  variables: VariableListEntry[]
  warnings: StorageIssue[]
  hint?: string
}

export interface VariablesListInput {
  snapshot: RawSnapshot
}

/** 存储值的文字形式 —— `variables list` 的 display 和 CLI 消息共用 */
export function storedValueText(
  value: VariableValue,
  variables: readonly CaliperDocument["variables"][number][]
): string {
  if (typeof value === "number") return String(value)
  if (value === "off" || value === "fit" || value === "fill") return value
  if (isExprValue(value)) return formatExpression(value, variables)
  if (isUnitValue(value)) return `${value.value}${value.unit}`
  if (isScaleRef(value)) return `scale:${value.step}`
  return `var:${value.id}`
}

export function buildVariablesList(input: VariablesListInput): VariablesListBody {
  const library = readLibrary(input.snapshot.document)

  return {
    ok: true,
    documentPresent: library.present,
    schema: library.doc.schema,
    breakpoints: library.doc.breakpoints,
    variables: library.doc.variables.map(variable => ({
      id: variable.id,
      name: variable.name,
      category: variable.category,
      values: variable.values,
      display: Object.fromEntries(
        Object.entries(variable.values).map(([key, value]) => [
          key,
          storedValueText(value, library.doc.variables),
        ])
      ),
      resolved: library.doc.breakpoints.map(breakpoint => {
        const resolution = resolveVariable(library.doc, variable, breakpoint.id)
        return {
          breakpointId: breakpoint.id,
          breakpointName: breakpoint.name,
          value: resolvedNumber(resolution),
          text:
            resolution.kind === "value"
              ? String(resolution.value)
              : resolution.kind === "length"
                ? `${resolution.value}${resolution.unit}`
                : resolution.kind === "fit"
                  ? "fit"
                  : resolution.kind === "fill"
                    ? "fill"
                    : resolution.kind === "off"
                      ? "off"
                      : "",
        }
      }),
    })),
    warnings: library.warnings,
    ...(library.present
      ? {}
      : {
          hint: "CaliperVariables.ts was not found in this project. Open Caliper and create a variable first.",
        }),
  }
}

// ─────────────────────────────────────────────────────────────
// bindings get
// ─────────────────────────────────────────────────────────────

export interface PropertyValues {
  raw: string | null
  /**
   * 分量 → 数字(px 类)或规范字符串(尺寸类的 "%" / "fr" / "vh" / "fit-content")。
   * 尺寸线之前只有数字,加 size 后这里按属性区分。
   */
  slots: Record<string, number | string | null>
}

export type BindingEntry =
  | { property: FusedProperty; slot: string; kind: "literal"; value: number; pending?: true }
  | {
      property: FusedProperty
      slot: string
      kind: "variable"
      variableId: string
      variableName: string | null
      resolvedPx: number | null
      /** 第 3c 期:这条来自账本里的待合流条目,还没合进图层 */
      pending?: true
    }

export interface BindingsGetBody {
  ok: true
  node: {
    id: string
    name: string | null
    breakpointName: string | null
    breakpointId: string | null
    hasLayout: boolean | null
    readError: string | null
    /** 第 4a 期:被 Framer 自己的变量绑着的属性(CLI 不覆盖) */
    framerVariables: FusedProperty[]
  }
  canvas: Record<string, PropertyValues> | null
  indexed: boolean
  /** 第 3c 期:盖在节点索引上的待合流条目数 */
  pendingCount: number
  bindings: BindingEntry[]
  hint?: string
  indexHint?: string
}

export interface BindingsGetInput {
  snapshot: RawSnapshot
  nodeId: string
}

function describeProperty(property: FusedProperty, raw: string | null): PropertyValues {
  const parts = expand(property, raw)
  const slots: Record<string, number | string | null> = {}
  for (const [index, slot] of (SLOTS[property] as readonly string[]).entries()) {
    const part = parts[index] ?? null
    // 圆角的整体百分比保留 "%"(数字读法为 null,不把它显示成「没有值」)
    const radiusPercent = property === "borderRadius" ? parseRadiusPart(part) : null
    slots[slot] =
      radiusPercent !== null && radiusPercent.kind === "percent"
        ? `${radiusPercent.value}%`
        : parseSlotPx(part)
  }
  return { raw, slots }
}

function describeCanvas(values: CanvasValues | null): Record<string, PropertyValues> | null {
  if (values === null) return null
  const grid = values.gridState ?? null
  const gridNumber = (slot: GridSlot): number | null => {
    const value = gridCanvasValue(grid, slot)
    if (value === null || value === "auto-fill") return null
    return Number(value)
  }
  return {
    padding: describeProperty("padding", values.padding),
    gap: describeProperty("gap", values.gap),
    borderRadius: describeProperty("borderRadius", values.borderRadius),
    sticky: describeProperty("sticky", values.sticky),
    grid: {
      raw: grid
        ? [gridCanvasValue(grid, "columns"), grid.columnWidthType, gridCanvasValue(grid, "columnWidth"), gridCanvasValue(grid, "columnMinWidth"), grid.rowHeightType, gridCanvasValue(grid, "rowHeight")]
            .map(part => part ?? "")
            .join("|")
        : null,
      slots: {
        columns: gridNumber("columns"),
        columnWidth: gridNumber("columnWidth"),
        columnMinWidth: gridNumber("columnMinWidth"),
        rowHeight: gridNumber("rowHeight"),
      },
    },
    size: describeSizeCanvas(values.sizeState ?? null),
    anchor: describeAnchorCanvas(values.anchorState ?? null),
  }
}

/** 锚点的四条 pin:未固定写 null(不是 0);px 只写数字 */
function describeAnchorCanvas(anchor: import("../../src/core/anchor.ts").AnchorCanvas | null): PropertyValues {
  const slots: Record<string, number | null> = {}
  for (const slot of ANCHOR_SLOTS) {
    const value = anchorCanvasValue(anchor, slot)
    const match = value === null ? null : /^(-?\d+(?:\.\d+)?)px$/.exec(value)
    slots[slot] = match ? Number(match[1]) : null
  }
  return {
    raw: anchor ? ANCHOR_SLOTS.map(slot => anchorCanvasValue(anchor, slot) ?? "").join("|") : null,
    slots,
  }
}

/** size 的六个分量:值保留单位(px 也是 "800px",和画布读回同一口径) */
function describeSizeCanvas(size: SizeCanvas | null): PropertyValues {
  const slots: Record<string, string | null> = {}
  for (const slot of SIZE_SLOTS) slots[slot] = sizeCanvasValue(size, slot)
  return {
    raw: size ? SIZE_SLOTS.map(slot => sizeCanvasValue(size, slot) ?? "").join("|") : null,
    slots,
  }
}

function requireNode(nodeId: string, nodes: Record<string, RawNode>): RawNode {
  const node = nodes[nodeId]
  if (node === undefined) {
    throw new CliError(
      "NODE_NOT_FOUND",
      `Node ${nodeId} was not returned by Framer.`,
      "Check the node id; nodes must belong to a page the API can address."
    )
  }
  if (!node.exists) {
    if (node.offPage) {
      throw new CliError(
        "NODE_OFF_PAGE",
        `${node.name ?? nodeId} is inside a component or page template, and Framer's Server API cannot address it from the open canvas.`,
        "Open that component or page template in Framer, then run the same command; or inspect it in the Caliper panel."
      )
    }
    throw new CliError(
      "NODE_NOT_FOUND",
      `Node ${nodeId} does not exist in this project.`,
      node.lookupError ?? null
    )
  }
  return node
}

export function buildBindingsGet(input: BindingsGetInput): BindingsGetBody {
  const library = readLibrary(input.snapshot.document)
  const indexState = readIndex(input.snapshot.index)
  if (!indexState.present) {
    throw new CliError(
      "INDEX_MISSING",
      "CaliperBindings.ts was not found in this project, so layer bindings cannot be read.",
      INDEX_HINT
    )
  }

  const node = requireNode(input.nodeId, input.snapshot.nodes)
  const logicalBreakpoint =
    node.breakpointName === undefined || node.breakpointName === null
      ? null
      : matchLogical(node.breakpointName, library.doc.breakpoints)

  const encoded = indexState.index.nodes[input.nodeId]
  const decoded: Binding[] = decodeBindingsCompact(encoded)
  const pending = pendingForNode(indexState.index, input.nodeId)
  const overlaid = overlayPendingBindings(decoded, pending)
  const pendingKeys = new Set(overlaid.applied.map(entry => `${entry.property}\u0000${entry.slot}`))

  return {
    ok: true,
    node: {
      id: input.nodeId,
      name: node.name ?? null,
      breakpointName: node.breakpointName ?? null,
      breakpointId: logicalBreakpoint?.id ?? null,
      hasLayout: node.hasLayout ?? null,
      readError: node.error ?? null,
      framerVariables: node.framerVariables ?? [],
    },
    canvas: describeCanvas(node.values ?? null),
    indexed: encoded !== undefined,
    pendingCount: overlaid.applied.length,
    bindings: overlaid.bindings.map((binding): BindingEntry => {
      const pendingEntry = pendingKeys.has(`${binding.property}\u0000${binding.slot}`)
      if (!isVariableBinding(binding)) {
        return {
          property: binding.property,
          slot: binding.slot,
          kind: "literal",
          value: binding.value,
          ...(pendingEntry ? { pending: true as const } : {}),
        }
      }
      const variable = library.doc.variables.find(candidate => candidate.id === binding.variable) ?? null
      return {
        property: binding.property,
        slot: binding.slot,
        kind: "variable",
        variableId: binding.variable,
        variableName: variable?.name ?? null,
        resolvedPx:
          variable === null
            ? null
            : resolvedNumber(resolveVariable(library.doc, variable, logicalBreakpoint?.id ?? null)),
        ...(pendingEntry ? { pending: true as const } : {}),
      }
    }),
    ...(encoded === undefined && overlaid.applied.length === 0
      ? {
          hint: "No bindings are recorded for this node in CaliperBindings.ts. Run Sync site in Caliper if bindings were just changed.",
        }
      : {}),
    ...(indexState.indexComplete ? {} : { indexHint: INDEX_HINT }),
  }
}

// ─────────────────────────────────────────────────────────────
// scale suggest
// ─────────────────────────────────────────────────────────────

export interface ScaleSuggestInput {
  projectId: string
  sessionId: string
  snapshot: RawSnapshot
}

export interface ScaleSuggestBody {
  ok: true
  projectId: string
  sessionId: string
  documentPresent: boolean
  /** 当前规则;null = 还没设 */
  scale: { base: number } | null
  /** 参与建议的纯像素值个数(已设规则时不给) */
  total?: number
  recommended: ScaleCandidate | null
  /** 已设规则时不给候选 */
  candidates?: ScaleCandidate[]
  /** 试运行形式(不带 --apply) */
  nextCommand?: string
  note?: string
  warnings: StorageIssue[]
}

/**
 * 建议基准 —— 只读,永远不设规则、不转换。
 *
 * 已设规则的库不给建议(只报当前基准和一句说明);没设时用 core 的同一份算法,
 * 面板和 CLI 看到的是同一个数。有推荐才给 `nextCommand`(试运行形式,不带 --apply)。
 */
export function buildScaleSuggest(input: ScaleSuggestInput): ScaleSuggestBody {
  const library = readLibrary(input.snapshot.document)
  const raw = library.doc.scale?.base
  const base = typeof raw === "number" && Number.isFinite(raw) ? raw : null

  if (base !== null) {
    return {
      ok: true as const,
      projectId: input.projectId,
      sessionId: input.sessionId,
      documentPresent: library.present,
      scale: { base },
      recommended: null,
      note: "This library already has a scale rule, so no base is suggested. Use `caliper scale convert` to move between numbers and references.",
      warnings: library.warnings,
    }
  }

  const result = suggestScaleBase(library.doc.variables)
  const recommended = result.recommended
  return {
    ok: true as const,
    projectId: input.projectId,
    sessionId: input.sessionId,
    documentPresent: library.present,
    scale: null,
    total: result.total,
    recommended,
    candidates: result.candidates,
    ...(recommended === null
      ? {
          note:
            result.total < SUGGEST_MIN_VALUES
              ? `Only ${result.total} plain pixel value(s) in spacing / radius variables — too few to suggest a base.`
              : "No candidate base covers at least 80% of the plain pixel values.",
        }
      : {
          nextCommand: `caliper scale set --base ${recommended.base} --project ${input.projectId}`,
        }),
    warnings: library.warnings,
  }
}

// ─────────────────────────────────────────────────────────────
// audit
// ─────────────────────────────────────────────────────────────

export interface AuditOrphan {
  nodeId: string
  name: string | null
  property: string
  slot: string
  variableId: string
}

export interface AuditDrift {
  nodeId: string
  name: string | null
  property: string
  slot: string
  variableId: string
  variableName: string
  breakpointId: string | null
  breakpointName: string | null
  canvasPx: number | null
  expectedPx: number | null
}

export interface AuditStaleEntry {
  nodeId: string
}

export interface AuditUnreadableEntry {
  nodeId: string
  name: string | null
  error: string
}

export interface AuditSkippedSlot {
  nodeId: string
  property: string
  slot: string
  reason: string
}

export interface AuditSummary {
  nodesChecked: number
  variableBindingsChecked: number
  orphans: number
  drift: number
  staleEntries: number
  unreadable: number
  skipped: number
}

export interface AuditBody {
  ok: true
  projectId: string
  sessionId: string
  indexComplete: boolean
  index: { updatedAt: string | null; fullScanAt: string | null; nodeCount: number } | null
  summary: AuditSummary
  orphans: AuditOrphan[]
  drift: AuditDrift[]
  staleEntries: AuditStaleEntry[]
  unreadable: AuditUnreadableEntry[]
  skipped: AuditSkippedSlot[]
  note?: string
  hint?: string
}

export interface AuditInput {
  projectId: string
  sessionId: string
  snapshot: RawSnapshot
}

export function buildAudit(input: AuditInput): AuditBody {
  const library = readLibrary(input.snapshot.document)
  const indexState = readIndex(input.snapshot.index)
  const index = indexState.index

  if (!indexState.present) {
    return {
      ok: true,
      projectId: input.projectId,
      sessionId: input.sessionId,
      indexComplete: false,
      index: null,
      summary: {
        nodesChecked: 0,
        variableBindingsChecked: 0,
        orphans: 0,
        drift: 0,
        staleEntries: 0,
        unreadable: 0,
        skipped: 0,
      },
      orphans: [],
      drift: [],
      staleEntries: [],
      unreadable: [],
      skipped: [],
      note: "CaliperBindings.ts was not found, so there is nothing to audit.",
      hint: INDEX_HINT,
    }
  }

  const variables = new Map(library.doc.variables.map(variable => [variable.id, variable]))
  const orphans: AuditOrphan[] = []
  const drift: AuditDrift[] = []
  const staleEntries: AuditStaleEntry[] = []
  const unreadable: AuditUnreadableEntry[] = []
  const skipped: AuditSkippedSlot[] = []
  let variableBindingsChecked = 0

  for (const nodeId of Object.keys(index.nodes).sort()) {
    const node = input.snapshot.nodes[nodeId]

    if (node === undefined || (!node.exists && node.lookupError === undefined)) {
      staleEntries.push({ nodeId })
      continue
    }
    if (node.lookupError !== undefined || node.values === undefined || node.values === null) {
      unreadable.push({
        nodeId,
        name: node.name ?? null,
        error: node.lookupError ?? node.error ?? "canvas values could not be read",
      })
      continue
    }

    const logicalBreakpoint =
      node.breakpointName === undefined || node.breakpointName === null
        ? null
        : matchLogical(node.breakpointName, library.doc.breakpoints)
    const nodeName = node.name ?? null

    for (const binding of decodeBindingsCompact(index.nodes[nodeId])) {
      if (!isVariableBinding(binding)) continue
      variableBindingsChecked++

      const variable = variables.get(binding.variable)
      if (variable === undefined) {
        orphans.push({
          nodeId,
          name: nodeName,
          property: binding.property,
          slot: binding.slot,
          variableId: binding.variable,
        })
        continue
      }

      // sticky 直接比规范值(开着 = 偏移字符串,关闭 = "off")
      if (binding.property === "sticky") {
        const resolution = resolveVariable(library.doc, variable, logicalBreakpoint?.id ?? null)
        const expected =
          resolution.kind === "off"
            ? "off"
            : resolution.kind === "value"
              ? stickyValueFromPx(resolution.value)
              : null
        if (expected === null) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "variable_has_no_value" })
          continue
        }
        if (node.values.sticky !== expected) {
          drift.push({
            nodeId,
            name: nodeName,
            property: binding.property,
            slot: binding.slot,
            variableId: variable.id,
            variableName: variable.name,
            breakpointId: logicalBreakpoint?.id ?? null,
            breakpointName: node.breakpointName ?? null,
            canvasPx: null,
            expectedPx: resolution.kind === "value" ? resolution.value : null,
          })
        }
        continue
      }

      // size:六个分量各是一个独立原生字符串字段(px / % / fr / vh / fit-content / null)
      if (binding.property === "size") {
        if (!isSizeSlot(binding.slot)) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "unknown_size_component" })
          continue
        }
        const slot = binding.slot as SizeSlot
        const sizeState = node.values.sizeState ?? null
        const raw = sizeCanvasValue(sizeState, slot)
        const resolution = resolveVariable(library.doc, variable, logicalBreakpoint?.id ?? null)
        const expected =
          resolution.kind === "off"
            ? null
            : (() => {
                const length = resolvedLength(resolution)
                return length === null ? null : sizeWriteValue(slot, length, sizeState?.parentIsStack === true)
              })()
        if (resolution.kind === "invalid" || (resolution.kind !== "off" && expected === null)) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "variable_has_no_value" })
          continue
        }
        if (!sizeCanvasMatches(raw, expected)) {
          const length = resolvedLength(resolution)
          drift.push({
            nodeId,
            name: nodeName,
            property: binding.property,
            slot: binding.slot,
            variableId: variable.id,
            variableName: variable.name,
            breakpointId: logicalBreakpoint?.id ?? null,
            breakpointName: node.breakpointName ?? null,
            canvasPx: raw === null ? null : (Number(/^(-?\d+(?:\.\d+)?)px$/.exec(raw)?.[1]) || null),
            expectedPx: length?.kind === "px" ? length.value : null,
          })
        }
        continue
      }

      // anchor:四条 pin 各是一个独立原生字段(px;未固定 = null)
      if (binding.property === "anchor") {
        if (!isAnchorSlot(binding.slot)) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "unknown_anchor_component" })
          continue
        }
        const slot = binding.slot as AnchorSlot
        const raw = anchorCanvasValue(node.values.anchorState ?? null, slot)
        const resolution = resolveVariable(library.doc, variable, logicalBreakpoint?.id ?? null)
        if (resolution.kind !== "value") {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "variable_has_no_value" })
          continue
        }
        if (raw !== anchorWriteValue(resolution.value)) {
          drift.push({
            nodeId,
            name: nodeName,
            property: binding.property,
            slot: binding.slot,
            variableId: variable.id,
            variableName: variable.name,
            breakpointId: logicalBreakpoint?.id ?? null,
            breakpointName: node.breakpointName ?? null,
            canvasPx: raw === null ? null : Number(/^(-?\d+(?:\.\d+)?)px$/.exec(raw)?.[1] ?? null),
            expectedPx: resolution.value,
          })
        }
        continue
      }

      // grid:每个分量是独立数字字段,不用 expand 那套字符串口径
      if (binding.property === "grid") {
        if (!isGridSlot(binding.slot)) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "unknown_grid_component" })
          continue
        }
        const raw = gridCanvasValue(node.values.gridState, binding.slot)
        const canvasNumber = raw === null || raw === "auto-fill" ? null : Number(raw)
        const expectedNumber = resolvedNumber(resolveVariable(library.doc, variable, logicalBreakpoint?.id ?? null))
        if (canvasNumber === null) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "canvas_value_not_number" })
          continue
        }
        if (expectedNumber === null) {
          skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "variable_has_no_value" })
          continue
        }
        if (canvasNumber !== expectedNumber) {
          drift.push({
            nodeId,
            name: nodeName,
            property: binding.property,
            slot: binding.slot,
            variableId: variable.id,
            variableName: variable.name,
            breakpointId: logicalBreakpoint?.id ?? null,
            breakpointName: node.breakpointName ?? null,
            canvasPx: canvasNumber,
            expectedPx: expectedNumber,
          })
        }
        continue
      }

      const slotIndex = (SLOTS[binding.property] as readonly string[]).indexOf(binding.slot)
      const canvasPart =
        slotIndex < 0 ? null : (expand(binding.property, node.values[binding.property] ?? null)[slotIndex] ?? null)
      const canvasPx = parseSlotPx(canvasPart)
      const expectedPx = resolvedNumber(resolveVariable(library.doc, variable, logicalBreakpoint?.id ?? null))

      if (canvasPx === null) {
        skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "canvas_value_not_px" })
        continue
      }
      if (expectedPx === null) {
        skipped.push({ nodeId, property: binding.property, slot: binding.slot, reason: "variable_has_no_value" })
        continue
      }
      if (canvasPx !== expectedPx) {
        drift.push({
          nodeId,
          name: nodeName,
          property: binding.property,
          slot: binding.slot,
          variableId: variable.id,
          variableName: variable.name,
          breakpointId: logicalBreakpoint?.id ?? null,
          breakpointName: node.breakpointName ?? null,
          canvasPx,
          expectedPx,
        })
      }
    }
  }

  return {
    ok: true,
    projectId: input.projectId,
    sessionId: input.sessionId,
    indexComplete: indexState.indexComplete,
    index: {
      updatedAt: index.updatedAt,
      fullScanAt: index.fullScanAt,
      nodeCount: Object.keys(index.nodes).length,
    },
    summary: {
      nodesChecked: Object.keys(index.nodes).length,
      variableBindingsChecked,
      orphans: orphans.length,
      drift: drift.length,
      staleEntries: staleEntries.length,
      unreadable: unreadable.length,
      skipped: skipped.length,
    },
    orphans,
    drift,
    staleEntries,
    unreadable,
    skipped,
    ...(indexState.indexComplete ? {} : { hint: INDEX_HINT }),
  }
}

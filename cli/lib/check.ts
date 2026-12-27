/**
 * `caliper check` —— 对指定逻辑图层跑和面板审计同一套规范检查(只读)。
 *
 * 只做三件事,全部复用已有规则,不另写一份:
 * · 各断点副本的画布值 → 签名(和 `core/auditPairing.ts` 同一口径:`matchLogical` + `parseSlotPx`);
 * · 推荐已有 variable → `core/specCheck.ts` 的 `recommendVariable`;
 * · padding / gap 漏改 → 同一文件的 `missedChange`。
 *
 * 不写库、不写画布;`bindCommands` 只是给人 / Agent 复制执行的字符串。
 */

import { matchLogical } from "../../src/core/breakpoints.ts"
import { overlayPendingBindings, pendingForNode, type BindingIndex } from "../../src/core/bindingIndex.ts"
import { SLOTS, expand } from "../../src/core/cssValue.ts"
import { decodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import { missedChange, recommendVariable } from "../../src/core/specCheck.ts"
import { parseSlotPx } from "../../src/core/slotView.ts"
import { stickySingleColumnRisk } from "../../src/core/sticky.ts"
import { anchorCanvasValue, anchorCountableAt, isAnchorSlot } from "../../src/core/anchor.ts"
import { ANY_BREAKPOINT, isVariableBinding, type CaliperDocument } from "../../src/core/types.ts"
import type { BindNodeView } from "./bindFlow.ts"

/** 规范检查覆盖这四个属性;sticky / grid / size 不在本线范围内 */
const CHECK_PROPERTIES = ["padding", "gap", "borderRadius", "anchor"] as const
type CheckProperty = (typeof CHECK_PROPERTIES)[number]

/**
 * `exact` / `near` / `none` 是推荐结果;`bound` / `framer-variable` / `not-px` 是不推荐的原因。
 * 命名和 `caliper bind` 报告里的 `bound` / `framer-variable` 对齐。
 */
export type CheckStatus = "exact" | "near" | "none" | "bound" | "framer-variable" | "not-px"

export interface CheckRecommendation {
  variableId: string
  name: string
  kind: "exact" | "near"
  maxDelta: number
}

export interface CheckItem {
  property: CheckProperty
  /** 合并后是属性的全部分量,否则只有一项 */
  slots: string[]
  /** 按逻辑断点名显示;`*` = 断点读不出的副本(按主断点 / `*` 解析) */
  signature: Record<string, number>
  status: CheckStatus
  recommendation: CheckRecommendation | null
  /** 按断点名显示;只比较宽度小于主断点的档 */
  missedChange: { primary: string; narrower: string[] } | null
  /** 有推荐时可复制执行的 `caliper bind`(试运行形式,不带 --apply) */
  bindCommands: string[]
  /** 已绑时是哪个 variable(索引里的第一条) */
  boundVariable?: { variableId: string; name: string | null }
}

export interface CheckLayerInput {
  /** 主动图层(和 `bind` 的 nodeId 同一口径) */
  target: BindNodeView
  /** 同一逻辑图层的全部断点副本;off-page 时来自 MCP 快照 */
  copies: readonly BindNodeView[]
  offpage: boolean
  /** 画布值读不到的副本 id */
  unreadableCopies: readonly string[]
}

export interface SpecCheckInput {
  projectId: string
  sessionId: string
  doc: CaliperDocument
  index: BindingIndex
  /** CaliperBindings.ts 是否存在 —— 缺了只能给出推荐,已绑状态无从判断 */
  indexPresent: boolean
  layers: readonly CheckLayerInput[]
  /** `--offpage-snapshot` 的文件路径;有值时 bindCommands 也带上 */
  offpageSnapshot?: string | null
}

export interface CheckLayerBody {
  node: { id: string; name: string; breakpointName: string | null; breakpointId: string | null }
  copies: { nodeId: string; name: string; breakpointName: string | null }[]
  offpage: boolean
  unreadableCopies: string[]
  items: CheckItem[]
  /**
   * 这个逻辑图层的哪些断点副本「单列上下叠排 + 粘性开着」。
   * 只提示:开关仍由 variable 决定,`offCommand` 是给人 / Agent 复制的现有做法。
   */
  stickySingleColumn: CheckStickySingleColumnHit[]
  /** 有 sticky 副本但读不到父级(例如 off-page 快照):不判,只标记 */
  stickyParentUnknown?: true
}

export interface CheckStickySingleColumnHit {
  breakpointName: string
  nodeId: string
  /** 这个副本的 sticky.top 绑着的 variable;没绑就是 null */
  variableId: string | null
  variableName: string | null
  /** 复制执行的 `caliper variables set … --bp <断点>=off`(试运行,不带 --apply);没绑就没有 */
  offCommand: string | null
}

export interface SpecCheckBody {
  ok: true
  tool: "caliper"
  mode: "check"
  readOnly: true
  projectId: string
  sessionId: string
  indexPresent: boolean
  layers: CheckLayerBody[]
  summary: {
    layers: number
    items: number
    exact: number
    near: number
    none: number
    bound: number
    framerVariable: number
    notPx: number
    missedChange: number
    stickySingleColumn: number
  }
  notes: string[]
}

interface SlotState {
  slot: string
  signature: Record<string, number>
  /** 某个副本上这个分量读不出 px(`50%` / `auto` / 空) */
  nonPx: boolean
  /** 属性被 Framer 自己的变量绑着 */
  framer: boolean
  /** 索引里绑着的 Caliper variable(任一副本) */
  boundVariable: string | null
}

/** 分组键:已绑 variable + 三个标记 + 签名,全分量相同才合并 */
function signatureKey(state: SlotState): string {
  const entries = Object.entries(state.signature)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, px]) => `${id}=${px}`)
    .join(",")
  return `${state.boundVariable ?? ""}|${state.framer ? "f" : ""}|${state.nonPx ? "n" : ""}|${entries}`
}

/** 签名按断点名显示;断点表里没有的键(如 `*`)排最后 */
function displaySignature(
  signature: Record<string, number>,
  doc: CaliperDocument
): Record<string, number> {
  const out: Record<string, number> = {}
  const ids = Object.keys(signature)
  ids.sort((a, b) => {
    const left = doc.breakpoints.find(breakpoint => breakpoint.id === a)
    const right = doc.breakpoints.find(breakpoint => breakpoint.id === b)
    if (left && right) return right.order - left.order
    if (left) return -1
    if (right) return 1
    return a.localeCompare(b)
  })
  for (const id of ids) {
    const name = doc.breakpoints.find(breakpoint => breakpoint.id === id)?.name ?? id
    out[name] = signature[id] as number
  }
  return out
}

/** 某个副本上这个分量当前绑的 Caliper variable —— 和 `bindings get` 同一读法 */
function boundVariableAt(
  index: BindingIndex,
  nodeId: string,
  property: string,
  slot: string
): string | null {
  const pending = pendingForNode(index, nodeId)
  const bindings = overlayPendingBindings(decodeBindingsCompact(index.nodes[nodeId]), pending).bindings
  const found = bindings.find(binding => binding.property === property && binding.slot === slot)
  return found && isVariableBinding(found) ? found.variable : null
}

function slotStates(
  layer: CheckLayerInput,
  property: CheckProperty,
  doc: CaliperDocument,
  index: BindingIndex
): SlotState[] {
  const slots = SLOTS[property] as readonly string[]
  const framer = layer.copies.some(copy => copy.framerVariables?.includes(property))

  return slots.map((slot, slotIndex) => {
    const signature: Record<string, number> = {}
    let nonPx = false
    let boundVariable: string | null = null
    for (const copy of layer.copies) {
      // 锚点只对绝对 / 固定定位的图层成立;在流里的副本这一档没有这个分量(BRIEF 2)
      if (property === "anchor" && !anchorCountableAt(copy.position)) continue
      const bound = boundVariableAt(index, copy.id, property, slot)
      if (bound !== null && boundVariable === null) boundVariable = bound

      const part =
        property === "anchor"
          ? (isAnchorSlot(slot) ? anchorCanvasValue(copy.values.anchorState, slot) : null)
          : (expand(property, copy.values[property] ?? null)[slotIndex] ?? null)
      const px = parseSlotPx(part)
      // anchor 的未固定边(null)没有可报的分量;其它属性读不出 px 记 not-px
      if (px === null) {
        if (property === "anchor" && part === null) continue
        nonPx = true
        continue
      }
      // 和审计同一口径:0 遍地都是,不收编;锚点固定到 0 是真实值,保留
      if (px === 0 && property !== "anchor") continue
      const logical =
        copy.breakpointName === null ? null : matchLogical(copy.breakpointName, doc.breakpoints)
      signature[logical?.id ?? ANY_BREAKPOINT] = px
    }
    return { slot, signature, nonPx, framer, boundVariable }
  })
}

/** 复制执行时带空格的路径要加引号 —— 字符串是给人直接粘的 */
function shellArg(value: string): string {
  return /[\s"'$`\\]/.test(value) ? JSON.stringify(value) : value
}

function bindCommandsFor(input: {
  nodeId: string
  property: CheckProperty
  slots: readonly string[]
  variableId: string
  projectId: string
  offpageSnapshot: string | null
}): string[] {
  const allRadius =
    input.property === "borderRadius" &&
    input.slots.length === (SLOTS.borderRadius as readonly string[]).length
  // 圆角四角同值用整体写法(`borderRadius`),其余逐分量
  const targets = allRadius
    ? ["borderRadius"]
    : input.slots.map(slot => `${input.property}.${slot}`)
  const offpage =
    input.offpageSnapshot === null
      ? ""
      : ` --offpage-snapshot ${shellArg(input.offpageSnapshot)}`
  return targets.map(
    target =>
      `caliper bind ${input.nodeId} ${target} ${input.variableId}${offpage} --project ${input.projectId}`
  )
}

function itemFor(input: {
  property: CheckProperty
  state: SlotState
  doc: CaliperDocument
  nodeId: string
  projectId: string
  offpageSnapshot: string | null
}): CheckItem | null {
  const { property, state, doc } = input
  const keys = Object.keys(state.signature)
  const status: CheckStatus | null = state.framer
    ? "framer-variable"
    : state.boundVariable !== null
      ? "bound"
      : state.nonPx
        ? "not-px"
        : null

  // 全 0 / 全读不出 px 又没绑定、也不是 Framer 变量:没有可报的东西
  if (status === null && keys.length === 0) return null

  const recommendation =
    status === null
      ? recommendVariable({ property, signature: state.signature }, doc.variables, doc.breakpoints, doc)
      : null
  // 漏改只看读得出 px 的断点;`*` 不在断点表里,自动不参与
  const missed =
    keys.length === 0 ? null : missedChange({ property, signature: state.signature }, doc.breakpoints)

  const item: CheckItem = {
    property,
    slots: [state.slot],
    signature: displaySignature(state.signature, doc),
    status: status ?? (recommendation ? recommendation.kind : "none"),
    recommendation:
      recommendation === null
        ? null
        : {
            variableId: recommendation.variable.id,
            name: recommendation.variable.name,
            kind: recommendation.kind,
            maxDelta: recommendation.maxDelta,
          },
    missedChange: missed
      ? {
          primary: missed.primary.name,
          narrower: missed.narrower.map(breakpoint => breakpoint.name),
        }
      : null,
    bindCommands:
      recommendation === null
        ? []
        : bindCommandsFor({
            nodeId: input.nodeId,
            property,
            slots: [state.slot],
            variableId: recommendation.variable.id,
            projectId: input.projectId,
            offpageSnapshot: input.offpageSnapshot,
          }),
  }
  if (state.boundVariable !== null) {
    const variable = doc.variables.find(candidate => candidate.id === state.boundVariable) ?? null
    item.boundVariable = { variableId: state.boundVariable, name: variable?.name ?? null }
  }
  return item
}

function itemsForLayer(
  layer: CheckLayerInput,
  doc: CaliperDocument,
  index: BindingIndex,
  input: { projectId: string; offpageSnapshot: string | null }
): CheckItem[] {
  const items: CheckItem[] = []
  for (const property of CHECK_PROPERTIES) {
    const slots = SLOTS[property] as readonly string[]
    const drafts: { state: SlotState; item: CheckItem }[] = []
    for (const state of slotStates(layer, property, doc, index)) {
      const item = itemFor({ property, state, doc, nodeId: layer.target.id, ...input })
      if (item !== null) drafts.push({ state, item })
    }
    if (drafts.length === 0) continue

    // 同一属性的**全部**分量签名相同才合并成一项(BRIEF 第 3 条)
    const keys = new Set(drafts.map(draft => signatureKey(draft.state)))
    if (keys.size === 1 && drafts.length === slots.length) {
      const first = drafts[0] as { state: SlotState; item: CheckItem }
      const merged: CheckItem = { ...first.item, slots: [...slots] }
      if (merged.recommendation !== null) {
        merged.bindCommands = bindCommandsFor({
          nodeId: layer.target.id,
          property,
          slots: merged.slots,
          variableId: merged.recommendation.variableId,
          projectId: input.projectId,
          offpageSnapshot: input.offpageSnapshot,
        })
      }
      items.push(merged)
      continue
    }
    items.push(...drafts.map(draft => draft.item))
  }
  return items
}

/**
 * 单列提示:每个断点副本各自判一次。
 * 父级读不到 → 不判;同层输出用 `stickyParentUnknown` 标记。
 */
function stickyHitsForLayer(
  layer: CheckLayerInput,
  doc: CaliperDocument,
  index: BindingIndex,
  projectId: string
): CheckStickySingleColumnHit[] {
  const hits: CheckStickySingleColumnHit[] = []
  for (const copy of layer.copies) {
    const parent = copy.parentLayout
    if (parent === undefined || parent === null) continue
    if (!stickySingleColumnRisk({ position: copy.position, stickyTop: copy.values.sticky, parent })) {
      continue
    }
    const breakpointName = copy.breakpointName ?? ANY_BREAKPOINT
    const variableId = boundVariableAt(index, copy.id, "sticky", "top")
    const variable =
      variableId === null
        ? null
        : (doc.variables.find(candidate => candidate.id === variableId) ?? null)
    hits.push({
      breakpointName,
      nodeId: copy.id,
      variableId,
      variableName: variable?.name ?? null,
      offCommand:
        variableId === null
          ? null
          : `caliper variables set ${variableId} --bp ${breakpointName}=off --project ${projectId}`,
    })
  }
  return hits
}

/** sticky 副本但父级读不到(off-page 快照没有父级信息):不判,只标记 */
function stickyParentUnknown(layer: CheckLayerInput): boolean {
  return layer.copies.some(
    copy =>
      (copy.position === "sticky" || copy.values.sticky !== null) &&
      (copy.parentLayout === undefined || copy.parentLayout === null)
  )
}

export function buildSpecCheck(input: SpecCheckInput): SpecCheckBody {
  const offpageSnapshot = input.offpageSnapshot ?? null
  const layers: CheckLayerBody[] = []
  const summary = {
    layers: 0,
    items: 0,
    exact: 0,
    near: 0,
    none: 0,
    bound: 0,
    framerVariable: 0,
    notPx: 0,
    missedChange: 0,
    stickySingleColumn: 0,
  }

  for (const layer of input.layers) {
    const logical =
      layer.target.breakpointName === null
        ? null
        : matchLogical(layer.target.breakpointName, input.doc.breakpoints)
    const items = itemsForLayer(layer, input.doc, input.index, {
      projectId: input.projectId,
      offpageSnapshot,
    })
    for (const item of items) {
      if (item.status === "exact") summary.exact++
      else if (item.status === "near") summary.near++
      else if (item.status === "none") summary.none++
      else if (item.status === "bound") summary.bound++
      else if (item.status === "framer-variable") summary.framerVariable++
      else summary.notPx++
      if (item.missedChange !== null) summary.missedChange++
    }
    summary.items += items.length
    const stickySingleColumn = stickyHitsForLayer(layer, input.doc, input.index, input.projectId)
    summary.stickySingleColumn += stickySingleColumn.length
    layers.push({
      node: {
        id: layer.target.id,
        name: layer.target.name,
        breakpointName: layer.target.breakpointName,
        breakpointId: logical?.id ?? null,
      },
      copies: layer.copies.map(copy => ({
        nodeId: copy.id,
        name: copy.name,
        breakpointName: copy.breakpointName,
      })),
      offpage: layer.offpage,
      unreadableCopies: [...layer.unreadableCopies],
      items,
      stickySingleColumn,
      ...(stickyParentUnknown(layer) ? { stickyParentUnknown: true as const } : {}),
    })
  }
  summary.layers = layers.length

  const notes: string[] = []
  if (!input.indexPresent) {
    notes.push(
      "CaliperBindings.ts was not found, so already-bound components could not be detected. Open Caliper and run Sync site once, then run check again."
    )
  }
  if (input.layers.some(layer => layer.unreadableCopies.length > 0)) {
    notes.push(
      "Some breakpoint copies could not be read; they take no part in the signatures and are listed in unreadableCopies."
    )
  }

  return {
    ok: true,
    tool: "caliper",
    mode: "check",
    readOnly: true,
    projectId: input.projectId,
    sessionId: input.sessionId,
    indexPresent: input.indexPresent,
    layers,
    summary,
    notes,
  }
}

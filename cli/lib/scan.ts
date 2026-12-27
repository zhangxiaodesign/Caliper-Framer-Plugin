/**
 * `caliper scan --page` —— 整页只读扫描出 plan.json 草案。
 *
 * 只做三件事,不重复实现规则:
 * · 页面节点按逻辑图层分组(`originalId || id`,主断点副本为 target);
 * · 推荐 / 漏改 / 单列粘性提示全部走 `check.ts` 的 `buildSpecCheck`
 * (即 `core/specCheck.ts` 的同一套规则);
 * · 有待处理信号的 exact(可选 near)推荐转成 `caliper apply --plan` 的 bind 草案。
 *
 * 只读:不写库、不写账本、不写画布。`--out` 只落盘草案 JSON。
 */

import { writeFile } from "node:fs/promises"

import { SLOTS } from "../../src/core/cssValue.ts"
import type { BindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import type { BindNodeView } from "./bindFlow.ts"
import {
  buildSpecCheck,
  type CheckLayerBody,
  type CheckLayerInput,
  type SpecCheckBody,
} from "./check.ts"
import type { CanvasValues, PageScanNode, RawPageScan } from "./scripts.ts"

/**
 * 草案里的一条 —— 字段名和 `plan.ts` 的 bind 操作对齐
 * (`parsePlan` 把 `node` / `variable` 读成 `nodeId` / `variableId`)。
 */
export interface DraftBindOp {
  op: "bind"
  node: string
  target: string
  variable: string
}

export interface DraftPlan {
  operations: DraftBindOp[]
}

export interface ScanLayerGroup {
  /** 主断点副本(`!isReplica && originalId == null`,否则首个可读副本);整组读不出时为 null */
  target: BindNodeView | null
  /** 同一逻辑图层的全部可读断点副本 */
  copies: BindNodeView[]
  /** 画布值读不到的副本 id —— 不算进签名,但不静默丢掉 */
  unreadableCopies: string[]
}

function nodeView(node: PageScanNode): BindNodeView {
  return {
    id: node.id,
    name: node.name ?? node.id,
    breakpointName: node.breakpointName ?? null,
    values: node.values as CanvasValues,
    isReplica: node.isReplica === true,
    position: node.position ?? null,
    ...(node.parentLayout !== undefined ? { parentLayout: node.parentLayout } : {}),
    ...(node.framerVariables && node.framerVariables.length > 0
      ? { framerVariables: node.framerVariables }
      : {}),
  }
}

/**
 * 逻辑图层分组:`originalId || id`。跨断点副本(副本带 originalId)归回主图层;
 * 以主断点副本(`!isReplica && originalId == null`)为 target,没有就取首个。
 */
export function groupScanLayers(scan: RawPageScan): ScanLayerGroup[] {
  const groups = new Map<string, PageScanNode[]>()
  for (const node of Object.values(scan.nodes)) {
    const key = node.originalId ?? node.id
    const list = groups.get(key)
    if (list) list.push(node)
    else groups.set(key, [node])
  }

  const out: ScanLayerGroup[] = []
  for (const nodes of groups.values()) {
    const copies: BindNodeView[] = []
    const unreadableCopies: string[] = []
    let target: BindNodeView | null = null
    for (const node of nodes) {
      if (node.exists !== true || node.values === null) {
        unreadableCopies.push(node.id)
        continue
      }
      const view = nodeView(node)
      copies.push(view)
      if (target === null && node.isReplica !== true && (node.originalId ?? null) === null) {
        target = view
      }
    }
    if (target === null) target = copies[0] ?? null
    out.push({ target, copies, unreadableCopies })
  }
  return out
}

/**
 * 一条检查项的 bind target —— 和 `check.ts` 的 `bindCommands` 同一写法:
 * 圆角全部分量合并时用整体 `borderRadius`(四角同变量),其余逐分量
 * (`padding.top` / `gap.vertical` / `anchor.top`)。这样草案既能被
 * `parsePlan` 读回,也能被 `caliper apply --plan` 逐条执行
 * (`bind.ts` 的 parsePropertySlot 只认 borderRadius 的整体写法)。
 */
export function targetsFor(item: { property: string; slots: readonly string[] }): string[] {
  const slots = (SLOTS as Record<string, readonly string[]>)[item.property]
  const merged = slots !== undefined && item.slots.length === slots.length
  if (merged && item.property === "borderRadius") return ["borderRadius"]
  return item.slots.map(slot => `${item.property}.${slot}`)
}

/** 待处理信号:有推荐空间 / Framer 变量 / 漏改提示 / 单列粘性提示 */
function hasSignal(layer: CheckLayerBody): boolean {
  return (
    layer.items.some(
      item =>
        item.status === "exact" ||
        item.status === "near" ||
        item.status === "none" ||
        item.status === "framer-variable" ||
        item.missedChange !== null
    ) || layer.stickySingleColumn.length > 0
  )
}

function draftOperations(
  layers: readonly CheckLayerBody[],
  includeNear: boolean
): DraftBindOp[] {
  const operations: DraftBindOp[] = []
  const seen = new Set<string>()
  for (const layer of layers) {
    for (const item of layer.items) {
      if (item.recommendation === null) continue
      if (item.status !== "exact" && !(includeNear && item.status === "near")) continue
      for (const target of targetsFor(item)) {
        const key = `${layer.node.id}\u0000${target}`
        if (seen.has(key)) continue
        seen.add(key)
        operations.push({
          op: "bind",
          node: layer.node.id,
          target,
          variable: item.recommendation.variableId,
        })
      }
    }
  }
  return operations
}

export interface BuildPageScanInput {
  projectId: string
  sessionId: string
  doc: CaliperDocument
  index: BindingIndex
  /** CaliperBindings.ts 是否存在 —— 缺了只能给出推荐,已绑状态无从判断 */
  indexPresent: boolean
  scan: RawPageScan
  page: { id: string; path: string }
  includeNear: boolean
  allLayers: boolean
  /** `--out` 的文件路径;有值时写进 JSON 的 `planFile` */
  planFile?: string | null
}

export interface PageScanBody {
  ok: true
  tool: "caliper"
  mode: "scan"
  readOnly: true
  projectId: string
  sessionId: string
  page: { id: string; path: string }
  indexPresent: boolean
  scannedNodes: number
  scannedLayers: number
  layers: CheckLayerBody[]
  summary: SpecCheckBody["summary"]
  draftPlan: DraftPlan
  planFile?: string
  notes: string[]
}

export function buildPageScan(input: BuildPageScanInput): PageScanBody {
  const groups = groupScanLayers(input.scan)
  const checkLayers: CheckLayerInput[] = []
  for (const group of groups) {
    if (group.target === null) continue
    checkLayers.push({
      target: group.target,
      copies: group.copies,
      offpage: false,
      unreadableCopies: group.unreadableCopies,
    })
  }

  const spec = buildSpecCheck({
    projectId: input.projectId,
    sessionId: input.sessionId,
    doc: input.doc,
    index: input.index,
    indexPresent: input.indexPresent,
    layers: checkLayers,
    offpageSnapshot: null,
  })

  const operations = draftOperations(spec.layers, input.includeNear)
  const layers = input.allLayers ? spec.layers : spec.layers.filter(hasSignal)

  const notes = [...spec.notes]
  for (const error of input.scan.codeFileErrors) {
    notes.push(`Reading ${error.name} failed: ${error.message}`)
  }
  const skipped = groups.length - checkLayers.length
  if (skipped > 0) {
    notes.push(
      `${skipped} logical layer(s) had no readable copies; they are counted in scannedLayers but checked nowhere.`
    )
  }
  if (operations.length === 0) {
    notes.push(
      "Nothing to recommend on this page: the draft plan is empty. An empty plan cannot be fed to `caliper apply` (it is rejected on purpose); run scan again after the library or the canvas changes."
    )
  }

  return {
    ok: true,
    tool: "caliper",
    mode: "scan",
    readOnly: true,
    projectId: input.projectId,
    sessionId: input.sessionId,
    page: input.page,
    indexPresent: input.indexPresent,
    scannedNodes: Object.keys(input.scan.nodes).length,
    scannedLayers: groups.length,
    layers,
    summary: spec.summary,
    draftPlan: { operations },
    ...(input.planFile != null ? { planFile: input.planFile } : {}),
    notes,
  }
}

/** `--out` 落盘:`JSON.stringify(draftPlan, null, 2) + "\n"`,空草案也写出 */
export async function writeDraftPlanFile(path: string, draftPlan: DraftPlan): Promise<void> {
  await writeFile(path, JSON.stringify(draftPlan, null, 2) + "\n", "utf8")
}

/**
 * 第 6 期:面板记一批 —— 纯函数。
 *
 * 面板的每个提交点(改库、绑定、套预设、同步)在动手前后各拍一次
 * 库 + 受影响图层的样子,这里负责把它们变成和 CLI `--apply` 同格式的
 * `BatchRecord`(变量前后值、图层属性前后值、前后绑定、刻度规则)。
 *
 * 只收真正变了的分量;没变就返回 null,不写空批次。
 */

import { SLOTS, type FusedProperty } from "../core/cssValue.ts"
import {
  changedVariableIds,
  diffSnapshots,
  type BatchRecord,
  type BindingSnapshot,
} from "../core/caliperHistory.ts"
import type { CaliperDocument } from "../core/types.ts"

const FUSED_PROPERTIES: readonly FusedProperty[] = ["padding", "gap", "borderRadius", "sticky", "grid", "size", "anchor"]

/** 每个分量各有自己的画布值 —— 留底 / 撤销必须按分量记 */
const PER_COMPONENT: ReadonlySet<FusedProperty> = new Set(["grid", "size", "anchor"])

/** 一个图层在一批开始 / 结束时的样子 */
export interface CapturedNode {
  id: string
  /** 融合属性的画布原值(融合属性整串,和 CLI 留底同一口径) */
  canvas: Partial<Record<FusedProperty, string | null>>
  /** grid 每个分量的规范值(各是一个独立原生字段,不能共用一条字符串) */
  gridCanvas?: Partial<Record<string, string | null>>
  /** size 每个分量的规范值(同上;null = 不限制) */
  sizeCanvas?: Partial<Record<string, string | null>>
  /** anchor 每条 pin 的规范值(同上;null = 未固定) */
  anchorCanvas?: Partial<Record<string, string | null>>
  /** 这个图层是断点副本吗(锚点撤销判「继承 vs 自己的覆盖」) */
  isReplica?: boolean
  /** 副本对应的主图层四条 pin(读不到 = null) */
  anchorPrimary?: Partial<Record<string, string | null>> | null
  /** 每个分量当前绑的 variable;字面量槽不在列表里(它们不归 variable 管) */
  bindings: { property: string; slot: string; variable: string }[]
}

export type NodeCapture = ReadonlyMap<string, CapturedNode>

function variableAt(node: CapturedNode | undefined, property: string, slot: string): string | null {
  if (!node) return null
  const found = node.bindings.find(binding => binding.property === property && binding.slot === slot)
  return found ? found.variable : null
}

function canvasAt(node: CapturedNode | undefined, property: FusedProperty, slot: string): string | null {
  // grid / size 的每个分量各是一个独立字段 —— 按分量取,不能按属性取一条
  if (property === "grid") return node?.gridCanvas?.[slot] ?? null
  if (property === "size") return node?.sizeCanvas?.[slot] ?? null
  if (property === "anchor") return node?.anchorCanvas?.[slot] ?? null
  return node?.canvas[property] ?? null
}

/**
 * 前后两次图层快照 → 绑定留底条目。
 *
 * 每条对应一个「节点 + 属性分量」;同一属性的画布值重复写在各条上
 * (撤销计划按「节点 + 属性」去重)。
 *
 * `canvasOnly` 标在「绑定没变、只有画布变」的条目上 —— 撤销时只比画布、不碰账本。
 */
export function collectBindingChanges(before: NodeCapture, after: NodeCapture): BindingSnapshot[] {
  const ids = new Set([...before.keys(), ...after.keys()])
  const entries: BindingSnapshot[] = []

  for (const nodeId of [...ids].sort()) {
    const beforeNode = before.get(nodeId)
    const afterNode = after.get(nodeId)
    for (const property of FUSED_PROPERTIES) {
      const slots = SLOTS[property] as readonly string[]
      const changedSlots = slots.filter(
        slot => variableAt(beforeNode, property, slot) !== variableAt(afterNode, property, slot)
      )
      const canvasChangedSlots = slots.filter(
        slot => canvasAt(beforeNode, property, slot) !== canvasAt(afterNode, property, slot)
      )
      // 绑定变了:每条改动的分量一条(画布值挂在同一条上,撤销按属性 / 分量去重);
      // 只有画布变:一条就够,标 canvasOnly —— 不要为同一份画布值写满四个分量。
      // grid / size / anchor 例外:每个分量各有自己的画布值,画布变时必须逐分量记。
      const recordSlots =
        changedSlots.length > 0
          ? changedSlots
          : canvasChangedSlots.length > 0
            ? PER_COMPONENT.has(property)
              ? canvasChangedSlots
              : [slots[0]]
            : []
      for (const slot of recordSlots) {
        const beforeVariable = variableAt(beforeNode, property, slot)
        const afterVariable = variableAt(afterNode, property, slot)
        entries.push({
          nodeId,
          property,
          slot,
          beforeVariable,
          afterVariable,
          beforePending: null,
          afterPending: null,
          canvasBefore: canvasAt(beforeNode, property, slot),
          canvasAfter: canvasAt(afterNode, property, slot),
          // 锚点:副本这条边原来是继承主图层(主图层同一分量有 pin)→ 撤销写回继承(BRIEF 4)
          ...(property === "anchor" &&
          beforeNode?.isReplica === true &&
          (beforeNode.anchorPrimary?.[slot] ?? null) !== null
            ? { anchorInherited: true as const }
            : {}),
          panel: true,
          ...(changedSlots.length > 0 ? {} : { canvasOnly: true as const }),
        })
      }
    }
  }

  return entries
}

export interface PanelBatchInput {
  batchId: string
  projectId: string
  createdAt: string
  operations: string[]
  beforeDoc: CaliperDocument
  afterDoc: CaliperDocument
  bindings: readonly BindingSnapshot[]
}

/**
 * 把一次面板操作拍成一批。
 *
 * 什么都没变(库、刻度、绑定全一样)返回 null —— 不往历史里写空批次。
 */
export function buildPanelBatchRecord(input: PanelBatchInput): BatchRecord | null {
  const changed = changedVariableIds(input.beforeDoc, input.afterDoc)
  const diff = diffSnapshots(input.beforeDoc, input.afterDoc, changed)
  const scaleBefore = input.beforeDoc.scale ?? null
  const scaleAfter = input.afterDoc.scale ?? null
  const scaleTouched = JSON.stringify(scaleBefore) !== JSON.stringify(scaleAfter)
  const hasVariableChanges = Object.keys(diff.before).length > 0 || Object.keys(diff.after).length > 0

  if (!hasVariableChanges && !scaleTouched && input.bindings.length === 0) return null

  return {
    version: 1,
    batchId: input.batchId,
    projectId: input.projectId,
    createdAt: input.createdAt,
    kind: "apply",
    undoes: null,
    revisionBefore: input.beforeDoc.revision ?? 0,
    revisionAfter: input.afterDoc.revision ?? 0,
    before: diff.before,
    after: diff.after,
    operations: [...input.operations],
    ...(scaleTouched ? { scaleBefore, scaleAfter } : {}),
    ...(input.bindings.length > 0 ? { bindings: [...input.bindings] } : {}),
    source: "panel",
  }
}

/**
 * 撤销 / 重做之后,用「实际写成了哪几处」生成新批次的留底条目。
 *
 * `undoBindings` 来自 `planPanelRestore`(前 / 后已对调),这里只负责计数 ——
 * 状态条上的 `{n}` 按「真的动了的处数」算,不把跳过的算进去。
 */
export function restoredItemCount(
  library: { restored: readonly string[]; removed: readonly string[]; changes: readonly unknown[] },
  bindings: number,
  canvas: number
): number {
  return library.restored.length + library.removed.length + bindings + canvas
}

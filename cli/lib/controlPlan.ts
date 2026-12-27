/**
 * 组件实例控件绑定的计划层—— 纯函数，不碰 framer、不落盘。
 *
 * 口径跟固定属性 `bind` 一致：
 * · 同一逻辑图层的全部断点副本一起处理；
 * · 每个副本按**它自己的断点**解析 variable；
 * · 没值 / 类型不符 / Framer 自己的变量 / 控件消失或改型：逐条点名，不写。
 *
 * 首批只支持 number / padding 两类控件（测试项目里可复验的两类）。
 * 继承：副本当前值与主图层相同、目标值也与主图层相同时不写副本，让它继续继承；
 * Framer API 不能删除副本覆盖，所以写过的副本撤销时只能恢复同值（见 STORAGE.md）。
 */

import { matchLogical } from "../../src/core/breakpoints.ts"
import {
  controlPlanValue,
  decodeControlBindingsCompact,
  normalizeControlCanvasValue,
  supportedControlType,
  type SupportedControlType,
} from "../../src/core/controlBinding.ts"
import {
  overlayPendingControls,
  pendingForNode,
  type BindingIndex,
  type PendingBinding,
} from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { resolveVariable, resolvedNumber } from "../../src/core/valueModel.ts"
import type { BindSkip, PlannedCanvasWrite } from "./bind.ts"
import { unresolvedReason } from "./bind.ts"
import { CliError } from "./errors.ts"
import type { ControlNodeRecord } from "./controlScripts.ts"
import type { SyncCanvasWrite, SyncItem } from "./sync.ts"

export interface ControlBindPlan {
  pending: PendingBinding[]
  canvas: PlannedCanvasWrite[]
  /**
   * 跳写副本的留底：same-as-main 没有真写画布，但历史仍要按副本
   * 记下 before / after，撤销才能逐副本恢复（或由撤销计划点名继承限制）。
   */
  historyCanvas: PlannedCanvasWrite[]
  skipped: BindSkip[]
  notes: string[]
}

export interface ControlBindInput {
  doc: CaliperDocument
  index: BindingIndex
  records: readonly ControlNodeRecord[]
  /** 用户点名的实例节点 */
  targetId: string
  controlKey: string
  /** null = 解绑 */
  variableId: string | null
  batchId: string
  at: string
}

const NUMERIC_CATEGORIES: ReadonlySet<string> = new Set([
  "spacing",
  "layout",
  "radius",
  "position",
])

/** 逻辑图层 key：原件自己；副本跟 originalId 走（和现有配对同一口径） */
export function controlLogicalKey(record: ControlNodeRecord): string {
  return record.originalId ?? (record.exists ? record.id : record.id)
}

function groupCopies(
  records: readonly ControlNodeRecord[],
  target: ControlNodeRecord
): ControlNodeRecord[] {
  const key = controlLogicalKey(target)
  const copies = records.filter(record => record.exists && controlLogicalKey(record) === key)
  if (!copies.some(record => record.id === target.id)) copies.unshift(target)
  return copies
}

function findMain(
  records: readonly ControlNodeRecord[],
  target: ControlNodeRecord
): ControlNodeRecord | null {
  const key = controlLogicalKey(target)
  return (
    records.find(record => record.exists && record.id === key) ??
    records.find(record => record.exists && !record.isReplica && controlLogicalKey(record) === key) ??
    null
  )
}

/** 某个 variable 在某个断点解析成 px；失败给 null（原因由调用方组装） */
function resolvePx(
  input: Pick<ControlBindInput, "doc">,
  variableId: string,
  breakpointName: string | null
): { px: number } | { reason: string } {
  const variable = input.doc.variables.find(candidate => candidate.id === variableId)
  if (!variable) return { reason: "references a missing variable" }
  const logical = breakpointName === null ? null : matchLogical(breakpointName, input.doc.breakpoints)
  const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)
  if (resolution.kind === "invalid") return { reason: unresolvedReason(resolution.reason) }
  if (resolution.kind === "off") return { reason: "variable is off at this breakpoint" }
  const px = resolvedNumber(resolution)
  return px === null ? { reason: "no numeric value at this breakpoint" } : { px }
}

function categoryAllows(controlType: SupportedControlType, category: string): boolean {
  if (controlType === "padding") return category === "spacing"
  return NUMERIC_CATEGORIES.has(category)
}

export function buildControlBindPlan(input: ControlBindInput): ControlBindPlan {
  const target = input.records.find(record => record.id === input.targetId)
  if (!target || !target.exists) {
    throw new CliError(
      "NODE_NOT_FOUND",
      `Component instance ${input.targetId} was not found in this project.`,
      "Pass a component instance node id; `control.<key>` only works on ComponentInstanceNode."
    )
  }
  const targetControl = target.controls[input.controlKey]
  // 复核:控件读不出 ≠ 这实例没有控件 —— 读失败要报读失败,不能报「找不到控件」
  if (target.error && input.variableId !== null) {
    throw new CliError(
      "CONTROL_READ_FAILED",
      `${target.name ?? target.id}: ${target.error}`,
      "Caliper could not read this instance's controls, so nothing was planned. Make the page reachable and retry."
    )
  }
  if (targetControl === undefined && input.variableId !== null) {
    const available = Object.keys(target.controls).join(", ") || "(none)"
    throw new CliError(
      "CONTROL_NOT_FOUND",
      `${target.name ?? target.id} has no control ${input.controlKey}.`,
      `Available control keys: ${available}`
    )
  }
  const targetKind = targetControl === undefined ? null : supportedControlType(targetControl.type)
  if (input.variableId !== null) {
    if (targetKind === null) {
      throw new CliError(
        "CONTROL_TYPE_UNSUPPORTED",
        `Control ${input.controlKey} is a ${targetControl?.type ?? "unknown"} control; this CLI batch only writes number and padding controls.`,
        "Use the Framer panel for other control types; gap / borderRadius are intentionally not written until they are verified in the test project."
      )
    }
    if (targetControl?.reference) {
      throw new CliError(
        "FRAMER_VARIABLE",
        `Control ${input.controlKey} is bound to a Framer variable; Caliper does not override it.`,
        "Remove the Framer variable binding in Framer first, then run the same command."
      )
    }
  }

  const variable =
    input.variableId === null
      ? null
      : (input.doc.variables.find(candidate => candidate.id === input.variableId) ?? null)
  if (input.variableId !== null && variable === null) {
    throw new CliError(
      "VARIABLE_NOT_FOUND",
      `No variable with id ${input.variableId}`,
      "Run `caliper variables list` to see ids."
    )
  }
  if (variable !== null && targetKind !== null && !categoryAllows(targetKind, variable.category)) {
    const expected = targetKind === "padding" ? "spacing" : "spacing / layout / radius / position"
    throw new CliError(
      "CATEGORY_MISMATCH",
      `${variable.name} is a ${variable.category} variable; ${targetKind} controls only take ${expected} variables`,
      `Bind a variable whose category matches the control (${expected}).`
    )
  }

  const copies = groupCopies(input.records, target)
  const main = findMain(input.records, target)
  const pending: PendingBinding[] = []
  const skipped: BindSkip[] = []
  const notes: string[] = []

  /** 每个副本解析出的目标值（解绑时为 null） */
  const desired = new Map<string, { kind: SupportedControlType; next: string; current: string | null }>()

  for (const copy of copies) {
    // 复核 S1:非目标副本读失败时，不能误报成「这个副本没有这个控件」。
    if (copy.error) {
      skipped.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: copy.breakpointName,
        reason: `this copy's controls could not be read: ${copy.error}`,
      })
      continue
    }
    const control = copy.controls[input.controlKey]
    const baseline = decodeControlBindingsCompact(input.index.nodes[copy.id]).find(
      binding => binding.controlKey === input.controlKey
    )?.variable ?? null

    if (input.variableId === null) {
      pending.push({
        nodeId: copy.id,
        property: "control",
        slot: input.controlKey,
        variable: null,
        batchId: input.batchId,
        at: input.at,
        baseline,
      })
      continue
    }

    if (control === undefined) {
      skipped.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: copy.breakpointName,
        reason: `control ${input.controlKey} does not exist on this copy`,
      })
      continue
    }
    const kind = supportedControlType(control.type)
    if (kind === null || kind !== targetKind) {
      skipped.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: copy.breakpointName,
        reason: `control ${input.controlKey} is ${control.type}; this copy was left alone`,
      })
      continue
    }
    if (control.reference) {
      skipped.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: copy.breakpointName,
        reason: `control ${input.controlKey} is bound to a Framer variable; Caliper does not override it`,
        status: "framer-variable",
      })
      continue
    }
    if (
      copy.isReplica &&
      copy.breakpointName === null &&
      input.doc.breakpoints.length > 0
    ) {
      skipped.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: null,
        reason: "this copy's breakpoint could not be read, so nothing was written to it",
      })
      continue
    }
    const resolution = resolvePx(
      input,
      input.variableId,
      copy.breakpointName
    )
    if ("reason" in resolution) {
      skipped.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: copy.breakpointName,
        reason: resolution.reason,
      })
      continue
    }
    const current = normalizeControlCanvasValue(kind, control.value)
    const next = controlPlanValue(kind, resolution.px)
    desired.set(copy.id, { kind, next, current })
    pending.push({
      nodeId: copy.id,
      property: "control",
      slot: input.controlKey,
      variable: input.variableId,
      batchId: input.batchId,
      at: input.at,
      baseline,
    })
  }

  // 主图层的目标值：副本「继承」判断用
  let mainDesired: { next: string; current: string | null } | null = null
  if (main !== null) {
    const mainControl = main.controls[input.controlKey]
    const mainKind = mainControl ? supportedControlType(mainControl.type) : null
    if (mainControl && mainKind !== null && !mainControl.reference && input.variableId !== null) {
      const resolution = resolvePx(input, input.variableId, main.breakpointName)
      if (!("reason" in resolution)) {
        mainDesired = {
          next: controlPlanValue(mainKind, resolution.px),
          current: normalizeControlCanvasValue(mainKind, mainControl.value),
        }
      }
    }
  }

  const canvas: PlannedCanvasWrite[] = []
  const historyCanvas: PlannedCanvasWrite[] = []
  for (const copy of copies) {
    const targetValue = desired.get(copy.id)
    if (!targetValue) continue
    const { kind, next, current } = targetValue
    if (current === next) continue
    const logical = copy.breakpointName === null ? null : matchLogical(copy.breakpointName, input.doc.breakpoints)
    // 断点同值不能证明继承：这里只判断「主图层本批会写、副本当前值与目标值都跟主图层一致」，
    // 不写副本 = 保留它原来的继承 / 覆盖状态。两种情况都安全：原来继承的继续继承，
    // 原来就是显式同值覆盖的也保持原样。
    const sameAsMainWrite =
      copy.isReplica &&
      main !== null &&
      copy.id !== main.id &&
      mainDesired !== null &&
      mainDesired.next !== mainDesired.current &&
      current === mainDesired.current &&
      next === mainDesired.next
    if (sameAsMainWrite) {
      notes.push(
        `${copy.name ?? copy.id} (${copy.breakpointName ?? copy.id}) is left untouched: the main layer writes the same ${input.controlKey} value, so its current inheritance / override state is preserved. Its displayed value may still show the old number (the Framer API cannot tell inheritance from an explicit same-value override); run \`caliper sync\` to bring it in line.`
      )
      // P1:没有真写，但这张副本之后可能被 sync / 继承带到新值；历史仍要
      // 记下它本批的前后值，撤销才能逐副本恢复，而不是只恢复主实例。
      historyCanvas.push({
        nodeId: copy.id,
        name: copy.name ?? copy.id,
        breakpointName: copy.breakpointName,
        breakpointId: logical?.id ?? null,
        property: "control",
        slot: input.controlKey,
        current,
        next,
        px: kind === "number" ? Number(next) : Number(next.slice(0, -2)),
        controlType: kind,
        controlSameAsMain: true,
        ...(main !== null && copy.id !== main.id ? { mainNodeId: main.id } : {}),
      })
      continue
    }
    canvas.push({
      nodeId: copy.id,
      name: copy.name ?? copy.id,
      breakpointName: copy.breakpointName,
      breakpointId: logical?.id ?? null,
      property: "control",
      slot: input.controlKey,
      current,
      next,
      px: kind === "number" ? Number(next) : Number(next.slice(0, -2)),
      controlType: kind,
      controlSameAsMain: copy.isReplica && current === mainDesired?.current,
      ...(main !== null && copy.id !== main.id ? { mainNodeId: main.id } : {}),
    })
  }

  // 主图层最后写：副本先建立自己的值，主图层再改就不会把已写副本带回去。
  const mainId = main?.id ?? null
  canvas.sort((a, b) => {
    if (a.nodeId === mainId) return 1
    if (b.nodeId === mainId) return -1
    return 0
  })

  if (canvas.length === 0 && historyCanvas.length === 0 && pending.length > 0 && input.variableId !== null) {
    notes.push("Every copy already has the target value; only the binding entry was written.")
  }

  return { pending, canvas, historyCanvas, skipped, notes }
}

export interface ControlSyncPlan {
  items: SyncItem[]
  canvas: SyncCanvasWrite[]
  skipped: string[]
}

export interface ControlSyncInput {
  doc: CaliperDocument
  index: BindingIndex
  records: readonly ControlNodeRecord[]
  vars: readonly string[]
}

/**
 * `caliper sync` 的控件部分。
 *
 * 只看索引 + 待合流里出现过的控件绑定；每个副本按自己的断点解析。
 * 副本继承判断和 bind 一致：当前值 / 目标值都与主图层相同就不写。
 */
export function buildControlSyncPlan(input: ControlSyncInput): ControlSyncPlan {
  const wanted = new Set(input.vars)
  const items: SyncItem[] = []
  const canvas: SyncCanvasWrite[] = []
  const skipped: string[] = []
  const byId = new Map(input.records.filter(record => record.exists).map(record => [record.id, record]))
  const records = input.records.filter(record => record.exists)
  const groupKeyOf = (id: string): string => {
    const record = byId.get(id)
    return record ? controlLogicalKey(record) : id
  }

  const nodeIds = new Set<string>(Object.keys(input.index.nodes))
  for (const entry of input.index.pending ?? []) {
    if (entry.property === "control") nodeIds.add(entry.nodeId)
  }

  /** 主图层每个控件在当前断点解析出的目标值，供副本继承判断 */
  const mainDesired = new Map<string, { next: string; current: string | null }>()
  for (const record of records) {
    if (record.isReplica || record.id !== controlLogicalKey(record)) continue
    const controls = overlayPendingControls(
      decodeControlBindingsCompact(input.index.nodes[record.id]),
      pendingForNode(input.index, record.id)
    ).controls
    for (const control of controls) {
      if (wanted.size > 0 && !wanted.has(control.variable)) continue
      const target = record.controls[control.controlKey]
      const kind = target ? supportedControlType(target.type) : null
      if (!target || kind === null || target.reference) continue
      const resolution = resolvePx(input, control.variable, record.breakpointName)
      if ("reason" in resolution) continue
      mainDesired.set(`${record.id}\u0000${control.controlKey}`, {
        next: controlPlanValue(kind, resolution.px),
        current: normalizeControlCanvasValue(kind, target.value),
      })
    }
  }

  for (const nodeId of nodeIds) {
    const controls = overlayPendingControls(
      decodeControlBindingsCompact(input.index.nodes[nodeId]),
      pendingForNode(input.index, nodeId)
    ).controls
    if (controls.length === 0) continue
    const record = byId.get(nodeId)
    if (!record) {
      skipped.push(`${nodeId}: component instance no longer exists, or is not on a page Caliper can read`)
      continue
    }

    if (record.error) {
      skipped.push(
        `${record.name ?? record.id}: ${record.error}; nothing was written for this instance`
      )
      continue
    }
    for (const binding of controls) {
      if (wanted.size > 0 && !wanted.has(binding.variable)) continue
      const target = record.controls[binding.controlKey]
      if (!target) {
        skipped.push(`${record.name ?? record.id} control.${binding.controlKey}: control no longer exists on this instance`)
        continue
      }
      const kind = supportedControlType(target.type)
      if (kind === null) {
        skipped.push(
          `${record.name ?? record.id} control.${binding.controlKey}: ${target.type} controls are not written in this batch (only number / padding)`
        )
        continue
      }
      if (target.reference) {
        items.push({
          nodeId,
          name: record.name ?? record.id,
          breakpointName: record.breakpointName,
          property: "control",
          slot: binding.controlKey,
          from: normalizeControlCanvasValue(kind, target.value),
          to: normalizeControlCanvasValue(kind, target.value),
          slots: [],
          status: "framer-variable",
          reason: "bound to a Framer variable; Caliper does not override it",
        })
        continue
      }
      if (
        record.isReplica &&
        record.breakpointName === null &&
        input.doc.breakpoints.length > 0
      ) {
        skipped.push(
          `${record.name ?? record.id} control.${binding.controlKey}: this copy's breakpoint could not be read, so nothing was written to it`
        )
        continue
      }
      const resolution = resolvePx(input, binding.variable, record.breakpointName)
      if ("reason" in resolution) {
        skipped.push(`${record.name ?? record.id} control.${binding.controlKey}: ${resolution.reason}`)
        items.push({
          nodeId,
          name: record.name ?? record.id,
          breakpointName: record.breakpointName,
          property: "control",
          slot: binding.controlKey,
          from: normalizeControlCanvasValue(kind, target.value),
          to: null,
          slots: [],
          status: "unresolved",
          reason: resolution.reason,
        })
        continue
      }
      const current = normalizeControlCanvasValue(kind, target.value)
      const next = controlPlanValue(kind, resolution.px)
      const main = byId.get(groupKeyOf(nodeId))
      const mainKey = `${main?.id ?? ""}\u0000${binding.controlKey}`
      const mainValue = mainDesired.get(mainKey) ?? null
      const sameAsMainWrite =
        record.isReplica === true &&
        main !== undefined &&
        main.id !== record.id &&
        mainValue !== null &&
        mainValue.next !== mainValue.current &&
        current === mainValue.current &&
        next === mainValue.next
      if (current === next || sameAsMainWrite) {
        items.push({
          nodeId,
          name: record.name ?? record.id,
          breakpointName: record.breakpointName,
          property: "control",
          slot: binding.controlKey,
          from: current,
          to: next,
          slots: [{ slot: binding.controlKey, px: resolution.px }],
          status: sameAsMainWrite ? "follows-main" : "unchanged",
          ...(sameAsMainWrite
            ? {
                reason:
                  "left untouched; the main layer writes the same value and the copy keeps its current state. The displayed value may still show the old number until a later sync (inheritance and an explicit same-value override look identical to the API)",
              }
            : {}),
        })
        continue
      }
      items.push({
        nodeId,
        name: record.name ?? record.id,
        breakpointName: record.breakpointName,
        property: "control",
        slot: binding.controlKey,
        from: current,
        to: next,
        slots: [{ slot: binding.controlKey, px: resolution.px }],
        status: "write",
      })
      canvas.push({
        nodeId,
        property: "control",
        slot: binding.controlKey,
        expected: current,
        next,
        controlType: kind,
        ...(main !== undefined && main.id !== record.id ? { mainNodeId: main.id } : {}),
      })
    }
  }

  // 复核 F4:副本先写、主图层最后写。sync 原来按 nodeIds 顺序 push，
  // 主图层先写会把继承副本的现值一起改掉，副本随后按旧 expected 写就 conflict。
  const isMainNode = (nodeId: string): boolean => {
    const record = byId.get(nodeId)
    return record !== undefined && !record.isReplica && record.id === controlLogicalKey(record)
  }
  canvas.sort((a, b) => Number(isMainNode(a.nodeId)) - Number(isMainNode(b.nodeId)))

  return { items, canvas, skipped }
}

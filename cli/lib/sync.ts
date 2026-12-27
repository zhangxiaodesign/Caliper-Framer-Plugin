/**
 * 第 4a 期 A:`caliper sync` —— 按库把画布写成正确的值(纯函数)。
 *
 * 绑定来源 = 账本派生索引 + 待合流条目(规格 之一 规则 1:待合流盖在索引上)。
 * 逐节点、逐断点副本算出目标 px;只产出「要写什么」,写账本 / 历史 / 画布由 cli.ts 编排。
 *
 * 和 `bind` 的口径一致:每个副本按**它自己的断点**解析 variable;关闭 / 没值 /
 * 引用坏了的分量不动,逐条列出;Framer 自己的变量绑定不覆盖、不算失败。
 */

import {
  overlayPendingBindings,
  pendingEntryKey,
  pendingForNode,
  type BindingIndex,
  type PendingBinding,
} from "../../src/core/bindingIndex.ts"
import { matchLogical } from "../../src/core/breakpoints.ts"
import { applyPatch, type FusedProperty, type Slot } from "../../src/core/cssValue.ts"
import {
  radiusTargetFromLength,
  radiusWriteFor,
  type RadiusTarget,
} from "../../src/core/radius.ts"
import { decodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import { isVariableBinding, type CaliperDocument } from "../../src/core/types.ts"
import { resolveVariable, resolvedNumber } from "../../src/core/valueModel.ts"
import { STICKY_OFF, stickyValueFromPx } from "../../src/core/sticky.ts"
import {
  anchorBindableAt,
  anchorCanvasValue,
  anchorWriteValue,
  isAnchorSlot,
  type AnchorSlot,
} from "../../src/core/anchor.ts"
import {
  gridBindableAt,
  gridCanvasValue,
  isGridNumber,
  isGridSlot,
  isPositiveInteger,
} from "../../src/core/grid.ts"
import {
  SIZE_PLAN_OFF,
  isSizeSlot,
  sizeAllows,
  sizeAllowsOff,
  sizeCanvasValue,
  sizePlanSnapshot,
  sizeWriteValue,
  type SizeSlot,
} from "../../src/core/size.ts"
import { resolvedLength } from "../../src/core/valueModel.ts"
import type { BindingSnapshot } from "./history.ts"
import { CliError } from "./errors.ts"
import { unresolvedReason } from "./bind.ts"
import { buildControlSyncPlan } from "./controlPlan.ts"
import type { ControlNodeRecord } from "./controlScripts.ts"
import type { RawNode } from "./scripts.ts"

export interface SyncItem {
  nodeId: string
  name: string
  breakpointName: string | null
  /** 固定属性名，或 `"control"` */
  property: string
  /** grid / size / anchor / control 专用:这一笔写的是哪一个分量或控件 key */
  slot?: string
  /** 试运行时看到的画布值 */
  from: string | null
  /** 目标值(unchanged / follows-main / framer-variable / unresolved 时等于 from 或 null) */
  to: string | null
  /** 这一笔写入的分量 → px;sticky 关闭时 px 为 null */
  slots: { slot: string; px: number | null }[]
  status: "write" | "follows-main" | "unchanged" | "framer-variable" | "unresolved" | "missing"
  reason?: string
  /** 第 4c 期:这一笔在组件 / 模板 / 其它页,画布走 MCP 程序 */
  offpage?: boolean
}

export interface SyncCanvasWrite {
  nodeId: string
  /** 固定属性名，或 `"control"` */
  property: string
  /** grid / size / anchor / control 专用:写的是哪一个分量或控件 key */
  slot?: string
  expected: string | null
  next: string
  /** 控件专用：计划时读到的类型（写时改型就拒绝） */
  controlType?: string
  /** 第 4c 期:这一笔由 MCP 程序写,不是插件 API */
  offpage?: boolean
  /**
   * sticky 副本专用:主图层 id(原生 originalId)。副本写前允许「本批刚写到主图层的新值」,
   * 那是继承过来的,不算别人改过(见 cli/lib/bindScripts.ts)。
   */
  mainNodeId?: string | null
}

export interface SyncPlan {
  items: SyncItem[]
  canvas: SyncCanvasWrite[]
  /** 不能同步的分量 / 图层(人可读) */
  skipped: string[]
  notes: string[]
}

const FUSED_PROPERTIES: readonly FusedProperty[] = ["padding", "gap", "borderRadius", "sticky", "grid", "size", "anchor"]

/** 融合字符串属性的画布原文;grid / size / anchor 各分量独立,没有整条值 */
function canvasRawText(values: RawNode["values"], property: FusedProperty): string | null {
  if (!values || property === "grid" || property === "size" || property === "anchor") return null
  return values[property] ?? null
}

/** 索引 + 待合流条目里出现过的节点 —— CLI 唯一看得见的图层集合 */
export function syncNodeIds(index: BindingIndex): string[] {
  const ids = new Set<string>(Object.keys(index.nodes))
  for (const entry of index.pending ?? []) ids.add(entry.nodeId)
  return [...ids]
}

export function buildSyncPlan(input: {
  doc: CaliperDocument
  index: BindingIndex
  /** 控件账本 CaliperControls.ts；省略 = 没有控件绑定 */
  controlIndex?: BindingIndex
  nodes: Record<string, RawNode>
  /** 只同步这些 variable 的绑定;空 = 全部 */
  vars: readonly string[]
  /** 组件实例控件数据（buildControlReadScript）；没有控件绑定时可省略 */
  controlNodes?: readonly ControlNodeRecord[]
}): SyncPlan {
  const wanted = new Set(input.vars)
  for (const id of wanted) {
    if (!input.doc.variables.some(variable => variable.id === id)) {
      throw new CliError(
        "VARIABLE_NOT_FOUND",
        `No variable with id ${id}`,
        "Run `caliper variables list` to see ids."
      )
    }
  }

  const items: SyncItem[] = []
  const canvas: SyncCanvasWrite[] = []
  const skipped: string[] = []

  for (const nodeId of syncNodeIds(input.index)) {
    const raw = input.nodes[nodeId]
    const name = raw?.name ?? nodeId
    // 只有控件绑定的节点由 buildControlSyncPlan 处理：组件实例对固定属性 API
    // 是 off-page，但控件能跨页直接写，不能在这里报「够不着」。
    const decoded = decodeBindingsCompact(input.index.nodes[nodeId])
    const overlaid = overlayPendingBindings(decoded, pendingForNode(input.index, nodeId))
    if (overlaid.bindings.length === 0) continue
    if (raw?.offPage) {
      skipped.push(
        `${name} (${nodeId}): inside a component or page template; Framer's Server API cannot address it. Open it in Framer, or sync it from the Caliper panel.`
      )
      continue
    }
    if (!raw || !raw.exists) {
      skipped.push(`${name} (${nodeId}): node no longer exists`)
      continue
    }
    if (!raw.values) {
      skipped.push(`${name} (${nodeId}): canvas values could not be read`)
      continue
    }
    const framerVariables = raw.framerVariables ?? []
    const logical =
      raw.breakpointName === undefined || raw.breakpointName === null
        ? null
        : matchLogical(raw.breakpointName, input.doc.breakpoints)
    /** 这个副本的 sticky 绑定这一档会写 position:sticky —— 锚点四条边都不写(BRIEF 3) */
    let stickyWritesPosition = false

    for (const property of FUSED_PROPERTIES) {
      const bound = overlaid.bindings.filter(
        binding =>
          binding.property === property &&
          isVariableBinding(binding) &&
          (wanted.size === 0 || wanted.has(binding.variable))
      )
      if (bound.length === 0) continue

      if (framerVariables.includes(property)) {
        items.push({
          nodeId,
          name,
          breakpointName: raw.breakpointName ?? null,
          property,
          from: canvasRawText(raw.values, property),
          to: canvasRawText(raw.values, property),
          slots: [],
          status: "framer-variable",
          reason: "bound to a Framer variable; Caliper does not override it",
        })
        continue
      }

      // 圆角:百分比只能整体写 —— 先拼齐四角再判定
      if (property === "borderRadius") {
        const current = canvasRawText(raw.values, property)
        const desired = new Map<string, RadiusTarget>()
        const radiusSlots: { slot: string; px: number | null }[] = []
        for (const binding of bound) {
          if (!isVariableBinding(binding)) continue
          const variable = input.doc.variables.find(candidate => candidate.id === binding.variable)
          if (!variable) {
            skipped.push(`${name} ${property}.${binding.slot}: references a missing variable`)
            continue
          }
          const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)
          const target =
            resolution.kind === "invalid" || resolution.kind === "off"
              ? null
              : radiusTargetFromLength(resolvedLength(resolution))
          if (target === null) {
            skipped.push(
              `${name} ${property}.${binding.slot}: ${
                resolution.kind === "invalid"
                  ? unresolvedReason(resolution.reason)
                  : "no numeric value at this breakpoint"
              }`
            )
            continue
          }
          desired.set(binding.slot, target)
          radiusSlots.push({ slot: binding.slot, px: target.kind === "px" ? target.value : null })
        }
        if (desired.size === 0) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            from: current,
            to: current,
            slots: [],
            status: "unresolved",
            reason: "no component could be resolved at this breakpoint",
          })
          continue
        }
        const decision = radiusWriteFor(current, desired)
        if (decision.kind === "skip") {
          skipped.push(
            `${name} (${nodeId}): percentage radius only works on all four corners together, so nothing was written at this breakpoint`
          )
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            from: current,
            to: current,
            slots: radiusSlots,
            status: "unresolved",
            reason: "percentage radius needs all four corners to share one value",
          })
          continue
        }
        // 和 sticky / grid / size 一样每次显式写:副本不写自己的值就会跟着主图层变
        items.push({
          nodeId,
          name,
          breakpointName: raw.breakpointName ?? null,
          property,
          from: current,
          to: decision.value,
          slots: radiusSlots,
          status: "write",
        })
        canvas.push({
          nodeId,
          property,
          expected: current,
          next: decision.value,
          ...(raw.isReplica === true && typeof raw.originalId === "string" && raw.originalId !== ""
            ? { mainNodeId: raw.originalId }
            : {}),
        })
        continue
      }

      // grid:四个分量各是一个独立数字字段(BRIEF A)
      if (property === "grid") {
        const gridState = raw.values.gridState ?? null
        if (!gridBindableAt(gridState?.layout)) {
          skipped.push(`${name} (${nodeId}): grid bindings only work on layers with a grid layout`)
          continue
        }
        const writes: { slot: string; px: number; current: string | null }[] = []
        for (const binding of bound) {
          if (!isVariableBinding(binding) || !isGridSlot(binding.slot)) continue
          const variable = input.doc.variables.find(candidate => candidate.id === binding.variable)
          if (!variable) {
            skipped.push(`${name} grid.${binding.slot}: references a missing variable`)
            continue
          }
          const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)
          if (resolution.kind !== "value") {
            skipped.push(
              `${name} grid.${binding.slot}: ${
                resolution.kind === "invalid"
                  ? unresolvedReason(resolution.reason)
                  : "no numeric value at this breakpoint"
              }`
            )
            continue
          }
          if (binding.slot === "columns" && !isPositiveInteger(resolution.value)) {
            skipped.push(
              `${name} grid.columns: column count must be a whole number (got ${String(resolution.value)})`
            )
            continue
          }
          const current = gridCanvasValue(gridState, binding.slot)
          // 现值是 auto-fill:不是数字,按冲突处理,不写(BRIEF A)
          if (binding.slot === "columns" && current !== null && !isGridNumber(current)) {
            skipped.push(
              `${name} grid.columns: canvas column count is ${current}, not a number; nothing was written`
            )
            continue
          }
          writes.push({ slot: binding.slot, px: resolution.value, current })
        }
        if (writes.length === 0) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            slots: [],
            status: "unresolved",
            reason: "no component could be resolved at this breakpoint",
            from: null,
            to: null,
          })
          continue
        }
        const mainNodeId =
          raw.isReplica === true && typeof raw.originalId === "string" && raw.originalId !== ""
            ? raw.originalId
            : null
        for (const write of writes) {
          const next = String(write.px)
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            slot: write.slot,
            from: write.current,
            to: next,
            slots: [{ slot: write.slot, px: write.px }],
            // grid 和 sticky 一样每次显式写:副本不写自己的值就会跟着主图层变
            status: "write",
          })
          canvas.push({
            nodeId,
            property,
            slot: write.slot,
            expected: write.current,
            next,
            ...(mainNodeId !== null ? { mainNodeId } : {}),
          })
        }
        continue
      }

            // size:六个分量各是一个独立原生字符串字段(第 7 行)
      if (property === "size") {
        const sizeState = raw.values.sizeState ?? null
        if (sizeState === null) {
          skipped.push(`${name} (${nodeId}): size values could not be read`)
          continue
        }
        // 副本的断点读不到时不能按主断点解析 —— 那会把主图层的值写到别的断点副本上
        // (和 cli/lib/bind.ts 同一条判定)
        if (
          raw.isReplica === true &&
          (raw.breakpointName === null || raw.breakpointName === undefined) &&
          input.doc.breakpoints.length > 0
        ) {
          skipped.push(
            `${name} (${nodeId}): this copy's breakpoint could not be read, so nothing was written to it`
          )
          continue
        }
        const mainNodeId =
          raw.isReplica === true && typeof raw.originalId === "string" && raw.originalId !== ""
            ? raw.originalId
            : null
        const primaryState = mainNodeId ? (input.nodes[mainNodeId]?.values?.sizeState ?? null) : null
        const writes: { slot: SizeSlot; px: number | null; current: string | null; next: string }[] = []
        /** 主图层在本批里会不会也有一个值(同一个 variable 在它自己的断点解析) */
        const primaryWillHaveValue = (slot: SizeSlot): boolean => {
          if (sizeCanvasValue(primaryState, slot) !== null) return true
          if (mainNodeId === null) return false
          const mainNode = input.nodes[mainNodeId]
          const mainBp = mainNode?.breakpointName
          const mainLogical = mainBp ? matchLogical(mainBp, input.doc.breakpoints) : null
          const bound = overlaid.bindings.find(
            candidate => candidate.property === "size" && candidate.slot === slot && isVariableBinding(candidate)
          )
          if (!bound || !isVariableBinding(bound)) return false
          const mainVariable = input.doc.variables.find(candidate => candidate.id === bound.variable)
          if (!mainVariable) return false
          const resolution = resolveVariable(input.doc, mainVariable, mainLogical?.id ?? null)
          if (resolution.kind === "off" || resolution.kind === "invalid") return false
          const length = resolvedLength(resolution)
          return length !== null && sizeAllows(slot, length)
        }
        for (const binding of bound) {
          if (!isVariableBinding(binding) || !isSizeSlot(binding.slot as string)) continue
          const slot = binding.slot as SizeSlot
          const variable = input.doc.variables.find(candidate => candidate.id === binding.variable)
          if (!variable) {
            skipped.push(`${name} size.${slot}: references a missing variable`)
            continue
          }
          const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)
          if (resolution.kind === "invalid") {
            skipped.push(`${name} size.${slot}: ${unresolvedReason(resolution.reason)}`)
            continue
          }
          const current = sizeCanvasValue(sizeState, slot)
          if (resolution.kind === "off") {
            if (!sizeAllowsOff(slot)) {
              skipped.push(`${name} size.${slot}: this property cannot be set to no limit`)
              continue
            }
            // 副本上的 null = 删掉覆盖值、继承主图层,不等于关闭(2026-11-15 实测)
            if (raw.isReplica === true && primaryWillHaveValue(slot)) {
              skipped.push(
                `${name} size.${slot}: no limit cannot be set on this copy while the main layer has a value`
              )
              continue
            }
            writes.push({ slot, px: null, current, next: SIZE_PLAN_OFF })
            continue
          }
          const length = resolvedLength(resolution)
          if (length === null || !sizeAllows(slot, length)) {
            skipped.push(`${name} size.${slot}: this property cannot take this value`)
            continue
          }
          const next = sizeWriteValue(slot, length, sizeState.parentIsStack)
          writes.push({
            slot,
            px: length.kind === "px" ? length.value : null,
            current,
            next: next ?? SIZE_PLAN_OFF,
          })
        }
        if (writes.length === 0) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            slots: [],
            status: "unresolved",
            reason: "no component could be resolved at this breakpoint",
            from: null,
            to: null,
          })
          continue
        }
        for (const write of writes) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            slot: write.slot,
            from: write.current,
            to: write.next,
            slots: [{ slot: write.slot, px: write.px }],
            // 和 sticky / grid 一样每次显式写:副本不写自己的值就会跟着主图层变
            status: "write",
          })
          canvas.push({
            nodeId,
            property,
            slot: write.slot,
            expected: write.current,
            next: write.next,
            ...(mainNodeId !== null ? { mainNodeId } : {}),
          })
        }
        continue
      }

      // anchor:四条 pin 各写自己的原生字段,值只能是像素,绝不写 null(BRIEF A–C)
      if (property === "anchor") {
        const anchorState = raw.values.anchorState ?? null
        if (anchorState === null) {
          skipped.push(`${name} (${nodeId}): anchor values could not be read`)
          continue
        }
        // BRIEF B:图层后来改成了在流里 → 跳过并点名,不写 pin、不改 position
        if (!anchorBindableAt(raw.position)) {
          skipped.push(`${name} (${nodeId}): anchors only work on absolute or fixed layers`)
          continue
        }
        // BRIEF 3:同一 pass 里 sticky 绑定要写 position:sticky —— sticky 抢 top,锚点四条边都不写
        if (stickyWritesPosition) {
          for (const binding of bound) {
            if (isVariableBinding(binding) && isAnchorSlot(binding.slot as string)) {
              skipped.push(
                `${name} anchor.${binding.slot}: the sticky binding writes this layer's position, so the anchor was skipped`
              )
            }
          }
          continue
        }
        // 副本的断点读不到时不能按主断点解析
        if (
          raw.isReplica === true &&
          (raw.breakpointName === null || raw.breakpointName === undefined) &&
          input.doc.breakpoints.length > 0
        ) {
          skipped.push(
            `${name} (${nodeId}): this copy's breakpoint could not be read, so nothing was written to it`
          )
          continue
        }
        const mainNodeId =
          raw.isReplica === true && typeof raw.originalId === "string" && raw.originalId !== ""
            ? raw.originalId
            : null
        const writes: { slot: AnchorSlot; px: number; current: string | null; next: string }[] = []
        for (const binding of bound) {
          if (!isVariableBinding(binding) || !isAnchorSlot(binding.slot as string)) continue
          const slot = binding.slot as AnchorSlot
          const variable = input.doc.variables.find(candidate => candidate.id === binding.variable)
          if (!variable) {
            skipped.push(`${name} anchor.${slot}: references a missing variable`)
            continue
          }
          const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)
          if (resolution.kind !== "value") {
            skipped.push(
              `${name} anchor.${slot}: ${
                resolution.kind === "invalid"
                  ? unresolvedReason(resolution.reason)
                  : "anchors only take pixel values at this breakpoint"
              }`
            )
            continue
          }
          writes.push({
            slot,
            px: resolution.value,
            current: anchorCanvasValue(anchorState, slot),
            next: anchorWriteValue(resolution.value),
          })
        }
        if (writes.length === 0) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            slots: [],
            status: "unresolved",
            reason: "no component could be resolved at this breakpoint",
            from: null,
            to: null,
          })
          continue
        }
        for (const write of writes) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            slot: write.slot,
            from: write.current,
            to: write.next,
            slots: [{ slot: write.slot, px: write.px }],
            // 和 sticky / grid / size 一样每次显式写:副本不写自己的值就会跟着主图层变
            status: "write",
          })
          canvas.push({
            nodeId,
            property,
            slot: write.slot,
            expected: write.current,
            next: write.next,
            ...(mainNodeId !== null ? { mainNodeId } : {}),
          })
        }
        continue
      }

      const patch = new Map<Slot<FusedProperty>, number>()
      const slots: { slot: string; px: number | null }[] = []
      let stickyNext: string | null = null
      for (const binding of bound) {
        if (!isVariableBinding(binding)) continue
        const variable = input.doc.variables.find(candidate => candidate.id === binding.variable)
        if (!variable) {
          skipped.push(`${name} ${property}.${binding.slot}: references a missing variable`)
          continue
        }
        const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)

        // sticky:只认数字 / 关闭两种;开着写 position + top,关闭写 position: relative
        if (property === "sticky") {
          if (resolution.kind === "off") {
            stickyNext = STICKY_OFF
            slots.push({ slot: binding.slot, px: null })
            continue
          }
          const stickyPx = resolvedNumber(resolution)
          if (stickyPx === null) {
            skipped.push(
              `${name} ${property}.${binding.slot}: ${
                resolution.kind === "invalid"
                  ? unresolvedReason(resolution.reason)
                  : "no numeric value at this breakpoint"
              }`
            )
            continue
          }
          stickyNext = stickyValueFromPx(stickyPx)
          slots.push({ slot: binding.slot, px: stickyPx })
          continue
        }

        const px = resolvedNumber(resolution)
        if (px === null) {
          skipped.push(
            `${name} ${property}.${binding.slot}: ${
              resolution.kind === "off"
                ? "variable is off at this breakpoint"
                : resolution.kind === "invalid"
                  ? unresolvedReason(resolution.reason)
                  : "no numeric value at this breakpoint"
            }`
          )
          continue
        }
        patch.set(binding.slot, px)
        slots.push({ slot: binding.slot, px })
      }

      if (property === "sticky") {
        if (stickyNext === null) {
          items.push({
            nodeId,
            name,
            breakpointName: raw.breakpointName ?? null,
            property,
            from: raw.values.sticky,
            to: raw.values.sticky,
            slots,
            status: "unresolved",
            reason: "no component could be resolved at this breakpoint",
          })
          continue
        }
        const currentSticky = raw.values.sticky
        // sticky 不做「值相等就跳过」:副本继承来的 relative 读起来也是 off,
        // 不写一次就没有自己的覆盖值,主断点改成 sticky 时会把它一起带过去。
        items.push({
          nodeId,
          name,
          breakpointName: raw.breakpointName ?? null,
          property,
          from: currentSticky,
          to: stickyNext,
          slots,
          status: "write",
        })
        // 副本贴主图层 id:主图层本批刚写成的新值会出现在副本上(继承),写前允许
        const mainNodeId =
          raw.isReplica === true && typeof raw.originalId === "string" && raw.originalId !== ""
            ? raw.originalId
            : null
        canvas.push({
          nodeId,
          property,
          expected: currentSticky,
          next: stickyNext,
          ...(mainNodeId !== null ? { mainNodeId } : {}),
        })
        stickyWritesPosition = true
        continue
      }

      if (patch.size === 0) {
        items.push({
          nodeId,
          name,
          breakpointName: raw.breakpointName ?? null,
          property,
          from: canvasRawText(raw.values, property),
          to: canvasRawText(raw.values, property),
          slots: [],
          status: "unresolved",
          reason: "no component could be resolved at this breakpoint",
        })
        continue
      }

      const current = canvasRawText(raw.values, property)
      const next = applyPatch(property as "padding" | "gap" | "borderRadius", current, patch as never)
      if (next === null) {
        items.push({
          nodeId,
          name,
          breakpointName: raw.breakpointName ?? null,
          property,
          from: current,
          to: current,
          slots,
          status: "unchanged",
        })
        continue
      }
      items.push({
        nodeId,
        name,
        breakpointName: raw.breakpointName ?? null,
        property,
        from: current,
        to: next,
        slots,
        status: "write",
      })
      canvas.push({ nodeId, property, expected: current, next })
    }
  }

  const control = input.controlNodes
    ? buildControlSyncPlan({
        doc: input.doc,
        index: input.controlIndex ?? input.index,
        records: input.controlNodes,
        vars: input.vars,
      })
    : null
  const orderedFixed =
    canvas.every(
      item =>
        item.property === "sticky" ||
        item.property === "grid" ||
        item.property === "size" ||
        item.property === "borderRadius" ||
        item.property === "anchor"
    )
      ? [
          // sticky / radius:主图层先写,副本才看得到不同的现值去建立自己的覆盖值
          ...canvas.filter(item => input.nodes[item.nodeId]?.isReplica !== true),
          ...canvas.filter(item => input.nodes[item.nodeId]?.isReplica === true),
        ]
      : [
          ...canvas.filter(item => input.nodes[item.nodeId]?.isReplica === true),
          ...canvas.filter(item => input.nodes[item.nodeId]?.isReplica !== true),
        ]

  return {
    items: control ? [...items, ...control.items] : items,
    // 第 4a 期:主图层最后写,免得把还没写自己值的副本一起改掉(同 bind)。
    // radius 例外:副本只在主图层先写下才会建立自己的覆盖值(见 bind.ts)。
    // 控件由 controlPlan 自己排好(副本先、主图层后),追加在固定属性之后。
    canvas: control ? [...orderedFixed, ...control.canvas] : orderedFixed,
    skipped: control ? [...skipped, ...control.skipped] : skipped,
    notes: [
      "Layers missing from CaliperBindings.ts (copies made while the panel was closed) are not visible to the CLI and were not synced.",
    ],
  }
}

/**
 * sync 批次的留底条目:只有画布前后值,没有待合流条目。
 *
 * `batchId` / `at` 只用于记录,不写进账本。
 */
export function syncBindingSnapshots(plan: SyncPlan, batchId: string, at: string): BindingSnapshot[] {
  const seen = new Set<string>()
  const snapshots: BindingSnapshot[] = []
  for (const item of plan.items) {
    if (item.status !== "write") continue
    // grid / size / anchor / control 每个分量一条留底;其余属性按整条属性记一次
    const slot =
      item.property === "grid" ||
      item.property === "size" ||
      item.property === "anchor" ||
      item.property === "control"
        ? (item.slot ?? "*")
        : "*"
    const key = pendingEntryKey({
      nodeId: item.nodeId,
      property: item.property as PendingBinding["property"],
      slot,
      variable: null,
      batchId,
      at,
    })
    if (seen.has(key)) continue
    seen.add(key)
    snapshots.push({
      nodeId: item.nodeId,
      property: item.property,
      slot,
      beforeVariable: null,
      afterVariable: null,
      beforePending: null,
      afterPending: null,
      canvasBefore: item.property === "size" ? sizePlanSnapshot(item.from) : item.from,
      canvasAfter: item.property === "size" ? sizePlanSnapshot(item.to) : item.to,
      canvasOnly: true,
      ...(item.offpage === true ? { offpage: true as const } : {}),
    })
  }
  return snapshots
}

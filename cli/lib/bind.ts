/**
 * 第 3c 期:`bind` / `unbind` 的规划层 —— 纯函数,不碰 framer、不落盘。
 *
 * 口径必须和面板一致:
 * · 一个逻辑图层的所有断点副本一起绑(配对由调用方按 core/breakpointOriginalPairing.ts 算好);
 * · 每个副本按**它自己的断点**解析 variable 值,直接写画布 px;
 * · 关闭 / 失效 / 该断点没值的不写画布,逐条列出;
 * · variable 分类和属性不匹配时拒绝(和面板选值列表同一过滤,core/propertyCategory.ts)。
 *
 * 只产出「要写什么」;写账本、写画布、留底由 cli.ts 编排。
 */

import { matchLogical } from "../../src/core/breakpoints.ts"
import { applyPatch, SLOTS, type FusedProperty, type Slot } from "../../src/core/cssValue.ts"
import { categoryFitsProperty } from "../../src/core/propertyCategory.ts"
import { resolveVariable, resolvedNumber } from "../../src/core/valueModel.ts"
import { STICKY_OFF, stickyBindableAt, stickyValueFromPx } from "../../src/core/sticky.ts"
import {
  anchorBindableAt,
  anchorCanvasValue,
  anchorWriteValue,
  isAnchorSlot,
  type AnchorCanvas,
  type AnchorSlot,
} from "../../src/core/anchor.ts"
import {
  gridBindableAt,
  gridCanvasValue,
  gridInactiveNote,
  isGridNumber,
  isGridSlot,
  isPositiveInteger,
  type GridCanvas,
} from "../../src/core/grid.ts"
import {
  SIZE_PLAN_OFF,
  isSizeSlot,
  sizeAllows,
  sizeAllowsOff,
  sizeCanvasValue,
  sizeWriteValue,
  type SizeCanvas,
  type SizeSlot,
} from "../../src/core/size.ts"
import { resolvedLength } from "../../src/core/valueModel.ts"
import {
  RADIUS_SLOTS,
  radiusTargetFromLength,
  radiusWriteFor,
  type RadiusTarget,
} from "../../src/core/radius.ts"
import type { BindingIndex, PendingBinding } from "../../src/core/bindingIndex.ts"
import { overlayPendingBindings, pendingForNode } from "../../src/core/bindingIndex.ts"
import { decodeControlBindingsCompact } from "../../src/core/controlBinding.ts"
import { decodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import { isVariableBinding, type CaliperDocument } from "../../src/core/types.ts"
import { CliError } from "./errors.ts"

/** 画布上读到的融合属性原值(和 scripts.ts 的 CanvasValues 同形) */
export interface BindCanvasValues {
  padding: string | null
  gap: string | null
  borderRadius: string | null
  sticky: string | null
  /** grid 的四个原生数字字段(BRIEF A) */
  gridState?: GridCanvas | null
  /** size 的六个原生字段 + 父级布局(第 7 行) */
  sizeState?: SizeCanvas | null
  /** anchor 四条 pin 的原生字段 */
  anchorState?: AnchorCanvas | null
}

export interface BindNodeInput {
  id: string
  name: string
  breakpointName: string | null
  values: BindCanvasValues
  /** 第 4a 期:主断点图层(false)最后写 —— 写它会让没覆盖的副本一起变 */
  isReplica?: boolean
  /** 第 4a 期:被 Framer 自己的变量绑着的属性(不写、不算失败) */
  framerVariables?: readonly FusedProperty[]
  /** 原生 position —— 粘性只对在流里的图层开放 */
  position?: string | null
}

export interface BindPlanInput {
  doc: CaliperDocument
  index: BindingIndex
  /** 同一逻辑图层的全部断点副本(含主动节点) */
  nodes: readonly BindNodeInput[]
  property: FusedProperty
  slot: string
  /** null = 解绑(墓碑) */
  variableId: string | null
  batchId: string
  at: string
}

export interface PlannedCanvasWrite {
  nodeId: string
  name: string
  breakpointName: string | null
  breakpointId: string | null
  /** 固定属性名，或 `"control"` */
  property: string
  /** grid / size / anchor / control 专用:写的是哪一个分量或控件 key（其余属性整条写） */
  slot?: string
  /** 写之前的整串原值 */
  current: string | null
  /** 要写成的规范值;null = 已经一样,不需要写 */
  next: string | null
  /** sticky 关闭(off)时没有数字 */
  px: number | null
  /** 控件专用：计划时读到的类型（写时改型就拒绝） */
  controlType?: string
  /** 控件副本专用：写之前按「继承主图层」处理 */
  controlSameAsMain?: boolean
  /**
   * sticky 副本专用:同一逻辑图层的主图层 id(副本继承它的值)。主图层自己不带。
   *
   * 写画布时副本允许两种现值:试运行时记下的、或本批刚写到主图层的新值(继承带过来的);
   * 都不是就是 conflict(见 cli/lib/bindScripts.ts)。
   */
  mainNodeId?: string | null
}

export interface BindSkip {
  nodeId: string
  name: string
  breakpointName: string | null
  reason: string
  /**
   * 第 4a 期:这个属性绑着 Framer 自己的变量 —— 不写、不算失败。
   * 其它跳过(off / 没值 / 引用坏了)不带这个字段。
   */
  status?: "framer-variable"
}

export interface BindPlan {
  pending: PendingBinding[]
  canvas: PlannedCanvasWrite[]
  /**
   * 这一批没有真写、但历史仍要留底的画布值。
   *
   * 控件副本走 same-as-main 跳写时，值可能被继承 / 后续 sync 带动；撤销要能按
   * 副本恢复当时的前后值，所以单独记一份，不能混进 `canvas`（那会被当成真的要写）。
   */
  historyCanvas?: PlannedCanvasWrite[]
  skipped: BindSkip[]
  /** 试运行 notes(例:grid 分量当前不生效;BRIEF C) */
  notes: string[]
}

/** `padding.left` / `gap.horizontal` / `borderRadius.topLeft` → 结构化分量 */
export function parsePropertySlot(token: string): { property: FusedProperty; slot: string } {
  const dot = token.indexOf(".")
  if (dot === -1) {
    // 圆角整体绑定:`radius` / `borderRadius` 没有分量 = 四角一起。
    // 百分比只能整体写,所以这个写法也是唯一能表达「四角都绑同一个 %」的入口。
    if (token === "borderRadius" || token === "radius") {
      return { property: "borderRadius", slot: "all" }
    }
  }
  // 属性名 / 分量为空(`.top` / `padding.`)照原来的报错文案,不落到「Unknown property: 」
  if (dot <= 0 || dot === token.length - 1) {
    throw new CliError(
      "INVALID_VALUE",
      `Expected <property>.<slot>, got: ${token}`,
      "Examples: padding.top, gap.vertical, borderRadius.topLeft, borderRadius"
    )
  }
  const property = token.slice(0, dot) as FusedProperty
  const slot = token.slice(dot + 1)
  if (!(property in SLOTS)) {
    throw new CliError(
      "INVALID_VALUE",
      `Unknown property: ${property}`,
      `Use one of: ${Object.keys(SLOTS).join(", ")}`
    )
  }
  const slots = SLOTS[property] as readonly string[]
  if (!slots.includes(slot)) {
    throw new CliError(
      "INVALID_VALUE",
      `Unknown slot ${slot} for ${property}`,
      `Use one of: ${slots.map(name => `${property}.${name}`).join(", ")}`
    )
  }
  return { property, slot }
}

/** 绑定目标：固定属性分量，或组件实例控件 key */
export type BindTarget =
  | { kind: "property"; property: FusedProperty; slot: string }
  | { kind: "control"; controlKey: string }

/**
 * `control.<key>` / `padding.top` / `borderRadius` → 结构化目标。
 *
 * 控件 key 是动态的，只校验非空；固定属性仍走 `parsePropertySlot` 的同一套规则。
 */
export function parseBindTarget(token: string): BindTarget {
  if (token.startsWith("control.")) {
    const controlKey = token.slice("control.".length).trim()
    if (controlKey === "") {
      throw new CliError(
        "INVALID_VALUE",
        `Expected control.<key>, got: ${token}`,
        "Use a key from the instance's typedControls, for example control.B_4UPsru0."
      )
    }
    return { kind: "control", controlKey }
  }
  const parsed = parsePropertySlot(token)
  return { kind: "property", property: parsed.property, slot: parsed.slot }
}

function canvasValue(node: BindNodeInput, property: FusedProperty): string | null {
  if (property === "grid" || property === "size" || property === "anchor") return null
  return node.values[property] ?? null
}

/** 某个分量的画布规范值 —— grid 每个分量各是一个独立字段 */
function slotCanvasValue(node: BindNodeInput, property: FusedProperty, slot: string): string | null {
  if (property === "grid" && isGridSlot(slot)) return gridCanvasValue(node.values.gridState, slot)
  return canvasValue(node, property)
}

export function unresolvedReason(reason: string): string {
  switch (reason) {
    case "no-value":
      return "no value for this breakpoint"
    case "type-not-allowed":
      return "value type is not allowed for this variable"
    case "no-scale":
      return "scale reference without a scale rule"
    case "missing-variable":
      return "references a missing variable"
    case "cycle":
      return "reference cycle"
    default:
      return `variable is invalid (${reason})`
  }
}

export function buildBindPlan(input: BindPlanInput): BindPlan {
  const property = input.property
  const slot = input.slot as Slot<FusedProperty>
  const slots = SLOTS[property] as readonly string[]
  /** 圆角整体绑定:一个 target 代表四角一起 */
  const radiusAll = property === "borderRadius" && input.slot === "all"
  const targetSlots: string[] = radiusAll ? [...RADIUS_SLOTS] : [input.slot]
  if (!radiusAll && !slots.includes(input.slot)) {
    throw new CliError("INVALID_VALUE", `Unknown slot ${input.slot} for ${property}`)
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
  if (variable !== null && !categoryFitsProperty(property, variable.category)) {
    const expected =
      property === "borderRadius"
        ? "radius"
        : property === "sticky"
          ? "sticky"
          : property === "grid"
            ? "layout"
            : property === "size"
              ? "size"
              : property === "anchor"
                ? "position"
                : "spacing"
    throw new CliError(
      "CATEGORY_MISMATCH",
      `${variable.name} is a ${variable.category} variable; ${property} only takes ${expected} variables`,
      `Bind a variable whose category matches ${property} (spacing for padding / gap, radius for borderRadius, layout for grid).`
    )
  }

  const pending: PendingBinding[] = []
  const canvas: PlannedCanvasWrite[] = []
  const skipped: BindSkip[] = []
  const notes: string[] = []
  /** BRIEF A:列数不是正整数的断点名(合成一条 grid.countInvalid) */
  const invalidCountBps: string[] = []
  /** size:属性不接受这个值的断点名(BRIEF B) */
  const invalidSizeBps: string[] = []
  /** size:副本上无法单独关闭的断点名(BRIEF B) */
  const cannotOffBps: string[] = []
  /** 圆角:四角不全相同的百分比断点名 */
  const percentRadiusBps: string[] = []
  /**
   * sticky:同组主图层(没有主图层在列表里时为 null)。
   * 副本允许「本批刚写到主图层的新值」作为现值 —— 那是继承过来的,不算别人改过。
   */
  const mainNodeId = input.nodes.find(node => node.isReplica !== true)?.id ?? null

  for (const node of input.nodes) {
    // 第 4a 期(规格 ):Framer 自己的变量绑定不能覆盖 —— 连待合流条目也不写,
    // 否则面板合流时会把原生绑定换掉。试运行就列出来,不算失败。
    if (node.framerVariables?.includes(property)) {
      skipped.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        reason: "bound to a Framer variable; Caliper does not override it",
        status: "framer-variable",
      })
      continue
    }

    // BRIEF B:absolute / fixed 的图层不在流里,粘性无从谈起 —— 明确拒绝并写明原因
    if (property === "sticky" && !stickyBindableAt(node.position)) {
      skipped.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        reason: "sticky only works on layers inside a stack or grid, not on absolute or fixed ones",
      })
      continue
    }

    // BRIEF B:锚点只对绝对定位 / 固定定位开放(解绑仍允许,便于清理后来改成在流里的图层)
    if (property === "anchor" && variable !== null && !anchorBindableAt(node.position)) {
      skipped.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        reason: "anchors only work on absolute or fixed layers, so nothing was bound or written",
      })
      continue
    }

    // BRIEF B:grid 只对布局为 grid 的图层开放
    if (property === "grid" && !gridBindableAt(node.values.gridState?.layout)) {
      skipped.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        reason: "grid bindings only work on layers with a grid layout",
      })
      continue
    }

    for (const targetSlot of targetSlots) {
      pending.push({
        nodeId: node.id,
        property,
        slot: targetSlot,
        variable: input.variableId,
        batchId: input.batchId,
        at: input.at,
        // 第 4a 期 E.2:记下写这条时索引里的绑定,合流时用它区分人改过没有
        baseline: indexedVariableAt(input.index, node.id, property, targetSlot),
      })
    }

    // 解绑不写画布、不回滚数值(和面板同一行为)
    if (variable === null) continue

    const logical =
      node.breakpointName === null ? null : matchLogical(node.breakpointName, input.doc.breakpoints)

    // 圆角:百分比只能整体写,所以要先把四角各绑谁拼齐再判定
    if (property === "borderRadius") {
      // 副本的断点读不到时不能按主断点解析 —— 那会把主图层的值写到别的断点副本上
      if (
        node.isReplica === true &&
        node.breakpointName === null &&
        input.doc.breakpoints.length > 0
      ) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: null,
          reason: "this copy's breakpoint could not be read, so nothing was written to it",
        })
        continue
      }
      /** 这批之后四个角各绑谁:索引 + 待合流条目 + 这次覆盖的 */
      const boundBySlot = new Map<string, string>()
      const currentBindings = overlayPendingBindings(
        decodeBindingsCompact(input.index.nodes[node.id]),
        pendingForNode(input.index, node.id)
      ).bindings
      for (const slotName of RADIUS_SLOTS) {
        const existing = currentBindings.find(
          candidate =>
            candidate.property === "borderRadius" &&
            candidate.slot === slotName &&
            isVariableBinding(candidate)
        )
        if (existing && isVariableBinding(existing)) boundBySlot.set(slotName, existing.variable)
      }
      for (const slotName of targetSlots) {
        if (input.variableId === null) boundBySlot.delete(slotName)
        else boundBySlot.set(slotName, input.variableId)
      }

      const desired = new Map<string, RadiusTarget>()
      let unresolvedRadius = false
      for (const [slotName, variableId] of boundBySlot) {
        const boundVariable = input.doc.variables.find(candidate => candidate.id === variableId)
        if (!boundVariable) {
          unresolvedRadius = true
          continue
        }
        const resolution = resolveVariable(input.doc, boundVariable, logical?.id ?? null)
        const target =
          resolution.kind === "invalid" || resolution.kind === "off"
            ? null
            : radiusTargetFromLength(resolvedLength(resolution))
        if (target === null) {
          unresolvedRadius = true
          continue
        }
        desired.set(slotName, target)
      }
      if (unresolvedRadius) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason: "a radius value could not be resolved at this breakpoint",
        })
        continue
      }

      const current = node.values.borderRadius
      const decision = radiusWriteFor(current, desired)
      if (decision.kind === "skip") {
        percentRadiusBps.push(node.breakpointName ?? node.id)
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason:
            "percentage radius only works on all four corners together, so nothing was written at this breakpoint",
        })
        continue
      }
      const px = [...desired.values()].every(target => target.kind === "px")
        ? ([...desired.values()][0] as { kind: "px"; value: number }).value
        : null
      canvas.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        breakpointId: logical?.id ?? null,
        property,
        current,
        next: decision.value,
        px,
        ...(mainNodeId !== null && node.id !== mainNodeId ? { mainNodeId } : {}),
      })
      continue    }

    const resolution = resolveVariable(input.doc, variable, logical?.id ?? null)

    // grid:四个分量各是一个独立数字字段,只写自己那一个(BRIEF A)
    if (property === "grid") {      if (resolution.kind !== "value") {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason:
            resolution.kind === "invalid"
              ? unresolvedReason(resolution.reason)
              : "no numeric value at this breakpoint",
        })
        continue
      }
      const px = resolution.value
      if (input.slot === "columns" && !isPositiveInteger(px)) {
        // BRIEF A:列数不是正整数 → 这个断点跳过并点名(grid.countInvalid)
        invalidCountBps.push(node.breakpointName ?? node.id)
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason: `column count must be a whole number (got ${String(px)})`,
        })
        continue
      }
      const current = slotCanvasValue(node, property, input.slot)
      // BRIEF A:现值是 auto-fill → 读成「不是数字」,按冲突规则处理(不写,点名)
      if (input.slot === "columns" && current !== null && !isGridNumber(current)) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason: `canvas column count is ${current}, not a number; nothing was written`,
        })
        continue
      }
      const note = gridInactiveNote(node.values.gridState, input.slot as never)
      if (note !== null && !notes.includes(note)) notes.push(note)
      canvas.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        breakpointId: logical?.id ?? null,
        property,
        slot: input.slot,
        current,
        next: String(px),
        px,
        ...(mainNodeId !== null && node.id !== mainNodeId ? { mainNodeId } : {}),
      })
      continue
    }

    // size:六个分量各是一个独立原生字符串字段(第 7 行)
    if (property === "size") {
      if (!isSizeSlot(input.slot)) {
        throw new CliError("INVALID_VALUE", `Unknown size component: ${input.slot}`)
      }
      const slot = input.slot as SizeSlot
      const sizeState = node.values.sizeState ?? null
      if (sizeState === null) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason: "size values could not be read from this layer",
        })
        continue
      }
      // 副本的断点读不到时不能按主断点解析 —— 那会把主图层的值写到别的断点副本上
      if (
        node.isReplica === true &&
        node.breakpointName === null &&
        input.doc.breakpoints.length > 0
      ) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: null,
          reason: "this copy's breakpoint could not be read, so nothing was written to it",
        })
        continue
      }
      const main = input.nodes.find(candidate => candidate.isReplica !== true) ?? null
      const primarySize = main && main.id !== node.id ? (main.values.sizeState ?? null) : null
      // 本批也会把主图层写成同一个 variable 的值 —— 副本写 null 会继承那个值,不等于关闭
      const primaryWillHaveValue = (() => {
        if (sizeCanvasValue(primarySize, slot) !== null) return true
        if (!main || variable === null) return false
        const mainLogical =
          main.breakpointName === null ? null : matchLogical(main.breakpointName, input.doc.breakpoints)
        const mainResolution = resolveVariable(input.doc, variable, mainLogical?.id ?? null)
        if (mainResolution.kind === "off" || mainResolution.kind === "invalid") return false
        const length = resolvedLength(mainResolution)
        return length !== null && sizeAllows(slot, length)
      })()

      let desired: string | null
      if (resolution.kind === "off") {
        if (!sizeAllowsOff(slot)) {
          invalidSizeBps.push(node.breakpointName ?? node.id)
          skipped.push({
            nodeId: node.id,
            name: node.name,
            breakpointName: node.breakpointName,
            reason: `size.${slot} cannot be set to no limit; only max / min width and height can`,
          })
          continue
        }
        // 副本写 null = 删掉覆盖值、改成继承主图层,不等于关闭(2026-11-15 实测)
        if (node.isReplica === true && primaryWillHaveValue) {
          cannotOffBps.push(node.breakpointName ?? node.id)
          skipped.push({
            nodeId: node.id,
            name: node.name,
            breakpointName: node.breakpointName,
            reason: `size.${slot} cannot be set to no limit on this copy while the main layer has a value`,
          })
          continue
        }
        desired = null
      } else {
        const length = resolvedLength(resolution)
        if (length === null || !sizeAllows(slot, length)) {
          invalidSizeBps.push(node.breakpointName ?? node.id)
          skipped.push({
            nodeId: node.id,
            name: node.name,
            breakpointName: node.breakpointName,
            reason: `size.${slot} cannot take this value at this breakpoint`,
          })
          continue
        }
        desired = sizeWriteValue(slot, length, sizeState.parentIsStack)
      }

      const current = sizeCanvasValue(sizeState, slot)
      const next = desired === null ? SIZE_PLAN_OFF : desired
      canvas.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        breakpointId: logical?.id ?? null,
        property,
        slot,
        current,
        next,
        px: desired !== null && /^-?\d+(\.\d+)?px$/.test(desired) ? Number(desired.slice(0, -2)) : null,
        ...(main !== null && node.id !== main.id ? { mainNodeId: main.id } : {}),
      })
      continue
    }

    // anchor:四条 pin 各写自己的原生字段,值只能是像素,绝不写 null(BRIEF A–C)
    if (property === "anchor") {
      if (!isAnchorSlot(input.slot)) {
        throw new CliError("INVALID_VALUE", `Unknown anchor component: ${input.slot}`)
      }
      const slot = input.slot as AnchorSlot
      // 副本的断点读不到时不能按主断点解析 —— 那会把主图层的值写到别的断点副本上
      if (
        node.isReplica === true &&
        node.breakpointName === null &&
        input.doc.breakpoints.length > 0
      ) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: null,
          reason: "this copy's breakpoint could not be read, so nothing was written to it",
        })
        continue
      }
      if (resolution.kind !== "value") {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason:
            resolution.kind === "invalid"
              ? unresolvedReason(resolution.reason)
              : "anchors only take pixel values at this breakpoint",
        })
        continue
      }
      canvas.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        breakpointId: logical?.id ?? null,
        property,
        slot,
        current: anchorCanvasValue(node.values.anchorState, slot),
        next: anchorWriteValue(resolution.value),
        px: resolution.value,
        ...(mainNodeId !== null && node.id !== mainNodeId ? { mainNodeId } : {}),
      })
      continue
    }

    // sticky:开着写 position + top,关闭写 position: relative(不碰 top)
    if (property === "sticky") {
      if (resolution.kind === "off") {
        canvas.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          breakpointId: logical?.id ?? null,
          property,
          current: canvasValue(node, property),
          next: STICKY_OFF,
          px: null,
          ...(mainNodeId !== null && node.id !== mainNodeId ? { mainNodeId } : {}),
        })
        continue
      }
      const stickyPx = resolvedNumber(resolution)
      if (stickyPx === null) {
        skipped.push({
          nodeId: node.id,
          name: node.name,
          breakpointName: node.breakpointName,
          reason:
            resolution.kind === "invalid"
              ? unresolvedReason(resolution.reason)
              : "no numeric value at this breakpoint",
        })
        continue
      }
      canvas.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        breakpointId: logical?.id ?? null,
        property,
        current: canvasValue(node, property),
        next: stickyValueFromPx(stickyPx),
        px: stickyPx,
        ...(mainNodeId !== null && node.id !== mainNodeId ? { mainNodeId } : {}),
      })
      continue
    }

    const px = resolvedNumber(resolution)
    if (px === null) {
      skipped.push({
        nodeId: node.id,
        name: node.name,
        breakpointName: node.breakpointName,
        reason:
          resolution.kind === "off"
            ? "variable is off at this breakpoint"
            : resolution.kind === "invalid"
              ? unresolvedReason(resolution.reason)
              : "no numeric value at this breakpoint",
      })
      continue
    }

    const current = canvasValue(node, property)
    const next = applyPatch(property as "padding" | "gap" | "borderRadius", current, new Map([[slot, px]]) as never)
    canvas.push({
      nodeId: node.id,
      name: node.name,
      breakpointName: node.breakpointName,
      breakpointId: logical?.id ?? null,
      property,
      current,
      next,
      px,
    })
  }

  if (percentRadiusBps.length > 0) {
    notes.unshift(
      `Percentage radius only works on all four corners together, so these breakpoints were skipped: ${[...new Set(percentRadiusBps)].join(", ")}`
    )
  }
  if (invalidCountBps.length > 0) {
    notes.unshift(
      `Columns must be a whole number, so these breakpoints were skipped: ${[...new Set(invalidCountBps)].join(", ")}`
    )
  }
  if (invalidSizeBps.length > 0) {
    notes.unshift(
      `${input.property}.${input.slot} cannot take this value, so these breakpoints were skipped: ${[...new Set(invalidSizeBps)].join(", ")}`
    )
  }
  if (cannotOffBps.length > 0) {
    notes.unshift(
      `No limit cannot be set on a copy on its own, so these breakpoints were skipped: ${[...new Set(cannotOffBps)].join(", ")}`
    )
  }

  return { pending, canvas: orderCanvasWrites(input.nodes, canvas), skipped, notes }
}

/**
 * 第 4a 期:先写断点副本,最后写主图层。
 *
 * Framer 里没有自己值的副本会跟随主断点。若先写主图层,副本读到的已经是
 * 主图层的新值,和试运行时的期望不同,会被当成「别人改过」而 conflict。
 * 先给副本写自己的值(成为覆盖),主图层最后写就不会连带改它们。
 * 稳定排序:副本之间的相对顺序不变。
 */
function orderCanvasWrites(
  nodes: readonly BindNodeInput[],
  canvas: PlannedCanvasWrite[]
): PlannedCanvasWrite[] {
  const mainLast = new Set(nodes.filter(node => node.isReplica !== true).map(node => node.id))
  const replicas = canvas.filter(item => !mainLast.has(item.nodeId))
  const mains = canvas.filter(item => mainLast.has(item.nodeId))
  // sticky / grid / size / radius 例外(真机踩到):
  // 副本「继承来的 relative」读起来也是 off,先写它等于没写,主断点随后改成 sticky
  // 会把副本一起带过去。圆角的百分比同理:副本写一个和继承值相同的 12px 不会建立覆盖,
  // 主图层 50% 照样会把它带过去。改成主图层先写,副本才会看到不同的现值从而真的建立覆盖;
  // 同值的副本继续继承(结果一样,不需要覆盖)。
  if (
    canvas.length > 0 &&
    canvas.every(
      item =>
        item.property === "sticky" ||
        item.property === "grid" ||
        item.property === "size" ||
        item.property === "borderRadius" ||
        item.property === "anchor"
    )
  ) {
    return [...mains, ...replicas]
  }
  return [...replicas, ...mains]
}

/** 索引里这个分量现在指向谁(留底 / 报告用) */
export function indexedVariableAt(
  index: BindingIndex,
  nodeId: string,
  property: string,
  slot: string
): string | null {
  if (property === "control") {
    return (
      decodeControlBindingsCompact(index.nodes[nodeId]).find(binding => binding.controlKey === slot)
        ?.variable ?? null
    )
  }
  const found = decodeBindingsCompact(index.nodes[nodeId]).find(
    binding => binding.property === property && binding.slot === slot
  )
  return found && isVariableBinding(found) ? found.variable : null
}

/** 一批 bind / unbind 的标签 —— 报告 / 历史共用 */
export function bindOperationLabel(input: {
  action: "bind" | "unbind"
  nodeId: string
  property: string
  slot: string
  variableId: string | null
}): string {
  const target = `${input.property}.${input.slot}`
  return input.action === "bind"
    ? `bind ${input.nodeId} ${target} ${input.variableId ?? ""}`.trim()
    : `unbind ${input.nodeId} ${target}`
}

// ─────────────────────────────────────────────────────────────
// 第 4a 期 B:预设 → 逐分量 bind
// ─────────────────────────────────────────────────────────────

export interface PresetBindOp {
  /** `property.slot` */
  target: string
  variableId: string
}

/**
 * 把预设展开成逐个分量的 `bind`。
 *
 * 预设里出现 CLI 目前不支持的东西(字面量槽、未知属性、指向不存在的 variable)
 * 就整批停 —— 这里抛错,调用方什么都不写,并点名是哪个分量。
 */
export function presetBindingOps(doc: CaliperDocument, presetId: string): PresetBindOp[] {
  const preset = doc.presets.find(candidate => candidate.id === presetId)
  if (!preset) {
    throw new CliError(
      "PRESET_NOT_FOUND",
      `No preset with id ${presetId}`,
      "Open Caliper's presets, or read CaliperVariables.ts, to see preset ids."
    )
  }

  const ops: PresetBindOp[] = []
  for (const binding of preset.bindings) {
    const property = binding.property as FusedProperty
    const slots = (SLOTS as Record<string, readonly string[]>)[property]
    if (!slots || !slots.includes(binding.slot)) {
      throw new CliError(
        "PRESET_UNSUPPORTED",
        `Preset ${preset.name} uses ${String(binding.property)}.${String(binding.slot)}, which the CLI does not support`,
        "Remove that component from the preset, or apply the preset in the Caliper panel."
      )
    }
    if (!isVariableBinding(binding)) {
      throw new CliError(
        "PRESET_UNSUPPORTED",
        `Preset ${preset.name} has a literal value at ${property}.${binding.slot}; the CLI can only apply variable components`,
        "Replace that literal with a variable in the Caliper panel, or apply the preset there."
      )
    }
    if (!doc.variables.some(variable => variable.id === binding.variable)) {
      throw new CliError(
        "VARIABLE_NOT_FOUND",
        `Preset ${preset.name} points ${property}.${binding.slot} at missing variable ${binding.variable}`,
        "Fix the preset in the Caliper panel, or restore the variable."
      )
    }
    ops.push({ target: `${property}.${binding.slot}`, variableId: binding.variable })
  }

  if (ops.length === 0) {
    throw new CliError(
      "PRESET_UNSUPPORTED",
      `Preset ${preset.name} has no variable components to bind`,
      "Add components to the preset in the Caliper panel first."
    )
  }
  return ops
}

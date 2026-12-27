/** Current-page logical-layer coverage. Pairing is shared with binding propagation. */
import { buildPairingMap, type NodePairDescriptor } from "./breakpointOriginalPairing.ts"
import { expand, SLOTS, type FusedProperty } from "./cssValue.ts"
import { ANCHOR_SLOTS, anchorCanvasText, anchorCountableAt } from "./anchor.ts"
import {
  RADIUS_SLOTS,
  parseRadiusPart,
  radiusTargetFromLength,
  radiusWriteFor,
  type RadiusTarget,
} from "./radius.ts"
import { parseSlotPx } from "./slotView.ts"
import { matchLogical } from "./breakpoints.ts"
import { isVariableBinding, type Binding, type CaliperDocument } from "./types.ts"
import { resolveVariable, resolvedLength } from "./valueModel.ts"

export interface CoverageNode extends NodePairDescriptor {
  hasLayout: boolean
  breakpointId: string | null
  breakpointName: string | null
  /** 原生 position —— 锚点只收编绝对 / 固定定位的图层(BRIEF 2);缺省按可收编 */
  position?: string | null
  /** 缺字段按「没有这个分量」读(grid 的四个分量不在这个字符串口径里) */
  values: Partial<Record<FusedProperty, string | null>>
  bindings: readonly Binding[]
}
export interface CoverageIssue {
  layerId: string
  nodeId?: string
  breakpointId?: string
  slot?: string
  reason:
    | "missing-breakpoint"
    | "missing-primary"
    | "missing-slot"
    | "unbound-slot"
    | "invalid-variable"
    | "different-variable"
    | "isolated-layer"
    /** 四角都能解析出值,但含混合百分比 —— 写画布会跳过 */
    | "radius.percentNeedsAllCorners"
}
export interface Coverage {
  bound: number
  total: number
  /** Raw per-breakpoint non-zero slots, for diagnostics only. */
  slots: { bound: number; total: number }
  issues: CoverageIssue[]
}

export function calculateCoverage(
  nodes: readonly CoverageNode[],
  breakpointIds: readonly string[],
  doc: CaliperDocument,
): Coverage {
  const result: Coverage = { bound: 0, total: 0, slots: { bound: 0, total: 0 }, issues: [] }
  const byId = new Map(nodes.map(node => [node.id, node]))
  const variables = new Map(doc.variables.map(variable => [variable.id, variable]))
  for (const [layerId, memberIds] of buildPairingMap(nodes)) {
    const members = memberIds.map(id => byId.get(id)!)
    const required = new Map<string, { property: FusedProperty; index: number }>()
    for (const member of members) {
      // sticky 不依赖布局:在流里的图层(relative / sticky)就有一个可绑分量
      if (member.values.sticky != null) {
        required.set("sticky:top", { property: "sticky", index: 0 })
        result.slots.total++
        if (
          member.bindings.some(
            b => b.property === "sticky" && b.slot === "top" && isVariableBinding(b)
          )
        ) {
          result.slots.bound++
        }
      }
      // 锚点也不依赖布局:绝对 / 固定定位的图层四边都可以有自己的 pin。
      // 在流里(relative / sticky)的 top/right/bottom/left 是偏移,不是 pin —— 不收编。
      // 未固定(unset 占位,读作 —)不算「未绑定的散值」,不计入覆盖率(BRIEF D)。
      // 没有 anchor 数据(旧节点 / 没读这一项)时整块跳过,不凭空多出四个 0。
      if (member.values.anchor != null && anchorCountableAt(member.position)) {
        const anchorParts = expand("anchor", member.values.anchor)
        anchorParts.forEach((part, index) => {
          if (anchorCanvasText(part) === "—") return
          const key = `anchor:${ANCHOR_SLOTS[index]}`
          required.set(key, { property: "anchor", index })
          result.slots.total++
          if (member.bindings.some(b => b.property === "anchor" && b.slot === ANCHOR_SLOTS[index] && isVariableBinding(b))) {
            result.slots.bound++
          }
        })
      }
      if (!member.hasLayout) continue
      for (const property of ["padding", "gap", "borderRadius"] as const) {
        expand(property, member.values[property] ?? null).forEach((part, index) => {
          const px = parseSlotPx(part)
          // 圆角的百分比也是真实存在的圆角(整体值),按已设置计;
          // 其余属性和 px 一样,0 / 读不出来都算没有这个分量。
          const radiusPercent = property === "borderRadius" && parseRadiusPart(part)?.kind === "percent"
          if (!radiusPercent && (px === null || px === 0)) return
          const key = `${property}:${SLOTS[property][index]}`
          required.set(key, { property, index })
          result.slots.total++
          if (member.bindings.some(b => b.property === property && b.slot === SLOTS[property][index] && isVariableBinding(b))) result.slots.bound++
        })
      }
    }
    if (required.size === 0) continue
    result.total++
    let complete = true
    const fail = (issue: Omit<CoverageIssue, "layerId">) => {
      complete = false
      result.issues.push({ layerId, ...issue })
    }
    if (!memberIds.includes(layerId)) fail({ reason: "missing-primary", nodeId: layerId })
    if (members.length > 1 || !memberIds.includes(layerId)) {
      const present = new Set(members.map(member => member.breakpointId))
      for (const breakpointId of breakpointIds) {
        if (!present.has(breakpointId)) fail({ reason: "missing-breakpoint", breakpointId })
      }
    } else if (breakpointIds.length > 1) {
      // Native pairing cannot prove whether this layer deliberately exists at one breakpoint.
      result.issues.push({ layerId, reason: "isolated-layer" })
    }
    /** 每个成员四角解析出的圆角目标 —— 用来再按「能不能整体写」判一次 */
    const radiusTargets = new Map<string, Map<string, RadiusTarget>>()
    for (const [slot, { property, index }] of required) {
      let expectedVariable: string | undefined
      for (const member of members) {
        if (property === "anchor") {
          // 这一档在流里(relative / sticky)→ 这一档没有锚点分量,跳过,不判 missing-slot
          if (!anchorCountableAt(member.position)) continue
          // 这一档这一边没有固定(null / unset 占位)→ 这一档没有这个分量,跳过
          const anchorSlot = ANCHOR_SLOTS[index]
          const part = anchorSlot
            ? (expand("anchor", member.values.anchor ?? null)[index] ?? null)
            : null
          if (part === null || anchorCanvasText(part) === "—") continue
          const bindings = member.bindings.filter(
            b => b.property === "anchor" && b.slot === anchorSlot
          )
          const binding = bindings[0]
          if (bindings.length !== 1 || !binding || !isVariableBinding(binding)) {
            fail({ reason: "unbound-slot", nodeId: member.id, slot })
            continue
          }
          const variable = variables.get(binding.variable)
          const logical =
            member.breakpointName === null ? null : matchLogical(member.breakpointName, doc.breakpoints)
          const resolution = variable ? resolveVariable(doc, variable, logical?.id ?? null) : null
          // 锚点只接受像素;% / fit / fill / off 都算这一档没有可用值
          if (!resolution || resolution.kind !== "value") {
            fail({ reason: "invalid-variable", nodeId: member.id, slot })
            continue
          }
          if (expectedVariable !== undefined && expectedVariable !== binding.variable) {
            fail({ reason: "different-variable", nodeId: member.id, slot })
          }
          expectedVariable ??= binding.variable
          continue
        }
        if (property === "sticky") {
          // null = 这一档不在流里(absolute / fixed),没有可绑分量
          if (member.values.sticky == null) {
            fail({ reason: "missing-slot", nodeId: member.id, slot })
            continue
          }
          const bindings = member.bindings.filter(
            b => b.property === "sticky" && b.slot === "top"
          )
          const binding = bindings[0]
          if (bindings.length !== 1 || !binding || !isVariableBinding(binding)) {
            fail({ reason: "unbound-slot", nodeId: member.id, slot })
            continue
          }
          const variable = variables.get(binding.variable)
          const logical =
            member.breakpointName === null ? null : matchLogical(member.breakpointName, doc.breakpoints)
          const resolution = variable ? resolveVariable(doc, variable, logical?.id ?? null) : null
          // 数字和 `"off"` 都是有效值(off 表示这一档关闭);失效 / 没值才算不完整
          if (!resolution || resolution.kind === "invalid") {
            fail({ reason: "invalid-variable", nodeId: member.id, slot })
            continue
          }
          if (expectedVariable !== undefined && expectedVariable !== binding.variable) {
            fail({ reason: "different-variable", nodeId: member.id, slot })
          }
          expectedVariable ??= binding.variable
          continue
        }
        // null is an absent property here, not expand()'s default zero value.
        const part = member.values[property] == null ? null : expand(property, member.values[property] ?? null)[index]
        const partPresent =
          property === "borderRadius"
            ? parseRadiusPart(part) !== null
            : parseSlotPx(part) !== null
        if (!member.hasLayout || member.values[property] == null || !partPresent) {
          fail({ reason: "missing-slot", nodeId: member.id, slot })
          continue
        }
        const bindings = member.bindings.filter(b => b.property === property && b.slot === SLOTS[property][index])
        const binding = bindings[0]
        if (bindings.length !== 1 || !binding || !isVariableBinding(binding)) {
          fail({ reason: "unbound-slot", nodeId: member.id, slot })
          continue
        }
        const variable = variables.get(binding.variable)
        const logical = member.breakpointName === null ? null : matchLogical(member.breakpointName, doc.breakpoints)
        // `"off"` / 失效 / 没值都算这个槽位没有可用值 —— 不能写画布,覆盖也不算完整。
        // 圆角的整体百分比(unit "%")和数字一样是可用值。
        const resolution = variable ? resolveVariable(doc, variable, logical?.id ?? null) : null
        const usable =
          resolution !== null &&
          (resolution.kind === "value" ||
            (property === "borderRadius" &&
              resolution.kind === "length" &&
              resolution.unit === "%"))
        if (!usable) {
          fail({ reason: "invalid-variable", nodeId: member.id, slot })
          continue
        }
        if (expectedVariable !== undefined && expectedVariable !== binding.variable) fail({ reason: "different-variable", nodeId: member.id, slot })
        expectedVariable ??= binding.variable
        if (property === "borderRadius") {
          const length = resolvedLength(resolution)
          const target = length === null ? null : radiusTargetFromLength(length)
          if (target !== null) {
            const corners = radiusTargets.get(member.id) ?? new Map<string, RadiusTarget>()
            corners.set(SLOTS[property][index], target)
            radiusTargets.set(member.id, corners)
          }
        }
      }
    }
    // 圆角「每个角都有可用值」还不够:四角混合百分比时写画布会跳过,
    // 不能算完整(用和写画布同一个 radiusWriteFor 判,不另写一套规则)
    for (const [nodeId, corners] of radiusTargets) {
      if (corners.size !== RADIUS_SLOTS.length) continue
      const member = byId.get(nodeId)
      if (!member) continue
      if (radiusWriteFor(member.values.borderRadius ?? null, corners).kind === "skip") {
        fail({ reason: "radius.percentNeedsAllCorners", nodeId, slot: "borderRadius" })
      }
    }
    if (complete) result.bound++
  }
  return result
}

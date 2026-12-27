/**
 * 算出方框控件每一格该显示什么。
 *
 * 纯函数 —— 多选时的「共同值 / 混合」判定很容易写错,必须测得动。
 *
 * 两个容易踩的点:
 * 1. 一条边可能没有自己的绑定,但被「全部」绑定覆盖着 —— 显示上也要算已绑定
 * 2. 多选时各节点值不一致 → 显示「混合」,而不是随便挑一个
 */

import { ALL_SLOTS, expand, type FusedProperty, type SlotRef } from "./cssValue.ts"
import { gridCanvasValue, isGridSlot } from "./grid.ts"
import { isSizeSlot, sizeCanvasValue } from "./size.ts"
import { anchorCanvasValue, isAnchorSlot } from "./anchor.ts"
import { SLOTS } from "./cssValue.ts"
import { currentMode, type ModeMap, type ModeStash } from "./modeStash.ts"
import { isVariableBinding, type Binding } from "./types.ts"
import type { CurrentValues } from "./sync.ts"

/** 一个被选中的节点,只取算显示需要的部分 */
export interface SelectedNode {
  values: CurrentValues
  bindings: readonly Binding[]
  /**
   * 每个属性当前生效的模式。不传 = 按值本身的形式推断(存量数据)。
   *
   * 用户 2026-08-13:All 与 Sides 的数值**分开存放互不影响** —— 不生效的那一层
   * 从 stash 显示自己的值(置灰),不再从生效层推导,用户可以提前预判切换的结果。
   */
  modes?: ModeMap
  /** 不生效那组的暂存(显示用) */
  stash?: ModeStash
}

export interface SlotView {
  /** 该分量当前的 CSS 值,如 "80px"。多选不一致时为 null */
  value: string | null
  /** 绑定到的 variable id。未绑定或多选不一致时为 null */
  variable: string | null
  /** 多选时这一格在各节点间不一致 */
  mixed: boolean
  /**
   * **已偏离**:绑着 variable,但画布上的实际值和 variable 解析出来的值对不上。
   *
   * 说明有人绕过插件直接在画布上改了数值。插件不自作主张 ——
   * 只把它标出来,由用户决定是「恢复为 variable 值」还是「把新值写回 variable」。
   */
  drifted: boolean
}

/**
 * 一条**具体**分量上的绑定。
 *
 * 没有「all 盖过分量」这种仲裁了 —— 数据里不存在整体绑定,
 * 「统一」就是四条相同的分量绑定(理由见 types.ts 的 Binding)。
 *
 * 字面量绑定不是 variable 引用 —— 返回 null(格子按「未绑定但有值」读,
 * 视觉上和绑了 variable 明确不同)。
 */
export function effectiveBinding(
  bindings: readonly Binding[],
  property: FusedProperty,
  slot: string
): { variable: string } | null {
  const exact = bindings.find(b => b.property === property && b.slot === slot)
  return exact && isVariableBinding(exact) ? { variable: exact.variable } : null
}

/** 某个节点上,这一格的 CSS 值 */
function slotValue(
  node: SelectedNode,
  property: FusedProperty,
  slot: SlotRef<FusedProperty>
): string | null {
  // sticky 的画布值就是规范值(`"12px"` / `"off"` / null),不是 CSS 简写
  if (property === "sticky") return node.values.sticky ?? null
  // grid 的每个分量是独立原生字段,规范值不带 px;没有「全部」格
  if (property === "grid") {
    if (slot === ALL_SLOTS || !isGridSlot(slot as string)) return null
    return gridCanvasValue(node.values.gridState, slot as Parameters<typeof gridCanvasValue>[1])
  }
  // size 的六个分量也是独立原生字段,规范值带单位(px 是 "800px")
  if (property === "size") {
    if (slot === ALL_SLOTS || !isSizeSlot(slot as string)) return null
    return sizeCanvasValue(node.values.sizeState, slot as Parameters<typeof sizeCanvasValue>[1])
  }
  // anchor 的四条 pin 也是独立原生字段;未固定读成 null(不是 0)
  if (property === "anchor") {
    if (slot === ALL_SLOTS || !isAnchorSlot(slot as string)) return null
    return anchorCanvasValue(node.values.anchorState, slot as Parameters<typeof anchorCanvasValue>[1])
  }

  const parts = expand(property, node.values[property] ?? null)

  if (slot === ALL_SLOTS) {
    // 「全部」是**推导**出来的:各分量都相同才有确定的值
    return parts.every(p => p === parts[0]) ? parts[0] : null
  }

  const index = (SLOTS[property] as readonly string[]).indexOf(slot as string)
  return index >= 0 ? parts[index] : null
}

/**
 * 「全部」格上的绑定 —— 同样是**推导**的:
 * 所有分量都绑了同一个 variable 才算「统一绑定」。
 */
function allSlotBinding(
  bindings: readonly Binding[],
  property: FusedProperty
): { variable: string } | null {
  const slots = SLOTS[property] as readonly string[]
  const variables = slots.map(s => effectiveBinding(bindings, property, s)?.variable ?? null)
  return variables[0] !== null && variables.every(t => t === variables[0]) ? { variable: variables[0] } : null
}

/**
 * 汇总多个选中节点在同一格上的显示状态。
 *
 * 空数组返回全 null —— 调用方(没有选中任何图层时)不该渲染控件。
 */
export function computeSlotView(
  nodes: readonly SelectedNode[],
  property: FusedProperty,
  slot: SlotRef<FusedProperty>,
  /** 给定 variable id 返回它当前应有的 px 值。传了才能检测「已偏离」 */
  resolve?: (variableId: string) => number | null
): SlotView {
  if (nodes.length === 0) {
    return { value: null, variable: null, mixed: false, drifted: false }
  }

  // 单选时,不生效的那一层从暂存显示自己的值(见 SelectedNode 注释)。
  // 多选仍走下面的共同值/混合逻辑 —— 各节点模式不同时没有更好的选择。
  if (nodes.length === 1) {
    const stashed = stashedView(nodes[0], property, slot)
    if (stashed) return stashed
  }

  const values = nodes.map(n => slotValue(n, property, slot))
  const bindings = nodes.map(n =>
    slot === ALL_SLOTS
      ? allSlotBinding(n.bindings, property)
      : effectiveBinding(n.bindings, property, slot as string)
  )

  const valueSame = values.every(v => v === values[0])
  const variableSame = bindings.every(b => b?.variable === bindings[0]?.variable)

  // 偏离检测:逐个节点比对「实际值」和「variable 该有的值」,任一对不上就算偏离
  let drifted = false
  if (resolve) {
    drifted = nodes.some((_, i) => {
      const variable = bindings[i]?.variable
      if (!variable) return false
      const expected = resolve(variable)
      if (expected === null) return false
      const actual = parseSlotPx(values[i])
      // 读不出 px(比如 "auto")不当作偏离 —— 无从比较
      return actual !== null && actual !== expected
    })
  }

  return {
    value: valueSame ? values[0] : null,
    variable: variableSame ? (bindings[0]?.variable ?? null) : null,
    // 值或绑定任一不一致都算混合
    mixed: !valueSame || !variableSame,
    drifted,
  }
}

/** CSS 分量 → 数字。读不出来返回 null(比如 "auto"、百分比) */
export function parseSlotPx(value: string | null): number | null {
  if (value === null) return null
  const match = /^(-?[\d.]+)px$/.exec(value.trim())
  return match ? Number(match[1]) : null
}

/**
 * 单选时不生效那一层的显示值 —— 从暂存读,不从生效层推导。
 *
 * 没有暂存(这层还没被设过)返回 null,走原来的推导 —— 推导结果恰好等于
 * 切换模式后会得到的样子,正好满足「提前预判切换时会发生什么」。
 */
function stashedView(
  node: SelectedNode,
  property: FusedProperty,
  slot: SlotRef<FusedProperty>
): SlotView | null {
  const mode = node.modes?.[property] ?? currentMode({}, property, node.values[property] ?? null)
  const stashed = node.stash?.[property]
  if (!stashed) return null

  if (slot === ALL_SLOTS) {
    // 分别模式下,中间「统一」格显示暂存的统一值(置灰但不再变「—」)
    if (mode !== "individual") return null
    const saved = stashed.unified
    if (!saved) return null
    return { value: saved.value, variable: saved.variable ?? null, mixed: false, drifted: false }
  }

  // 统一模式下,四周格显示暂存的分别值(置灰但保留各自上次的数字/绑定)
  if (mode !== "unified") return null
  const saved = stashed.individual
  if (!saved) return null
  const slots = SLOTS[property] as readonly string[]
  const parts = expand(property, saved.value)
  const index = slots.indexOf(slot as string)
  const binding = saved.bindings.find(b => b.slot === slot)
  return {
    value: index >= 0 ? (parts[index] ?? null) : null,
    // 暂存里也可能是字面量 —— 不是 variable 引用就不显示 variable
    variable: binding && isVariableBinding(binding) ? binding.variable : null,
    mixed: false,
    drifted: false,
  }
}

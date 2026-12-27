/**
 * 锚点(anchor)的画布口径 —— 纯函数,不 import framer。
 *
 * 绝对定位 / 固定定位图层的四条 pin 各是一个**独立原生字段**
 * (和 grid / size 一样,不是一条 CSS 简写):
 *
 * top / right / bottom / left: `${n}px` | null
 *
 * 接口类型来自 `@framer/plugin` 的 traits.d.ts(负责人 2026-11-17 核实):
 * 只收像素字符串;`null` = 这条边不固定。`centerX / centerY` 是本线不做。
 *
 * 为了让绑定 / 审计 / 撤销 / CLI 各层只比一个值,这里定义**规范值**:
 * `"24px"` = 这条边固定 24
 * null = 这条边没有固定(不是「散值」,审计 / 覆盖率都不计)
 *
 * 🔴 写入**绝不写 null**:写 null 会解除固定;在断点副本上还会退化成继承主图层。
 * 解绑只删绑定,画布保持当前值。
 */

import type { LogicalBreakpoint, VariableValue } from "./types.ts"
import { ANY_BREAKPOINT, isExprValue, isScaleRef, isVariableRef } from "./types.ts"

/** 四个可绑分量,顺序 = 面板显示顺序(上、右、下、左) */
export const ANCHOR_SLOTS = ["top", "right", "bottom", "left"] as const
export type AnchorSlot = (typeof ANCHOR_SLOTS)[number]

/** 分量 → 原生字段名(插件接口与 CLI 脚本共用这一份;名字恰好相同) */
export const ANCHOR_FIELD: Record<AnchorSlot, AnchorSlot> = {
  top: "top",
  right: "right",
  bottom: "bottom",
  left: "left",
}

export function isAnchorSlot(value: string): value is AnchorSlot {
  return (ANCHOR_SLOTS as readonly string[]).includes(value)
}

/** 一个图层四条 pin 的规范值 */
export type AnchorCanvas = Record<AnchorSlot, string | null>

function numberToken(value: number): string {
  return String(Number.isFinite(value) ? value : 0)
}

/**
 * 画布原值 → 规范值。
 *
 * 只认 px(`"24px"` / 数字);`%` 等其它形状原样保留(读得出来但不属于锚点,
 * 写入方 / 同步会跳过)。引用对象 / 空串一律 null。
 */
export function normalizeAnchorCanvasValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === "number") return Number.isFinite(raw) ? `${numberToken(raw)}px` : null
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (trimmed === "") return null
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px)?$/.exec(trimmed)
  if (match === null) return trimmed
  return `${numberToken(Number(match[1]))}px`
}

/** 某个分量在画布上的规范值 */
export function anchorCanvasValue(
  canvas: AnchorCanvas | null | undefined,
  slot: AnchorSlot
): string | null {
  if (!canvas) return null
  return normalizeAnchorCanvasValue(canvas[slot])
}

/** px 数 → 要写进画布的字符串(永远是 px,**绝不返回 null**) */
export function anchorWriteValue(px: number): string {
  return `${numberToken(px)}px`
}

/**
 * 撤销计划里的哨兵:「恢复成继承主图层」。
 *
 * 只出现在**撤销**里:断点副本原来这条边是继承主图层的(自己没有覆盖值),
 * 绑定把覆盖值写实了;撤销要把它删掉、回到继承,而不是把继承来的数字写成显式 pin。
 * 绑定 / 同步永不产生这个值(写画布时映射成 null)。
 */
export const ANCHOR_PLAN_INHERIT = "off"

/** 规范值 → px 数;不是 px 返回 null */
export function parseCanvasAnchorPx(value: string | null): number | null {
  if (value === null) return null
  const match = /^(-?(?:\d+\.?\d*|\.\d+))px$/.exec(value.trim())
  return match ? Number(match[1]) : null
}

/**
 * 这个 position 能不能绑锚点:BRIEF B —— 只对绝对定位 / 固定定位开放。
 * 在流里(relative / sticky)的图层不用锚点(sticky 的 top 由 sticky 属性管)。
 */
export function anchorBindableAt(position: string | null | undefined): boolean {
  return position === "absolute" || position === "fixed"
}

/**
 * 审计 / 覆盖率 / check 收编用的判定:明确在流里(relative / sticky)的图层没有锚点分量;
 * 没读到 position(旧调用 / off-page)不擅自丢分量,按可收编处理。
 */
export function anchorCountableAt(position: string | null | undefined): boolean {
  return position === null || position === undefined || anchorBindableAt(position)
}

/** 面板 anchor 分区的显示判定:任一选中图层不在绝对 / 固定定位 → 置灰并说明原因 */
export function anchorSectionState(positions: readonly string[]): { notPositioned: boolean } {
  return { notPositioned: positions.some(position => !anchorBindableAt(position)) }
}

/** 面板上的显示文本:px 只写数字,null = 未固定(BRIEF D) */
export function anchorCanvasText(value: string | null): string {
  const px = parseCanvasAnchorPx(value)
  return px === null ? "—" : String(px)
}

/** 这条边固定了吗 —— 未固定(null)不算「未绑定的散值」 */
export function anchorIsPinned(value: string | null): boolean {
  return parseCanvasAnchorPx(value) !== null
}

/** 面板 anchor 分区的选值列表 —— 只列 position 分类的 variable(BRIEF A/E) */
export function anchorCategoryVariables<T extends { category: string }>(variables: readonly T[]): T[] {
  return variables.filter(variable => variable.category === "position")
}

/**
 * 自动命名的分量前缀(BRIEF D)—— 和 size / grid 同一个形状:
 * anchor.top.24-16-12 / anchor.left.24
 */
export const ANCHOR_NAME_PREFIX: Record<AnchorSlot, string> = {
  top: "anchor.top",
  right: "anchor.right",
  bottom: "anchor.bottom",
  left: "anchor.left",
}

/** 现有自动名前缀里属于 anchor 的那一档(自动改名时保留) */
export function anchorNamePrefixOf(name: string): string | null {
  for (const prefix of Object.values(ANCHOR_NAME_PREFIX)) {
    if (name === prefix || name.startsWith(`${prefix}.`)) return prefix
  }
  return null
}

/**
 * 值的名字 token —— 锚点只用 px,但库里的值也可能是引用 / 算式。
 * 和 sizeValueToken 同一口径:数字、刻度倍数、var、expr。
 */
export function anchorValueToken(value: VariableValue): string {
  if (typeof value === "number") return numberToken(value)
  if (isScaleRef(value)) return String(value.step)
  if (isVariableRef(value)) return "var"
  if (isExprValue(value)) return "expr"
  return "var"
}

/** 按某个锚点分量算自动名 —— 和 core/autoName.ts 逐条一致,只换前缀 */
export function anchorAutoName(
  slot: AnchorSlot,
  values: Record<string, VariableValue>,
  breakpoints: readonly LogicalBreakpoint[]
): string {
  const prefix = ANCHOR_NAME_PREFIX[slot]
  const tokens: string[] = []
  const seen = new Set<string>()

  const sorted = [...breakpoints].sort((a, b) => b.order - a.order)
  for (const breakpoint of sorted) {
    const value = values[breakpoint.id]
    if (value === undefined) continue
    tokens.push(anchorValueToken(value))
    seen.add(breakpoint.id)
  }

  const leftover = Object.keys(values)
    .filter(key => key !== ANY_BREAKPOINT && !seen.has(key))
    .sort()
  for (const key of leftover) tokens.push(anchorValueToken(values[key]))

  const star = values[ANY_BREAKPOINT]
  if (star !== undefined) tokens.push(anchorValueToken(star))

  return tokens.length === 0 ? prefix : `${prefix}.${tokens.join("-")}`
}

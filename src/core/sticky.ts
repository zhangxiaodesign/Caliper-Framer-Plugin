/**
 * 粘性(sticky)的画布口径 —— 纯函数,不 import framer。
 *
 * 画布上一条 sticky 由两条属性组成:`position` 与 `top`(MCP 里叫
 * `positionStickyTop`)。Caliper 只绑「顶部偏移」这一个分量:
 *
 * 数字 n → `{ position: "sticky", top: "<n>px" }`
 * "off" → `{ position: "relative" }`(不改 `top`)
 *
 * 为了让绑定、审计、撤销、CLI 各层只比一个值,这里定义**规范值**:
 * `"12px"` = 开着、偏移 12
 * `"off"` = 关着(relative)
 * `null` = 不可绑(absolute / fixed / 读不到)
 */

/** 画布上的 position 取值(和 @framer/plugin 的 Position 同义,core 不依赖 SDK) */
export type CanvasPosition = "relative" | "absolute" | "fixed" | "sticky"

/** 关闭 —— 和 variable 值模型里的 `"off"` 是同一个字面量 */
export const STICKY_OFF = "off" as const

/** px 数字 → 规范值 */
export function stickyValueFromPx(px: number): string {
  return `${px}px`
}

/**
 * 画布 → 规范值。
 *
 * `top` 缺失但 position 是 sticky 时按 `0px` 读 —— Framer 的 sticky 默认就是 0。
 * 其它 position(absolute / fixed / 未知)一律 null:那些图层不能绑 sticky。
 */
export function stickyCanvasValue(
  position: string | null | undefined,
  top: string | null | undefined
): string | null {
  if (position === "sticky") {
    const trimmed = typeof top === "string" ? top.trim() : ""
    return trimmed === "" ? "0px" : trimmed
  }
  if (position === "relative") return STICKY_OFF
  return null
}

/** 规范值 → 要写进画布的两条属性;`"off"` 只写 position,不动 top */
export function stickyAttributes(value: string): { position: "sticky" | "relative"; top?: string } {
  if (value === STICKY_OFF) return { position: "relative" }
  return { position: "sticky", top: value }
}

/** 这个 position 能不能绑 sticky:BRIEF B —— 只对在流里的图层(relative / sticky)开放 */
export function stickyBindableAt(position: string | null | undefined): boolean {
  return position === "relative" || position === "sticky"
}

/** 规范值是不是「关闭」 */
export function isStickyOff(value: string | null | undefined): boolean {
  return value === STICKY_OFF
}

/**
 * 面板 sticky 分区的显示判定(BRIEF D)。
 *
 * notInFlow 任一选中图层是 absolute / fixed → 置灰并显示原因
 * showTrapped 在流里,但祖先裁掉滚动 → 显示一行提示(只提示,不改别人的 overflow)
 */
export function stickySectionState(
  positions: readonly string[],
  anyTrapped: boolean | null
): { notInFlow: boolean; showTrapped: boolean } {
  const notInFlow = positions.some(position => !stickyBindableAt(position))
  return { notInFlow, showTrapped: !notInFlow && anyTrapped === true }
}

/** 面板 sticky 分区的选值列表 —— 只列 sticky 分类的 variable(BRIEF A/D) */
export function stickyCategoryVariables<T extends { category: string }>(variables: readonly T[]): T[] {
  return variables.filter(variable => variable.category === "sticky")
}

/**
 * 父级的布局读数 —— 判断「这个断点是不是单列上下叠排」要看它。
 *
 * `null`(读不到父级)不等于「不是单列」:两种都不提示,但 CLI 要能据此
 * 在输出里写 `stickyParentUnknown`。
 */
export interface StickyParentLayout {
  /** 父级的 layout:`"stack"` / `"grid"` / null(没开布局) */
  layout: string | null
  /** stack 的排布方向:`"vertical"` / `"horizontal"` */
  stackDirection?: string | null
  /** grid 的列数;`"auto-fill"` 算不出来,不猜 */
  gridColumnCount?: number | "auto-fill" | null
  /** 父级有几个子图层 */
  childCount: number
}

/** 规范值 / 原生 top 里的 px 数;空 = 0(Framer 的 sticky 默认就是 0) */
function stickyOffsetPx(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return 0
  const trimmed = value.trim()
  if (trimmed === "") return 0
  const match = /^(-?[\d.]+)(px)?$/.exec(trimmed)
  return match ? Number(match[1]) : null
}

/**
 * 单列提示的判定 —— 纯函数,面板和 CLI 共用一个口径。
 *
 * 为 true 当且仅当:
 * · 本图层 `position === "sticky"`;
 * · 父级是竖向 stack,或列数为 1 的 grid;
 * · 父级子图层 ≥ 2(只有一个子图层谈不上上下叠排);
 * · 偏移解析后不为 0 —— 吸顶首图(top = 0)不提示。
 *
 * 父级读不到(null)、偏移读不出 px → false:不猜。
 */
export function stickySingleColumnRisk(input: {
  position: string | null | undefined
  /** 规范值(`"12px"` / `"0px"`)或原生 top;缺省按 0 */
  stickyTop?: string | null
  parent: StickyParentLayout | null
}): boolean {
  if (input.position !== "sticky") return false
  const parent = input.parent
  if (parent === null) return false
  if (!(parent.childCount >= 2)) return false
  const singleColumn =
    (parent.layout === "stack" && parent.stackDirection === "vertical") ||
    (parent.layout === "grid" && parent.gridColumnCount === 1)
  if (!singleColumn) return false
  const offset = stickyOffsetPx(input.stickyTop)
  return offset !== null && offset !== 0
}

/**
 * 面板单列提示的显示判定 —— 和「不在流里」同时成立时只显示「不在流里」
 * (absolute / fixed 根本没有粘性,再说单列没意义)。
 */
export function stickySingleColumnHint(notInFlow: boolean, anySingleColumn: boolean | null): boolean {
  return !notInFlow && anySingleColumn === true
}

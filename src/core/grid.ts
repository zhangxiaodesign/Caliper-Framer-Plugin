/**
 * Grid 布局的画布口径 —— 纯函数,不 import framer。
 *
 * 和 padding / gap 不同,grid 不是一个 CSS 简写字符串,而是四个**互相独立的原生数字字段**
 * (BRIEF A,已按 @framer/plugin 的类型与测试项目读回核实):
 *
 * gridColumnCount number | "auto-fill" | null 列数
 * gridColumnWidth number | null 列宽(只在 gridColumnWidthType 为 fixed 时生效)
 * gridColumnMinWidth number | null 最小列宽(只在 gridColumnWidthType 为 minmax 时生效)
 * gridRowHeight number | null 行高(只在 gridRowHeightType 为 fixed 时生效)
 *
 * **值是纯数字,不带 px**(和 padding / gap 的字符串不同)。写入只改上面这四个字段,
 * 绝不改 gridColumnWidthType / gridRowHeightType(BRIEF A)。
 *
 * 为了让绑定 / 审计 / 撤销 / CLI 各层只比一个值,这里定义**规范值**:
 * 数字 n → 字符串 "n"(不带 px)
 * 列数 "auto-fill" → 原样 "auto-fill"(不是数字,绑定时按冲突处理)
 * null → 读到「没有值」
 *
 * **MCP 的格式不一样**(负责人 2026-11-16 用 Framer MCP 只读核对 Grid d28jjKKNM):
 * primary: { gridColumnCount: 2, gridColumnMinWidth: "200px", gridRowHeight: "200px" }
 * 列数是数字,宽高类是带 px 的字符串;gridColumnWidthType / gridRowHeightType
 * 没出现(默认值不序列化)。文件中间的 parseGridMCPLength / gridMCPLength /
 * gridMCPCount 只在 MCP 边界换格式,内部仍是规范值。
 */

import {
  ANY_BREAKPOINT,
  isExprValue,
  isScaleRef,
  type LogicalBreakpoint,
  type VariableValue,
} from "./types.ts"

/** 四个可绑分量,顺序 = 面板显示顺序 */
export const GRID_SLOTS = ["columns", "columnWidth", "columnMinWidth", "rowHeight"] as const
export type GridSlot = (typeof GRID_SLOTS)[number]

export type GridColumnCount = number | "auto-fill" | null
export type GridColumnWidthType = "fixed" | "minmax" | null
export type GridRowHeightType = "fixed" | "auto" | "fit" | null

/** 一个图层上 grid 相关的全部原生字段(读回 / 判显示条件用) */
export interface GridCanvas {
  /** 布局类型;BRIEF B:只有 "grid" 能绑 */
  layout: "stack" | "grid" | null
  columnCount: GridColumnCount
  columnWidthType: GridColumnWidthType
  columnWidth: number | null
  columnMinWidth: number | null
  rowHeightType: GridRowHeightType
  rowHeight: number | null
}

/** 分量 → 原生字段名(插件接口与 CLI 脚本共用这一份映射) */
export const GRID_FIELD: Record<
  GridSlot,
  "gridColumnCount" | "gridColumnWidth" | "gridColumnMinWidth" | "gridRowHeight"
> = {
  columns: "gridColumnCount",
  columnWidth: "gridColumnWidth",
  columnMinWidth: "gridColumnMinWidth",
  rowHeight: "gridRowHeight",
}

export function isGridSlot(value: string): value is GridSlot {
  return (GRID_SLOTS as readonly string[]).includes(value)
}

/** BRIEF B:只有 grid 布局的图层开放 */
export function gridBindableAt(layout: string | null | undefined): boolean {
  return layout === "grid"
}

/** 数字 → 规范值(不带 px);null / 非有限数 → null */
function numberValue(value: number | null | undefined): string | null {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : null
}

/**
 * 某个分量在画布上的规范值。
 * 列数可能是 "auto-fill" —— 原样返回,调用方据此按「不是数字」处理。
 */
export function gridCanvasValue(grid: GridCanvas | null | undefined, slot: GridSlot): string | null {
  if (!grid) return null
  switch (slot) {
    case "columns":
      return grid.columnCount === "auto-fill" ? "auto-fill" : numberValue(grid.columnCount)
    case "columnWidth":
      return numberValue(grid.columnWidth)
    case "columnMinWidth":
      return numberValue(grid.columnMinWidth)
    case "rowHeight":
      return numberValue(grid.rowHeight)
  }
}

/* ── MCP 格式转换(只在 MCP 边界用)──────────────────────────── */

/** MCP 宽高字段 → 数字:"200px" → 200;数字原样;其它(含 "auto-fill")→ null */
export function parseGridMCPLength(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "string") return null
  const match = /^(-?(?:\d+\.?\d*|\.\d+))px$/.exec(value.trim())
  if (match === null) return null
  const number = Number(match[1])
  return Number.isFinite(number) ? number : null
}

/** 规范值 → MCP 宽高字段:"240" → "240px" */
export function gridMCPLength(value: string): string {
  return `${String(Number(value))}px`
}

/** 规范值 → MCP 列数(数字;MCP 与插件接口一样是数字) */
export function gridMCPCount(value: string): number {
  return Number(value)
}

/** 规范值是不是一个能写进画布的数字 */
export function isGridNumber(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
}

/** 列数只接受正整数(BRIEF A:小数、0、负数都跳过) */
export function isPositiveInteger(value: number | null | undefined): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0
}

/**
 * BRIEF C:面板只显示当前生效的分量。
 *
 * 列数 总在
 * 列宽 只在 gridColumnWidthType 为 "fixed" 时
 * 最小列宽 只在 gridColumnWidthType 为 "minmax" 时
 * 行高 只在 gridRowHeightType 为 "fixed" 时
 */
export function gridActiveSlots(grid: GridCanvas | null | undefined): GridSlot[] {
  const slots: GridSlot[] = ["columns"]
  if (grid?.columnWidthType === "fixed") slots.push("columnWidth")
  if (grid?.columnWidthType === "minmax") slots.push("columnMinWidth")
  if (grid?.rowHeightType === "fixed") slots.push("rowHeight")
  return slots
}

/** 当前不生效的分量 → 一条说明(CLI 试运行 notes 用;面板不显示这些格子) */
export function gridInactiveNote(grid: GridCanvas | null | undefined, slot: GridSlot): string | null {
  if (!grid) return null
  // 快照里缺类型字段(默认值不序列化)→ 只能当「未知」:照常记录、照常写,只加一条 note。
  if (slot === "columnWidth" && grid.columnWidthType !== "fixed") {
    if (grid.columnWidthType === null) {
      return "gridColumnWidthType is not in the MCP snapshot (Framer leaves the default out), so grid.columnWidth is recorded and written without restricting the width type"
    }
    return `grid.columnWidth is not active while gridColumnWidthType is ${grid.columnWidthType}; the binding is recorded but has no visual effect until the type is fixed`
  }
  if (slot === "columnMinWidth" && grid.columnWidthType !== "minmax") {
    if (grid.columnWidthType === null) {
      return "gridColumnWidthType is not in the MCP snapshot (Framer leaves the default out), so grid.columnMinWidth is recorded and written without restricting the width type"
    }
    return `grid.columnMinWidth is not active while gridColumnWidthType is ${grid.columnWidthType}; the binding is recorded but has no visual effect until the type is minmax`
  }
  if (slot === "rowHeight" && grid.rowHeightType !== "fixed") {
    if (grid.rowHeightType === null) {
      return "gridRowHeightType is not in the MCP snapshot (Framer leaves the default out), so grid.rowHeight is recorded and written without restricting the row height type"
    }
    return `grid.rowHeight is not active while gridRowHeightType is ${grid.rowHeightType}; the binding is recorded but has no visual effect until the type is fixed`
  }
  return null
}

/** 这个图层是不是 grid,且该分量当前生效(面板显示条件用) */
export function gridSlotVisible(grid: GridCanvas | null | undefined, slot: GridSlot): boolean {
  return gridActiveSlots(grid).includes(slot)
}

/** 规范值 → 要写进画布的单个原生属性(值是数字,不是字符串) */
export function gridAttributes(
  slot: GridSlot,
  value: string
): { field: (typeof GRID_FIELD)[GridSlot]; value: number } {
  return { field: GRID_FIELD[slot], value: Number(value) }
}

/**
 * 自动命名的分量前缀(BRIEF D)。
 *
 * 和现有审计命名同一个形状「属性.各断点值」,只是 grid 的属性名带分量:
 * grid.cols.3-2-1 / grid.width.320-240 / grid.min-width.240-200 / grid.row-height.48-40
 */
export const GRID_NAME_PREFIX: Record<GridSlot, string> = {
  columns: "grid.cols",
  columnWidth: "grid.width",
  columnMinWidth: "grid.min-width",
  rowHeight: "grid.row-height",
}

/** 现有自动名前缀里属于 grid 的那一档(自动改名时保留) */
export function gridNamePrefixOf(name: string): string | null {
  for (const prefix of Object.values(GRID_NAME_PREFIX)) {
    if (name === prefix || name.startsWith(`${prefix}.`)) return prefix
  }
  return null
}

function valueToken(value: VariableValue): string {
  if (typeof value === "number") return String(value)
  if (value === "off") return "off"
  if (typeof value === "object" && "unit" in value) return `${value.value}${value.unit}`
  if (value === "fit" || value === "fill") return value
  if (isScaleRef(value)) return String(value.step)
  return isExprValue(value) ? "expr" : "var"
}

/**
 * 按某个 grid 分量算自动名(BRIEF D)。
 *
 * 断点按 order 从宽到窄排,只列明确写过值的档;`"*"` 排在最后 ——
 * 和 core/autoName.ts 的规则逐条一致,只换了前缀。
 */
export function gridAutoName(
  slot: GridSlot,
  values: Record<string, VariableValue>,
  breakpoints: readonly LogicalBreakpoint[]
): string {
  const prefix = GRID_NAME_PREFIX[slot]
  const tokens: string[] = []
  const seen = new Set<string>()

  const sorted = [...breakpoints].sort((a, b) => b.order - a.order)
  for (const breakpoint of sorted) {
    const value = values[breakpoint.id]
    if (value === undefined) continue
    tokens.push(valueToken(value))
    seen.add(breakpoint.id)
  }

  const leftover = Object.keys(values)
    .filter(key => key !== ANY_BREAKPOINT && !seen.has(key))
    .sort()
  for (const key of leftover) tokens.push(valueToken(values[key]))

  const star = values[ANY_BREAKPOINT]
  if (star !== undefined) tokens.push(valueToken(star))

  return tokens.length === 0 ? prefix : `${prefix}.${tokens.join("-")}`
}

/** 面板 grid 分区的选值列表 —— 只列 layout 分类的 variable(BRIEF A/D) */
export function gridCategoryVariables<T extends { category: string }>(variables: readonly T[]): T[] {
  return variables.filter(variable => variable.category === "layout")
}

/** 面板按选中的多个图层决定显示哪几格:任一图层生效就显示,顺序固定 */
export function gridSectionSlots(grids: readonly (GridCanvas | null | undefined)[]): GridSlot[] {
  return GRID_SLOTS.filter(slot => grids.some(grid => gridSlotVisible(grid, slot)))
}

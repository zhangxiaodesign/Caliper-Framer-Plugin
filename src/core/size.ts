/**
 * 尺寸(size)的画布口径 —— 纯函数,不 import framer。
 *
 * 六个分量各是一个**独立原生字段**(和 grid 的四条一样,不是一条 CSS 简写):
 *
 * width `${n}px | ${n}% | ${n}fr | fit-content | fit-image | null`
 * height 同上,另加 `${n}vh`
 * maxWidth `${n}px | ${n}% | null` null = 不限制
 * minWidth 同上
 * maxHeight `${n}px | ${n}% | ${n}vh | null`
 * minHeight 同上
 *
 * 接口类型来自 `@framer/plugin` 的 traits.d.ts(负责人 2026-11-16 核实);
 * MCP 读回 `fit-content` 时为 `auto`(2026-11-15 探针),这里统一成 `fit-content`。
 *
 * 为了让绑定 / 审计 / 撤销 / CLI 各层只比一个值,这里定义**规范值**:
 * px → "800px"
 * %/fr/vh → "50%" / "2fr" / "100vh"
 * Fit → "fit-content"
 * Fill → "1fr"(父级是 Stack)或 "100%"(否则)
 * 关闭 → null
 *
 * 「关闭」只在主图层上写 null;副本上写 null 等于删掉覆盖值、改成继承主图层
 * (2026-11-15 实测),所以副本上主图层有值时必须跳过并点名。
 */

import type { LengthUnit, LogicalBreakpoint, VariableValue } from "./types.ts"
import {
  ANY_BREAKPOINT,
  isExprValue,
  isScaleRef,
  isUnitValue,
  isVariableRef,
} from "./types.ts"
import type { ResolvedLength } from "./valueModel.ts"

/** 六个可绑分量,顺序 = 面板显示顺序 */
export const SIZE_SLOTS = ["width", "height", "maxWidth", "minWidth", "maxHeight", "minHeight"] as const
export type SizeSlot = (typeof SIZE_SLOTS)[number]

/** 分量 → 原生字段名(插件接口与 CLI 脚本共用这一份;名字恰好相同) */
export const SIZE_FIELD: Record<SizeSlot, SizeSlot> = {
  width: "width",
  height: "height",
  maxWidth: "maxWidth",
  minWidth: "minWidth",
  maxHeight: "maxHeight",
  minHeight: "minHeight",
}

export function isSizeSlot(value: string): value is SizeSlot {
  return (SIZE_SLOTS as readonly string[]).includes(value)
}

/** 一个图层上 size 相关的全部原生字段 + 父级布局(Fill 写法要用) */
export interface SizeCanvas {
  /** 父级是不是 Stack —— Fill 在 Stack 里写 1fr,否则写 100% */
  parentIsStack: boolean
  width: string | null
  height: string | null
  maxWidth: string | null
  minWidth: string | null
  maxHeight: string | null
  minHeight: string | null
}

function numberToken(value: number): string {
  return String(Number.isFinite(value) ? value : 0)
}

/**
 * 画布原值 → 规范值。
 *
 * 只做 shape 归一:`auto`(MCP 对 fit-content 的读法)按 fit 处理;
 * 其它字符串原样保留(包括 fit-image —— 它不是 Caliper 写的那种 Fit,不硬合并)。
 * 数字(万一接口返回数字)按 px 读。
 */
export function normalizeSizeCanvasValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === "number") return Number.isFinite(raw) ? `${numberToken(raw)}px` : null
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (trimmed === "") return null
  if (trimmed === "auto" || trimmed === "fit-content") return "fit-content"
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%|fr|vh)$/.exec(trimmed)
  if (match === null) return trimmed
  return `${numberToken(Number(match[1]))}${match[2]}`
}

/** 某个分量在画布上的规范值 */
export function sizeCanvasValue(canvas: SizeCanvas | null | undefined, slot: SizeSlot): string | null {
  if (!canvas) return null
  return normalizeSizeCanvasValue(canvas[slot])
}

/**
 * 副本上无法单独「关闭」——主图层该分量有值时,副本写 null 会删掉覆盖值、
 * 改成继承主图层,不等于「不限制」。
 *
 * 面板写字面值与 core/sync.ts 共用这一条判定,不许各写一份。
 */
export function sizeOffBlockedOnCopy(
  isCopy: boolean | null | undefined,
  primary: SizeCanvas | null | undefined,
  slot: SizeSlot
): boolean {
  return isCopy === true && sizeCanvasValue(primary, slot) !== null
}

/** 规范值 → 分量种类(供合法性判定与显示用) */
export type CanvasSizeKind =
  | { kind: "px"; value: number }
  | { kind: "unit"; value: number; unit: LengthUnit }
  | { kind: "fit" }
  | { kind: "fit-image" }
  | { kind: "other"; text: string }

export function parseCanvasSizeValue(value: string | null): CanvasSizeKind | null {
  if (value === null) return null
  const trimmed = value.trim()
  if (trimmed === "") return null
  if (trimmed === "fit-content") return { kind: "fit" }
  if (trimmed === "fit-image") return { kind: "fit-image" }
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%|fr|vh)$/.exec(trimmed)
  if (match !== null) {
    const amount = Number(match[1])
    if (!Number.isFinite(amount)) return { kind: "other", text: trimmed }
    if (match[2] === "px") return { kind: "px", value: amount }
    return { kind: "unit", value: amount, unit: match[2] as LengthUnit }
  }
  return { kind: "other", text: trimmed }
}

/**
 * 每个属性能取哪些值 —— 直接照接口类型表(BRIEF B)。
 *
 * width / height px % (height 还有 vh) fr fit fill —— 没有「关闭」
 * max* / min* px % (height 类还有 vh) —— 没有 fr / fit / fill;可以「关闭」
 */
export function sizeAllows(slot: SizeSlot, resolved: ResolvedLength): boolean {
  const heightSide = slot === "height" || slot === "maxHeight" || slot === "minHeight"
  switch (resolved.kind) {
    case "px":
      return true
    case "unit":
      if (resolved.unit === "%") return true
      if (resolved.unit === "vh") return heightSide
      return slot === "width" || slot === "height" // fr 只有宽高
    case "fit":
    case "fill":
      return slot === "width" || slot === "height"
  }
}

/** 这个分量能不能取「关闭」 */
export function sizeAllowsOff(slot: SizeSlot): boolean {
  return slot !== "width" && slot !== "height"
}

/** 解析值 → 要写进画布的值;「关闭」= null */
export function sizeWriteValue(
  slot: SizeSlot,
  resolved: ResolvedLength,
  parentIsStack: boolean
): string | null {
  void slot
  switch (resolved.kind) {
    case "px":
      return `${numberToken(resolved.value)}px`
    case "unit":
      return `${numberToken(resolved.value)}${resolved.unit}`
    case "fit":
      return "fit-content"
    case "fill":
      return parentIsStack ? "1fr" : "100%"
  }
}

/** 画布规范值是否已经等于目标(两者都按规范值比较) */
export function sizeCanvasMatches(current: string | null, next: string | null): boolean {
  return normalizeSizeCanvasValue(current) === normalizeSizeCanvasValue(next)
}

/**
 * 面板 / CLI 输入框 → 尺寸目标。
 *
 * 接受:800(px)、800px、50%、2fr、100vh、fit / fit-content、fill、off。
 * 解析失败返回 null,由 UI 给现有的输入错误提示。
 */
export type SizeTarget = ResolvedLength | { kind: "off" }

export function parseSizeInput(text: string): SizeTarget | null {
  const trimmed = text.trim()
  if (trimmed === "") return null
  if (trimmed === "off") return { kind: "off" }
  if (trimmed === "fit" || trimmed === "fit-content" || trimmed === "auto") return { kind: "fit" }
  if (trimmed === "fill") return { kind: "fill" }
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%|fr|vh)?$/.exec(trimmed)
  if (match === null) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount)) return null
  const unit = match[2]
  if (unit === undefined || unit === "px") return { kind: "px", value: amount }
  return { kind: "unit", value: amount, unit: unit as LengthUnit }
}

/** 尺寸目标 → 规范画布值(写 null 表示关闭) */
export function sizeTargetToCanvasValue(target: SizeTarget, parentIsStack: boolean): string | null {
  return target.kind === "off" ? null : sizeWriteValue("width", target, parentIsStack)
}

/**
 * 面板尺寸格写字面值时,这一个节点该写什么。
 *
 * 副本上「关闭」而主图层该分量有值 → 不写(写 null 等于删覆盖值、改继承),
 * 调用方据此跳过并点名断点。判定和 sync 共用 `sizeOffBlockedOnCopy`。
 */
export type SizeRawWrite =
  | { write: string | null; skipped: false }
  | { write: null; skipped: true }

export function sizeRawWrite(
  target: SizeTarget,
  slot: SizeSlot,
  context: {
    isCopy: boolean | null | undefined
    primary: SizeCanvas | null | undefined
    parentIsStack: boolean
  }
): SizeRawWrite {
  if (target.kind === "off" && sizeOffBlockedOnCopy(context.isCopy, context.primary, slot)) {
    return { write: null, skipped: true }
  }
  return { write: sizeTargetToCanvasValue(target, context.parentIsStack), skipped: false }
}

/**
 * 面板输入框 → variable 里的值。
 *
 * 和画布输入的差别只有「关闭」:variable 里存 `"off"`,画布里写 null。
 * px 仍是纯数字(不写成 "800px")。
 */
export function sizeTargetToVariableValue(target: SizeTarget): VariableValue {
  switch (target.kind) {
    case "px":
      return target.value
    case "unit":
      return { unit: target.unit, value: target.value }
    case "fit":
      return "fit"
    case "fill":
      return "fill"
    case "off":
      return "off"
  }
}

/** 尺寸目标 → 显示文本(px 不带单位;fit / fill / off 用文案由 UI 决定) */
export function sizeTargetText(target: SizeTarget): string {
  switch (target.kind) {
    case "px":
      return String(target.value)
    case "unit":
      return `${numberToken(target.value)}${target.unit}`
    case "fit":
      return "fit"
    case "fill":
      return "fill"
    case "off":
      return "off"
  }
}

/** 画布规范值 → 显示文本(px 只写数字;fit / fill / off 由 UI 换成文案) */
export function sizeCanvasText(value: string | null): string {
  if (value === null) return "—"
  const parsed = parseCanvasSizeValue(value)
  if (parsed === null) return "—"
  if (parsed.kind === "px") return String(parsed.value)
  if (parsed.kind === "unit") return `${numberToken(parsed.value)}${parsed.unit}`
  if (parsed.kind === "fit") return "fit"
  if (parsed.kind === "fit-image") return "fit-image"
  return parsed.text
}

/** 画布值是不是「不限制」(null) */
export function sizeIsOff(value: string | null): boolean {
  return value === null
}

/**
 * 计划 / 报告里表示「关闭」的哨兵。
 *
 * 计划层用 `null` 表示「这一笔不用写」(和 sticky / grid 一致),所以尺寸的关闭
 * 必须换一个字面量;写画布时才换回 null。留底 / 报告也照这个显示。
 */
export const SIZE_PLAN_OFF = "off" as const

/** 画布规范值是否已经等于计划里的目标(计划里的 "off" = 画布 null) */
export function sizePlanMatches(current: string | null, plan: string): boolean {
  return plan === SIZE_PLAN_OFF ? current === null : sizeCanvasMatches(current, plan)
}

/** 画布规范值 → 留底 / 计划里的字符串(null 写成 "off",留底就不再需要 null) */
export function sizePlanSnapshot(current: string | null): string {
  return current === null ? SIZE_PLAN_OFF : current
}

/**
 * 自动命名的分量前缀(BRIEF C)。
 *
 * 和 grid 同一个形状「属性.各断点值」,只是属性名带分量:
 * size.width.800-640 / size.max-width.800-640-100% / size.min-height.200-100vh
 */
export const SIZE_NAME_PREFIX: Record<SizeSlot, string> = {
  width: "size.width",
  height: "size.height",
  maxWidth: "size.max-width",
  minWidth: "size.min-width",
  maxHeight: "size.max-height",
  minHeight: "size.min-height",
}

/** 现有自动名前缀里属于 size 的那一档(自动改名时保留) */
export function sizeNamePrefixOf(name: string): string | null {
  for (const prefix of Object.values(SIZE_NAME_PREFIX)) {
    if (name === prefix || name.startsWith(`${prefix}.`)) return prefix
  }
  return null
}

/**
 * 值的名字 token —— 单位保留在名字里(BRIEF C)。
 * 800 → "800";50% → "50%";2fr → "2fr";100vh → "100vh";fit / fill / off 用词。
 */
export function sizeValueToken(value: VariableValue): string {
  if (typeof value === "number") return numberToken(value)
  if (value === "off" || value === "fit" || value === "fill") return value
  if (isScaleRef(value)) return String(value.step)
  if (isVariableRef(value)) return "var"
  // 算式和引用 variable 一样没有语义名可推;固定 token 保证名字仍是值的纯函数
  if (isExprValue(value)) return "expr"
  if (isUnitValue(value)) return `${numberToken(value.value)}${value.unit}`
  return "var"
}

/**
 * 按某个尺寸分量算自动名 —— 和 core/autoName.ts 逐条一致,只换前缀。
 * 断点按 order 从宽到窄,只列明确写过值的档;`"*"` 排最后。
 */
export function sizeAutoName(
  slot: SizeSlot,
  values: Record<string, VariableValue>,
  breakpoints: readonly LogicalBreakpoint[]
): string {
  const prefix = SIZE_NAME_PREFIX[slot]
  const tokens: string[] = []
  const seen = new Set<string>()

  const sorted = [...breakpoints].sort((a, b) => b.order - a.order)
  for (const breakpoint of sorted) {
    const value = values[breakpoint.id]
    if (value === undefined) continue
    tokens.push(sizeValueToken(value))
    seen.add(breakpoint.id)
  }

  const leftover = Object.keys(values)
    .filter(key => key !== ANY_BREAKPOINT && !seen.has(key))
    .sort()
  for (const key of leftover) tokens.push(sizeValueToken(values[key]))

  const star = values[ANY_BREAKPOINT]
  if (star !== undefined) tokens.push(sizeValueToken(star))

  return tokens.length === 0 ? prefix : `${prefix}.${tokens.join("-")}`
}

/** 面板 size 分区的选值列表 —— 只列 size 分类的 variable(BRIEF D) */
export function sizeCategoryVariables<T extends { category: string }>(variables: readonly T[]): T[] {
  return variables.filter(variable => variable.category === "size")
}

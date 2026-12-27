/**
 * 圆角(radius)的画布口径 —— 纯函数,不 import framer。
 *
 * Framer 的接口类型(`framer-plugin` traits.d.ts,负责人 2026-11-16 核实):
 *
 * BorderRadius = `${n}%` | `${n}px` | `${n}px ${n}px ${n}px ${n}px` | null
 *
 * 也就是说:
 * · **百分比只能整体写一个值** —— 没有「四角各自百分比」这种写法;
 * · 四角分写只能是 px。
 *
 * Caliper 的存储仍然是「一个 variable 一条值、按断点解析」,所以写画布前必须看
 * **同一个断点四个角解析出来的值**:
 * · 全是 px → 照旧按分量合回整串;
 * · 四角都是同一个 % → 写整体 `"50%"`;
 * · 有 % 但四角不全相同(含只绑了一个角、其余角是 px 或别的 %)→ 这个断点不写,
 * 由调用方点名 `radius.percentNeedsAllCorners`。
 *
 * 读回反过来:`"50%"` 展开就是四个角都 50%(core/cssValue.expand 本来就按 1 值复制四角)。
 */

import { collapse, expand, SLOTS, toPx } from "./cssValue.ts"
import { isPercentUnitValue, type VariableValue } from "./types.ts"
import type { ResolvedLength } from "./valueModel.ts"

/** 四个圆角分量,顺序 = CSS 简写顺序(TL TR BR BL) */
export const RADIUS_SLOTS = SLOTS.borderRadius
export type RadiusSlot = (typeof RADIUS_SLOTS)[number]

/** 一个角要写成的值 —— px 或整体百分比 */
export type RadiusTarget = { kind: "px"; value: number } | { kind: "percent"; value: number }

function numberToken(value: number): string {
  return String(Number.isFinite(value) ? value : 0)
}

/** 带单位的变量值是不是圆角允许的百分比 */
export function isPercentRadiusValue(value: VariableValue): boolean {
  return isPercentUnitValue(value)
}

/** 解析结果 → 圆角目标(fr / vh / fit / fill / off 都不是圆角能写的) */
export function radiusTargetFromLength(length: ResolvedLength | null): RadiusTarget | null {
  if (length === null) return null
  if (length.kind === "px") return { kind: "px", value: length.value }
  if (length.kind === "unit" && length.unit === "%") {
    return { kind: "percent", value: length.value }
  }
  return null
}

/** 画布分量 → 目标;读不出来(空 / auto 等)返回 null */
export function parseRadiusPart(part: string | null): RadiusTarget | null {
  if (part === null) return null
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%)$/.exec(part.trim())
  if (match === null) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  return match[2] === "%" ? { kind: "percent", value } : { kind: "px", value }
}

/**
 * 画布原值 → 四个角的目标。读不出来的分量按 0px(和 expand 的 `null` → `"0px"` 一致),
 * 只用于「这个断点四角够不够整体写」的判定,不拿它当用户设置的值。
 */
export function radiusCanvasCorners(value: string | null): RadiusTarget[] {
  return expand("borderRadius", value).map(part => parseRadiusPart(part) ?? { kind: "px", value: 0 })
}

/** 面板 / CLI 输入 → 目标。接受 `24` / `24px` / `50%`;其余返回 null */
export function parseRadiusInput(text: string): RadiusTarget | null {
  const trimmed = text.trim()
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%)?$/.exec(trimmed)
  if (match === null) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  return match[2] === "%" ? { kind: "percent", value } : { kind: "px", value }
}

/** 目标 → 显示文本(px 不写单位;百分比保留 %) */
export function radiusTargetText(target: RadiusTarget): string {
  return target.kind === "percent" ? `${numberToken(target.value)}%` : String(target.value)
}

/**
 * 面板圆角格子的输入判定。
 *
 * `whole` = 这一格是统一模式的整体格(四角一起写)。Framer 只接受整体百分比,
 * 所以分别模式的角格收到 `%` 必须按输入错误处理,而不是写一个 Framer 不接受的值。
 */
export type RadiusInputDecision =
  | { kind: "ok"; target: RadiusTarget }
  | { kind: "invalid" }
  | { kind: "percent-needs-whole" }

export function radiusInputParse(text: string, whole: boolean): RadiusInputDecision {
  const target = parseRadiusInput(text)
  if (target === null) return { kind: "invalid" }
  if (target.kind === "percent" && !whole) return { kind: "percent-needs-whole" }
  return { kind: "ok", target }
}

/** 目标 → 写进 variable 的值(px 仍是纯数字) */
export function radiusTargetToVariableValue(target: RadiusTarget): VariableValue {
  return target.kind === "percent" ? { unit: "%", value: target.value } : target.value
}

export type RadiusWrite =
  /** value = 这个断点应写的整串(等于现值时 changed=false,调用方仍可能显式写一次) */
  | { kind: "write"; value: string; changed: boolean }
  | { kind: "skip"; code: "radius.percentNeedsAllCorners" }

/**
 * 这个断点该往画布写什么。
 *
 * `desired` 只包含**这次能解析出值**的分量;没出现的分量沿用画布当前值 ——
 * 所以「只绑了一个角到 50%、其余角还是 0px」会判成四角不全相同,跳过。
 */
export function radiusWriteFor(
  current: string | null,
  desired: ReadonlyMap<string, RadiusTarget>
): RadiusWrite {
  const slots = RADIUS_SLOTS as readonly string[]
  const parts = expand("borderRadius", current)
  // 四角「解析出来的值」:有目标的用目标,没目标的用画布现值
  const effective: RadiusTarget[] = slots.map((slot, index) => {
    const target = desired.get(slot)
    if (target !== undefined) return target
    return parseRadiusPart(parts[index] ?? null) ?? { kind: "px", value: 0 }
  })

  const anyPercent = effective.some(target => target.kind === "percent")
  if (anyPercent) {
    const first = effective[0]
    const allSamePercent =
      first.kind === "percent" &&
      effective.every(
        target => target.kind === "percent" && target.value === (first as { value: number }).value
      )
    if (!allSamePercent) return { kind: "skip", code: "radius.percentNeedsAllCorners" }
    const next = `${numberToken((first as { value: number }).value)}%`
    return { kind: "write", value: next, changed: next !== current }
  }

  // 全 px:照旧按分量改,再合回 1 值 / 4 值形式(绝不产出 2 值 / 3 值)
  const nextParts = parts.map((part, index) => {
    const target = desired.get(slots[index])
    return target !== undefined && target.kind === "px" ? toPx(target.value) : part
  })
  const next = collapse("borderRadius", nextParts)
  return { kind: "write", value: next, changed: next !== current }
}

/**
 * 画布值是不是整体百分比(读回时四个角都读成同一个 %)。
 * 只用于显示 / 审计的快速判定,真正的分量读法仍走 expand。
 */
export function radiusCanvasPercent(value: string | null): number | null {
  const parsed = parseRadiusPart(value)
  return parsed !== null && parsed.kind === "percent" ? parsed.value : null
}

/**
 * 「统一 → 分别」能不能切:整体百分比不能拆成四角分写。
 *
 * Framer 的 BorderRadius 只接受整体一个百分比,`"50% 50% 50% 50%"` 不是合法形状。
 * 四角里只要还有百分比,切「分别」就会写出这种值 —— 面板据此拒绝
 * (照分别模式角格拒绝 % 的现有提示),绑定 / modes 都不先写。
 */
export function radiusIndividualBlocked(current: string | null): boolean {
  return radiusCanvasCorners(current).some(target => target.kind === "percent")
}

/**
 * — 断点数值输入框的「该不该写、写什么」纯函数。
 *
 * 不变式():输入框的 value 只表示「这一档有没有自有值」;
 * 继承来的数字只能出现在 placeholder,永远不进 value。
 *
 * 这组函数被两处共用(Library VariableRow 的 onChange · Layer 详情条的
 * commitEdit),同一套行为不许各写一份。
 */
import { ANY_BREAKPOINT, type VariableValue } from "../core/types.ts"

export type ValueWriteDecision =
  /** 继承态,聚焦后原样离开 —— 一个字都不写(不删一个不存在的键) */
  | { kind: "none" }
  /** 写自有值;value: null = 删档回继承 */
  | { kind: "write"; value: number | null }
  /** 主断点清空 —— 没有可继承的上级,写 0 而不是删档 */
  | { kind: "setZero" }

/**
 * 输入框当前文本 → 该不该写、写什么。
 *
 * @param wasOwn 这一档编辑前是否自有(主断点把 `*` 也算自家,由调用方算好)
 * @param isPrimary 是不是主断点那一行
 * @param raw 输入框当前文本(未 trim)
 */
export function decideValueWrite(
  wasOwn: boolean,
  isPrimary: boolean,
  raw: string
): ValueWriteDecision {
  const trimmed = raw.trim()
  if (trimmed === "") {
    if (!wasOwn) return { kind: "none" }
    if (isPrimary) return { kind: "setZero" }
    return { kind: "write", value: null }
  }
  const n = Number(trimmed)
  return Number.isFinite(n) ? { kind: "write", value: n } : { kind: "none" }
}

/**
 * 主断点写值去哪个键 —— 值本来住在 `*`(staticVariableValues 建的)就写回
 * `*`,不许凭空造出一条 values[primaryId];否则写 values[primaryId]。
 */
export function writeKeyForBreakpoint(
  isPrimary: boolean,
  bpId: string,
  values: Readonly<Record<string, VariableValue>>
): string {
  if (isPrimary && values[ANY_BREAKPOINT] !== undefined && values[bpId] === undefined) {
    return ANY_BREAKPOINT
  }
  return bpId
}

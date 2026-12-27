/**
 * 库界面「刻度栏」与引用值显示 —— 纯函数,不碰 framer / React。
 *
 * 对应规格 之二「库界面」「刻度规则可选」「转换双向」:
 * - 顶部刻度栏:只列**被引用到的**倍数(升序)· 像素 · 引用数
 * - 改基准的影响计数(几个 variable、几个图层)
 * - variable 行的引用值显示:`×6 · 24` / `→ 名字 · 24` / `关闭`
 *
 * 显示后缀的算法和 `variableValueSummary.ts` 的「只列已定义断点、>3 折叠」同一套,
 * 差别只在**引用不摊平成数字**:引用本身是用户要看的信息(内存里存的是 ×6,不是 24)。
 */

import { widestFirst } from "../core/breakpoints.ts"
import {
  ANY_BREAKPOINT,
  isExprValue,
  isScaleRef,
  type DesignVariable,
  type LogicalBreakpoint,
  type ScaleRule,
  type VariableValue,
} from "../core/types.ts"
import { exprScaleSteps, formatExpression, variablesUsingScale } from "../core/expression.ts"

export { variablesUsingScale }
import { resolveVariable, resolvedNumber, type ResolveContext } from "../core/valueModel.ts"
import { DICT, ONE, type Lang } from "./i18nDict.ts"

/** 用了刻度引用的 variable(改基准会影响到的那些) */

export interface ScaleRow {
  step: number
  /** 基准 × 倍数;没有规则时为 null */
  px: number | null
  /** 引用这个倍数的 variable 数 */
  count: number
  /** 第一个引用它的 variable —— 引用数点击后的跳转目标 */
  firstVariable: DesignVariable
}

/** 刻度表格的数据:只列有人用的倍数,按倍数升序 */
export function scaleTableRows(
  variables: readonly DesignVariable[],
  scale?: ScaleRule | null
): ScaleRow[] {
  const byStep = new Map<number, { count: number; first: DesignVariable }>()
  for (const variable of variables) {
    // 同一个 variable 在几个断点都写 ×6 只算一次引用
    const steps = new Set<number>()
    for (const value of Object.values(variable.values)) {
      if (isScaleRef(value)) steps.add(value.step)
      // 算式里的刻度项同样让这个倍数出现在刻度栏,引用数也要算上
      else if (isExprValue(value)) for (const step of exprScaleSteps(value)) steps.add(step)
    }
    for (const step of steps) {
      const entry = byStep.get(step)
      if (entry) entry.count++
      else byStep.set(step, { count: 1, first: variable })
    }
  }

  const base = scale?.base
  const usable = typeof base === "number" && Number.isFinite(base) ? base : null
  return [...byStep.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([step, entry]) => ({
      step,
      px: usable === null ? null : usable * step,
      count: entry.count,
      firstVariable: entry.first,
    }))
}

export interface ScaleImpact {
  /** 会被改到值的 variable 数 */
  variables: number
  /** 当前页受影响的图层数(现有 uses 预估;counts 还没算出来时 0) */
  layers: number
}

/**
 * 改基准的影响计数。
 *
 * 图层数用 App 层现成的 `counts`(每个 variable 在本页占几个逻辑图层)——
 * 同一个图层绑了两个刻度 variable 会算两次,这是「预估」的代价;
 * 确认框里写的就是「会更新」,同步完的真数由状态条给。
 */
export function scaleImpact(
  variables: readonly DesignVariable[],
  counts: ReadonlyMap<string, number> | null
): ScaleImpact {
  const affected = variablesUsingScale(variables)
  const layers = counts
    ? affected.reduce((sum, variable) => sum + (counts.get(variable.id) ?? 0), 0)
    : 0
  return { variables: affected.length, layers }
}

/**
 * 确认框正文:{n} 个 variable、{m} 个图层。
 *
 * 只有 n === m === 1 用 `ONE` 表里的全单数句(照现有做法);其余一律用复数模板,
 * 数字照实填 —— 宁可名词数不对,也不能把「5 个图层」说成「1 个图层」。
 */
export function scaleConfirmBody(lang: Lang, n: number, m: number): string {
  const key = "lib.scale.confirmBody"
  const singular = n === 1 && m === 1 ? ONE[lang]?.[key] : undefined
  const template = singular ?? DICT[lang][key] ?? DICT.zh[key]
  return template.replaceAll("{n}", String(n)).replaceAll("{m}", String(m))
}

/** 这个 variable 的值里有没有引用 / 关闭(纯数字的行走原来的值列,零视觉变化) */
export function hasRefValues(variable: DesignVariable): boolean {
  return Object.values(variable.values).some(value => typeof value !== "number")
}

/** 单个值的显示:引用带来源(`×6` / `→ 名字`),数字就是数字,关闭用文案 */
export function refValueText(
  value: VariableValue,
  resolved: number | null,
  variables: readonly DesignVariable[],
  offText: string
): string {
  if (typeof value === "number") return String(resolved ?? value)
  if (value === "off") return offText
  if (value === "fit" || value === "fill") return value
  if (typeof value === "object" && "unit" in value) return `${value.value}${value.unit}`
  // 算式:显示文字形式 + 解析出的像素(Σ 是路线图 B1 给算式的记号)
  if (isExprValue(value)) {
    const text = formatExpression(value, variables)
    return resolved === null ? `Σ ${text}` : `Σ ${text} · ${resolved}`
  }
  if (isScaleRef(value)) {
    return resolved === null ? `×${value.step}` : `×${value.step} · ${resolved}`
  }
  if (typeof value !== "object" || !("id" in value)) return offText
  const target = variables.find(candidate => candidate.id === value.id)
  const head = `→ ${target?.name ?? "—"}`
  return resolved === null ? head : `${head} · ${resolved}`
}

export interface RefValueColumn {
  text: string
  tip?: string
}

/**
 * 引用值的值列 —— 和 `variableValueColumn()` 同一套呈现规则
 * (只列真正定义了的断点、>3 折叠、只有 `*` 时是单个值),只把引用本身显示出来。
 */
export function refValueColumn(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[],
  doc: ResolveContext,
  offText: string
): RefValueColumn {
  const ownRaw = (bp: LogicalBreakpoint): VariableValue | undefined =>
    variable.values[bp.id] ??
    (bp.isPrimary ? variable.values[ANY_BREAKPOINT] : undefined)

  const defined = widestFirst(breakpoints).filter(bp => ownRaw(bp) !== undefined)
  const label = (bp: LogicalBreakpoint): string =>
    refValueText(
      ownRaw(bp) as VariableValue,
      resolvedNumber(resolveVariable(doc, variable, bp.id)),
      doc.variables,
      offText
    )

  // 只有主断点靠 `*` 拿到值 → 单个值,不制造 "Desktop 16" 这种假精度
  if (defined.length === 0 || (defined.length === 1 && variable.values[defined[0].id] === undefined)) {
    const primary = breakpoints.find(bp => bp.isPrimary)
    if (!primary) return { text: "—" }
    const raw = ownRaw(primary)
    if (raw === undefined) return { text: "—" }
    return {
      text: refValueText(
        raw,
        resolvedNumber(resolveVariable(doc, variable, primary.id)),
        doc.variables,
        offText
      ),
    }
  }

  return {
    text:
      defined.length <= 3
        ? defined.map(label).join(" · ")
        : defined.slice(0, 2).map(label).join(" · ") + " · …",
    tip: defined.map(bp => `${bp.name} ${label(bp)}`).join(" · "),
  }
}

/**
 * 审计结果的规范检查 —— 纯函数,UI 与以后的 CLI 共用。
 *
 * 两件事:
 * 1. recommendVariable:给一条审计签名找**已有** variable,展开时预选。
 * 不新建 variable、不自动绑定;用户仍要点已有的 Bind。
 * 2. missedChange:padding / gap 在比主断点窄的档上取值相同 → 可能漏改,
 * 只在 UI 上提示,不改值。
 *
 * 放 core 的理由和别的规则一样:面板和 CLI 各自判断一遍,迟早算出两种结果。
 */

import type { AuditEntry } from "./auditPairing.ts"
import type { FusedProperty } from "./cssValue.ts"
import { PROPERTY_CATEGORY } from "./propertyCategory.ts"
import {
  ANY_BREAKPOINT,
  resolveVariableValue,
  type DesignVariable,
  type LogicalBreakpoint,
} from "./types.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "./valueModel.ts"

export interface VariableRecommendation {
  variable: DesignVariable
  /** exact = 每个断点都相等;near = 每个断点都在 2px 以内但不全等 */
  kind: "exact" | "near"
  /** 各断点差值的最大绝对值(px);exact 为 0 */
  maxDelta: number
}

/** 近似推荐允许的最大单断点差值 —— 再大就当「不在刻度上」,不预选 */
const NEAR_LIMIT_PX = 2

/**
 * 给一条审计签名推荐已有的 variable。
 *
 * 候选 = 和下拉框同一个分类过滤(PROPERTY_CATEGORY)。
 * 逐个签名断点用 resolveVariableValue 解析候选值;任一个解析不出(引用失效 /
 * `%` / fit / fill 等非 px)就排除这个候选。
 *
 * 完全相等优先;否则取总差最小、且每个断点都 ≤ 2px 的近似值。
 * 平手按 variable 名字排序取第一个 —— 结果稳定,不随库里的顺序漂移。
 */
export function recommendVariable(
  entry: Pick<AuditEntry, "property" | "signature">,
  variables: readonly DesignVariable[],
  breakpoints: readonly LogicalBreakpoint[],
  /** 传了文档就按完整值模型解析(算式 / 引用 / 刻度);不传只看原始数字(旧口径) */
  doc?: ResolveContext | null
): VariableRecommendation | null {
  const keys = Object.keys(entry.signature)
  if (keys.length === 0) return null

  const category = PROPERTY_CATEGORY[entry.property]
  const candidates = variables
    .filter(variable => variable.category === category)
    .sort((a, b) => a.name.localeCompare(b.name))

  let best: (VariableRecommendation & { total: number }) | null = null

  for (const variable of candidates) {
    let total = 0
    let maxDelta = 0
    let resolvable = true

    for (const key of keys) {
      const expected = entry.signature[key]
      // 签名里的 `*` 表示「所有断点」:交给主断点 / `*` 的回退链解析
      const breakpointId = key === ANY_BREAKPOINT ? null : key
      const resolved = doc
        ? resolvedNumber(resolveVariable(doc, variable, breakpointId))
        : resolveVariableValue(variable, breakpointId, breakpoints)
      if (resolved === null) {
        resolvable = false
        break
      }
      const delta = Math.abs(resolved - expected)
      total += delta
      maxDelta = Math.max(maxDelta, delta)
    }

    if (!resolvable || maxDelta > NEAR_LIMIT_PX) continue
    const kind = maxDelta === 0 ? "exact" : "near"

    if (
      best === null ||
      // 完全相等永远优于近似
      (kind === "exact" && best.kind === "near") ||
      // 同档取总差最小;平手保留名字靠前的(候选已按名字排序)
      (kind === best.kind && total < best.total)
    ) {
      best = { variable, kind, maxDelta, total }
    }
  }

  if (best === null) return null
  return { variable: best.variable, kind: best.kind, maxDelta: best.maxDelta }
}

export interface MissedChange {
  /** 主断点(比较基准) */
  primary: LogicalBreakpoint
  /** 比主断点窄、取值又相同的断点(从宽到窄) */
  narrower: LogicalBreakpoint[]
}

/** 只有这两种属性会提示漏改:圆角在窄档相同是常见设计,不该打扰 */
const MISSED_CHANGE_PROPERTIES: ReadonlySet<FusedProperty> = new Set(["padding", "gap"])

/**
 * padding / gap:比主断点**窄**的档和主断点取值相同 → 可能漏改。
 *
 * 只提示,不改值。比主断点宽的档(如 Desktop XL)相同不提示;
 * 只有一个断点的签名不提示;属性不是 padding / gap 不提示。
 */
export function missedChange(
  entry: Pick<AuditEntry, "property" | "signature">,
  breakpoints: readonly LogicalBreakpoint[]
): MissedChange | null {
  if (!MISSED_CHANGE_PROPERTIES.has(entry.property)) return null

  const defined = breakpoints
    .filter(bp => entry.signature[bp.id] !== undefined)
    .sort((a, b) => b.order - a.order)
  if (defined.length < 2) return null

  const primary = defined.find(bp => bp.isPrimary)
  if (!primary) return null

  const value = entry.signature[primary.id]
  const narrower = defined.filter(
    bp => bp.order < primary.order && entry.signature[bp.id] === value
  )
  return narrower.length > 0 ? { primary, narrower } : null
}

/**
 * `propertySummary` 的分量格式化:px 去掉单位取整,带 `%` 的保留 `%`。
 *
 * 之前一律 `String(Math.round(parseFloat(v)))`,圆角 `50%` 在分区标题里
 * 显示成「all 50」(负责人 2026-11-16 真机看到)。`fit` / `fill` 原样保留。
 */
export function summaryValuePart(value: string): string {
  const n = parseFloat(value)
  if (Number.isNaN(n)) return value
  const rounded = String(Math.round(n))
  return value.trim().endsWith("%") ? `${rounded}%` : rounded
}

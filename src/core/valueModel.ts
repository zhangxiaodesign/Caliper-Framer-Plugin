/**
 * 第 3a 期:variable 值模型的解析与转换 —— 纯函数,不碰 framer / React。
 *
 * 断点继承在 core/types.ts(`pickVariableValueAt`,行为不变);这里只做它上面那层:
 * - 把原始值解析成「数字 / 关闭 / 失效」
 * - 数字 ↔ 引用 ↔ 定格 三个转换
 *
 * 失效必须带原因,**绝不抛错、绝不死循环** —— 一份手改坏的库不能让面板白屏。
 */

import {
  isExprValue,
  isLinearExprValue,
  isSizeKeyword,
  isTreeExprValue,
  isUnitValue,
  isScaleRef,
  isVariableRef,
  pickVariableValueAt,
  type CaliperDocument,
  type DesignVariable,
  type ExprNode,
  type ExprTerm,
  type ExprValue,
  type LengthUnit,
  type LogicalBreakpoint,
  type ScaleRef,
  type ScaleRule,
  type VariableRef,
  type VariableValue,
} from "./types.ts"

/** 解析不出数字的原因;文案由 UI 层组装,core 只给 code */
export type ResolveIssue =
  | "missing-variable"
  | "cycle"
  | "no-scale"
  | "type-not-allowed"
  | "invalid-value"
  /** 这个断点链上本来就没有值 —— 不是坏数据,是正常设计 */
  | "no-value"

/**
 * 画布能用的尺寸解析值(px / 带单位 / Fit / Fill)。
 *
 * 和 `VariableResolution` 分开一层:值模型关心「这个 variable 在这一档是什么」,
 * 尺寸线关心「这个值能不能写到这个分量上」(`core/size.ts` 的 `sizeAllows`)。
 */
export type ResolvedLength =
  | { kind: "px"; value: number }
  | { kind: "unit"; value: number; unit: LengthUnit }
  | { kind: "fit" }
  | { kind: "fill" }

export type VariableResolution =
  | { kind: "value"; value: number; breakpointId: string | null }
  | { kind: "length"; value: number; unit: LengthUnit; breakpointId: string | null }
  | { kind: "fit"; breakpointId: string | null }
  | { kind: "fill"; breakpointId: string | null }
  | { kind: "off"; breakpointId: string | null }
  | { kind: "invalid"; reason: ResolveIssue; breakpointId: string | null }

/** 解析只需要这三样,不必传整份文档(便于 CLI / 测试复用) */
export interface ResolveContext {
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  scale?: ScaleRule | undefined
}

/** 刻度基准;不是有限数字就当没有规则 */
function scaleBase(context: ResolveContext): number | null {
  const base = context.scale?.base
  return typeof base === "number" && Number.isFinite(base) ? base : null
}

/**
 * 解析一个 variable 在某个断点下的值。
 *
 * 规则:
 * - 数字 → 直接用
 * - `"off"` → 只有 sticky 合法,其它分类视为失效
 * - 引用刻度 → 没有 scale 视为失效
 * - 引用 variable → 被引用者不存在 / 成环 / 数字类引用到 sticky → 失效
 * - 算式 → 逐项解析成 px 后线性相加;任一项不是 px(% / fit / fill / off /
 * 无值 / 缺失 / 循环)就失效,带**最先遇到**的原因
 * - `"off"` 和数字一样参与断点继承(先按 pickVariableValueAt 取值再判断)
 *
 * sticky → sticky 允许(规则只禁止「数字类引用 sticky」);引用链共用一份
 * visited 集合,所以循环会以 `cycle` 结束,不会死循环。
 */
/** 一次解析里最多展开多少项 —— 合法库远低于这个数;超了按 invalid-value 收口 */
export const MAX_EXPR_EXPANSIONS = 100000

/**
 * 一次解析的内部状态(每次 `resolveVariable` 入口新建,递归共用)。
 *
 * 扇出爆炸的修法:按 `(variableId, breakpointId)` 记忆化。
 * 结果与路径无关 —— 路径上的 variable 只会落在真循环里(回到祖先必然成环),
 * 所以缓存 cycle 不会污染别的分支;循环判定仍然排在缓存读取之前。
 */
interface ResolveState {
  cache: Map<string, VariableResolution>
  /** id → variable,建一次;手改坏库里的重复 id 取第一个(和原来的 find 一致) */
  byId: Map<string, DesignVariable>
  /** 已经展开的项数(含缓存命中,反映真实工作量) */
  expansions: number
  /** 预算用尽后不再继续算,也不缓存这份结果 */
  exhausted: boolean
}

function indexVariables(variables: readonly DesignVariable[]): Map<string, DesignVariable> {
  const byId = new Map<string, DesignVariable>()
  for (const variable of variables) {
    if (!byId.has(variable.id)) byId.set(variable.id, variable)
  }
  return byId
}

/**
 * 解析一个 variable 在某个断点下的值。
 *
 * 规则:
 * - 数字 → 直接用
 * - `"off"` → 只有 sticky 合法,其它分类视为失效
 * - 引用刻度 → 没有 scale 视为失效
 * - 引用 variable → 被引用者不存在 / 成环 / 数字类引用到 sticky → 失效
 * - 算式 → 逐项解析成 px 后线性相加;任一项不是 px(% / fit / fill / off /
 * 无值 / 缺失 / 循环)就失效,带**最先遇到**的原因
 * - `"off"` 和数字一样参与断点继承(先按 pickVariableValueAt 取值再判断)
 *
 * sticky → sticky 允许(规则只禁止「数字类引用 sticky」);引用链共用一份
 * visited 集合,所以循环会以 `cycle` 结束,不会死循环。
 */
export function resolveVariable(
  context: ResolveContext,
  variable: DesignVariable,
  breakpointId: string | null
): VariableResolution {
  const state: ResolveState = {
    cache: new Map(),
    byId: indexVariables(context.variables),
    expansions: 0,
    exhausted: false,
  }
  return resolveInner(context, state, variable, breakpointId, new Set())
}

function resolveInner(
  context: ResolveContext,
  state: ResolveState,
  variable: DesignVariable,
  breakpointId: string | null,
  visited: ReadonlySet<string>
): VariableResolution {
  // 循环判定必须排在缓存前面:正在路径上的 variable 永远是 cycle
  if (visited.has(variable.id)) {
    return { kind: "invalid", reason: "cycle", breakpointId }
  }

  const key = `${variable.id}\u0000${breakpointId ?? ""}`
  const cached = state.cache.get(key)
  if (cached !== undefined) return cached

  const result = computeResolution(context, state, variable, breakpointId, visited)
  if (!state.exhausted) state.cache.set(key, result)
  return result
}

function computeResolution(
  context: ResolveContext,
  state: ResolveState,
  variable: DesignVariable,
  breakpointId: string | null,
  visited: ReadonlySet<string>
): VariableResolution {
  // 预算用尽:不再做任何展开,统一按 invalid-value 收口
  if (state.exhausted) {
    return { kind: "invalid", reason: "invalid-value", breakpointId }
  }

  const picked = pickVariableValueAt(variable, breakpointId, context.breakpoints)
  if (!picked) return { kind: "invalid", reason: "no-value", breakpointId }

  const value = picked.value
  if (typeof value === "number") {
    return { kind: "value", value, breakpointId: picked.breakpointId }
  }

  // 尺寸线(第 7 行):带单位的值与 fit / fill —— 单位跟着值本身走,
  // 引用另一个 variable 时由下面那条递归把被引用者的形状原样带回来。
  if (isUnitValue(value)) {
    return { kind: "length", value: value.value, unit: value.unit, breakpointId: picked.breakpointId }
  }
  if (isSizeKeyword(value)) {
    return { kind: value, breakpointId: picked.breakpointId }
  }

  if (value === "off") {
    if (variable.category !== "sticky" && variable.category !== "size") {
      return { kind: "invalid", reason: "type-not-allowed", breakpointId: picked.breakpointId }
    }
    return { kind: "off", breakpointId: picked.breakpointId }
  }

  if (isScaleRef(value)) {
    const base = scaleBase(context)
    if (base === null) {
      return { kind: "invalid", reason: "no-scale", breakpointId: picked.breakpointId }
    }
    const resolved = base * value.step
    return Number.isFinite(resolved)
      ? { kind: "value", value: resolved, breakpointId: picked.breakpointId }
      : { kind: "invalid", reason: "invalid-value", breakpointId: picked.breakpointId }
  }

  if (isVariableRef(value)) {
    const target = state.byId.get(value.id)
    if (!target) {
      return { kind: "invalid", reason: "missing-variable", breakpointId: picked.breakpointId }
    }
    if (variable.category !== "sticky" && target.category === "sticky") {
      return { kind: "invalid", reason: "type-not-allowed", breakpointId: picked.breakpointId }
    }
    const next = new Set(visited)
    next.add(variable.id)
    return resolveInner(context, state, target, breakpointId, next)
  }

  if (isExprValue(value)) {
    return resolveExpr(context, state, variable, value, breakpointId, picked.breakpointId, visited)
  }

  return { kind: "invalid", reason: "invalid-value", breakpointId: picked.breakpointId }
}

/**
 * 算式解析:结果 = Σ coef × (ref 解析出的 px;没有 ref 时算 1)。
 *
 * 引用 variable 走**同一份** visited 集合(和普通引用共用防循环);
 * 刻度走现有 `scaleBase`。结果保留 2 位小数。
 *
 * 负数和同分类的纯数字同判:纯数字没有符号限制,算式也不拦负数
 * (`-0` 规范成 `0`)。`Freeze scale` 等调用方拿到的还是同一个 px 数字。
 * 单次解析展开项超过 `MAX_EXPR_EXPANSIONS` → `invalid-value`(预算兜底)。
 */
function resolveExprRef(
  context: ResolveContext,
  state: ResolveState,
  variable: DesignVariable,
  ref: VariableRef | ScaleRef,
  breakpointId: string | null,
  sourceBreakpointId: string | null,
  visited: ReadonlySet<string>
): { ok: true; value: number } | { ok: false; result: VariableResolution } {
  if (isScaleRef(ref)) {
    const base = scaleBase(context)
    if (base === null) {
      return {
        ok: false,
        result: { kind: "invalid", reason: "no-scale", breakpointId: sourceBreakpointId },
      }
    }
    const px = base * ref.step
    if (!Number.isFinite(px)) {
      return {
        ok: false,
        result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
      }
    }
    return { ok: true, value: px }
  }

  const target = state.byId.get(ref.id)
  if (!target) {
    return {
      ok: false,
      result: { kind: "invalid", reason: "missing-variable", breakpointId: sourceBreakpointId },
    }
  }
  if (variable.category !== "sticky" && target.category === "sticky") {
    return {
      ok: false,
      result: { kind: "invalid", reason: "type-not-allowed", breakpointId: sourceBreakpointId },
    }
  }
  const next = new Set(visited)
  next.add(variable.id)
  const nested = resolveInner(context, state, target, breakpointId, next)
  if (nested.kind !== "value") {
    return {
      ok: false,
      result: {
        kind: "invalid",
        // 被引用者自己的失效原因(cycle / no-value / missing-variable)原样带回;
        // 带单位 / fit / fill / off 这类「不是像素」统一算 type-not-allowed
        reason: nested.kind === "invalid" ? nested.reason : "type-not-allowed",
        breakpointId: sourceBreakpointId,
      },
    }
  }
  if (!Number.isFinite(nested.value)) {
    return {
      ok: false,
      result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
    }
  }
  return { ok: true, value: nested.value }
}

function resolveExprNode(
  context: ResolveContext,
  state: ResolveState,
  variable: DesignVariable,
  node: ExprNode,
  breakpointId: string | null,
  sourceBreakpointId: string | null,
  visited: ReadonlySet<string>
): { ok: true; value: number } | { ok: false; result: VariableResolution } {
  state.expansions += 1
  if (state.expansions > MAX_EXPR_EXPANSIONS) {
    state.exhausted = true
    return {
      ok: false,
      result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
    }
  }

  switch (node.kind) {
    case "num":
      if (!Number.isFinite(node.value)) {
        return {
          ok: false,
          result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
        }
      }
      return { ok: true, value: node.value }

    case "ref":
      return resolveExprRef(
        context,
        state,
        variable,
        node.ref,
        breakpointId,
        sourceBreakpointId,
        visited
      )

    case "neg": {
      const inner = resolveExprNode(
        context,
        state,
        variable,
        node.operand,
        breakpointId,
        sourceBreakpointId,
        visited
      )
      if (!inner.ok) return inner
      const value = -inner.value
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
        }
      }
      return { ok: true, value }
    }

    case "bin": {
      const left = resolveExprNode(
        context,
        state,
        variable,
        node.left,
        breakpointId,
        sourceBreakpointId,
        visited
      )
      if (!left.ok) return left
      const right = resolveExprNode(
        context,
        state,
        variable,
        node.right,
        breakpointId,
        sourceBreakpointId,
        visited
      )
      if (!right.ok) return right
      let value: number
      switch (node.op) {
        case "+":
          value = left.value + right.value
          break
        case "-":
          value = left.value - right.value
          break
        case "*":
          value = left.value * right.value
          break
        case "/":
          if (right.value === 0) {
            return {
              ok: false,
              result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
            }
          }
          value = left.value / right.value
          break
      }
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          result: { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId },
        }
      }
      return { ok: true, value }
    }
  }
}

function resolveExpr(
  context: ResolveContext,
  state: ResolveState,
  variable: DesignVariable,
  value: ExprValue,
  breakpointId: string | null,
  sourceBreakpointId: string | null,
  visited: ReadonlySet<string>
): VariableResolution {
  let total = 0

  if (isTreeExprValue(value)) {
    const evaluated = resolveExprNode(
      context,
      state,
      variable,
      value.ast,
      breakpointId,
      sourceBreakpointId,
      visited
    )
    if (!evaluated.ok) return evaluated.result
    total = evaluated.value
  } else if (isLinearExprValue(value)) {
    for (const term of value.expr) {
      state.expansions += 1
      if (state.expansions > MAX_EXPR_EXPANSIONS) {
        state.exhausted = true
        return { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId }
      }

      let px = 1

      if (term.ref !== undefined) {
        const resolved = resolveExprRef(
          context,
          state,
          variable,
          term.ref,
          breakpointId,
          sourceBreakpointId,
          visited
        )
        if (!resolved.ok) return resolved.result
        px = resolved.value
      }

      total += term.coef * px
      if (!Number.isFinite(total)) {
        return { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId }
      }
    }
  } else {
    return { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId }
  }

  const rounded = Math.round(total * 100) / 100
  if (!Number.isFinite(rounded)) {
    return { kind: "invalid", reason: "invalid-value", breakpointId: sourceBreakpointId }
  }
  // `-0` 规范成 `0`(显示和相等判断都不该出现负零)
  return { kind: "value", value: rounded === 0 ? 0 : rounded, breakpointId: sourceBreakpointId }
}

/** 解析结果 → 画布能用的数字;关闭 / 带单位 / fit / fill / 失效 / 没值都返回 null */
export function resolvedNumber(resolution: VariableResolution): number | null {
  return resolution.kind === "value" ? resolution.value : null
}

/** 解析结果 → 尺寸线认识的值;关闭 / 失效 / 没值返回 null */
export function resolvedLength(resolution: VariableResolution): ResolvedLength | null {
  if (resolution.kind === "value") return { kind: "px", value: resolution.value }
  if (resolution.kind === "length") {
    return { kind: "unit", value: resolution.value, unit: resolution.unit }
  }
  if (resolution.kind === "fit") return { kind: "fit" }
  if (resolution.kind === "fill") return { kind: "fill" }
  return null
}

/**
 * 手动改一个断点 / 清空一个断点 —— 该档变成纯数字(或删键回继承),
 * **其它断点上的引用原样保留**。
 *
 * 不改入参,返回新的 variable;界面写值路径共用这一份,不许各写一遍。
 */
export function withValueAt(
  variable: DesignVariable,
  breakpointId: string,
  value: VariableValue | null
): DesignVariable {
  const values = { ...variable.values }
  if (value === null) delete values[breakpointId]
  else values[breakpointId] = value
  return { ...variable, values }
}

// ─────────────────────────────────────────────────────────────
// 转换(给第 3b 期和以后的界面用,本期不接界面)
// 三个函数都不改入参,只返回新文档。
// ─────────────────────────────────────────────────────────────

export interface ConversionChange {
  variableId: string
  variableName: string
  /** 值住在哪一档(可能是保留键 "*") */
  breakpointId: string
  from: VariableValue
  to: VariableValue
}

export type ConversionSkipReason =
  | "not-divisible"
  | "no-scale"
  | "unresolved"
  | "not-px"
  /** `scale convert --to refs` 不动算式:整条点名,不退化成静默跳过 */
  | "expression"

export interface ConversionSkip {
  variableId: string
  variableName: string
  breakpointId: string
  value: VariableValue
  reason: ConversionSkipReason
}

export interface ConversionResult {
  doc: CaliperDocument
  changes: ConversionChange[]
  /** 想转但没转的,逐条列出 —— 批量操作要先给用户看这个 */
  skipped: ConversionSkip[]
}

function cloneWithValues(
  doc: CaliperDocument,
  nextValues: Map<string, Record<string, VariableValue>>
): CaliperDocument {
  return {
    ...doc,
    variables: doc.variables.map(variable => {
      const values = nextValues.get(variable.id)
      return values ? { ...variable, values } : variable
    }),
  }
}

/**
 * 数字 → 引用刻度。
 *
 * - 能被 base 整除的转成 `{ ref: "scale", step }`
 * - 不能整除的保持数字并列进 `skipped`
 * - 没有 scale(或 base 为 0)时一个都不转,全部按 `no-scale` 列出
 *
 * 转换前后同一断点解析出的数字必须相同 —— step 存的就是「当时是几倍」。
 */
export function numbersToScaleRefs(doc: CaliperDocument): ConversionResult {
  const base = doc.scale?.base
  const usable = typeof base === "number" && Number.isFinite(base) && base !== 0

  const changes: ConversionChange[] = []
  const skipped: ConversionSkip[] = []
  const nextValues = new Map<string, Record<string, VariableValue>>()

  for (const variable of doc.variables) {
    let values: Record<string, VariableValue> | null = null
    for (const [breakpointId, value] of Object.entries(variable.values)) {
      // 刻度规则只作用于 px —— 带单位的值与 fit / fill 保持原样,并逐条列出
      if (isUnitValue(value) || isSizeKeyword(value)) {
        skipped.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          value,
          reason: "not-px",
        })
        continue
      }
      if (isExprValue(value)) {
        skipped.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          value,
          reason: "expression",
        })
        continue
      }
      if (typeof value !== "number") continue

      if (!usable) {
        skipped.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          value,
          reason: "no-scale",
        })
        continue
      }

      const step = value / base
      if (!Number.isInteger(step)) {
        skipped.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          value,
          reason: "not-divisible",
        })
        continue
      }

      values ??= { ...variable.values }
      const ref: VariableValue = { ref: "scale", step }
      values[breakpointId] = ref
      changes.push({
        variableId: variable.id,
        variableName: variable.name,
        breakpointId,
        from: value,
        to: ref,
      })
    }
    if (values) nextValues.set(variable.id, values)
  }

  return { doc: cloneWithValues(doc, nextValues), changes, skipped }
}

function scaleBaseOf(doc: CaliperDocument): number | null {
  const base = doc.scale?.base
  return typeof base === "number" && Number.isFinite(base) ? base : null
}

/**
 * 算式里含 `scale:` 项时,按当前基准把它们换成常量项(`coef × base × step`)。
 *
 * - 还有引用 variable 的项 → 返回替换后的算式(结构不变、顺序不变)
 * - 全是常量 → 化成纯数字(2 位小数,和解析口径一致)
 * - 不含 `scale:` 项 → null(调用方原样保留)
 *
 * 规格 之二:「关掉规则等于全部定格」—— 算式也不能留在 `no-scale` 状态。
 */
function exprNodeHasScale(node: ExprNode): boolean {
  switch (node.kind) {
    case "num":
      return false
    case "ref":
      return isScaleRef(node.ref)
    case "neg":
      return exprNodeHasScale(node.operand)
    case "bin":
      return exprNodeHasScale(node.left) || exprNodeHasScale(node.right)
  }
}

function freezeExprNodeScale(
  node: ExprNode,
  base: number
): { ok: true; node: ExprNode; hasVar: boolean } | { ok: false } {
  switch (node.kind) {
    case "num":
      return { ok: true, node, hasVar: false }
    case "ref":
      if (isScaleRef(node.ref)) {
        const value = base * node.ref.step
        if (!Number.isFinite(value)) return { ok: false }
        return { ok: true, node: { kind: "num", value }, hasVar: false }
      }
      return { ok: true, node, hasVar: true }
    case "neg": {
      const inner = freezeExprNodeScale(node.operand, base)
      if (!inner.ok) return inner
      return { ok: true, node: { kind: "neg", operand: inner.node }, hasVar: inner.hasVar }
    }
    case "bin": {
      const left = freezeExprNodeScale(node.left, base)
      if (!left.ok) return left
      const right = freezeExprNodeScale(node.right, base)
      if (!right.ok) return right
      return {
        ok: true,
        node: { kind: "bin", op: node.op, left: left.node, right: right.node },
        hasVar: left.hasVar || right.hasVar,
      }
    }
  }
}

function evalConstantExprNode(node: ExprNode): number | null {
  switch (node.kind) {
    case "num":
      return Number.isFinite(node.value) ? node.value : null
    case "ref":
      return null
    case "neg": {
      const v = evalConstantExprNode(node.operand)
      return v === null ? null : -v
    }
    case "bin": {
      const l = evalConstantExprNode(node.left)
      const r = evalConstantExprNode(node.right)
      if (l === null || r === null) return null
      if (node.op === "/" && r === 0) return null
      const out =
        node.op === "+" ? l + r : node.op === "-" ? l - r : node.op === "*" ? l * r : l / r
      return Number.isFinite(out) ? out : null
    }
  }
}

function freezeScaleTerms(
  value: ExprValue,
  base: number | null
): { frozen: VariableValue } | { reason: ConversionSkipReason } | null {
  if (isTreeExprValue(value)) {
    if (!exprNodeHasScale(value.ast)) return null
    if (base === null) return { reason: "no-scale" }
    const frozen = freezeExprNodeScale(value.ast, base)
    if (!frozen.ok) return { reason: "unresolved" }
    if (frozen.hasVar) return { frozen: { ast: frozen.node } }
    const constant = evalConstantExprNode(frozen.node)
    if (constant === null) return { reason: "unresolved" }
    const rounded = Math.round(constant * 100) / 100
    if (!Number.isFinite(rounded)) return { reason: "unresolved" }
    return { frozen: rounded === 0 ? 0 : rounded }
  }

  const hasScale = value.expr.some(term => term.ref !== undefined && isScaleRef(term.ref))
  if (!hasScale) return null
  if (base === null) return { reason: "no-scale" }

  const terms: ExprTerm[] = []
  let onlyConstants = true
  let constants = 0

  for (const term of value.expr) {
    if (term.ref !== undefined && isScaleRef(term.ref)) {
      const coef = term.coef * base * term.ref.step
      if (!Number.isFinite(coef)) return { reason: "unresolved" }
      terms.push({ coef })
      constants += coef
      continue
    }
    if (term.ref === undefined) {
      terms.push({ coef: term.coef })
      constants += term.coef
      continue
    }
    terms.push({ coef: term.coef, ref: term.ref })
    onlyConstants = false
  }

  if (!onlyConstants) return { frozen: { expr: terms } }

  const rounded = Math.round(constants * 100) / 100
  if (!Number.isFinite(rounded)) return { reason: "unresolved" }
  return { frozen: rounded === 0 ? 0 : rounded }
}

/** 把每一个引用定格成它当时的解析值;数字和 `"off"` 原样保留 */
function freezeRefs(doc: CaliperDocument, onlyScale: boolean): ConversionResult {
  const changes: ConversionChange[] = []
  const skipped: ConversionSkip[] = []
  const nextValues = new Map<string, Record<string, VariableValue>>()

  for (const variable of doc.variables) {
    let values: Record<string, VariableValue> | null = null
    for (const [breakpointId, value] of Object.entries(variable.values)) {
      // 带单位的值不是刻度引用,也永远不会被转成数字 —— 保持原样并列出
      if (!onlyScale && (isUnitValue(value) || isSizeKeyword(value))) {
        skipped.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          value,
          reason: "not-px",
        })
        continue
      }
      if (isExprValue(value)) {
        const frozen = freezeScaleTerms(value, scaleBaseOf(doc))
        if (frozen === null) continue
        if ("reason" in frozen) {
          skipped.push({
            variableId: variable.id,
            variableName: variable.name,
            breakpointId,
            value,
            reason: frozen.reason,
          })
          continue
        }
        values ??= { ...variable.values }
        values[breakpointId] = frozen.frozen
        changes.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          from: value,
          to: frozen.frozen,
        })
        continue
      }

      const isRef = isScaleRef(value) || isVariableRef(value)
      if (!isRef) continue
      if (onlyScale && !isScaleRef(value)) continue

      const resolution = resolveVariable(doc, variable, breakpointId)
      if (resolution.kind !== "value") {
        skipped.push({
          variableId: variable.id,
          variableName: variable.name,
          breakpointId,
          value,
          reason: "unresolved",
        })
        continue
      }

      values ??= { ...variable.values }
      values[breakpointId] = resolution.value
      changes.push({
        variableId: variable.id,
        variableName: variable.name,
        breakpointId,
        from: value,
        to: resolution.value,
      })
    }
    if (values) nextValues.set(variable.id, values)
  }

  return { doc: cloneWithValues(doc, nextValues), changes, skipped }
}

/**
 * 引用 → 数字:每个引用按它所在断点定格成当时的解析值。
 * `scale` 字段原样保留(关掉规则是另一个函数)。
 */
export function refsToNumbers(doc: CaliperDocument): ConversionResult {
  return freezeRefs(doc, false)
}

/**
 * 关掉刻度规则:所有刻度引用定格成数字,并删掉 `scale`。
 * 引用 variable 的值不属于这条规则,保持不动。
 */
export function freezeScaleRule(doc: CaliperDocument): ConversionResult {
  if (doc.scale === undefined) return freezeRefs(doc, true)

  const frozen = freezeRefs(doc, true)
  const { scale, ...rest } = frozen.doc
  void scale
  return { ...frozen, doc: rest }
}

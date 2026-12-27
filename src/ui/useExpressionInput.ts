/**
 * 算式 2.0 共享输入 Hook —— 统一 Layer SlotCell、BreakpointDetailBar、Library VariableRow 三处算式输入。
 *
 * 负责:
 * 1. 受控 `ExprInputState` 与输入框 `selectionStart / selectionEnd` 同步
 * 2. 变量候选(`visibleMatches`)与 `#<px>` 标尺像素候选(`pendingScaleQuery` + `matchScaleSteps`)
 * 3. 统一键盘导航(`↑↓ / Tab / Enter / Esc / Backspace / Delete`)
 * 4. 实时 `parseState` 校验与 `autofixes` 提取
 */

import { useLayoutEffect, useMemo, useRef, useState } from "react"

import {
  closeMatches,
  highlightedMatch,
  insertReference,
  insertScaleStep,
  isEmptyExpression,
  isExpressionText,
  keyAction,
  matchScaleSteps,
  moveCaret,
  parseState,
  pendingScaleQuery,
  replaceText,
  visibleMatches,
  type ExprInputState,
  type ScaleCandidate,
} from "../core/exprInput.ts"
import type { ExpressionAutofix, ExpressionError, ExpressionParse } from "../core/expression.ts"
import type { DesignVariable, ScaleRule } from "../core/types.ts"

export interface UseExpressionInputOptions {
  variables: readonly DesignVariable[]
  scale?: ScaleRule
  onSubmit: (state: ExprInputState, parsed: ExpressionParse) => void
  onCancel: () => void
  onExit: () => void
}

export interface UseExpressionInputResult {
  expr: ExprInputState | null
  setExpr: React.Dispatch<React.SetStateAction<ExprInputState | null>>
  inputRef: React.MutableRefObject<HTMLInputElement | HTMLTextAreaElement | null>
  /** 变量候选列表(空数组 = 未在变量联想态) */
  matches: DesignVariable[]
  /** `#<px>` 标尺档位候选(空数组 = 未在 `#` 联想态) */
  scaleMatches: ScaleCandidate[]
  /** 当前高亮的变量候选 */
  highlightedVariable: DesignVariable | null
  /** 当前高亮的标尺候选下标 */
  scaleHighlight: number
  /** 实时解析结果(空算式时 null) */
  parsed: ExpressionParse | null
  /** 实时自动纠错列表(无纠错时为空数组) */
  autofixes: readonly ExpressionAutofix[]
  /** 实时解析错误(仅在非空且失败时有值) */
  liveError: ExpressionError | null
  /** 选入一个变量引用 */
  pickVariable: (variable: DesignVariable) => void
  /** 选入一个标尺档位 */
  pickScaleStep: (step: number) => void
  /** 受控 onChange 处理器(返回 true 表示已由算式态消费) */
  handleChange: (next: string, selectionStart: number | null, selectionEnd: number | null) => boolean
  /** 受控 onSelect 光标同步 */
  handleSelect: (selectionStart: number | null, selectionEnd: number | null) => void
  /** 受控 onKeyDown 处理器(返回 true 表示已由算式态消费) */
  handleKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => boolean
}

export function useExpressionInput({
  variables,
  scale,
  onSubmit,
  onCancel,
  onExit,
}: UseExpressionInputOptions): UseExpressionInputResult {
  const [expr, setExpr] = useState<ExprInputState | null>(null)
  const [scaleHighlight, setScaleHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)

  // 光标 / 选区同步:插入引用、退格选中整块标签后把 DOM 选区还原到 state
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input || expr === null) return
    if (document.activeElement !== input) return
    try {
      if (input.selectionStart !== expr.caret || input.selectionEnd !== expr.selectionEnd) {
        input.setSelectionRange(expr.caret, expr.selectionEnd)
      }
    } catch {
      // 非文本输入态忽略
    }
  }, [expr])

  const scaleQuery = useMemo(
    () => (expr !== null && !expr.matchesClosed ? pendingScaleQuery(expr.text, expr.caret) : null),
    [expr]
  )

  const scaleMatches = useMemo(
    () => (scaleQuery !== null ? matchScaleSteps(scaleQuery.text, scale) : []),
    [scaleQuery, scale]
  )

  const matches = useMemo(
    () => (expr !== null && scaleMatches.length === 0 ? visibleMatches(expr, variables) : []),
    [expr, scaleMatches.length, variables]
  )

  // 直接用 highlightedMatch / visibleMatches(避免多余逻辑)
  const highlightedVariable = useMemo(
    () => (expr !== null && scaleMatches.length === 0 ? highlightedMatch(expr, variables) : null),
    [expr, scaleMatches.length, variables]
  )

  const parsed = useMemo<ExpressionParse | null>(() => {
    if (expr === null || isEmptyExpression(expr)) return null
    return scale ? parseState(expr, variables, { scale }) : parseState(expr, variables)
  }, [expr, variables, scale])

  const autofixes = useMemo<readonly ExpressionAutofix[]>(
    () => (parsed !== null && parsed.ok && parsed.autofixes ? parsed.autofixes : []),
    [parsed]
  )

  const liveError = useMemo<ExpressionError | null>(
    () => (parsed !== null && !parsed.ok ? parsed : null),
    [parsed]
  )

  const pickVariable = (variable: DesignVariable) => {
    setExpr(current => (current ? insertReference(current, variable) : current))
    inputRef.current?.focus()
  }

  const pickScaleStep = (step: number) => {
    if (!scale) return
    setExpr(current => (current ? insertScaleStep(current, step, scale) : current))
    setScaleHighlight(0)
    inputRef.current?.focus()
  }

  const handleChange = (
    next: string,
    selectionStart: number | null,
    selectionEnd: number | null
  ): boolean => {
    if (expr === null) return false
    if (!isExpressionText(next)) {
      setExpr(null)
      setScaleHighlight(0)
      return false
    }
    setScaleHighlight(0)
    setExpr(replaceText(expr, next, selectionStart, selectionEnd))
    return true
  }

  const handleSelect = (selectionStart: number | null, selectionEnd: number | null) => {
    if (expr === null) return
    setExpr(moveCaret(expr, selectionStart ?? 0, selectionEnd))
  }

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
  ): boolean => {
    if (expr === null) return false

    // `#<px>` 标尺候选激活时,优先响应 ↑↓ / Tab / Enter / Esc
    if (scaleMatches.length > 0 && scale) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        setScaleHighlight(prev => Math.min(prev + 1, scaleMatches.length - 1))
        return true
      }
      if (e.key === "ArrowUp") {
        e.preventDefault()
        setScaleHighlight(prev => Math.max(prev - 1, 0))
        return true
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        const target = scaleMatches[Math.min(scaleHighlight, scaleMatches.length - 1)]
        if (target) pickScaleStep(target.step)
        return true
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setExpr(closeMatches(expr))
        setScaleHighlight(0)
        return true
      }
    }

    const action = keyAction(expr, e.key, variables)
    if (action.kind === "update") {
      e.preventDefault()
      setExpr(action.state)
      return true
    }
    if (action.kind === "submit") {
      e.preventDefault()
      const result = scale ? parseState(expr, variables, { scale }) : parseState(expr, variables)
      onSubmit(expr, result)
      return true
    }
    if (action.kind === "cancel") {
      e.preventDefault()
      onCancel()
      return true
    }
    if (action.kind === "exit") {
      e.preventDefault()
      setExpr(null)
      onExit()
      return true
    }
    return true
  }

  return {
    expr,
    setExpr,
    inputRef,
    matches,
    scaleMatches,
    highlightedVariable,
    scaleHighlight,
    parsed,
    autofixes,
    liveError,
    pickVariable,
    pickScaleStep,
    handleChange,
    handleSelect,
    handleKeyDown,
  }
}

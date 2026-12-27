/**
 * 断点呈现 P0的两个共用渲染件 —— 三处 picker 引用同一份,
 * 出现两份几乎一样的渲染代码 = 不通过(设计提案 同源要求):
 * - Layer 页 `SlotCell.SlotPicker`
 * - Preset 展开态 `PresetEditor.PresetSlotCell` 的 picker
 * - Preset `+ Add property` 的 `PresetVariablePicker`
 *
 * VariableLadder 生效阶梯:每档一位、当前档不透明 + 600、其余降透明
 * BreakpointDetailBar 断点详情:断点解析 / 就地编辑的唯一实现。现在由
 * VariablePickerList 放进「贴着 variable 行的 hover card」,
 * 不再常驻弹层底部跟着 hover 行走。
 *
 * 数据层(纯函数)在 variableValueSummary.ts:effectiveLadder / breakpointValues。
 */

import { Fragment, useEffect, useRef, useState } from "react"

import {
  isExprValue,
  pickVariableValueAt,
  type DesignVariable,
  type LogicalBreakpoint,
  type VariableValue,
} from "../core/types.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "../core/valueModel.ts"
import {
  expressionInputFromValue,
  expressionValues,
  insertReference,
  isExpressionText,
  keyAction,
  moveCaret,
  parseState,
  replaceText,
  startExpressionFrom,
  valueIsExpression,
  visibleMatches,
  type ExprInputState,
} from "../core/exprInput.ts"
import { nearestScaleStep, formatExpression, type ExpressionError } from "../core/expression.ts"
import { parseSizeInput, sizeTargetToVariableValue, sizeValueToken } from "../core/size.ts"
import { effectiveLadder, breakpointValues, type DetailSelection } from "./variableValueSummary.ts"
import { decideValueWrite, writeKeyForBreakpoint } from "./breakpointValueWrite.ts"
import { ClearValueConfirmDialog } from "./ConfirmDialog.tsx"
import { IconStar } from "./Icons.tsx"
import { useI18n } from "./useI18n.ts"
import { expressionErrorText } from "./expressionMessages.ts"

/**
 * 生效阶梯 —— 替换 picker 里原来的整串 `80·48·24`。
 * 位置与断点一一对应(从宽到窄);当前档(选中图层的断点 / 没选中时主断点)
 * 不透明 + 600,其余档沿用 `.variable-value` 的 60% 透明。
 */
export function VariableLadder({
  variable,
  breakpoints,
  currentBreakpointId,
  conflictBreakpointId = null,
  doc,
  sizeMode = false,
}: {
  variable: DesignVariable
  breakpoints: readonly LogicalBreakpoint[]
  /** 传 null = 不标档(多选跨断点) */
  currentBreakpointId: string | null
  conflictBreakpointId?: string | null
  /** 第 3a 期:跟引用 / scale 用;不传按纯数字读法 */
  doc?: ResolveContext | null
  /** size 值带单位 / fit / fill / off —— 直接按原值显示,不摊平成数字(D) */
  sizeMode?: boolean
}) {
  const { t } = useI18n()

  if (sizeMode) {
    const picks = breakpoints.map(bp => ({
      bp,
      own: variable.values[bp.id] !== undefined,
      value: pickVariableValueAt(variable, bp.id, breakpoints)?.value ?? null,
    }))
    return (
      <code className="variable-value ladder">
        {picks.map((item, i) => (
          <Fragment key={item.bp.id}>
            {i > 0 && <span className="ladder-sep" aria-hidden="true">·</span>}
            <span
              className={`ladder-slot${item.bp.id === currentBreakpointId ? " ladder-cur" : ""}${item.bp.id === conflictBreakpointId ? " value-conflict" : ""}${item.own ? "" : " inherited"}`}
              title={item.bp.id === currentBreakpointId ? t("bp.currentMark") : undefined}
            >
              {item.value === null ? "—" : sizeValueToken(item.value as VariableValue)}
            </span>
          </Fragment>
        ))}
      </code>
    )
  }

  const ladder = effectiveLadder(variable, breakpoints, currentBreakpointId, doc)

  if (ladder.single) {
    return <code className="variable-value">{ladder.single.value === null ? "—" : String(ladder.single.value)}</code>
  }

  return (
    <code className="variable-value ladder">
      {ladder.items.map((item, i) =>
        item.kind === "ellipsis" ? (
          <Fragment key={`e${i}`}>
            {i > 0 && <span className="ladder-sep" aria-hidden="true">·</span>}
            <span className="ladder-slot">…</span>
          </Fragment>
        ) : (
          <Fragment key={item.bp.id}>
            {i > 0 && <span className="ladder-sep" aria-hidden="true">·</span>}
            <span
              className={`ladder-slot${item.current ? " ladder-cur" : ""}${item.bp.id === conflictBreakpointId ? " value-conflict" : ""}`}
              title={item.current ? t("bp.currentMark") : undefined}
            >
              {item.value === null ? "—" : String(item.value)}
            </span>
          </Fragment>
        )
      )}
    </code>
  )
}

/**
 * 算式框的实时结果 —— 每个逻辑断点算出来的值。
 *
 * author 2026-11-17:「菜单里用现有的断点值显示实时显示每个断点算出来的值」。
 * 所以这里**复用断点详情条的同一套格子**(picker-detail / picker-detail-bp),
 * 不另造一种展示;解析失败时整排显示 —,错误原因跟在后面(同一套 parse 文案)。
 *
 * 算法只有一个:把算式包成一个临时 variable 放进上下文,交给 breakpointValues
 * 做断点继承与解析 —— 和真实 variable 走同一条路,预览和落库不会算得不一样。
 */
export function ExpressionPreviewBar({
  state,
  variables,
  breakpoints,
  doc,
}: {
  state: ExprInputState
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  doc?: ResolveContext | null
}) {
  const { t } = useI18n()
  const parsed = doc?.scale
    ? parseState(state, variables, { scale: doc.scale })
    : parseState(state, variables)
  const preview: DesignVariable | null = parsed.ok
    ? { id: "__expr_preview__", name: "", category: "spacing", values: expressionValues(parsed.value) }
    : null
  const context: ResolveContext | null =
    doc !== null && doc !== undefined && preview !== null
      ? { ...doc, variables: [...doc.variables, preview] }
      : null
  const parts =
    preview !== null && context !== null
      ? breakpointValues(preview, breakpoints, context)
      : breakpoints.map(bp => ({ bp, own: true, value: null as number | null }))
  const error: ExpressionError | null = parsed.ok ? null : parsed
  const autofixed = parsed.ok && parsed.autofixes && parsed.autofixes.length > 0 ? parsed.value : null

  return (
    <div className="picker-detail picker-expr-result">
      <span className="picker-detail-name">{t("picker.exprPreview")}</span>
      {autofixed !== null && (
        <span className="picker-autofix-pill">
          <span>{t("picker.autofixLabel")}</span>
          <code>{formatExpression(autofixed, variables)}</code>
        </span>
      )}
      <span
        className="picker-detail-text picker-detail-grid"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, calc(6ch + 48px)), 1fr))" }}
      >
        {parts.map(part => (
          <span key={part.bp.id} className="picker-detail-bp">
            <span className="picker-detail-bp-name">
              <BreakpointLabel bp={part.bp} />
            </span>
            <span className="picker-detail-bp-value">{part.value === null ? "—" : String(part.value)}</span>
          </span>
        ))}
      </span>
      {error && <span className="picker-detail-hint"> · {expressionErrorText(t, error)}</span>}
    </div>
  )
}

/**
 * 断点名 + 主断点 ★ 的共用渲染件 —— 全插件统一。
 * 所有「显示断点名」的地方都用它(Layer 标题行 / preset values-for /
 * 断点详情条 / variable 展开态逐断点行),主断点一律跟 ★ 图标,不用文字。
 */
export function BreakpointLabel({
  bp,
  starSize = 10,
  className,
}: {
  bp: { name: string; isPrimary: boolean }
  starSize?: number
  className?: string
}) {
  const { t } = useI18n()
  return (
    <span className={`bp-label${className ? ` ${className}` : ""}`}>
      <span className="bp-label-name">{bp.name}</span>
      {bp.isPrimary && (
        <span
          className="bp-label-star"
          title={t("variable.primaryBreakpointTip")}
          aria-hidden="true"
        >
          <IconStar width={starSize} height={starSize} />
        </span>
      )}
    </span>
  )
}

/**
 * 断点详情内容 —— 由 VariablePickerList 放进贴着 variable 行的 hover card。
 * 全部候选共同决定网格宽度,切换 hover 只换内容、不换布局。
 *
 * - 传入 variable(当前弹卡的)→ 按固定网格显示各断点数值
 * - 写过值的档正文色,继承来的 tertiary;主断点名后 ★
 * - 没传 variable(理论上不会有)且给了 fallback → 只显示已知的当前档
 * - 没选中 → 末尾追 bp.noSelection;跨断点 → 追 bp.mixedSelection
 */
export function BreakpointDetailBar({
  variable,
  breakpoints,
  selection,
  fallback,
  onSetValue,
  layoutVariables = [],
  layoutValue,
  conflictBreakpointId = null,
  doc,
  sizeMode = false,
  expressionVariables,
  onEditingChange,
}: {
  variable: DesignVariable | null
  layoutVariables?: readonly DesignVariable[]
  layoutValue?: string | number | null
  conflictBreakpointId?: string | null
  breakpoints: readonly LogicalBreakpoint[]
  selection: DetailSelection
  /** 第 3a 期:跟引用 / scale 用;不传按纯数字读法 */
  doc?: ResolveContext | null
  /** size 格子:值可以带单位 / fit / fill / off,输入框按文本解析(D) */
  sizeMode?: boolean
  /** 算式框的匹配候选(分类已筛好的 variable 列表);不传就用 layoutVariables */
  expressionVariables?: readonly DesignVariable[]
  /** 没绑也没高亮时显示:断点名(必有)+ 当前值(格子有 raw 值才传) */
  fallback?: { bpName: string; value?: string | number | null } | null
  /**
   * 就地编辑的提交回调 —— 传了才允许点数字编辑(只在格子弹层做,
   * Library 折叠态值列 / Coverage 值列不传,保持只读)。
   * value 为 null = 清空该档(删键 → 自动回到继承);"0" 是合法自有值,照存。
   */
  onSetValue?: (breakpointId: string, value: VariableValue | null) => void
  /** 编辑状态变化回调 —— 父组件据此钉住详情卡,编辑中不关闭 */
  onEditingChange?: (isEditing: boolean) => void
}) {
  const { t } = useI18n()
  const [clearTarget, setClearTarget] = useState<LogicalBreakpoint | null>(null)
  // 正在编辑的那一档 + 输入框草稿。一次只编辑一个数字。
  const [editingBp, setEditingBp] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  // 这一档编辑前是不是自有 —— 决定「清空 = 删档」还是「继承态 = 不写」。
  const wasOwnRef = useRef(false)
  // 算式框状态:null = 普通数值框。inset 编辑和普通输入是同一个 input,不另开搜索框。
  const [expr, setExpr] = useState<ExprInputState | null>(null)
  const [exprError, setExprError] = useState<ExpressionError | null>(null)
  const exprInputRef = useRef<HTMLInputElement>(null)
  // 提交 / 取消之后输入框会卸载,浏览器可能再送一次 blur —— 别写第二遍
  const settledRef = useRef(false)
  // 自己不能引用自己(值模型里会成环)—— 候选里剔掉正在编辑的这一行
  const exprCandidates = (expressionVariables ?? layoutVariables).filter(
    candidate => candidate.id !== variable?.id
  )
  const exprMatches = expr !== null ? visibleMatches(expr, exprCandidates) : []
  // 键盘选入 / 退格选中的选区要真的落到 DOM 上 —— 受控 input 不会自己移动光标
  useEffect(() => {
    const input = exprInputRef.current
    if (expr === null || input === null) return
    if (input.selectionStart !== expr.caret || input.selectionEnd !== expr.selectionEnd) {
      input.setSelectionRange(expr.caret, expr.selectionEnd)
    }
  }, [expr])
  // 编辑状态变化时通知父组件 —— 父组件据此钉住详情卡
  useEffect(() => {
    onEditingChange?.(editingBp !== null)
  }, [editingBp, onEditingChange])
  /** 值的显示文本 —— size 保留单位 / fit / fill / off,其余沿用数字读法 */
  const textOf = (value: unknown): string =>
    value === null || value === undefined
      ? "—"
      : typeof value === "number"
        ? String(value)
        : sizeValueToken(value as VariableValue)
  // All candidates determine the grid width, so hover changes values, never layout.
  // 2026-12-22 真机崩溃修复:textOf 必须先于 valueCharacters 声明(const TDZ),
  // 否则浮层里有候选变量时首渲即 ReferenceError,整面板进错误边界。
  const valueCharacters = Math.max(
    3,
    ...layoutVariables.flatMap(candidate =>
      breakpointValues(candidate, breakpoints, doc).map(part => textOf(part.value).length)
    ),
    String(layoutValue ?? "").length
  )

  const parts = variable
    ? sizeMode
      ? breakpoints.map(bp => {
          const picked = pickVariableValueAt(variable, bp.id, breakpoints)
          const raw = picked?.value ?? null
          // B1:size 模式为了保留单位读原始值;算式没有单位,显示解析后的像素
          const value =
            raw !== null && isExprValue(raw)
              ? resolvedNumber(resolveVariable(doc ?? { variables: [variable], breakpoints }, variable, bp.id))
              : raw
          return { bp, own: variable.values[bp.id] !== undefined, value }
        })
      : breakpointValues(variable, breakpoints, doc)
    : breakpoints.map(bp => ({
        bp, own: false, value: bp.name === fallback?.bpName ? fallback?.value ?? null : null,
      }))
  const hint = selection.mixed
    ? t("bp.mixedSelection")
    : selection.id === null
      ? t("bp.noSelection")
      : null

  // 预填只用自有值 —— 继承来的数字走输入框的 placeholder,不许进 value。
  const startEdit = (part: { bp: LogicalBreakpoint; own: boolean; value: unknown }) => {
    if (!onSetValue) return
    setEditingBp(part.bp.id)
    wasOwnRef.current = part.own
    settledRef.current = false
    setExprError(null)
    // 已是算式的值:点进去就是算式框,标签已还原(不显示成解析后的数字)。
    // 非 size 模式下 parts 里是**解析后的数字**,要用这一档的原始值判断。
    const ownRaw =
      part.own && variable ? pickVariableValueAt(variable, part.bp.id, breakpoints)?.value ?? null : null
    if (part.own && valueIsExpression(ownRaw)) {
      setExpr(expressionInputFromValue(ownRaw, layoutVariables))
      setDraft("")
      return
    }
    setExpr(null)
    setDraft(part.own && part.value !== null ? textOf(part.value) : "")
  }

  /**
   * 算式提交:解析成功才写这一档(写库路径和普通数字完全一致 —— 同一个 onSetValue
   * 与 writeKeyForBreakpoint);失败就留在输入框里改,错误文案复用 parse 的错误码。
   */
  const commitExpression = (state: ExprInputState): boolean => {
    if (editingBp === null || !onSetValue || !variable) return false
    const parsed = doc?.scale
      ? parseState(state, exprCandidates, { scale: doc.scale })
      : parseState(state, exprCandidates)
    if (!parsed.ok) {
      setExprError(parsed)
      return false
    }
    setExprError(null)
    const bp = breakpoints.find(b => b.id === editingBp)
    const key = bp?.isPrimary ? writeKeyForBreakpoint(true, editingBp, variable.values) : editingBp
    settledRef.current = true
    onSetValue(key, parsed.value)
    setEditingBp(null)
    setExpr(null)
    return true
  }

  const commitEdit = () => {
    if (editingBp === null || !onSetValue || !variable) return
    if (expr !== null) {
      commitExpression(expr)
      return
    }
    // size:带单位的值与 fit / fill / off 都直接按文本解析;失败就留在输入框里改
    if (sizeMode) {
      const bp = breakpoints.find(b => b.id === editingBp)
      const key = bp?.isPrimary ? writeKeyForBreakpoint(true, editingBp, variable.values) : editingBp
      if (draft.trim() === "") {
        if (wasOwnRef.current) onSetValue(key, null)
        setEditingBp(null)
        return
      }
      const target = parseSizeInput(draft)
      if (target === null) return
      onSetValue(key, sizeTargetToVariableValue(target))
      setEditingBp(null)
      return
    }
    // 算式 2.0:#<px> 快捷绑定标尺档位(按最接近档位索引存 ScaleRef)
    const hashMatch = /^#(\d+(?:\.\d+)?)$/.exec(draft.trim())
    if (hashMatch && doc?.scale) {
      const bp = breakpoints.find(b => b.id === editingBp)
      const key = bp?.isPrimary ? writeKeyForBreakpoint(true, editingBp, variable.values) : editingBp
      const nearest = nearestScaleStep(Number(hashMatch[1]), doc.scale)
      onSetValue(key, { ref: "scale", step: nearest.step })
      setEditingBp(null)
      return
    }
    // #2:继承态原样离开 → 一个字都不写(不调 onSetValue(bp, null) 去删一个不存在的键)
    const bp = breakpoints.find(b => b.id === editingBp)
    const decision = decideValueWrite(wasOwnRef.current, bp?.isPrimary ?? false, draft)
    if (decision.kind === "none") {
      setEditingBp(null)
      return
    }
    // #3 + 主断点清空 → 写 0;写值按「值住在 * 就写回 *」的规则选键
    const key = bp?.isPrimary ? writeKeyForBreakpoint(true, editingBp, variable.values) : editingBp
    if (decision.kind === "write" && decision.value === null && bp) {
      setEditingBp(null)
      setClearTarget(bp)
      return
    }
    onSetValue(key, decision.kind === "setZero" ? 0 : decision.value)
    setEditingBp(null)
  }

  return (
    <div className="picker-detail">
      {clearTarget && variable && (
        <ClearValueConfirmDialog
          name={variable.name}
          breakpointName={clearTarget.name}
          disabled={!onSetValue}
          onCancel={() => setClearTarget(null)}
          onConfirm={() => { onSetValue?.(clearTarget.id, null); setClearTarget(null) }}
        />
      )}
      {parts.length > 0 ? (
        <>
        <span className="picker-detail-name" title={variable?.name}>{variable ? t("picker.variableValues", { name: variable.name }) : t("picker.value")}</span>
        <span className="picker-detail-text picker-detail-grid" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, calc(${valueCharacters}ch + 48px)), 1fr))` }}>
          {parts.map(v => (
              <span key={v.bp.id} className={`picker-detail-bp${v.own ? "" : " inherited"}`}>
                {/* 名称可收缩，数值始终完整。 */}
                <span className="picker-detail-bp-name">
                  <BreakpointLabel bp={v.bp} />
                </span>
                {onSetValue && editingBp === v.bp.id ? (
                  <input
                    ref={exprInputRef}
                    className={`picker-detail-bp-input${expr !== null ? " expr" : ""}${v.bp.id === conflictBreakpointId ? " value-conflict" : ""}${exprError !== null ? " invalid" : ""}`}
                    type="text"
                    inputMode={sizeMode || expr !== null ? "text" : "decimal"}
                    autoFocus
                    value={expr !== null ? expr.text : draft}
                    aria-invalid={exprError !== null ? true : undefined}
                    // 继承来的数字走 placeholder,永不进 value
                    placeholder={v.own || v.value === null ? undefined : textOf(v.value)}
                    aria-label={t("bp.editValue", { bp: v.bp.name })}
                    onChange={e => {
                      const next = e.target.value
                      // 算式框里逐字输入 —— 匹配 / 高亮都在 core/exprInput.ts 里算
                      if (expr !== null) {
                        setExprError(null)
                        if (!isExpressionText(next)) {
                          setExpr(null)
                          setDraft(next)
                          return
                        }
                        setExpr(replaceText(expr, next, e.target.selectionStart, e.target.selectionEnd))
                        return
                      }
                      // 普通数值框里打 = 或全角 ＝ 也进算式框(数字接着写,不丢值)
                      if (!sizeMode && isExpressionText(next)) {
                        setExprError(null)
                        setExpr(replaceText(startExpressionFrom(""), next, e.target.selectionStart, e.target.selectionEnd))
                        return
                      }
                      setDraft(next)
                    }}
                    onSelect={e => {
                      if (expr === null) return
                      setExpr(moveCaret(expr, e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd))
                    }}
                    onBlur={() => {
                      if (settledRef.current) return
                      if (expr === null) {
                        commitEdit()
                        return
                      }
                      // 解析不了就不写库,只收起编辑(错误原因已经在输入框上给过)
                      if (!commitExpression(expr)) {
                        settledRef.current = true
                        setExpr(null)
                        setEditingBp(null)
                      }
                    }}
                    onKeyDown={e => {
                      if (expr !== null) {
                        const action = keyAction(expr, e.key, exprCandidates)
                        if (action.kind === "update") {
                          e.preventDefault()
                          setExpr(action.state)
                          return
                        }
                        if (action.kind === "submit") {
                          e.preventDefault()
                          commitExpression(expr)
                          return
                        }
                        if (action.kind === "cancel") {
                          // Esc:取消编辑,恢复原值(一个字节都不写)
                          e.preventDefault()
                          settledRef.current = true
                          setExpr(null)
                          setDraft("")
                          setExprError(null)
                          setEditingBp(null)
                          return
                        }
                        if (action.kind === "exit") {
                          // 删掉框首的 = → 退回普通数值框
                          e.preventDefault()
                          settledRef.current = true
                          setExpr(null)
                          setDraft("")
                          setExprError(null)
                          return
                        }
                        return
                      }
                      if ((e.key === "=" || e.key === "＝") && !sizeMode) {
                        e.preventDefault()
                        setExprError(null)
                        setExpr(startExpressionFrom(draft))
                        return
                      }
                      if (e.key === "Enter") commitEdit()
                      if (e.key === "Escape") {
                        setEditingBp(null)
                      }
                    }}
                  />
                ) : (
                  <span
                    className={`picker-detail-bp-value${onSetValue ? " editable" : ""}${v.bp.id === conflictBreakpointId ? " value-conflict" : ""}`}
                    role={onSetValue ? "button" : undefined}
                    tabIndex={onSetValue ? 0 : undefined}
                    title={onSetValue ? t("bp.editHint") : undefined}
                    onClick={() => variable && startEdit(v)}
                    onKeyDown={e => {
                      if (
                        onSetValue &&
                        (e.key === "Enter" || e.key === " ")
                      ) {
                        e.preventDefault()
                        if (variable) startEdit(v)
                      }
                    }}
                  >
                    {textOf(v.value)}
                  </span>
                )}
              </span>
          ))}
        </span>
        {/* 算式框的匹配列表:就在这一格里,不另开搜索框;键盘 ↑↓ / 回车 / Tab 同一条路 */}
        {expr !== null && exprMatches.length > 0 && (
          <span className="picker-detail-match">
            {exprMatches.map((candidate, index) => (
              <button
                key={candidate.id}
                type="button"
                className={`picker-item${index === Math.min(expr.highlight, exprMatches.length - 1) ? " kb-active" : ""}`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  setExpr(insertReference(expr, candidate))
                  setExprError(null)
                }}
              >
                <span className="picker-variable-name" title={candidate.name}>
                  {candidate.name}
                </span>
              </button>
            ))}
          </span>
        )}
        </>
      ) : fallback ? (
        <span className="picker-detail-text">
          {fallback.bpName}
          {fallback.value !== undefined && fallback.value !== null && <> {fallback.value}</>}
        </span>
      ) : null}
      {exprError !== null && (
        <span className="picker-detail-hint"> · {expressionErrorText(t, exprError)}</span>
      )}
      {hint && <span className="picker-detail-hint"> · {hint}</span>}
    </div>
  )
}

/**
 * 方框控件里的一个格子。
 *
 * 三种外观:
 * 已绑 variable 蓝底,显示 variable 名
 * 硬编码数值 灰字,显示 px 数字
 * 混合 多选时各节点不一致,显示「—」
 *
 * 点格子弹出选择器。**「把当前值存为 variable」就放在这个弹层里** ——
 * 因为想建 variable 的那一刻,恰好就是正盯着某个具体数值的时候。
 *
 * ⚠️ 弹层里的数值输入框**绝不能在 blur 时关闭弹层**:
 * 点 variable 按钮会先让输入框失焦,弹层一关按钮的 click 就再也不会触发,
 * 表现就是「选了没反应」。所有可点项都要 preventDefault 掉 mousedown 来保住焦点。
 */

import { useEffect, useRef, useState } from "react"

import { ALL_SLOTS, type FusedProperty, type SlotRef } from "../core/cssValue.ts"
import { ANCHOR_NAME_PREFIX, isAnchorSlot } from "../core/anchor.ts"
import { GRID_NAME_PREFIX, isGridSlot } from "../core/grid.ts"
import { parseRadiusInput, radiusInputParse, radiusTargetText, type RadiusTarget } from "../core/radius.ts"
import { parseSlotPx, type SlotView } from "../core/slotView.ts"
import { shouldHideSaveAsVariable } from "./sectionSummary.ts"
import {
  closeMatches,
  expressionValues,
  highlightedMatch,
  insertReference,
  insertScaleStep,
  isEmptyExpression,
  isExpressionText,
  keyAction,
  matchScaleSteps,
  matchVariablesUnified,
  moveCaret,
  parseState,
  pendingScaleQuery,
  replaceText,
  startExpressionFrom,
  visibleMatches,
  type ExprInputState,
} from "../core/exprInput.ts"
import { readBlurBehavior, writeBlurBehavior } from "./prefs.ts"
import { autoVariableName } from "../core/autoName.ts"
import { PROPERTY_CATEGORY } from "../core/propertyCategory.ts"
import {
  SIZE_NAME_PREFIX,
  parseSizeInput,
  sizeCanvasText,
  sizeTargetText,
  type SizeTarget,
} from "../core/size.ts"
import {
  NAME_MAX,
  type DesignVariable,
  type ExprValue,
  type LogicalBreakpoint,
  type VariableValue,
} from "../core/types.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "../core/valueModel.ts"
import { Popover } from "./Popover.tsx"
import { UnbindConfirmDialog } from "./ConfirmDialog.tsx"
import { CellMarker } from "./CellMarker.tsx"
import type { SlotLinkDirection } from "./slotLinkDirection.ts"
import { IconAdd, IconWarning } from "./Icons.tsx"
import { UnresolvedBanner } from "./UnresolvedBanner.tsx"
import { useI18n } from "./useI18n.ts"
import { breakpointDetailText } from "./variableValueSummary.ts"
import { VariablePickerList } from "./VariablePickerList.tsx"
import { ExpressionPreviewBar } from "./breakpointValues.tsx"
import { expressionErrorText } from "./expressionMessages.ts"
import { useHeadTruncated } from "./textFit.ts"
import { NameLimitHint } from "./NameLimitHint.tsx"
import { isNameTooLong } from "./nameLimit.ts"

/** Shared measured text for slot names and values; complete content stays in the tooltip. */
export function CellFitName({
  name,
  anchorRef,
}: {
  name: string
  anchorRef: React.RefObject<HTMLButtonElement | null>
}) {
  const display = useHeadTruncated(name, anchorRef)
  return <span className="cell-text">{display}</span>
}

/**
 * 绑定作用范围。
 *
 * self 只作用于这一格
 * pair 这一格 + 对面那一格
 * all 整个属性的所有分量(写成 "all" 一条绑定)
 * pair-off 取消成对:只解开对面那一格,自己保留
 * all-off 取消全部同值:解开除自己以外的分量,自己保留
 */
export type BindScope = "self" | "pair" | "all" | "pair-off" | "all-off"

export interface SlotCellProps {
  property: FusedProperty
  slot: SlotRef<FusedProperty>
  view: SlotView
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  breakpointId: string | null
  /** 选区是否跨多个断点 —— 跨断点时不标「当前档」(设计提案 ) */
  selectionMixed?: boolean
  disabled: boolean
  /** 把当前值存成 variable 需要库(code file)权限 —— 单独置灰这一个入口 */
  createVariableDisabled?: boolean
  createVariableDisabledHint?: string
  /** 这一格当前是否是生效的那一层(统一 / 分别)。不生效的置灰但仍可见 */
  active: boolean
  /**
   * 禁用态 tooltip —— 必须说清「怎样才能启用」。
   * disabled 的 button 不派发 mouseover,title 不显示 → 由外层 <span> 承载。
   */
  disabledHint?: string | null
  className?: string
  /** 格子右下角的轴向角标,如 gap 的 X / Y —— 位置本身分辨不出方向 */
  axis?: string
  /** 显示单位;grid 的宽高格显示像素(BRIEF D),size 的格子按值本身带单位 */
  unit?: "px" | "size"
  /** 这一格能不能取「关闭」(最大 / 最小宽高;BRIEF D) */
  sizeOffAllowed?: boolean
  /** size:写画布字面值(px / % / fr / vh / fit-content / off) */
  onSetSizeRaw?: (token: string) => void
  /** size:把这一格的值存成 size 类 variable */
  onCreateSizeVariable?: (scope: BindScope, name: string, token: string) => void
  /** size:偏离时把画布上的尺寸值写回 variable */
  onAdoptSizeValue?: (variableId: string, token: string) => void
  /**
   * 圆角「统一」格:Framer 只接受整体一个百分比,所以只有统一模式的
   * 中间格能输入 `50%`;分别模式的角格写 % 走现有的输入错误提示。
   */
  radiusWhole?: boolean
  /** 圆角整体值写入(px 或 `"50%"`) */
  onSetRadiusRaw?: (token: string) => void
  /** 把圆角整体值存成 radius variable(px 或百分比) */
  onCreateRadiusVariable?: (scope: BindScope, name: string, token: string) => void
  linkDirection?: SlotLinkDirection
  onBind: (scope: BindScope, variableId: string | null) => void
  onSetRaw: (px: number) => void
  /** 偏离时:把画布值改回 variable 该有的值 */
  onRestore: () => void
  /** 偏离时:把画布上的新值写回 variable(影响所有引用) */
  onAdoptValue: (px: number) => void
  /** 断点详情条就地编辑 —— 改某个 variable 在某个断点下的值 */
  onSetVariableValue: (variableId: string, breakpointId: string, value: VariableValue | null) => void
  onCreateVariable: (scope: BindScope, name: string, px: number) => void
  /**
   * 算式提交:起名后建一个值为该算式的 variable 并绑到这一格。
   * 不走 onCreateVariable —— 那个签名只装得下一个 px,算式是结构化项。
   */
  onCreateExpressionVariable?: (scope: BindScope, name: string, value: ExprValue) => void
  /**
   * 孤儿格子(指向已删除 variable)显示**退休名单里记的原名字**;
   * 查不到时回落到 "Deleted variable"。
   */
  deletedVariableName?: (id: string) => string | null
  /** 第 3a 期:跟引用 / scale 用(解析值、阶梯、详情卡共用) */
  doc: ResolveContext
}

/**
 * 格子当前 variable 在**这个断点**下解析出的值文本 —— tooltip / banner 共用。
 * 解析不出(没值)显示 —,不造假数字。
 */
function resolvedVariableText(
  boundVariable: DesignVariable | undefined,
  breakpointId: string | null,
  doc: ResolveContext
): string {
  if (!boundVariable) return "—"
  const resolution = resolveVariable(doc, boundVariable, breakpointId)
  const v = resolvedNumber(resolution)
  if (v !== null) return String(v)
  // 圆角 / 尺寸线的整体百分比(50%)与 fit / fill 也要显示得出来
  if (resolution.kind === "length") return `${resolution.value}${resolution.unit}`
  if (resolution.kind === "fit") return "fit"
  if (resolution.kind === "fill") return "fill"
  return "—"
}

export function SlotCell(props: SlotCellProps) {
  const { t } = useI18n()
  const {
    view,
    variables,
    breakpoints,
    disabled,
    active,
    disabledHint,
    className = "",
    axis,
    unit,
    linkDirection,
    doc,
  } = props
  const sizeCell = unit === "size"
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const dismissGuardRef = useRef<(() => boolean) | null>(null)

  const boundVariable = view.variable ? variables.find(t => t.id === view.variable) : undefined
  // grid 的规范值是纯数字(不带 px)—— 也要能进弹层改数值 / 存成 variable
  const gridNumber =
    props.property === "grid" && view.value !== null && view.value.trim() !== "" && Number.isFinite(Number(view.value))
      ? Number(view.value)
      : null
  const px = parseSlotPx(view.value) ?? gridNumber
  // 设计稿 SlotCell 的 binding=unresolved 变体:绑定的 variable 已不存在 —— 琥珀色 + ⚠
  const unresolved = view.variable !== null && boundVariable === undefined
  // 孤儿格子显示退休名单里的原名字(查不到才回落到 "Deleted variable")
  const deletedLabel = unresolved
    ? (props.deletedVariableName?.(view.variable as string) ?? t("cell.deletedVariable"))
    : null
  // binding=empty 变体:没有任何值 —— 灰字「—」(和 mixed 一样是 tertiary,不是正文色)
  const empty = !view.mixed && view.variable === null && view.value === null
  // sticky 关闭时画布规范值是 "off",显示成库界面线的「关闭」,不显示原始字面量
  const offLabel =
    props.property === "sticky" && view.value === "off" ? t("lib.value.off") : null

  // size 的画布值按值本身显示:px 只写数字,其余带单位,fit / fill / off 用文案
  const sizeLabel = sizeCell
    ? view.value === null
      ? props.sizeOffAllowed
        ? t("lib.value.off")
        : "—"
      : sizeCanvasText(view.value) === "fit"
        ? t("size.fit")
        : sizeCanvasText(view.value) === "fill"
          ? t("size.fill")
          : sizeCanvasText(view.value)
    : null

  const face = view.mixed
    ? "—"
    : unresolved
      ? deletedLabel
      : boundVariable
        ? boundVariable.name
        : (offLabel ??
          sizeLabel ??
          (view.value !== null
            ? (px !== null ? (unit === "px" ? `${px} px` : String(px)) : view.value)
            : "—"))

  const button = (
    <button
      ref={trigger}
      className={[
        "cell-face",
        axis || linkDirection ? "has-marker" : "",
        view.variable && boundVariable ? "bound" : "",
        unresolved ? "unresolved" : "",
        view.mixed ? "mixed" : "",
        empty ? "empty" : "",
        view.drifted ? "drifted" : "",
        active ? "" : "dim",
        open ? "cell-open" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      disabled={disabled}
      onClick={() => setOpen(v => !v)}
      title={
        view.mixed
          ? t("cell.mixed")
          : unresolved
            ? t("cell.deleted", { name: deletedLabel ?? "variable" })
            : view.drifted
              ? t("cell.modified", {
                  name: boundVariable?.name ?? "variable",
                  variableValue: resolvedVariableText(boundVariable, props.breakpointId, doc),
                  value: px !== null ? String(px) : view.value ?? "—",
                })
              : boundVariable
                ? t("cell.bound", { name: boundVariable.name }) +
                  (breakpoints.length > 0
                    ? " · " + breakpointDetailText(boundVariable, breakpoints, doc)
                    : "")
                : `${t("cell.unbound")} · ${String(face)}`
      }
    >
      {unresolved ? (
        <>
          <span className="cell-deleted-name">{deletedLabel}</span>
          <IconWarning width={12} height={12} />
        </>
      ) : boundVariable ? (
        <CellFitName name={boundVariable.name} anchorRef={trigger} />
      ) : (
        <CellFitName name={String(face)} anchorRef={trigger} />
      )}
      <CellMarker axis={axis} linkDirection={linkDirection} />
    </button>
  )

  return (
    <div className={`slot-cell ${className}`}>
      {/* disabled 的 button 不派发 mouseover —— 外包一层 <span> 承载 tooltip */}
      {disabledHint ? (
        <span className="cell-disabled-wrap" title={disabledHint}>
          {button}
        </span>
      ) : (
        button
      )}
      {open && (
        <Popover
          anchor={trigger}
          onClose={() => {
            if (dismissGuardRef.current?.()) return
            setOpen(false)
          }}
          className="slot-picker"
        >
          <SlotPicker
            {...props}
            px={px}
            dismissGuardRef={dismissGuardRef}
            onClose={() => setOpen(false)}
          />
        </Popover>
      )}
    </div>
  )
}

function SlotPicker({
  property,
  slot,
  view,
  px,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed = false,
  onClose,
  onBind,
  onSetRaw,
  onCreateVariable,
  onCreateExpressionVariable,
  onRestore,
  onAdoptValue,
  onSetVariableValue,
  createVariableDisabled = false,
  createVariableDisabledHint,
  doc,
  unit,
  sizeOffAllowed = false,
  onSetSizeRaw,
  onCreateSizeVariable,
  onAdoptSizeValue,
  radiusWhole = false,
  onSetRadiusRaw,
  onCreateRadiusVariable,
  dismissGuardRef,
}: SlotCellProps & {
  px: number | null
  onClose: () => void
  dismissGuardRef: React.MutableRefObject<(() => boolean) | null>
}) {
  const { t } = useI18n()
  const sizeCell = unit === "size"
  /** 圆角的格子统一用文本输入(要能输入 / 拒绝 `50%`);只有统一格允许整体百分比 */
  const radiusProperty = property === "borderRadius"
  const radiusCell = radiusWhole === true
  /** size 的可编辑写法:null 在能关闭的格子写成 "off",其余按规范值(px 不带单位) */
  const initialRaw = (): string => {
    if (radiusProperty) {
      // 画布是整体百分比时输入框显示 "50%";px 仍只显示数字(和其它属性一致)
      if (view.value === null) return ""
      const rawPx = parseSlotPx(view.value)
      return rawPx !== null ? String(rawPx) : view.value
    }
    if (!sizeCell) return px !== null ? String(px) : ""
    if (view.value === null) return sizeOffAllowed ? "off" : ""
    const text = sizeCanvasText(view.value)
    return text === "—" ? "" : text
  }
  const [raw, setRaw] = useState(initialRaw)
  const [rawDirty, setRawDirty] = useState(false)
  const [unifiedHighlight, setUnifiedHighlight] = useState(-1)
  const [scaleHighlight, setScaleHighlight] = useState(0)
  const [blurConfirmOpen, setBlurConfirmOpen] = useState(false)
  const [blurRemember, setBlurRemember] = useState(false)
  /** 输入框当前值对应的圆角目标(null = 还不是合法圆角写法) */
  const radiusTargetNow = (): RadiusTarget | null => (radiusProperty ? parseRadiusInput(raw) : null)
  const radiusToken =
    radiusCell && radiusTargetNow() !== null ? radiusTargetText(radiusTargetNow() as RadiusTarget) : ""
  /** size 输入解析失败的标记(用现有的输入框视觉提示,不新增文案键) */
  const [sizeInvalid, setSizeInvalid] = useState(false)
  const sizeTargetNow = (): SizeTarget | null => {
    if (!sizeCell) return null
    const target = parseSizeInput(raw)
    return target
  }
  const [naming, setNaming] = useState(false)
  const [unbindOpen, setUnbindOpen] = useState(false)
  const boundVariable = view.variable ? variables.find(tk => tk.id === view.variable) : undefined
  // BRIEF D:grid 的自动名按分量前缀起头(grid.cols.3 / grid.min-width.240),
  // 之后值变了 autoVariableName 会继续按同一格式改名。
  const sizeToken = sizeCell && sizeTargetNow() !== null ? sizeTargetText(sizeTargetNow() as SizeTarget) : ""
  const suggestedName = sizeCell
    ? sizeToken !== ""
      ? `${SIZE_NAME_PREFIX[slot as keyof typeof SIZE_NAME_PREFIX]}.${sizeToken}`
      : ""
    : radiusCell
      ? radiusToken !== ""
        ? `radius.${radiusToken}`
        : ""
      : property === "grid" && isGridSlot(slot as string) && px !== null
        ? `${GRID_NAME_PREFIX[slot as keyof typeof GRID_NAME_PREFIX]}.${px}`
        : property === "anchor" && isAnchorSlot(slot as string) && px !== null
          ? `${ANCHOR_NAME_PREFIX[slot as keyof typeof ANCHOR_NAME_PREFIX]}.${px}`
          : ""
  /**
   * 算式框 —— author 2026-11-17:就在这个数值输入框里打 =,不另开搜索框。
   * 匹配、高亮、两段退格全在 core/exprInput.ts(纯函数),这里只画状态。
   * size / 圆角统一格的值带单位,算式只对纯数字格子开放。
   */
  const exprAllowed = !sizeCell && !radiusProperty
  const [expr, setExpr] = useState<ExprInputState | null>(null)
  const exprInputRef = useRef<HTMLInputElement>(null)
  const exprMatches = expr !== null ? visibleMatches(expr, variables) : []
  const exprScaleQuery =
    expr !== null && !expr.matchesClosed ? pendingScaleQuery(expr.text, expr.caret) : null
  const exprScaleMatches =
    exprScaleQuery !== null ? matchScaleSteps(exprScaleQuery.text, doc?.scale) : []
  const normalScaleQuery =
    expr === null && exprAllowed && rawDirty ? pendingScaleQuery(raw, raw.length) : null
  const normalScaleMatches =
    normalScaleQuery !== null ? matchScaleSteps(normalScaleQuery.text, doc?.scale) : []
  const activeScaleMatches = expr !== null ? exprScaleMatches : normalScaleMatches
  const rawTrimmed = raw.trim()
  const isPureNumericRaw = /^-?\d+(?:\.\d+)?$/.test(rawTrimmed)
  const unifiedMatches =
    expr === null && rawDirty && rawTrimmed.length > 0 && normalScaleMatches.length === 0
      ? matchVariablesUnified(rawTrimmed, variables, candidate =>
          resolvedVariableText(candidate, breakpointId, doc)
        )
      : []
  const unifiedTarget =
    expr === null && unifiedMatches.length > 0 && unifiedHighlight >= 0
      ? (unifiedMatches[Math.min(unifiedHighlight, unifiedMatches.length - 1)] ?? null)
      : null
  const exprTarget = expr !== null ? highlightedMatch(expr, variables) : unifiedTarget
  const exprVariables = doc?.variables ?? variables
  const exprParsed =
    expr !== null
      ? doc?.scale
        ? parseState(expr, exprVariables, { scale: doc.scale })
        : doc
          ? parseState(expr, exprVariables)
          : parseState(expr, variables)
      : null
  const exprError = exprParsed !== null && !exprParsed.ok ? exprParsed : null
  /** 有匹配时列表只显示匹配项;没有待匹配词时恢复全部(实时搜索) */
  const listVariables =
    expr !== null
      ? exprMatches.length > 0
        ? exprMatches
        : variables
      : rawDirty && rawTrimmed.length > 0 && normalScaleMatches.length === 0
        ? unifiedMatches
        : variables
  // 键盘选入 / 两段退格的选区要真的落到 DOM 上
  useEffect(() => {
    const input = exprInputRef.current
    if (expr === null || input === null) return
    if (input.selectionStart !== expr.caret || input.selectionEnd !== expr.selectionEnd) {
      input.setSelectionRange(expr.caret, expr.selectionEnd)
    }
  }, [expr])
  /** off 值无意义存为变量：非算式态且当前值为 off 时隐藏「把 off 存为变量」 */
  const isOffValue = shouldHideSaveAsVariable({
    exprActive: expr !== null,
    sizeCell,
    sizeToken,
    rawText: raw,
  })
  /** 能不能把这一格存成 variable:size / 圆角统一格看解析出的写法,其余看 px */
  const canCreateValue =
    isOffValue
      ? false
      : exprParsed !== null
        ? exprParsed.ok
        : sizeCell
          ? sizeToken !== ""
          : radiusCell
            ? radiusToken !== ""
            : px !== null
  const [newName, setNewName] = useState(suggestedName)
  // 绑定的 variable 已不存在 —— picker 顶部给「保留为普通数值」的出口
  const unresolved = view.variable !== null && boundVariable === undefined

  // 中间格代表整个属性,点它就是作用于全部分量;其余格子只作用于自己,
  // 「和别的格子一起改」由**方框上的连线**表达(见 BoxControl 的 LinkLines),
  // 不再藏在这个菜单里。
  const scope: BindScope = slot === ALL_SLOTS ? "all" : "self"

  /** 保住输入框焦点 —— 否则 blur 会抢在 click 前面把弹层关掉 */
  const keepFocus = (e: React.MouseEvent) => e.preventDefault()

  /**
   * 进算式框。
   *
   * 框里已有一个数字 → 变成 = 24(不丢值);否则给一个空的 = 。
   * 同时把 raw 归位:算式没提交就离开弹层时,卸载提交只会写回原值,不会
   * 把进算式之前打了一半的数字偷偷落到画布上。
   */
  const enterExpression = (fromText: string, replaceAll = false) => {
    if (!exprAllowed) return
    setRaw(initialRaw())
    setSizeInvalid(false)
    // 全选时打字是「替换」,和别的输入框一致:给空的 = ;否则数字接着写成 = 24
    setExpr(replaceAll ? startExpressionFrom("") : startExpressionFrom(fromText))
  }

  /** 提交 = 走现有「把 {value} 存为变量」那一栏,默认名用现有自动命名规则 */
  const submitExpression = () => {
    if (exprParsed === null || !exprParsed.ok) return
    setNewName(
      autoVariableName(
        { category: PROPERTY_CATEGORY[property], values: expressionValues(exprParsed.value) },
        breakpoints
      )
    )
    setNaming(true)
  }

  /** 起名那一栏的「新建」—— 算式优先,其余三种走原来的路径(不加新按钮) */
  const createNamed = (name: string) => {
    if (exprParsed !== null && exprParsed.ok && onCreateExpressionVariable === undefined) return
    pickedRef.current = true
    if (exprParsed !== null && exprParsed.ok) {
      onCreateExpressionVariable?.(scope, name, exprParsed.value)
    } else if (sizeCell) {
      onCreateSizeVariable?.(scope, name, sizeToken)
    } else if (radiusCell) {
      onCreateRadiusVariable?.(scope, name, radiusToken)
    } else if (px !== null) {
      onCreateVariable(scope, name, px)
    }
    onClose()
  }

  const commitRaw = () => {
    if (radiusProperty) {
      if (raw.trim() === "") return
      const decision = radiusInputParse(raw, radiusCell)
      // 分别模式的角格不接受百分比 —— 用现有的输入框错误提示(不写画布)
      if (decision.kind !== "ok") {
        setSizeInvalid(true)
        return
      }
      setSizeInvalid(false)
      if (radiusCell) {
        onSetRadiusRaw?.(radiusTargetText(decision.target))
      } else if (decision.target.kind === "px") {
        onSetRaw?.(decision.target.value)
      }
      return
    }
    if (sizeCell) {
      if (raw.trim() === "") return
      const target = parseSizeInput(raw)
      // 解析失败:保留输入、标红,不写画布(不新增文案键 —— BRIEF 只加了尺寸那几条)
      if (target === null) {
        setSizeInvalid(true)
        return
      }
      setSizeInvalid(false)
      onSetSizeRaw?.(sizeTargetText(target))
      return
    }
    const n = Number(raw)
    if (raw.trim() !== "" && Number.isFinite(n) && n !== px) onSetRaw(n)
  }

  // 点了某个决定项(绑 variable / 解绑 / 存为 variable 等)时置位 —— 关弹层时
  // 不再把输入框里的数字落下去(数字被那个决定取代了)。
  const pickedRef = useRef(false)

  // 点旁边 / 点外面 / Escape 关掉弹层时,按用户失焦偏好(ask / commit / discard)处理未提交编辑
  const hasUnsavedEdit =
    (expr !== null && !isEmptyExpression(expr)) ||
    (expr === null && rawDirty && raw.trim() !== initialRaw().trim())

  useEffect(() => {
    dismissGuardRef.current = () => {
      if (pickedRef.current || !hasUnsavedEdit) return false
      const behavior = readBlurBehavior()
      if (behavior === "ask") {
        setBlurConfirmOpen(true)
        return true
      }
      if (behavior === "discard") {
        pickedRef.current = true
        return false
      }
      // behavior === "commit"
      if (expr !== null && exprParsed !== null && exprParsed.ok) {
        submitExpression()
        return true
      }
      return false
    }
    return () => {
      dismissGuardRef.current = null
    }
  })

  const latestDraft = useRef({ raw, px, onSetRaw, sizeCell, onSetSizeRaw, radiusProperty, radiusCell, onSetRadiusRaw })
  useEffect(() => {
    latestDraft.current = { raw, px, onSetRaw, sizeCell, onSetSizeRaw, radiusProperty, radiusCell, onSetRadiusRaw }
  }, [raw, px, onSetRaw, sizeCell, onSetSizeRaw, radiusProperty, radiusCell, onSetRadiusRaw])
  useEffect(() => {
    return () => {
      if (pickedRef.current) return
      if (readBlurBehavior() === "discard") return
      const draft = latestDraft.current
      if (draft.radiusProperty) {
        if (draft.raw.trim() === "") return
        const decision = radiusInputParse(draft.raw, draft.radiusCell)
        if (decision.kind !== "ok") return
        if (draft.radiusCell) draft.onSetRadiusRaw?.(radiusTargetText(decision.target))
        else if (decision.target.kind === "px") draft.onSetRaw?.(decision.target.value)
        return
      }
      if (draft.sizeCell) {
        if (draft.raw.trim() === "") return
        const target = parseSizeInput(draft.raw)
        if (target !== null) draft.onSetSizeRaw?.(sizeTargetText(target))
        return
      }
      const n = Number(draft.raw)
      if (draft.raw.trim() !== "" && Number.isFinite(n) && n !== draft.px) draft.onSetRaw(n)
    }
  }, [])

  return (
    <>
      {unbindOpen && (
        <UnbindConfirmDialog
          onCancel={() => setUnbindOpen(false)}
          onConfirm={() => {
            pickedRef.current = true
            onBind(scope, null)
            onClose()
          }}
        />
      )}
      {/* 3.6(1):顶部固定一条 —— 复用现有 unbind 逻辑,标签说人话 */}
      {unresolved && (
        <UnresolvedBanner
          title={t("picker.deletedTitle")}
          actions={
            <button
              className="picker-item"
              onMouseDown={keepFocus}
              onClick={() => {
                setUnbindOpen(true)
              }}
            >
              {px !== null ? t("picker.keepValue", { value: String(px) }) : t("picker.unbind")}
            </button>
          }
        />
      )}

      {/* 值和 variable 对不上 —— 方案 B,固定一条 + 两个按钮,替代散文。
          和 UnresolvedBanner 同一个组件、两个按钮共用同一个容器。 */}
      {view.drifted && (
        <UnresolvedBanner
          // 规格 标题行带警示图标,和 unresolved 那条同款读法;
          // ui-full-audit P1-B:图标铁律 —— 不用文字 "⚠ ",用 IconWarning
          title={<><IconWarning width={12} height={12} /> {t("modified.title", {
            name: boundVariable?.name ?? "variable",
            variableValue: resolvedVariableText(boundVariable, breakpointId, doc),
            value: px !== null ? String(px) : view.value ?? "—",
          })}</>}
          actions={
            <>
              <button
                className="picker-item primary"
                onMouseDown={keepFocus}
                onClick={() => (pickedRef.current = true, onRestore(), onClose())}
              >
                {t("modified.revert")}
              </button>
              <button
                className="picker-item"
                onMouseDown={keepFocus}
                disabled={sizeCell ? sizeTargetNow() === null : px === null}
                title={sizeCell ? (sizeTargetNow() === null ? t("cell.updateDisabledHint") : undefined) : px === null ? t("cell.updateDisabledHint") : undefined}
                onClick={() => {
                  pickedRef.current = true
                  if (sizeCell) {
                    const target = sizeTargetNow()
                    if (target !== null && view.variable) {
                      onAdoptSizeValue?.(view.variable, sizeTargetText(target))
                    }
                  } else {
                    onAdoptValue(px as number)
                  }
                  onClose()
                }}
              >
                {t("modified.update", { value: sizeCell ? (sizeTargetNow() ? sizeTargetText(sizeTargetNow() as SizeTarget) : "—") : String(px ?? "—") })}
              </button>
            </>
          }
        />
      )}

      <label className={`picker-raw${expr !== null ? " expr-mode" : ""}${view.drifted ? " picker-raw-conflict" : ""}`}>
        {expr !== null ? (
          <span className="picker-expr-badge" aria-hidden="true">=</span>
        ) : (
          <span>{t("picker.canvasValue")}</span>
        )}
        <input
          ref={exprInputRef}
          className={`picker-raw-input${sizeInvalid || exprError !== null ? " invalid" : ""}`}
          type="text"
          inputMode="text"
          autoFocus
          value={expr !== null ? expr.text : raw}
          aria-invalid={sizeInvalid || exprError !== null || undefined}
          // ui-full-audit P1-B:size 格完整语法进 title(错误提示优先)
          title={
            exprError !== null
              ? expressionErrorText(t, exprError)
              : sizeCell
                ? "800 / 50% / 2fr / 100vh / fit / fill / off"
                : undefined
          }
          onChange={e => {
            const next = e.target.value
            // 算式框:逐字输入,匹配 / 高亮由 core/exprInput.ts 算
            if (expr !== null) {
              // 框首的 = 没了就不再是算式框(删干净时干脆退回普通数值框)
              if (!isExpressionText(next)) {
                setExpr(null)
                setRaw(next)
                setRawDirty(true)
                return
              }
              setScaleHighlight(0)
              setExpr(replaceText(expr, next, e.target.selectionStart, e.target.selectionEnd))
              return
            }
            // 框里打 = 或全角 ＝ → 进算式框(已有数字接着写成 = 24,不丢值)
            if (isExpressionText(next) && exprAllowed) {
              setRaw(initialRaw())
              setRawDirty(false)
              setSizeInvalid(false)
              setScaleHighlight(0)
              setExpr(replaceText(startExpressionFrom(""), next, e.target.selectionStart, e.target.selectionEnd))
              return
            }
            setRaw(next)
            setRawDirty(true)
            setScaleHighlight(0)
            const trimmedNext = next.trim()
            const numericNext = /^-?\d+(?:\.\d+)?$/.test(trimmedNext)
            // 打字母高亮第一项(Tab/Enter 直接绑);打数字默认不抢 Enter,仍可用 Tab/↓ 选变量
            setUnifiedHighlight(trimmedNext.length > 0 && !numericNext ? 0 : -1)
          }}
          // 光标 / 选区变了要重新算「光标处的待匹配词」
          onSelect={e => {
            if (expr === null) return
            setExpr(moveCaret(expr, e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd))
          }}
          // ui-full-audit P1-B:placeholder 只留高频三语法,完整语法进 title
          placeholder={
            sizeCell
              ? "800 / 50% / fit"
              : radiusProperty
                ? radiusCell
                  ? "24 / 50%"
                  : "24"
                : expr !== null
                  ? "= spacing.md * 2 + 8"
                  : t("picker.unifiedPlaceholder")
          }
          onKeyDown={e => {
            if (expr !== null) {
              // `#<px>` 标尺候选优先响应 ↑↓ / Tab / Enter / Esc
              if (exprScaleMatches.length > 0 && doc?.scale) {
                if (e.key === "ArrowDown") {
                  e.preventDefault()
                  setScaleHighlight(prev => Math.min(prev + 1, exprScaleMatches.length - 1))
                  return
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault()
                  setScaleHighlight(prev => Math.max(prev - 1, 0))
                  return
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault()
                  const picked = exprScaleMatches[Math.min(scaleHighlight, exprScaleMatches.length - 1)]
                  if (picked) {
                    setExpr(insertScaleStep(expr, picked.step, doc.scale))
                    setScaleHighlight(0)
                  }
                  return
                }
                if (e.key === "Escape") {
                  e.preventDefault()
                  setExpr(closeMatches(expr))
                  setScaleHighlight(0)
                  return
                }
              }
              // 打字即搜索:↑↓ 换高亮,回车 / Tab 选入引用,回车无匹配 = 提交
              const action = keyAction(expr, e.key, variables)
              if (action.kind === "update") {
                e.preventDefault()
                setExpr(action.state)
                return
              }
              if (action.kind === "submit") {
                e.preventDefault()
                submitExpression()
                return
              }
              if (action.kind === "cancel") {
                // Esc 第一下关匹配,第二下取消编辑(恢复原值 → 不写画布)
                // ui-full-audit P1-A #4:先置 pickedRef —— 否则弹层卸载时
                // 补提交的那一跑会把未确认的算式落到画布上。
                e.preventDefault()
                pickedRef.current = true
                setExpr(null)
                onClose()
                return
              }
              if (action.kind === "exit") {
                // 删掉框首的 = → 回到普通数值框
                e.preventDefault()
                setExpr(null)
                return
              }
              return
            }
            // 普通模式 `#<px>` 标尺像素快捷匹配
            if (normalScaleMatches.length > 0 && doc?.scale) {
              if (e.key === "ArrowDown") {
                e.preventDefault()
                setScaleHighlight(prev => Math.min(prev + 1, normalScaleMatches.length - 1))
                return
              }
              if (e.key === "ArrowUp") {
                e.preventDefault()
                setScaleHighlight(prev => Math.max(prev - 1, 0))
                return
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault()
                const picked = normalScaleMatches[Math.min(scaleHighlight, normalScaleMatches.length - 1)]
                if (picked) {
                  setRaw(initialRaw())
                  setRawDirty(false)
                  setExpr(insertScaleStep(startExpressionFrom(""), picked.step, doc.scale))
                  setScaleHighlight(0)
                }
                return
              }
            }
            // 普通模式统一搜索框:↑↓ 选变量,Tab 快捷绑首项/高亮项,非纯数字时 Enter 绑高亮项
            if (unifiedMatches.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault()
                setUnifiedHighlight(prev =>
                  prev < 0 ? 0 : Math.min(prev + 1, unifiedMatches.length - 1)
                )
                return
              }
              if (e.key === "ArrowUp") {
                e.preventDefault()
                setUnifiedHighlight(prev => (prev <= 0 ? (isPureNumericRaw ? -1 : 0) : prev - 1))
                return
              }
              if (e.key === "Tab") {
                const target = unifiedTarget ?? unifiedMatches[0]
                if (target) {
                  e.preventDefault()
                  pickedRef.current = true
                  onBind(scope, target.id)
                  onClose()
                  return
                }
              }
            }
            // 框首打 = 或全角 ＝ → 进入算式框
            if ((e.key === "=" || e.key === "＝") && exprAllowed) {
              e.preventDefault()
              const input = e.currentTarget
              const allSelected =
                input.value.length > 0 &&
                input.selectionStart === 0 &&
                input.selectionEnd === input.value.length
              enterExpression(raw, allSelected)
              return
            }
            if (e.key === "Enter") {
              if (unifiedTarget !== null) {
                e.preventDefault()
                pickedRef.current = true
                onBind(scope, unifiedTarget.id)
                onClose()
                return
              }
              // 解析失败就留在输入框里改,不关弹层
              if (sizeCell && parseSizeInput(raw) === null) {
                setSizeInvalid(true)
                return
              }
              if (radiusProperty) {
                if (radiusInputParse(raw, radiusCell).kind !== "ok") {
                  setSizeInvalid(true)
                  return
                }
              }
              commitRaw()
              pickedRef.current = true
              onClose()
            }
            if (e.key === "Escape") {
              // ui-full-audit P1-A #4:Escape = 取消并放弃草稿 ——
              // 之前关弹层时卸载副作用因 pickedRef 为 false,照样把未确认的 raw 提交到画布。
              pickedRef.current = true
              onClose()
            }
          }}
          // 失焦不直接落库:统一交给外部点击/dismissGuard 按用户偏好(ask/commit/discard)处理
          onBlur={() => {
            if (expr === null && readBlurBehavior() === "commit") commitRaw()
          }}
        />
      </label>

      {blurConfirmOpen && (
        <div className="blur-confirm-card" role="dialog" aria-label={t("picker.blurConfirmTitle")}>
          <div className="blur-confirm-title">{t("picker.blurConfirmTitle")}</div>
          <div className="blur-confirm-body">{t("picker.blurConfirmBody")}</div>
          <label className="blur-confirm-check">
            <input
              className="check-input"
              type="checkbox"
              checked={blurRemember}
              onChange={e => setBlurRemember(e.target.checked)}
            />
            <span>{t("picker.blurDontAsk")}</span>
          </label>
          <div className="blur-confirm-actions">
            <button
              type="button"
              className="btn-ghost"
              onMouseDown={keepFocus}
              onClick={() => {
                if (blurRemember) writeBlurBehavior("discard")
                setBlurConfirmOpen(false)
                pickedRef.current = true
                onClose()
              }}
            >
              {t("picker.blurDiscard")}
            </button>
            <button
              type="button"
              className="framer-button-primary"
              onMouseDown={keepFocus}
              onClick={() => {
                if (blurRemember) writeBlurBehavior("commit")
                setBlurConfirmOpen(false)
                if (expr !== null && exprParsed !== null && exprParsed.ok) {
                  submitExpression()
                  return
                }
                commitRaw()
                pickedRef.current = true
                onClose()
              }}
            >
              {t("picker.blurCommit")}
            </button>
          </div>
        </div>
      )}

      {activeScaleMatches.length > 0 && doc?.scale && (
        <div className="picker-scale-list">
          {activeScaleMatches.map((item, idx) => (
            <button
              key={item.step}
              type="button"
              className={`picker-item${idx === Math.min(scaleHighlight, activeScaleMatches.length - 1) ? " kb-active" : ""}`}
              onMouseDown={keepFocus}
              onClick={() => {
                if (expr !== null) {
                  setExpr(insertScaleStep(expr, item.step, doc.scale!))
                } else {
                  setRaw(initialRaw())
                  setRawDirty(false)
                  setExpr(insertScaleStep(startExpressionFrom(""), item.step, doc.scale!))
                }
                setScaleHighlight(0)
              }}
            >
              <span>
                #{item.px}
                {item.nearest && <span className="picker-scale-near">{t("picker.scaleNearest")}</span>}
              </span>
              <span className="picker-item-hint">scale:{item.step}</span>
            </button>
          ))}
        </div>
      )}

      {/* 算式实时结果:复用断点详情条的格子(picker-detail),失败时给 parse 的错误文案 */}
      {expr !== null && (
        <div className="picker-expr-preview">
          <ExpressionPreviewBar
            state={expr}
            variables={exprVariables}
            breakpoints={breakpoints}
            doc={doc}
          />
        </div>
      )}

      <div className="picker-sep" />

      {/* variable 列表 + 贴着行弹出的断点详情卡(取代旧的底部共享详情条) */}
      <VariablePickerList
        variables={listVariables}
        breakpoints={breakpoints}
        breakpointId={breakpointId}
        selectionMixed={selectionMixed}
        boundId={view.variable}
        drifted={view.drifted}
        layoutValue={px}
        doc={doc}
        sizeMode={sizeCell}
        keyboardId={exprTarget?.id ?? null}
        onSelect={variableId => {
          // 算式框里点列表项 = 把引用插进算式,不关弹层、不绑图层
          const target = expr !== null ? variables.find(candidate => candidate.id === variableId) : undefined
          if (expr !== null && target !== undefined) {
            setExpr(insertReference(expr, target))
            return
          }
          pickedRef.current = true
          onBind(scope, variableId)
          onClose()
        }}
        onSetValue={onSetVariableValue}
      >
        {/* 新增的一栏:进算式框。右侧浅色 = 就是键盘快捷键提示(Mac 菜单写法) */}
        {exprAllowed && expr === null && (
          <button
            className="picker-item expr-entry"
            onMouseDown={keepFocus}
            onClick={() => enterExpression(raw)}
          >
            <span>{t("picker.writeExpression")}</span>
            <span className="picker-item-hint" aria-hidden="true">=</span>
          </button>
        )}

        {/* 没绑 / 正常绑定时才显示通用「不绑定」;variable 已不存在时被顶部的出口取代 */}
        {!unresolved && (
          <button
            className={`picker-item ${!view.variable ? "on" : ""}`}
            onMouseDown={keepFocus}
            onClick={() => {
              if (view.variable) setUnbindOpen(true)
              else { pickedRef.current = true; onClose() }
            }}
          >
            {t("picker.unbind")}
          </button>
        )}

        {variables.length === 0 && <div className="picker-empty">{t("picker.noVariables")}</div>}
      </VariablePickerList>

      <div className="picker-sep" />

      {naming ? (
        <div className="picker-new">
          <div className="name-field">
            <input
              className="picker-new-input"
              autoFocus
              placeholder={t("picker.variableName")}
              value={newName}
              onChange={e => setNewName(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && newName.trim() && canCreateValue && !isNameTooLong(newName) && !createVariableDisabled) {
                  createNamed(newName.trim())
                }
                if (e.key === "Escape") setNaming(false)
              }}
            />
            <NameLimitHint name={newName} />
          </div>
          <button
            className="btn-center"
            onMouseDown={keepFocus}
            onClick={() => {
              if (newName.trim() && canCreateValue && !isNameTooLong(newName) && !createVariableDisabled) {
                createNamed(newName.trim())
              }
            }}
            disabled={!newName.trim() || isNameTooLong(newName) || createVariableDisabled || !canCreateValue}
            title={
              createVariableDisabled
                ? createVariableDisabledHint
                : isNameTooLong(newName)
                  ? t("name.tooLong", { max: NAME_MAX })
                  : !newName.trim()
                    ? t("picker.createDisabledHint")
                    : undefined
            }
          >
            {t("common.create")}
          </button>
        </div>
      ) : isOffValue ? null : (
        <button
          className="picker-item create"
          disabled={!canCreateValue || createVariableDisabled}
          title={createVariableDisabled ? createVariableDisabledHint : !canCreateValue ? t("picker.noValue") : undefined}
          onMouseDown={keepFocus}
          onClick={() => {
            pickedRef.current = true
            setNaming(true)
          }}
        >
          <IconAdd width={14} height={14} />
          {t("picker.saveAs", {
            value:
              expr !== null
                ? expr.text.trim() || "—"
                : sizeCell
                  ? sizeToken || "—"
                  : radiusCell
                    ? radiusToken || "—"
                    : String(px ?? "—"),
          })}
        </button>
      )}
    </>
  )
}

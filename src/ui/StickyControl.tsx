/**
 * Layer 页的「粘性」分区 —— 只有一个「顶部」格子。
 *
 * 复用现有分区 / 格子组件(CollapsibleHeader 由 LayerSection 提供、SlotGrid、
 * SlotCell、VariablePickerList 在 SlotCell 的弹层里),不另造一套控件语言。
 *
 * 与其它属性不同的两点:
 * · 只对在流里的图层开放(relative / sticky);absolute / fixed 显示原因并置灰。
 * · 祖先裁掉滚动(overflow hidden / auto)时给一行提示 —— 只提示,不改别人的 overflow。
 */

import { type FusedProperty } from "../core/cssValue.ts"
import { computeSlotView, type SelectedNode } from "../core/slotView.ts"
import { stickySectionState, stickySingleColumnHint } from "../core/sticky.ts"
import type { DesignVariable, ExprValue, LogicalBreakpoint, VariableValue } from "../core/types.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import type { BindScope } from "./SlotCell.tsx"
import { SlotCell } from "./SlotCell.tsx"
import { SlotGrid } from "./SlotGrid.tsx"
import { useI18n } from "./useI18n.ts"

export function StickyControl({
  nodes,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed = false,
  doc,
  positions,
  trapped,
  singleColumn,
  disabled,
  disabledHint,
  createVariableDisabled = false,
  createVariableDisabledHint,
  resolve,
  deletedVariableName,
  onBind,
  onSetRaw,
  onCreateVariable,
  onCreateExpressionVariable,
  onRestore,
  onAdoptValue,
  onSetVariableValue,
}: {
  nodes: readonly SelectedNode[]
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  breakpointId: string | null
  selectionMixed?: boolean
  doc: ResolveContext
  /** 选中图层各自的 position;空数组 = 没选中 */
  positions: readonly string[]
  /** 祖先裁掉滚动;null = 判断不了,不提示 */
  trapped: boolean | null
  /**
   * 这个断点是单列上下叠排、粘性可能盖住下面内容(任一选中图层命中)。
   * null = 父级读不到,不提示。
   */
  singleColumn: boolean | null
  disabled: boolean
  disabledHint?: string | null
  createVariableDisabled?: boolean
  createVariableDisabledHint?: string
  resolve?: (variableId: string) => number | null
  deletedVariableName?: (id: string) => string | null
  onBind: (variableId: string | null) => void
  onSetRaw: (px: number) => void
  onCreateVariable: (name: string, px: number) => void
  /** 算式提交:建一个值为该算式的 variable 并绑上 */
  onCreateExpressionVariable?: (name: string, value: ExprValue) => void
  onRestore: () => void
  onAdoptValue: (variableId: string, px: number) => void
  onSetVariableValue: (variableId: string, breakpointId: string, value: VariableValue | null) => void
}) {
  const { t } = useI18n()
  const property: FusedProperty = "sticky"

  // BRIEF B:absolute / fixed 的图层不能绑;多选只要有一个不在流里就整体置灰
  const { notInFlow, showTrapped } = stickySectionState(positions, trapped)
  // 路线图 B 段 2'':单列提示只提示、不自动关;和「不在流里」同时成立时只显示「不在流里」
  const showSingleColumn = stickySingleColumnHint(notInFlow, singleColumn)
  const unavailable = disabled || notInFlow

  return (
    <>
      {notInFlow && <p className="hint">{t("sticky.notInFlow")}</p>}
      {showTrapped && <p className="hint">{t("sticky.trapped")}</p>}
      {showSingleColumn && <p className="hint">{t("sticky.singleColumn")}</p>}
      <SlotGrid
        property={property}
        renderCell={cellSlot => {
          const view = computeSlotView(nodes, property, cellSlot, resolve)
          return (
            <SlotCell
              property={property}
              slot={cellSlot}
              view={view}
              variables={variables}
              breakpoints={breakpoints}
              breakpointId={breakpointId}
              selectionMixed={selectionMixed}
              doc={doc}
              disabled={unavailable}
              disabledHint={notInFlow ? t("sticky.notInFlow") : disabledHint}
              active
              className=""
              createVariableDisabled={createVariableDisabled}
              createVariableDisabledHint={createVariableDisabledHint}
              deletedVariableName={deletedVariableName}
              onBind={(_scope: BindScope, variableId) => onBind(variableId)}
              onSetRaw={onSetRaw}
              onRestore={onRestore}
              onAdoptValue={px => {
                if (view.variable) onAdoptValue(view.variable, px)
              }}
              onSetVariableValue={onSetVariableValue}
              onCreateVariable={(_scope, name, px) => onCreateVariable(name, px)}
              onCreateExpressionVariable={(_scope, name, value) =>
                onCreateExpressionVariable?.(name, value)
              }
            />
          )
        }}
      />
    </>
  )
}

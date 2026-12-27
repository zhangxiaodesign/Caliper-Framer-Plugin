/**
 * Layer 页的「网格」分区 —— 列数 / 列宽 / 最小列宽 / 行高。
 *
 * 复用现有分区 / 格子组件(CollapsibleHeader 由 LayerSection 提供、SlotCell、
 * VariablePickerList 在 SlotCell 的弹层里),不另造一套控件语言。
 *
 * 与其它属性不同的三点:
 * · 只对布局为 grid 的图层显示分区;BRIEF B。
 * · 只显示当前生效的分量;BRIEF C(列数总在,列宽 / 最小列宽 / 行高看类型)。
 * · 列数是整数、不带单位;宽高是像素数字。
 */

import type { FusedProperty } from "../core/cssValue.ts"
import { gridSectionSlots, type GridCanvas, type GridSlot } from "../core/grid.ts"
import { computeSlotView, type SelectedNode } from "../core/slotView.ts"
import type { DesignVariable, ExprValue, LogicalBreakpoint, VariableValue } from "../core/types.ts"
import type { MessageKey } from "./i18nDict.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import type { BindScope } from "./SlotCell.tsx"
import { SlotCell } from "./SlotCell.tsx"
import { LabeledSlotCell } from "./LabeledSlotCell.tsx"
import { useI18n } from "./useI18n.ts"

const SLOT_KEY: Record<GridSlot, MessageKey> = {
  columns: "grid.columns",
  columnWidth: "grid.columnWidth",
  columnMinWidth: "grid.columnMinWidth",
  rowHeight: "grid.rowHeight",
}

export function GridControl({
  nodes,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed = false,
  doc,
  grids,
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
  /** 选中图层各自的 grid 字段;空数组 = 没选中 */
  grids: readonly (GridCanvas | null)[]
  disabled: boolean
  disabledHint?: string | null
  createVariableDisabled?: boolean
  createVariableDisabledHint?: string
  resolve?: (variableId: string) => number | null
  deletedVariableName?: (id: string) => string | null
  onBind: (slot: GridSlot, variableId: string | null) => void
  onSetRaw: (slot: GridSlot, px: number) => void
  onCreateVariable: (slot: GridSlot, name: string, px: number) => void
  /** 算式提交:建一个值为该算式的 variable 并绑上 */
  onCreateExpressionVariable?: (slot: GridSlot, name: string, value: ExprValue) => void
  onRestore: () => void
  onAdoptValue: (variableId: string, px: number) => void
  onSetVariableValue: (variableId: string, breakpointId: string, value: VariableValue | null) => void
}) {
  const { t } = useI18n()
  const property: FusedProperty = "grid"
  const slots = gridSectionSlots(grids)

  return (
    <div className="box-row grid-row">
      {slots.map(cellSlot => {
        const view = computeSlotView(nodes, property, cellSlot, resolve)
        return (
          <LabeledSlotCell key={cellSlot} slotKey={cellSlot} label={t(SLOT_KEY[cellSlot])}>
            <SlotCell
              property={property}
              slot={cellSlot}
              view={view}
              variables={variables}
              breakpoints={breakpoints}
              breakpointId={breakpointId}
              selectionMixed={selectionMixed}
              doc={doc}
              disabled={disabled}
              disabledHint={disabledHint}
              active
              className=""
              // BRIEF D:列数显示整数不带单位,宽高按像素显示
              unit={cellSlot === "columns" ? undefined : "px"}
              createVariableDisabled={createVariableDisabled}
              createVariableDisabledHint={createVariableDisabledHint}
              deletedVariableName={deletedVariableName}
              onBind={(_scope: BindScope, variableId) => onBind(cellSlot, variableId)}
              onSetRaw={px => onSetRaw(cellSlot, px)}
              onRestore={onRestore}
              onAdoptValue={px => {
                if (view.variable) onAdoptValue(view.variable, px)
              }}
              onSetVariableValue={onSetVariableValue}
              onCreateVariable={(_scope, name, px) => onCreateVariable(cellSlot, name, px)}
              onCreateExpressionVariable={(_scope, name, value) =>
                onCreateExpressionVariable?.(cellSlot, name, value)
              }
            />
          </LabeledSlotCell>
        )
      })}
    </div>
  )
}

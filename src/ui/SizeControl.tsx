/**
 * Layer 页的「尺寸」分区 —— 宽 / 高 / 最大宽 / 最小宽 / 最大高 / 最小高(第 7 行)。
 *
 * 复用现有分区、格子与选值组件(CollapsibleHeader 由 LayerSection 提供、SlotCell、
 * VariablePickerList 在 SlotCell 的弹层里),不另造一套控件语言。
 *
 * 与其它属性不同的三点:
 * · 六个分量各是一个独立原生字段,互相没有联动,也没有统一 / 分别;
 * · 只接受 size 分类的 variable;
 * · 值可以带单位(50% / 2fr / 100vh),fit / fill 用文案,最大 / 最小宽高可以「关闭」。
 */

import type { FusedProperty } from "../core/cssValue.ts"
import { SIZE_SLOTS, type SizeSlot } from "../core/size.ts"
import { computeSlotView, type SelectedNode } from "../core/slotView.ts"
import type { DesignVariable, LogicalBreakpoint, VariableValue } from "../core/types.ts"
import type { MessageKey } from "./i18nDict.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import type { BindScope } from "./SlotCell.tsx"
import { SlotCell } from "./SlotCell.tsx"
import { LabeledSlotCell } from "./LabeledSlotCell.tsx"
import { useI18n } from "./useI18n.ts"

const SLOT_KEY: Record<SizeSlot, MessageKey> = {
  width: "size.width",
  height: "size.height",
  maxWidth: "size.maxWidth",
  minWidth: "size.minWidth",
  maxHeight: "size.maxHeight",
  minHeight: "size.minHeight",
}

/** 最大 / 最小宽高可以「关闭」(不限制);宽高本身不行(BRIEF B) */
function offAllowed(slot: SizeSlot): boolean {
  return slot !== "width" && slot !== "height"
}

export function SizeControl({
  nodes,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed = false,
  doc,
  disabled,
  disabledHint,
  createVariableDisabled = false,
  createVariableDisabledHint,
  resolve,
  deletedVariableName,
  onBind,
  onSetRaw,
  onCreateVariable,
  onRestore,
  onAdoptSizeValue,
  onSetVariableValue,
}: {
  nodes: readonly SelectedNode[]
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  breakpointId: string | null
  selectionMixed?: boolean
  doc: ResolveContext
  disabled: boolean
  disabledHint?: string | null
  createVariableDisabled?: boolean
  createVariableDisabledHint?: string
  resolve?: (variableId: string) => number | null
  deletedVariableName?: (id: string) => string | null
  onBind: (slot: SizeSlot, variableId: string | null) => void
  onSetRaw: (slot: SizeSlot, token: string) => void
  onCreateVariable: (slot: SizeSlot, name: string, token: string) => void
  onRestore: () => void
  onAdoptSizeValue: (variableId: string, token: string) => void
  onSetVariableValue: (variableId: string, breakpointId: string, value: VariableValue | null) => void
}) {
  const { t } = useI18n()
  const property: FusedProperty = "size"
  // 六个格子恒显示:尺寸分量没有「当前生效的类型」这一层(BRIEF D)
  const slots = SIZE_SLOTS

  return (
    <div className="box-row size-row">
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
              unit="size"
              sizeOffAllowed={offAllowed(cellSlot)}
              createVariableDisabled={createVariableDisabled}
              createVariableDisabledHint={createVariableDisabledHint}
              deletedVariableName={deletedVariableName}
              onBind={(_scope: BindScope, variableId) => onBind(cellSlot, variableId)}
              onSetRaw={() => {
                /* size 走 onSetSizeRaw */
              }}
              onSetSizeRaw={token => onSetRaw(cellSlot, token)}
              onRestore={onRestore}
              onAdoptValue={() => {
                /* size 走 onAdoptSizeValue */
              }}
              onAdoptSizeValue={(variableId, token) => onAdoptSizeValue(variableId, token)}
              onSetVariableValue={onSetVariableValue}
              onCreateVariable={() => {
                /* size 走 onCreateSizeVariable */
              }}
              onCreateSizeVariable={(_scope, name, token) => onCreateVariable(cellSlot, name, token)}
            />
          </LabeledSlotCell>
        )
      })}
    </div>
  )
}

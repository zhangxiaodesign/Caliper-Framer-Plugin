/**
 * Layer 页的「锚点」分区 —— 上 / 右 / 下 / 左四个格子(BRIEF E)。
 *
 * 复用现有分区、格子与选值组件(CollapsibleHeader 由 LayerSection 提供、SlotGrid、
 * SlotCell、VariablePickerList 在 SlotCell 的弹层里),不另造一套控件语言。
 *
 * 与其它属性不同的三点:
 * · 四条 pin 各是一个独立原生字段,互相没有联动,也没有统一 / 分别;
 * · 只接受 position 分类的 variable,值只能是像素;
 * · 只对绝对定位 / 固定定位的图层开放,其余置灰并说明原因。
 */

import type { FusedProperty } from "../core/cssValue.ts"
import { anchorSectionState } from "../core/anchor.ts"
import { computeSlotView, type SelectedNode } from "../core/slotView.ts"
import type { DesignVariable, ExprValue, LogicalBreakpoint, VariableValue } from "../core/types.ts"
import type { MessageKey } from "./i18nDict.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import type { BindScope } from "./SlotCell.tsx"
import { SlotCell } from "./SlotCell.tsx"
import { LabeledSlotCell } from "./LabeledSlotCell.tsx"
import { SlotGrid } from "./SlotGrid.tsx"
import { useI18n } from "./useI18n.ts"

const SLOT_KEY: Record<"top" | "right" | "bottom" | "left", MessageKey> = {
  top: "anchor.top",
  right: "anchor.right",
  bottom: "anchor.bottom",
  left: "anchor.left",
}

export function AnchorControl({
  nodes,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed = false,
  doc,
  positions,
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
  disabled: boolean
  disabledHint?: string | null
  createVariableDisabled?: boolean
  createVariableDisabledHint?: string
  resolve?: (variableId: string) => number | null
  deletedVariableName?: (id: string) => string | null
  onBind: (slot: "top" | "right" | "bottom" | "left", variableId: string | null) => void
  onSetRaw: (slot: "top" | "right" | "bottom" | "left", px: number) => void
  onCreateVariable: (slot: "top" | "right" | "bottom" | "left", name: string, px: number) => void
  /** 算式提交:建一个值为该算式的 variable 并绑上 */
  onCreateExpressionVariable?: (
    slot: "top" | "right" | "bottom" | "left",
    name: string,
    value: ExprValue
  ) => void
  onRestore: () => void
  onAdoptValue: (variableId: string, px: number) => void
  onSetVariableValue: (variableId: string, breakpointId: string, value: VariableValue | null) => void
}) {
  const { t } = useI18n()
  const property: FusedProperty = "anchor"

  // BRIEF B:relative / sticky 的图层不能绑;多选只要有一个不在绝对 / 固定定位就整体置灰
  const { notPositioned } = anchorSectionState(positions)
  const unavailable = disabled || notPositioned

  return (
    <>
      {notPositioned && <p className="hint">{t("anchor.notPositioned")}</p>}
      <SlotGrid
        property={property}
        renderCell={cellSlot => {
          const slot = cellSlot as "top" | "right" | "bottom" | "left"
          const view = computeSlotView(nodes, property, cellSlot, resolve)
          return (
            <LabeledSlotCell key={cellSlot} slotKey={cellSlot} label={t(SLOT_KEY[slot])}>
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
                disabledHint={notPositioned ? t("anchor.notPositioned") : disabledHint}
                active
                className=""
                createVariableDisabled={createVariableDisabled}
                createVariableDisabledHint={createVariableDisabledHint}
                deletedVariableName={deletedVariableName}
                onBind={(_scope: BindScope, variableId) => onBind(slot, variableId)}
                onSetRaw={px => onSetRaw(slot, px)}
                onRestore={onRestore}
                onAdoptValue={px => {
                  if (view.variable) onAdoptValue(view.variable, px)
                }}
                onSetVariableValue={onSetVariableValue}
                onCreateVariable={(_scope, name, px) => onCreateVariable(slot, name, px)}
                onCreateExpressionVariable={(_scope, name, value) =>
                  onCreateExpressionVariable?.(slot, name, value)
                }
              />
            </LabeledSlotCell>
          )
        }}
      />
    </>
  )
}

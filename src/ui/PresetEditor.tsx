/**
 * 预设编辑器 —— Preset 展开态里,每个 property 一节。
 *
 * 视觉复用 Layer 页的「分区头 + All/Sides chip + 方框控件九宫格」,但数据源是
 * preset.bindings(没有选中节点)。所以不能直接复用 BoxControl —— 它绑在
 * selected node 上,还带联动 / 偏离 / 手输数值这些节点概念,和预设无关。
 *
 * 这里保留「分格绑定 / 解绑 variable」这一件事,读法和 Layer 页一致:
 * - 分区头:三角 + 属性名 + 解析出的值摘要(↑T ↓B ←L →R / X · Y,同 propertySummary)
 * - All/Sides chip:「统一」= 中间格生效(整属性绑),「分别」= 四周格生效(逐格绑)
 * - 九宫格:每格显示绑定的 variable 名(蓝)或 —(灰),点开 picker 选 variable / 解绑;
 * 不生效的那一层置灰不可点(与 BoxControl 的 dim 一致)
 */

import { useRef, useState } from "react"

import { ALL_SLOTS, SLOTS, type FusedProperty, type Slot } from "../core/cssValue.ts"
import type { LinkGroups } from "../core/links.ts"
import { isVariableBinding, type Binding, type DesignVariable, type LogicalBreakpoint } from "../core/types.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import type { ModeMap } from "../core/modeStash.ts"
import { Popover } from "./Popover.tsx"
import { ConfirmDialog, UnbindConfirmDialog } from "./ConfirmDialog.tsx"
import { CellMarker } from "./CellMarker.tsx"
import { slotLinkDirection, type SlotLinkDirection } from "./slotLinkDirection.ts"
import { IconWarning, IconRemove } from "./Icons.tsx"
import { CollapsibleHeader } from "./CollapsibleHeader.tsx"
import { UnresolvedBanner } from "./UnresolvedBanner.tsx"
import { CellFitName } from "./SlotCell.tsx"
import { VariablePickerList } from "./VariablePickerList.tsx"
import { LinkChips, ModeSeg } from "./BoxControl.tsx"
import { SlotGrid } from "./SlotGrid.tsx"
import {
  presetCurrentMode,
  slotBinding,
} from "../core/presets.ts"
import { presetPropertyRead } from "./presetRows.ts"
import { useI18n } from "./useI18n.ts"

export function PresetPropertySection({
  property,
  label,
  open,
  onToggle,
  bindings,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed,
  driftedSlots,
  links,
  disabled = false,
  readOnlyTitle = null,
  /**
   * ui-full-audit P1-A #2:孤儿格子(绑的 variable 已删)查原名字 ——
   * 和 Layer 页 SlotCell 同一套(查不到才回落到「Deleted variable」)。
   */
  deletedVariableName,
  onBind,
  onSetValue,
  onToggleLink,
  /** 预设自己的 modes —— 存储状态,不从绑定推断 */
  modes,
  onModeChange,
  onRemoveProperty,
  doc,
}: {
  property: FusedProperty
  label: string
  open: boolean
  onToggle: () => void
  /** 该属性在预设里的绑定 */
  bindings: readonly Binding[]
  /** 该属性 category 下的可选 variable */
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 当前选中节点的逻辑断点 —— 解析绑定值用 */
  breakpointId: string | null
  /** 选区是否跨多个断点 —— picker 里不标「当前档」 */
  selectionMixed: boolean
  /** 当前 canvas 与 Preset 有效数值不一致的槽;只用于对应数值的琥珀标示 */
  driftedSlots: ReadonlySet<string>
  /** 预设里的联动关系(preset.links) */
  links: LinkGroups
  disabled?: boolean
  /** read-only 禁用原因(title) */
  readOnlyTitle?: string | null
  /** 按 id 查已删 variable 的原名字;查不到返回 null */
  deletedVariableName?: (id: string) => string | null
  /** 传 slot 列表:单格绑一个,传全部则整属性绑同一个 variable;variableId null = 解绑 */
  onBind: (slots: readonly Slot<FusedProperty>[], variableId: string | null) => void
  /** 把格子写成字面量(填数字)—— 与绑 variable 平级,在 picker 里切换 */
  onSetValue: (slots: readonly Slot<FusedProperty>[], value: number) => void
  /** 联动芯片开关 —— 和 Layer 页同一套 LinkChips 组件 */
  onToggleLink: (slots: string[], linked: boolean) => void
  /** 每个属性当前生效的是统一还是分别(存进 Preset 自己,见 core/presets.ts) */
  modes: ModeMap
  /** 切换统一/分别 —— 由 PresetRow 调用 switchPresetMode 写回预设 */
  onModeChange: (unified: boolean) => void
  /** − Remove property —— 移除该属性(搁置,可逆),由 PresetRow 接到 updatePreset */
  onRemoveProperty: () => void
  /** 第 3a 期:跟引用 / scale 用 */
  doc: ResolveContext
}) {
  const { t } = useI18n()
  const [removeOpen, setRemoveOpen] = useState(false)
  // All/Sides —— 和 Layer 页 BoxControl 同一套读法,而且模式是**存储状态**
  // (存在 Preset 自己的 modes 里),不再是从当前绑定推出的本地视图状态 ——
  // 否则 Sides→All 会把四个不同 variable 压成一个,切回 Sides 时那四个已经没了。
  // 老数据没有 modes 时按当前绑定推:全分量同 variable 落「统一」,混绑落「分别」。
  const unified = presetCurrentMode(modes, property, bindings) === "unified"

  // 摘要读法与 Layer 页共用,且跟着当前 All/Sides 走:All → all 24,Sides → 箭头
  const summary = presetPropertyRead(property, bindings, variables, breakpoints, breakpointId, unified, doc)

  return (
    <div className="preset-property" title={readOnlyTitle ?? undefined}>
      {/* 折叠头用共用组件(和 Layer / Preset 行 / Library 分组同一个) */}
      <CollapsibleHeader
        as="button"
        variant="preset-property"
        open={open}
        onToggle={onToggle}
        title={label}
        summary={summary}
        summaryTitle={summary}
      />

      {open && (
        <div className="preset-property-chips">
          {!unified && (
            <LinkChips
              property={property}
              links={links}
              disabled={disabled}
              onToggle={onToggleLink}
            />
          )}
          <ModeSeg unified={unified} disabled={disabled} onModeChange={onModeChange} />
        </div>
      )}

      {/* ui-full-audit P1-A #2:disabled / readOnlyTitle / 孤儿名必须透传到格子 ——
          之前只禁用了 LinkChips / ModeSeg / Remove,只读项目里用户仍能点开格子弹层编辑。 */}
      {open && (
        <PresetSlotGrid
          links={links}
          property={property}
          bindings={bindings}
          variables={variables}
          breakpoints={breakpoints}
          breakpointId={breakpointId}
          selectionMixed={selectionMixed}
          driftedSlots={driftedSlots}
          unified={unified}
          disabled={disabled}
          readOnlyTitle={readOnlyTitle}
          deletedVariableName={deletedVariableName}
          onBind={onBind}
          onSetValue={onSetValue}
          doc={doc}
        />
      )}

      {/* Removal stashes the property; adding it again restores its previous state. */}
      {open && (
        <button
          type="button"
          className="preset-remove-property"
          disabled={disabled}
          title={disabled ? (readOnlyTitle ?? t("preset.removePropertyHint")) : t("preset.removePropertyHint")}
          onClick={() => setRemoveOpen(true)}
        >
          <IconRemove width={14} height={14} />
          {t("preset.removeProperty")}
        </button>
      )}
      {removeOpen && (
        <ConfirmDialog
          title={t("preset.removeProperty") + " · " + label}
          body={t("preset.removePropertyHint")}
          cancelDefault
          onCancel={() => setRemoveOpen(false)}
          actions={[{
            label: t("preset.removeProperty"),
            kind: "danger",
            disabled,
            title: readOnlyTitle ?? undefined,
            onClick: () => { setRemoveOpen(false); onRemoveProperty() },
          }]}
        />
      )}
    </div>
  )
}

/** 统一格:全部分量同 variable 或**同字面量**才有确定绑定;混绑 / 未全绑为 null */
function unifiedBinding(
  bindings: readonly Binding[],
  property: FusedProperty
): Binding | null {
  const slots = SLOTS[property] as readonly string[]
  const bs = slots.map(s => slotBinding(bindings, s))
  if (bs.some(b => b === null)) return null
  const first = bs[0] as Binding
  const same = bs.every(b => {
    const bb = b as Binding
    if (isVariableBinding(bb) && isVariableBinding(first)) return bb.variable === first.variable
    if (!isVariableBinding(bb) && !isVariableBinding(first)) return bb.value === first.value
    return false
  })
  return same ? first : null
}

function PresetSlotGrid({
  links,
  property,
  bindings,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed,
  driftedSlots,
  unified,
  disabled,
  readOnlyTitle,
  deletedVariableName,
  onBind,
  onSetValue,
  doc,
}: {
  links: LinkGroups
  property: FusedProperty
  bindings: readonly Binding[]
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 当前选中节点的逻辑断点 —— 解析绑定值 / 阶梯标档用 */
  breakpointId: string | null
  selectionMixed: boolean
  driftedSlots: ReadonlySet<string>
  /** 统一 = 中间「全部」格生效;分别 = 四周格生效(与 BoxControl 一致) */
  unified: boolean
  disabled?: boolean
  readOnlyTitle?: string | null
  deletedVariableName?: (id: string) => string | null
  onBind: (slots: readonly Slot<FusedProperty>[], variableId: string | null) => void
  /** 把格子写成字面量 */
  onSetValue: (slots: readonly Slot<FusedProperty>[], value: number) => void
  /** 第 3a 期:跟引用 / scale 用 */
  doc: ResolveContext
}) {
  const allBinding = unifiedBinding(bindings, property)

  // 九宫格布局与 Layer 页共用 SlotGrid —— 每格的内容自己画,摆位两边一致
  return (
    <SlotGrid
      property={property}
      renderCell={(slot, extraClass, axis) => {
        const isAll = slot === ALL_SLOTS
        const binding = isAll ? allBinding : slotBinding(bindings, slot)
        const targets = isAll
          ? (SLOTS[property] as readonly Slot<FusedProperty>[])
          : ([slot] as Slot<FusedProperty>[])
        return (
          <PresetSlotCell
            property={property}
            slots={targets}
            binding={binding}
            variables={variables}
            breakpoints={breakpoints}
            breakpointId={breakpointId}
            selectionMixed={selectionMixed}
            driftedSlots={driftedSlots}
            onBind={onBind}
            onSetValue={onSetValue}
            doc={doc}
            className={extraClass}
            axis={axis}
            linkDirection={slotLinkDirection(links, property, slot)}
            disabled={disabled}
            readOnlyTitle={readOnlyTitle}
            deletedVariableName={deletedVariableName}
            active={isAll ? unified : !unified}
          />
        )
      }}
    />
  )
}

function PresetSlotCell({
  property,
  slots,
  binding,
  variables,
  breakpoints,
  breakpointId,
  selectionMixed,
  driftedSlots,
  onBind,
  onSetValue,
  doc,
  className = "",
  axis,
  linkDirection,
  disabled = false,
  readOnlyTitle = null,
  deletedVariableName,
  active,
}: {
  property: FusedProperty
  /** 这格代表的分量:单格一个,「统一」格是全部 */
  slots: readonly Slot<FusedProperty>[]
  /** 这格当前的绑定:variable 引用 / 字面量 / null(未绑) */
  binding: Binding | null
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 当前选中节点的逻辑断点 —— 阶梯标档 / 详情条提示用 */
  breakpointId: string | null
  selectionMixed: boolean
  driftedSlots: ReadonlySet<string>
  /** 选 variable / 解绑 */
  onBind: (slots: readonly Slot<FusedProperty>[], variableId: string | null) => void
  /** 填数字 → 写成字面量槽 */
  onSetValue: (slots: readonly Slot<FusedProperty>[], value: number) => void
  /** 第 3a 期:跟引用 / scale 用 */
  doc: ResolveContext
  className?: string
  axis?: string
  linkDirection?: SlotLinkDirection
  /** read-only / 无写库权限 —— 整格不可点(和 Layer 页 SlotCell 同一判据) */
  disabled?: boolean
  /** 禁用原因(title),优先于格子的普通提示 */
  readOnlyTitle?: string | null
  /** 孤儿格子查已删 variable 的原名字 */
  deletedVariableName?: (id: string) => string | null
  /** 当前模式(统一/分别)下这格是否是生效层 —— 不生效的置灰、不可点 */
  active: boolean
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [unbindOpen, setUnbindOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  // 两种槽位 —— variable 引用显示 variable 名(蓝底);字面量显示数字,
  // 复用格子已有的「未绑定但有值」读法(灰字数字),不发明第三种视觉。
  const variable = binding !== null && isVariableBinding(binding) ? binding.variable : null
  const literal = binding !== null && !isVariableBinding(binding) ? binding.value : null
  const [raw, setRaw] = useState(literal !== null ? String(literal) : "")
  // 点了某个决定项(绑 variable / 解绑 / 填数字)时置位 —— 关弹层时不再把输入框的数字落下去
  const pickedRef = useRef(false)
  const rawEditedRef = useRef(false)

  const boundVariableObj = variable !== null ? variables.find(t => t.id === variable) : undefined
  const unresolved = variable !== null && boundVariableObj === undefined
  // 没有任何值 = 灰字「—」(和 SlotCell 的 empty 同一个读法)
  const empty = binding === null
  // ui-full-audit P1-A #2:孤儿态对齐 Layer 页 SlotCell —— 显示退休名单里的原名字,
  // 之前直接裸一个 variable id(既不可读、也没 .cell-deleted-name 的删除线 + ellipsis)。
  const deletedLabel = unresolved
    ? (deletedVariableName?.(variable as string) ?? t("cell.deletedVariable"))
    : null
  // 不生效的那一层(All 下的四边 / Each 下的中间)要说清怎么启用
  const inactiveHint = !active
    ? slots.length > 1
      ? t("box.allDisabledHint")
      : t("box.eachDisabledHint")
    : undefined
  // 禁用态优先说「为什么用不了」;read-only 的原因压过模式提示
  const disabledHint = readOnlyTitle ?? inactiveHint
  const face = boundVariableObj
    ? boundVariableObj.name
    : unresolved
      ? deletedLabel
      : literal !== null
        ? String(literal)
        : "—"
  /** 整格禁用 = 不生效那一层,或 read-only / 无写库权限 */
  const cellDisabled = disabled || !active

  /** 保住输入框焦点 —— 否则 blur 会抢在 click 前面把弹层关掉 */
  const keepFocus = (e: React.MouseEvent) => e.preventDefault()

  const commitRaw = () => {
    const n = Number(raw)
    if (rawEditedRef.current && raw.trim() !== "" && Number.isFinite(n) && n !== literal) {
      rawEditedRef.current = false
      pickedRef.current = true
      onSetValue(slots, n)
    }
  }


  return (
    <div className={`slot-cell ${className}`}>
      {/* disabled 的 button 不派发 mouseover —— 外层 span 承载 tooltip */}
      <span
        className="cell-disabled-wrap"
        title={disabledHint ?? undefined}
      >
        <button
          ref={trigger}
          className={[
            "cell-face",
            axis || linkDirection ? "has-marker" : "",
            variable !== null && boundVariableObj ? "bound" : "",
            unresolved ? "unresolved" : "",
            empty ? "empty" : "",
            active && slots.some(slot => driftedSlots.has(`${property}:${slot}`))
              ? "drifted"
              : "",
            active ? "" : "dim",
          ]
            .filter(Boolean)
            .join(" ")}
          disabled={cellDisabled}
          onClick={() => {
            if (cellDisabled) return
            if (!open) {
              setRaw(literal !== null ? String(literal) : "")
              rawEditedRef.current = false
              pickedRef.current = false
            }
            setOpen(v => !v)
          }}
          title={
            [
              unresolved
                ? t("cell.deleted", { name: deletedLabel ?? "variable" })
                : boundVariableObj
                  ? t("cell.bound", { name: boundVariableObj.name })
                  : literal !== null
                    ? `${t("cell.unbound")} · ${String(literal)}`
                    : t("cell.unbound"),
              active && !cellDisabled && slots.some(slot => driftedSlots.has(`${property}:${slot}`))
                ? t("preset.slotDifferenceHint")
                : null,
            ].filter(Boolean).join(". ")
          }
        >
          {/* 孤儿态和 Layer 页同一个 .cell-deleted-name(删除线 + ellipsis) */}
          {unresolved ? (
            <>
              <span className="cell-deleted-name">{deletedLabel}</span>
              <IconWarning width={12} height={12} />
            </>
          ) : boundVariableObj ? (
            /* 长名截头留尾,和 Layer 页格子同一个 CellFitName */
            <CellFitName name={boundVariableObj.name} anchorRef={trigger} />
          ) : (
            <CellFitName name={String(face)} anchorRef={trigger} />
          )}
          <CellMarker axis={axis} linkDirection={linkDirection} />
        </button>
      </span>

      {open && (
        <Popover anchor={trigger} onClose={() => { if (!pickedRef.current) commitRaw(); setOpen(false); setUnbindOpen(false) }} className="slot-picker">
          {unbindOpen && (
            <UnbindConfirmDialog
              disabled={!active}
              onCancel={() => setUnbindOpen(false)}
              onConfirm={() => {
                pickedRef.current = true
                onBind(slots, null)
                setUnbindOpen(false)
                setOpen(false)
              }}
            />
          )}
          {/* 3.6(1):顶部固定一条 —— 和 SlotCell 共用同一个组件 */}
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
                  {t("picker.unbind")}
                </button>
              }
            />
          )}

          {/* 数字槽 —— 复用 SlotCell 的 picker-raw 读法,在 variable 与数字间切换 */}
          <label className="picker-raw">
            <span>{t("picker.value")}</span>
            <input
              className="picker-raw-input"
              type="number"
              autoFocus
              value={raw}
              onChange={e => { rawEditedRef.current = true; setRaw(e.target.value) }}
              onKeyDown={e => {
                if (e.key === "Enter") {
                  commitRaw()
                  setOpen(false)
                }
                // ui-full-audit P1-A #4:Escape = 取消,不提交 ——
                // 之前按 Escape 竟然把未确认的数字写进预设。
                if (e.key === "Escape") {
                  pickedRef.current = true
                  setOpen(false)
                }
              }}
              // 只提交、不关闭 —— 关闭交给外部点击处理
              onBlur={commitRaw}
            />
          </label>

          <div className="picker-sep" />

          {/* variable 列表 + 贴着行弹出的断点详情卡(取代旧的底部共享详情条);
              Preset 侧只读,不传 onSetValue,断点值不在预设里就地编辑。 */}
          <VariablePickerList
            variables={variables}
            breakpoints={breakpoints}
            breakpointId={breakpointId}
            selectionMixed={selectionMixed}
            boundId={variable}
            doc={doc}
            onSelect={tokenId => {
              pickedRef.current = true
              onBind(slots, tokenId)
              setOpen(false)
            }}
          >
            {!unresolved && (
              <button
                className={`picker-item ${binding === null ? "on" : ""}`}
                onMouseDown={keepFocus}
                onClick={() => {
                  if (variable !== null) setUnbindOpen(true)
                  else { pickedRef.current = true; setOpen(false) }
                }}
              >
                {t("picker.unbind")}
              </button>
            )}

            {variables.length === 0 && <div className="picker-empty">{t("picker.noVariables")}</div>}
          </VariablePickerList>
        </Popover>
      )}
    </div>
  )
}

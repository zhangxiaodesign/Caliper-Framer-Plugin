/**
 * 方框控件 —— 按物理位置排列各分量,替代原来的一堆下拉框。
 *
 * **布局是恒定的**:四周的分量格 + 正中间的「统一」格,始终都在。
 * 「统一 / 分别」只切换**哪一层是生效的**(另一层置灰但仍可见),
 * 不改变界面结构 —— 结构一变,眼睛就得重新找位置。
 *
 * 一个组件覆盖三种形态:
 * padding 四边(上右下左)+ 中间
 * borderRadius 四角(左上/右上/右下/左下)+ 中间
 * gap 两向(水平/垂直)+ 中间
 */

import { ALL_SLOTS, type FusedProperty, type SlotRef } from "../core/cssValue.ts"
import { isLinked, type LinkGroups } from "../core/links.ts"
import type { BoxMode } from "../core/modeStash.ts"
import { computeSlotView, type SelectedNode } from "../core/slotView.ts"
import type { DesignVariable, ExprValue, LogicalBreakpoint, VariableValue } from "../core/types.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import type { MessageKey } from "./i18nDict.ts"
import { IconLinkHoriz, IconLinkVert } from "./Icons.tsx"
import { slotLinkDirection } from "./slotLinkDirection.ts"
import { SlotGrid } from "./SlotGrid.tsx"
import { SegmentedControl } from "./SegmentedControl.tsx"
import { useI18n } from "./useI18n.ts"
import { SlotCell, type BindScope } from "./SlotCell.tsx"

export interface BoxControlProps {
  property: FusedProperty
  label: string
  nodes: readonly SelectedNode[]
  /** 该属性 category 下可选的 variable */
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 当前节点所属的逻辑断点 —— 新建 variable 时把值写在这一档 */
  breakpointId: string | null
  /** 选区是否跨多个断点 —— picker 里不标「当前档」 */
  selectionMixed?: boolean
  disabled: boolean
  onBind: (slot: SlotRef<FusedProperty>, scope: BindScope, variableId: string | null) => void
  onSetRaw: (slot: SlotRef<FusedProperty>, px: number) => void
  onCreateVariable: (slot: SlotRef<FusedProperty>, scope: BindScope, name: string, px: number) => void
  /** 算式提交:建一个值为该算式的 variable 并绑上 */
  onCreateExpressionVariable?: (
    slot: SlotRef<FusedProperty>,
    scope: BindScope,
    name: string,
    value: ExprValue
  ) => void
  /** 圆角整体值(px 或 `50%`)—— 只有统一模式的中间格会给 */
  onSetRadiusRaw?: (slot: SlotRef<FusedProperty>, token: string) => void
  onCreateRadiusVariable?: (
    slot: SlotRef<FusedProperty>,
    scope: BindScope,
    name: string,
    token: string
  ) => void
  /** 偏离时:把画布值改回 variable 该有的值 */
  onRestore: () => void
  /** 偏离时:把画布上的新值写回 variable */
  onAdoptValue: (variableId: string, px: number) => void
  /** 断点详情条就地编辑 —— 改某个 variable 在某个断点下的值 */
  onSetVariableValue: (variableId: string, breakpointId: string, value: VariableValue | null) => void
  /** 检测偏离用 —— 给 variable id 返回它当前该有的 px 值 */
  resolve: (variableId: string) => number | null
  /** 非 null 时整块置灰,并把原因显示在标题旁 */
  unavailableReason?: string | null
  /** 项目级禁用(只读等)时给禁用格子的 tooltip 原因 —— 复用 readOnlyTitle */
  disabledReason?: string | null
  /** 嵌入 LayerSection 时不渲染自己的标题行(标题与 All/Sides 由分区折叠头承担)。
      默认 false —— 分栏标题只出现一次。 */
  showLabel?: boolean
  /** 完全不渲染标题行(标题、分段控件、联动芯片都由上层放到分区折叠头里) */
  headless?: boolean
  /** 切换统一/分别时把值按对应形式重写,让 Framer 的同名开关跟着动 */
  onModeChange?: (unified: boolean) => void
  /** 当前生效的是统一还是分别。**存储状态**,不从值推断 */
  mode: BoxMode
  /** 当前的联动关系 —— 外显成芯片开关 */
  links: LinkGroups
  onToggleLink: (slots: string[], linked: boolean) => void
  /** 孤儿格子显示退休名单里的原名字 */
  deletedVariableName?: (id: string) => string | null
  /** 「把当前值存成 variable」需要库权限 —— 单独置灰这一个入口 */
  createVariableDisabled?: boolean
  createVariableDisabledHint?: string
  /** 第 3a 期:跟引用 / scale 用(格子 tooltip、picker 阶梯、详情卡) */
  doc: ResolveContext
}

export function BoxControl(props: BoxControlProps) {
  const { t } = useI18n()
  const { property, label, nodes, showLabel = false, headless = false } = props

  // 模式来自**存储的状态**,不再从值推断 ——
  // 否则在「分别」下把四个值填成一样会跳回「统一」,而且两组值互相覆盖。
  const unified = props.mode !== "individual"

  const cell = (slot: SlotRef<FusedProperty>, extraClass = "", axis?: string) => {
    const view = computeSlotView(nodes, property, slot, props.resolve)
    const active = slot === ALL_SLOTS ? unified : !unified
    // 禁用态必须说清「怎样才能启用」。
    // · 项目级禁用(只读等)→ 用 disabledReason(readOnlyTitle)
    // · 只是「不生效的那一层」(All 下的四边 / Each 下的中间)→ 告诉用户切模式
    const inactive = !active
    const disabledHint = props.disabled
      ? (props.disabledReason ?? undefined)
      : inactive
        ? slot === ALL_SLOTS
          ? t("box.allDisabledHint")
          : t("box.eachDisabledHint")
        : undefined
    return (
      <SlotCell
        property={property}
        slot={slot}
        className={extraClass}
        linkDirection={slotLinkDirection(props.links, property, slot)}
        axis={axis}
        view={view}
        variables={props.variables}
        breakpoints={props.breakpoints}
        breakpointId={props.breakpointId}
        selectionMixed={props.selectionMixed}
        // 只有生效的那一层可点 —— 和 Framer 一致:切到「分别」时中间那格就不该能改了。
        // 这样也就不会出现「点了中间结果四角被改掉」的困惑。
        disabled={props.disabled || !active}
        disabledHint={disabledHint}
        active={active}
        onBind={(scope, variableId) => props.onBind(slot, scope, variableId)}
        onSetRaw={px => props.onSetRaw(slot, px)}
        onCreateVariable={(scope, name, px) => props.onCreateVariable(slot, scope, name, px)}
        onCreateExpressionVariable={(scope, name, value) =>
          props.onCreateExpressionVariable?.(slot, scope, name, value)
        }
        // 路线图 4a:圆角百分比只能整体写 —— 只有统一模式的中间格接受 `50%`
        radiusWhole={property === "borderRadius" && slot === ALL_SLOTS}
        onSetRadiusRaw={token => props.onSetRadiusRaw?.(slot, token)}
        onCreateRadiusVariable={(scope, name, token) =>
          props.onCreateRadiusVariable?.(slot, scope, name, token)
        }
        onRestore={props.onRestore}
        onAdoptValue={px => view.variable && props.onAdoptValue(view.variable, px)}
        onSetVariableValue={props.onSetVariableValue}
        deletedVariableName={props.deletedVariableName}
        createVariableDisabled={props.createVariableDisabled}
        createVariableDisabledHint={props.createVariableDisabledHint}
        doc={props.doc}
      />
    )
  }

  const off = props.unavailableReason != null

  return (
    <div className={`box-control ${off ? "unavailable" : ""} ${headless ? "headless" : ""}`}>
      {!headless && (
        <div className="box-head">
          {showLabel && (
            <span>
              {label}
              {off && <em className="why"> · {props.unavailableReason}</em>}
            </span>
          )}
          {/* 联动开关只在「分别」下有意义 —— 统一模式下四个分量本来就是一个值 */}
          {!off && !unified && (
            <LinkChips
              property={property}
              links={props.links}
              disabled={props.disabled}
              onToggle={props.onToggleLink}
            />
          )}

          {!off && (
            <ModeSeg
              unified={unified}
              disabled={props.disabled}
              onModeChange={props.onModeChange}
            />
          )}
        </div>
      )}

      {/* 九宫格布局 —— 与预设编辑器共用 SlotGrid,布局改一处两边一起变 */}
      <SlotGrid property={property} renderCell={cell} />
    </div>
  )
}

/**
 * All / Sides 分段控件 —— 独立成组件,分区折叠头与 BoxControl 都能复用。
 * 纯 UI 开关:在「分别」下把四个值填成一样也不会跳回「统一」。
 */
export function ModeSeg({
  unified,
  disabled,
  onModeChange,
}: {
  unified: boolean
  disabled?: boolean
  onModeChange?: (unified: boolean) => void
}) {
  const { t } = useI18n()
  return (
    // #8:组名要说这个组**管什么**(这个属性用统一还是分别),
    // 不许重复组里两个选项的可见文案,也不许用硬编码 " / " 拼两条 i18n
    <SegmentedControl
      aria-label={t("box.modeGroup")}
      value={unified ? "unified" : "individual"}
      disabled={disabled}
      onChange={next => onModeChange?.(next === "unified")}
      options={[
        { value: "unified", label: t("box.unified"), title: t("box.unifiedHint") },
        { value: "individual", label: t("box.individual"), title: t("box.individualHint") },
      ]}
    />
  )
}

/**
 * 联动开关芯片,放在 All/Sides 左边。
 *
 * 每个属性能联动的「对」不同(用户 2026-08-13 ):
 * padding 左右 ↔ + 上下 ↕ 两枚(最常见的两类同步)
 * gap 无 —— All 模式本身就是 X、Y 两轴同值,再给芯片是重复
 * radius 无 —— 对角同步场景少,需要时复制粘贴即可
 */
const LINK_PAIRS: Record<
  FusedProperty,
  { slots: [string, string]; vert: boolean; label: MessageKey }[]
> = {
  padding: [
    { slots: ["left", "right"], vert: false, label: "box.pairH" },
    { slots: ["top", "bottom"], vert: true, label: "box.pairV" },
  ],
  gap: [],
  borderRadius: [],
  sticky: [],
  grid: [],
  size: [],
  anchor: [],
}

export function LinkChips({
  property,
  links,
  disabled,
  onToggle,
}: {
  property: FusedProperty
  links: LinkGroups
  disabled: boolean
  onToggle: (slots: string[], linked: boolean) => void
}) {
  const { t } = useI18n()
  const pairs = LINK_PAIRS[property]
  if (pairs.length === 0) return null

  return (
    <div className="link-chips">
      {pairs.map(({ slots, vert, label }) => {
        const on = isLinked(links, property, slots)
        const what = t(label)
        return (
          <button
            key={slots.join("+")}
            className={`chip ${on ? "on" : ""}`}
            disabled={disabled}
            title={on ? t("box.linkedOn", { what }) : t("box.linkedOff", { what })}
            onClick={() => onToggle(slots, !on)}
          >
            {vert ? <IconLinkVert width={14} height={14} /> : <IconLinkHoriz width={14} height={14} />}
          </button>
        )
      })}
    </div>
  )
}

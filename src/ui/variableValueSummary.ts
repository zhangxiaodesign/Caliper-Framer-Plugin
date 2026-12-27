import { widestFirst } from "../core/breakpoints.ts"
import {
  ANY_BREAKPOINT,
  resolveVariableValue,
  type DesignVariable,
  type LogicalBreakpoint,
} from "../core/types.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "../core/valueModel.ts"

/** 解析一个断点下的数字;没有文档上下文时退回旧的纯数字读法 */
function valueAt(
  variable: DesignVariable,
  breakpointId: string | null,
  breakpoints: readonly LogicalBreakpoint[],
  doc?: ResolveContext | null
): number | null {
  if (!doc) return resolveVariableValue(variable, breakpointId, breakpoints)
  return resolvedNumber(resolveVariable(doc, variable, breakpointId))
}

/**
 * Library 列表的「值列」—— 只列**真正定义了值**的断点,继承来的不显示。
 *
 * 原来 picker 里的 variableValueSummary(整串 `80·48·24`)已被
 * effectiveLadder 取代 —— 它不知道「哪个数是哪一档」。
 *
 * - 只写了 `"*"` → 单个数字
 * - 定义了多个断点 → 按 LogicalBreakpoint.order 从宽到窄,如 `80 · 48 · 24`
 * - 超过 3 个 → 前 2 个 + `…`,完整映射交给 hover tip
 */
export interface ValueColumn {
  text: string
  tip?: string
}

export function variableValueColumn(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[],
  /** 第 3a 期:跟引用 / scale 时需要文档;不传按旧的纯数字读法 */
  doc?: ResolveContext | null
): ValueColumn {
  // 同一判据:主断点把 `*` 当自家的值 —— breakpointValues() 已经这么算,
  // 值列不许另算一套,否则 { "*": 24, tablet: 30 } 的行只显示 30,把 24 吞掉。
  const defined = widestFirst(breakpoints)
    .filter(
      bp =>
        variable.values[bp.id] !== undefined ||
        (bp.isPrimary && variable.values[ANY_BREAKPOINT] !== undefined)
    )
    .map(bp => ({ bp, value: valueAt(variable, bp.id, breakpoints, doc) }))

  // 只有主断点靠 `*` 拿到值、别的档一个都没写 → 仍然是单个数字,
  // 不制造 "Desktop 16" 这种假精度(锁在既有测试「只写了 * → 单个数字」里)。
  if (
    defined.length === 0 ||
    (defined.length === 1 && variable.values[defined[0].bp.id] === undefined)
  ) {
    const primary = breakpoints.find(b => b.isPrimary)
    const v = valueAt(variable, primary?.id ?? null, breakpoints, doc)
    return v === null ? { text: "—" } : { text: String(v) }
  }
  // tip 从「>3 档才有」改成恒有 —— 两种读法随时能对上,零视觉改动
  const text = (value: number | null) => (value === null ? "—" : String(value))
  return {
    text: defined.length <= 3
      ? defined.map(e => text(e.value)).join(" · ")
      : defined.slice(0, 2).map(e => text(e.value)).join(" · ") + " · …",
    tip: defined.map(e => `${e.bp.name} ${text(e.value)}`).join(" · "),
  }
}

// ─────────────────────────────────────────────────────────────
// 断点呈现 P0 的共用数据层
// effectiveLadder 生效阶梯(每档一位、当前档标记)—— 场景 ①③
// breakpointValues 详情条的数据源(全档解析,区分写过/继承)
// breakpointDetailText 详情条字符串格式(从 variableValueColumn().tip 抽出共用)
// 渲染组件在 ui/breakpointValues.tsx(SlotCell / PresetSlotCell / PresetVariablePicker 三处引用)
// ─────────────────────────────────────────────────────────────

/** 某个 variable 在**全部**逻辑断点下的解析结果,从宽到窄。 */
export interface BpValue {
  bp: LogicalBreakpoint
  value: number | null
  /** 这一档是不是自己写过值(不是继承来的) */
  own: boolean
}

export function breakpointValues(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[],
  /** 第 3a 期:跟引用 / scale 时需要文档;不传按旧的纯数字读法 */
  doc?: ResolveContext | null
): BpValue[] {
  return widestFirst(breakpoints).map(bp => ({
    bp,
    value: valueAt(variable, bp.id, breakpoints, doc),
    // 主断点把 `*` 当自家的值 —— 没有单独写 primaryId 但 `*` 有值,
    // 这一档也算「自有」(显示设定态,继承的数字只该出现在次级档)。
    own:
      variable.values[bp.id] !== undefined ||
      (bp.isPrimary && variable.values[ANY_BREAKPOINT] !== undefined),
  }))
}

/** 详情条 / 格子 title 用的字符串:`Desktop 80 · Tablet 48 · Phone 24`(全档) */
export function breakpointDetailText(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[],
  doc?: ResolveContext | null
): string {
  return breakpointValues(variable, breakpoints, doc)
    .map(v => `${v.bp.name} ${v.value === null ? "—" : v.value}`)
    .join(" · ")
}

export type LadderItem =
  | { kind: "value"; bp: LogicalBreakpoint; value: number | null; current: boolean; own: boolean }
  | { kind: "ellipsis" }

export interface EffectiveLadder {
  /** 全档同值(含全 null)→ 单个数字,不制造噪音 */
  single: { value: number | null; bp: LogicalBreakpoint } | null
  /** 逐档条目(含 … 占位);single 非空时为空 */
  items: LadderItem[]
}

/**
 * 生效阶梯:
 * - 位置完整:几个逻辑断点就有几位,从宽到窄,继承来的照常占位显示
 * - 全档同值 → 一个数(现状规则保留)
 * - 当前档 = opacity 1 + weight 600(渲染层处理);currentBreakpointId 传 null = 不标
 * - 超过 4 档:以当前档为中心取 3 档,两端补 …,当前档恒可见
 * - 解析不出 → "—"
 */
export function effectiveLadder(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[],
  currentBreakpointId: string | null,
  doc?: ResolveContext | null
): EffectiveLadder {
  const all = breakpointValues(variable, breakpoints, doc)
  if (all.length === 0) return { single: null, items: [] }

  const firstValue = all[0].value
  if (all.every(v => v.value === firstValue)) {
    return { single: { value: firstValue, bp: all[0].bp }, items: [] }
  }

  const n = all.length
  const currentIdx = currentBreakpointId === null
    ? -1
    : all.findIndex(v => v.bp.id === currentBreakpointId)

  let idxs: number[]
  if (n <= 4) {
    idxs = all.map((_, i) => i)
  } else if (currentIdx <= 0) {
    idxs = [0, 1, n - 1]
  } else if (currentIdx >= n - 1) {
    idxs = [0, n - 2, n - 1]
  } else {
    idxs = [currentIdx - 1, currentIdx, currentIdx + 1]
  }

  const items: LadderItem[] = []
  for (let i = 0; i < idxs.length; i++) {
    const idx = idxs[i]
    if (i === 0 && idx > 0) items.push({ kind: "ellipsis" })
    else if (i > 0 && idx - idxs[i - 1] > 1) items.push({ kind: "ellipsis" })
    items.push({
      kind: "value",
      bp: all[idx].bp,
      value: all[idx].value,
      current: currentBreakpointId !== null && all[idx].bp.id === currentBreakpointId,
      own: all[idx].own,
    })
    if (i === idxs.length - 1 && idx < n - 1) items.push({ kind: "ellipsis" })
  }
  return { single: null, items }
}

/** 断点详情条的选区状态 —— 由上层把 `selectionBreakpoint()` 的结果传下来 */
export interface DetailSelection {
  /** 唯一断点 id;null = 没选中 / 不在响应式页 / 跨断点 */
  id: string | null
  /** 跨断点 —— 不许默认当某一档 */
  mixed: boolean
}

/**
 * 三处 picker 共用的「当前断点」推导 —— 不许各写一份(设计提案 )
 */
export function detailSelectionInfo(
  breakpointId: string | null,
  selectionMixed: boolean,
  breakpoints: readonly LogicalBreakpoint[]
) {
  const primaryId = breakpoints.find(b => b.isPrimary)?.id ?? null
  return {
    /** 阶梯标哪一档:跨断点不标;没选中/没断点 → 主断点 */
    ladderCurrentId: selectionMixed ? null : (breakpointId ?? primaryId),
    selection: { id: breakpointId, mixed: selectionMixed } as DetailSelection,
    /** 没绑也没高亮时详情条显示的断点名 */
    fallbackBpName:
      breakpoints.find(b => b.id === (breakpointId ?? primaryId))?.name ??
      breakpoints.find(b => b.isPrimary)?.name ??
      null,
  }
}

/** 只强调当前绑定在明确选中断点上的冲突；预览其他变量不继承警告。 */
export function conflictingBreakpointId(
  variable: DesignVariable | null,
  boundId: string | null,
  selection: DetailSelection,
  drifted: boolean,
  breakpoints: readonly LogicalBreakpoint[]
): string | null {
  if (!drifted || !variable || variable.id !== boundId || selection.mixed || selection.id === null) return null
  return breakpoints.some(bp => bp.id === selection.id) ? selection.id : null
}

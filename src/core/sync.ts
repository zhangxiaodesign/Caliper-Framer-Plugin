/**
 * 同步:把绑定 + variable 值算成「该给这个节点写什么属性」。
 *
 * 纯函数,不 import framer —— 这样才测得动。
 * 适配层拿到结果后调一次 setAttributes。
 */

import {
  applyPatch,
  type FusedProperty,
  type SlotRef,
} from "./cssValue.ts"
import { STICKY_OFF, stickyValueFromPx } from "./sticky.ts"
import {
  anchorBindableAt,
  anchorCanvasValue,
  anchorWriteValue,
  isAnchorSlot,
  type AnchorCanvas,
  type AnchorSlot,
} from "./anchor.ts"
import {
  gridAttributes,
  gridCanvasValue,
  isGridNumber,
  isGridSlot,
  isPositiveInteger,
  type GridCanvas,
  type GridSlot,
} from "./grid.ts"
import {
  SIZE_FIELD,
  isSizeSlot,
  sizeAllows,
  sizeAllowsOff,
  sizeCanvasMatches,
  sizeCanvasValue,
  sizeOffBlockedOnCopy,
  sizeWriteValue,
  type SizeCanvas,
  type SizeSlot,
} from "./size.ts"
import {
  radiusTargetFromLength,
  radiusWriteFor,
  type RadiusTarget,
} from "./radius.ts"
import { isVariableBinding, type Binding } from "./types.ts"
import { resolvedLength, type VariableResolution } from "./valueModel.ts"

/**
 * 从节点上读到的当前值。
 *
 * grid 的四个分量各是一个独立原生数字字段,不是一条字符串,所以单独放在
 * `gridState` 里(`values.grid` 不使用)。
 */
export type CurrentValues = Partial<Record<FusedProperty, string | null>> & {
  gridState?: GridCanvas | null
  /** 六个尺寸字段 + 父级布局(Fill 写法要用) */
  sizeState?: SizeCanvas | null
  /** 这个图层是断点副本吗(副本上的「关闭」写 null 会变成继承主图层) */
  sizeIsCopy?: boolean
  /** 副本对应的主图层尺寸字段(副本「关闭」判定用;主图层自己不需要) */
  sizePrimary?: SizeCanvas | null
  /** 四条 pin 的规范值(anchor;各是一个独立原生字段) */
  anchorState?: AnchorCanvas | null
  /** 原生 position —— 锚点只对绝对定位 / 固定定位开放(BRIEF B) */
  anchorPosition?: string | null
}

/**
 * 要写回节点的属性(只包含真正有变化的)。
 *
 * sticky 例外:它写的是 `position` + `top` 两条原生属性,不是一条融合字符串。
 * 值用 core/sticky.ts 的规范值(`"12px"` / `"off"`)描述,由适配层拆成属性。
 */
export type NodeUpdate = Partial<Record<FusedProperty, string>> & {
  position?: "sticky" | "relative"
  /** sticky 的偏移;anchor.top 也写这个字段(撤销「恢复继承」时可为 null) */
  top?: string | null
  /** grid 的四个原生数字字段 —— 只写有变化的那几个,类型字段一律不动 */
  gridColumnCount?: number
  gridColumnWidth?: number
  gridColumnMinWidth?: number
  gridRowHeight?: number
  /**
   * size 的六个原生字符串字段 —— 只写有变化的那几个。
   * null = 「关闭」(不限制),只在主图层上写(见 core/size.ts 的文件头)。
   */
  width?: string | null
  height?: string | null
  maxWidth?: string | null
  minWidth?: string | null
  maxHeight?: string | null
  minHeight?: string | null
  /**
   * anchor 的四条原生字符串字段 —— 只写有变化的那几个,绑定永远写 px,绝不写 null。
   * null 只在撤销「恢复继承」时出现(副本删掉覆盖值,回到继承主图层)。
   */
  right?: string | null
  bottom?: string | null
  left?: string | null
}

/** sticky 解析结果 —— 数字 / 关闭;失效与没值由调用方按 null / undefined 表示 */
export type StickyResolution = { kind: "on"; top: number } | { kind: "off" }

export interface UnresolvedBinding {
  binding: Binding
  reason: "variable-missing" | "no-value-for-breakpoint"
}

export interface ComputeResult {
  update: NodeUpdate
  /** 解析不了的绑定 —— UI 要能把这些显示出来,不能默默吞掉 */
  unresolved: UnresolvedBinding[]
  /**
   * 列数不是正整数的绑定(BRIEF A)—— 这个断点跳过,面板据此显示
   * `grid.countInvalid`。其它分量不会出现在这里。
   */
  invalidCount: Binding[]
  /**
   * size 被跳过的分量(BRIEF B):属性不接受这个值(`size.invalidForProperty`),
   * 或副本上无法单独「关闭」(`size.cannotTurnOffOnCopy`)。断点名由调用方补。
   */
  sizeSkipped: SizeSkip[]
  /**
   * 圆角被跳过的断点:四角不全相同的百分比
   * (`radius.percentNeedsAllCorners`)。断点名由调用方补。
   */
  radiusSkipped: RadiusSkip[]
  /** 锚点被跳过的分量(BRIEF A/B):不合法值,或图层不在绝对 / 固定定位 */
  anchorSkipped: AnchorSkip[]
}

export interface SizeSkip {
  binding: Binding
  code: "size.invalidForProperty" | "size.cannotTurnOffOnCopy"
}

export interface RadiusSkip {
  binding: Binding
  code: "radius.percentNeedsAllCorners"
}

export interface AnchorSkip {
  binding: Binding
  code: "anchor.notPositioned" | "anchor.invalidValue"
}

/**
 * 算出一个节点该写什么。
 *
 * **这个函数存在的理由就是「按节点聚合」**:同一个节点上
 * `padding.left → spacing.page` 和 `padding.right → spacing.gutter` 两条绑定,
 * 必须先合成一个 `padding` 字符串再写。各写各的会互相覆盖 ——
 * 因为每次写入都是「读整串 → 改一个分量 → 写整串」。
 *
 * sticky 走单独一条:只比较规范值(`current.sticky`);开着写 position + top,
 * 关闭写 position: relative、**不碰 top**。
 *
 * anchor 同样走单独一条:四条 pin 各写自己的原生字段,永远是 px,绝不写 null。
 *
 * @param resolve 给定 variable id,返回它在**当前断点**下的值;解析不了返回 null
 * @param resolveSticky sticky 专用解析(要区分「关闭」和「没值」);不传时退回 resolve
 */
export function computeNodeUpdate(
  bindings: readonly Binding[],
  current: CurrentValues,
  resolve: (variableId: string) => number | null | undefined,
  resolveSticky?: (variableId: string) => StickyResolution | null | undefined,
  resolveSize?: (variableId: string) => VariableResolution | null | undefined,
  /** 圆角专用解析 —— 要区分 px 与整体百分比(`"50%"`),不能只拿数字 */
  resolveRadius?: (variableId: string) => VariableResolution | null | undefined,
  /** 锚点专用解析 —— 只接受 px(`kind === "value"`),其余形状跳过并点名 */
  resolveAnchor?: (variableId: string) => VariableResolution | null | undefined
): ComputeResult {
  const patches = new Map<FusedProperty, Map<SlotRef<FusedProperty>, number>>()
  const unresolved: UnresolvedBinding[] = []

  for (const binding of bindings) {
    // sticky / grid / size / radius 单独按规范值处理,不参与融合字符串的 patch
    if (
      binding.property === "sticky" ||
      binding.property === "grid" ||
      binding.property === "size" ||
      binding.property === "borderRadius" ||
      binding.property === "anchor"
    ) {
      continue
    }

    // 字面量槽是一次性写入,直接用值,不经过 variable 解析;也不可能 unresolved
    const value = isVariableBinding(binding) ? resolve(binding.variable) : binding.value

    if (value === undefined) {
      unresolved.push({ binding, reason: "variable-missing" })
      continue
    }
    if (value === null) {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }

    let patch = patches.get(binding.property)
    if (!patch) {
      patch = new Map()
      patches.set(binding.property, patch)
    }
    // 同一分量被绑两次时后写的赢。UI 层应当从一开始就不允许重复绑定。
    patch.set(binding.slot, value)
  }

  const update: NodeUpdate = {}
  for (const [property, patch] of patches) {
    const next = applyPatch(property, current[property] ?? null, patch)
    // applyPatch 返回 null = 算出来和现值一样,跳过写入
    if (next !== null) update[property] = next
  }

  const sticky = computeStickyUpdate(bindings, current, resolve, resolveSticky)
  unresolved.push(...sticky.unresolved)
  if (sticky.attributes) Object.assign(update, sticky.attributes)

  const grid = computeGridUpdate(bindings, current, resolve)
  unresolved.push(...grid.unresolved)
  if (grid.attributes) Object.assign(update, grid.attributes)

  const size = computeSizeUpdate(bindings, current, resolveSize)
  unresolved.push(...size.unresolved)
  if (size.attributes) Object.assign(update, size.attributes)

  const radius = computeRadiusUpdate(bindings, current, resolveRadius)
  unresolved.push(...radius.unresolved)
  if (radius.attribute !== undefined) update.borderRadius = radius.attribute

  // BRIEF 3:sticky 在同一 pass 里写了 position(sticky / relative)时,图层已经不在
  // 绝对 / 固定定位 —— 锚点的四条边都不写,按 notPositioned 点名,也不进留底。
  const anchor = computeAnchorUpdate(
    bindings,
    sticky.attributes?.position !== undefined
      ? { ...current, anchorPosition: sticky.attributes.position }
      : current,
    resolveAnchor
  )
  unresolved.push(...anchor.unresolved)
  if (anchor.attributes) Object.assign(update, anchor.attributes)

  return {
    update,
    unresolved,
    invalidCount: grid.invalidCount,
    sizeSkipped: size.sizeSkipped,
    radiusSkipped: radius.radiusSkipped,
    anchorSkipped: anchor.anchorSkipped,
  }
}

/** sticky 分量的聚合结果 —— attributes 缺省 = 不用写 */
function computeStickyUpdate(
  bindings: readonly Binding[],
  current: CurrentValues,
  resolve: (variableId: string) => number | null | undefined,
  resolveSticky?: (variableId: string) => StickyResolution | null | undefined
): {
  attributes?: { position: "sticky" | "relative"; top?: string }
  unresolved: UnresolvedBinding[]
} {
  const unresolved: UnresolvedBinding[] = []
  const stickyBindings = bindings.filter(binding => binding.property === "sticky")
  if (stickyBindings.length === 0) return { unresolved }

  // 只有 top 一个分量;同分量重复绑定时后写的赢(和融合属性一致)
  let desired: StickyResolution | null = null
  for (const binding of stickyBindings) {
    if (!isVariableBinding(binding)) {
      desired = { kind: "on", top: binding.value }
      continue
    }

    const resolved: StickyResolution | null | undefined = resolveSticky
      ? resolveSticky(binding.variable)
      : (() => {
          const px = resolve(binding.variable)
          // undefined / null / 没有数字都按「这个断点不能用」处理
          return px === undefined ? undefined : px === null ? null : { kind: "on" as const, top: px }
        })()

    if (resolved === undefined) {
      unresolved.push({ binding, reason: "variable-missing" })
      continue
    }
    if (resolved === null) {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }
    desired = resolved
  }

  if (desired === null) return { unresolved }

  const value = desired.kind === "off" ? STICKY_OFF : stickyValueFromPx(desired.top)
  // 画布现值已经一样 → 不写
  if ((current.sticky ?? null) === value) return { unresolved }
  return {
    attributes:
      desired.kind === "off" ? { position: "relative" } : { position: "sticky", top: value },
    unresolved,
  }
}

/**
 * grid 分量的聚合结果。
 *
 * 每个分量互相独立:同一个分量重复绑定时后写的赢,不同分量各写自己的原生字段。
 * · 只写数字;列数不是正整数 → 这个断点跳过并记进 invalidCount(BRIEF A);
 * · 现值是 `"auto-fill"` → 读成「不是数字」,不覆盖(BRIEF A);
 * · 现值已经等于目标 → 不写。
 */
function computeGridUpdate(
  bindings: readonly Binding[],
  current: CurrentValues,
  resolve: (variableId: string) => number | null | undefined
): {
  attributes?: Partial<
    Pick<NodeUpdate, "gridColumnCount" | "gridColumnWidth" | "gridColumnMinWidth" | "gridRowHeight">
  >
  unresolved: UnresolvedBinding[]
  invalidCount: Binding[]
} {
  const unresolved: UnresolvedBinding[] = []
  const invalidCount: Binding[] = []
  const grid = current.gridState ?? null
  const desired = new Map<GridSlot, number>()

  for (const binding of bindings) {
    if (binding.property !== "grid" || !isGridSlot(binding.slot)) continue
    const value = isVariableBinding(binding) ? resolve(binding.variable) : binding.value
    if (value === undefined) {
      unresolved.push({ binding, reason: "variable-missing" })
      continue
    }
    if (value === null) {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }
    if (binding.slot === "columns" && !isPositiveInteger(value)) {
      invalidCount.push(binding)
      continue
    }
    desired.set(binding.slot, value)
  }

  const attributes: Partial<
    Pick<NodeUpdate, "gridColumnCount" | "gridColumnWidth" | "gridColumnMinWidth" | "gridRowHeight">
  > = {}
  let any = false
  for (const [slot, value] of desired) {
    const currentValue = gridCanvasValue(grid, slot)
    // 列数现值是 "auto-fill":不是数字,按冲突处理,不写(BRIEF A)
    if (slot === "columns" && currentValue !== null && !isGridNumber(currentValue)) continue
    if (currentValue === String(value)) continue
    const written = gridAttributes(slot, String(value))
    attributes[written.field] = written.value
    any = true
  }

  return { ...(any ? { attributes } : {}), unresolved, invalidCount }
}

/**
 * size 分量的聚合结果(BRIEF A/B)。
 *
 * 六个分量各是一个独立原生字符串字段:
 * · 只写有变化的字段;
 * · 「关闭」写 null,但**只在主图层上**写 —— 副本上写 null 会删掉覆盖值、改成
 * 继承主图层,不等于关闭;主图层有值时该断点跳过并点名;
 * · 属性不接受这个值(如 maxWidth 取 2fr、width 取 off)→ 这个断点跳过并点名。
 */
function computeSizeUpdate(
  bindings: readonly Binding[],
  current: CurrentValues,
  resolveSize?: (variableId: string) => VariableResolution | null | undefined
): {
  attributes?: Partial<
    Pick<NodeUpdate, "width" | "height" | "maxWidth" | "minWidth" | "maxHeight" | "minHeight">
  >
  unresolved: UnresolvedBinding[]
  sizeSkipped: SizeSkip[]
} {
  const unresolved: UnresolvedBinding[] = []
  const sizeSkipped: SizeSkip[] = []
  const canvas = current.sizeState ?? null
  const desired = new Map<SizeSlot, string | null>()

  for (const binding of bindings) {
    if (binding.property !== "size" || !isSizeSlot(binding.slot as string)) continue
    if (!isVariableBinding(binding)) continue
    const slot = binding.slot as SizeSlot

    const resolution = resolveSize?.(binding.variable)
    if (resolution === undefined) {
      unresolved.push({ binding, reason: "variable-missing" })
      continue
    }
    if (resolution === null || resolution.kind === "invalid") {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }

    if (resolution.kind === "off") {
      if (!sizeAllowsOff(slot)) {
        sizeSkipped.push({ binding, code: "size.invalidForProperty" })
        continue
      }
      // 副本上的 null = 删掉覆盖值、继承主图层;主图层本身不限制时才等同「关闭」
      if (sizeOffBlockedOnCopy(current.sizeIsCopy, current.sizePrimary, slot)) {
        sizeSkipped.push({ binding, code: "size.cannotTurnOffOnCopy" })
        continue
      }
      desired.set(slot, null)
      continue
    }

    const length = resolvedLength(resolution)
    if (length === null || !sizeAllows(slot, length)) {
      sizeSkipped.push({ binding, code: "size.invalidForProperty" })
      continue
    }
    desired.set(slot, sizeWriteValue(slot, length, canvas?.parentIsStack === true))
  }

  const attributes: Partial<
    Pick<NodeUpdate, "width" | "height" | "maxWidth" | "minWidth" | "maxHeight" | "minHeight">
  > = {}
  let any = false
  for (const [slot, next] of desired) {
    if (sizeCanvasMatches(sizeCanvasValue(canvas, slot), next)) continue
    attributes[SIZE_FIELD[slot]] = next
    any = true
  }

  return { ...(any ? { attributes } : {}), unresolved, sizeSkipped }
}

/**
 * 锚点的聚合结果(BRIEF A–C)。
 *
 * 四条 pin 各是一个独立原生字段:
 * · 只写有变化的字段,永远写 px —— **绝不写 null**(写 null 会解除固定,
 * 副本上还会退化成继承主图层);
 * · 图层不在绝对 / 固定定位 → 这个断点跳过并点名(`anchor.notPositioned`);
 * · 值不是像素(% / fit / fill / off / 读不出)→ 跳过并点名(`anchor.invalidValue`)。
 */
function computeAnchorUpdate(
  bindings: readonly Binding[],
  current: CurrentValues,
  resolveAnchor?: (variableId: string) => VariableResolution | null | undefined
): {
  attributes?: Partial<Pick<NodeUpdate, "top" | "right" | "bottom" | "left">>
  unresolved: UnresolvedBinding[]
  anchorSkipped: AnchorSkip[]
} {
  const unresolved: UnresolvedBinding[] = []
  const anchorSkipped: AnchorSkip[] = []
  const anchorBindings = bindings.filter(binding => binding.property === "anchor")
  if (anchorBindings.length === 0) return { unresolved, anchorSkipped }

  // BRIEF B:图层后来改成了在流里 → 跳过并点名,不写 pin、不改 position
  if (!anchorBindableAt(current.anchorPosition)) {
    for (const binding of anchorBindings) {
      anchorSkipped.push({ binding, code: "anchor.notPositioned" })
    }
    return { unresolved, anchorSkipped }
  }

  const desired = new Map<AnchorSlot, number>()
  for (const binding of anchorBindings) {
    if (!isVariableBinding(binding)) {
      // 锚点没有字面量槽:值只能是 variable(像素)
      anchorSkipped.push({ binding, code: "anchor.invalidValue" })
      continue
    }
    if (!isAnchorSlot(binding.slot as string)) {
      anchorSkipped.push({ binding, code: "anchor.invalidValue" })
      continue
    }
    const resolution = resolveAnchor?.(binding.variable)
    if (resolution === undefined) {
      unresolved.push({ binding, reason: "variable-missing" })
      continue
    }
    if (resolution === null) {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }
    // 只有数字(解析成 px)能写;% / fit / fill / off / 失效都跳过并点名
    if (resolution.kind !== "value") {
      anchorSkipped.push({ binding, code: "anchor.invalidValue" })
      continue
    }
    desired.set(binding.slot as AnchorSlot, resolution.value)
  }

  const attributes: Partial<Pick<NodeUpdate, "top" | "right" | "bottom" | "left">> = {}
  let any = false
  for (const [slot, px] of desired) {
    const next = anchorWriteValue(px)
    if (anchorCanvasValue(current.anchorState, slot) === next) continue
    attributes[slot] = next
    any = true
  }

  return { ...(any ? { attributes } : {}), unresolved, anchorSkipped }
}

/**
 * 圆角的聚合结果。
 *
 * Framer 只接受整体一个百分比,所以判定必须看**四角**:
 * · 全是 px → 照旧按分量改;
 * · 四角都是同一个 % → 写整体 `"50%"`;
 * · 有 % 但四角不全相同 → 这个断点不写,记进 radiusSkipped(`radius.percentNeedsAllCorners`)。
 *
 * 没绑 / 解析不出的角沿用画布当前值 —— 只绑一个角到 % 才算「四角不全相同」。
 */
function computeRadiusUpdate(
  bindings: readonly Binding[],
  current: CurrentValues,
  resolveRadius?: (variableId: string) => VariableResolution | null | undefined
): {
  attribute?: string
  unresolved: UnresolvedBinding[]
  radiusSkipped: RadiusSkip[]
} {
  const unresolved: UnresolvedBinding[] = []
  const radiusSkipped: RadiusSkip[] = []
  const radiusBindings = bindings.filter(binding => binding.property === "borderRadius")
  if (radiusBindings.length === 0) return { unresolved, radiusSkipped }

  const desired = new Map<string, RadiusTarget>()
  for (const binding of radiusBindings) {
    if (!isVariableBinding(binding)) {
      // 字面量槽:一次性写入的 px(只有 px,百分比必须整体出现,不走字面量槽)
      desired.set(binding.slot, { kind: "px", value: binding.value })
      continue
    }
    const resolution = resolveRadius?.(binding.variable)
    if (resolution === undefined) {
      unresolved.push({ binding, reason: "variable-missing" })
      continue
    }
    if (resolution === null || resolution.kind === "invalid" || resolution.kind === "off") {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }
    const target = radiusTargetFromLength(resolvedLength(resolution))
    if (target === null) {
      unresolved.push({ binding, reason: "no-value-for-breakpoint" })
      continue
    }
    desired.set(binding.slot, target)
  }

  // 四角一个都解析不出 = 这次没有可写的圆角(恢复改前行为):
  // 不能拿「当前值」拼一个 attribute 回去 —— 那会把面板从「分别」跳回「统一」并多一条历史。
  if (desired.size === 0) return { unresolved, radiusSkipped }

  const decision = radiusWriteFor(current.borderRadius ?? null, desired)
  if (decision.kind === "skip") {
    for (const binding of radiusBindings) {
      if (desired.get(binding.slot)?.kind === "percent") {
        radiusSkipped.push({ binding, code: decision.code })
      }
    }
    return { unresolved, radiusSkipped }
  }
  // 和 sticky / grid / size 一样:即使现值已经等于目标也显式写一次 ——
  // 断点副本没有自己的值时跟随主图层,主图层写 "50%" 会把本该 12px 的副本一起带走。
  return { attribute: decision.value, unresolved, radiusSkipped }
}

/** 有没有东西要写 */
export function hasChanges(update: NodeUpdate): boolean {
  return Object.keys(update).length > 0
}
/**
 * 把 unresolved 列表按成因分开计数 —— 显示端据此决定渲染几行、给不给出口。
 *
 * 两种成因语义相反:「variable-missing」是要清理的故障;「no-value-for-breakpoint」
 * 是正常设计(变量在别的断点有值、这个断点故意留空)。合并成一个数字会把正常状态
 * 读成故障 —— 这里必须分得开。
 */
export function countUnresolvedByReason(list: readonly UnresolvedBinding[]): {
  variableMissing: number
  noValueForBreakpoint: number
} {
  let variableMissing = 0
  let noValueForBreakpoint = 0
  for (const item of list) {
    if (item.reason === "variable-missing") variableMissing++
    else noValueForBreakpoint++
  }
  return { variableMissing, noValueForBreakpoint }
}

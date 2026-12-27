/**
 * 融合 CSS 值的解析与合成。
 *
 * 这是整个 Caliper 最容易出错的一块,因为 Framer 把 padding / gap / borderRadius
 * 都设计成**单个 CSS 字符串**,而 Caliper 要按「边」绑定 variable。
 *
 * 每次改一条边,实际做的是:读整串 → 展开成分量 → 替换其中一个 → 合回整串。
 * 所以同一个节点上多条绑定必须**聚合后一次性写入**,不能各写各的。
 */

import { ANCHOR_SLOTS } from "./anchor.ts"
import { SIZE_SLOTS } from "./size.ts"

/**
 * 可绑定的融合属性。
 *
 * `sticky` 是第 3b 期加进来的**例外**:它只有一个分量 `top`,而画布上不是一个
 * CSS 简写字符串,而是 `position` + `top` 两条属性。所以它参与绑定 / 编解码 /
 * 审计 / 覆盖率的「属性分量」口径(`SLOTS` 里有一项),但**不走**
 * `applyPatch` 那条融合字符串写路径 —— 写入见 core/sticky.ts 与 core/sync.ts。
 *
 * `grid`和 `size`(第 7 行)同样不是 CSS 简写:每个分量各是一个独立原生
 * 字段,写入见 core/grid.ts、core/size.ts,不走 `applyPatch`。
 */
export type FusedProperty = "padding" | "gap" | "borderRadius" | "sticky" | "grid" | "size" | "anchor"

/** 每个属性的分量名,顺序 = CSS 里的书写顺序 */
export const SLOTS = {
  // CSS 简写顺序:top right bottom left
  padding: ["top", "right", "bottom", "left"],
  // ✅ **已实测确认:纵在前、横在后**,即 CSS 原生的 `row-gap column-gap`。
  //
  // Framer 的类型注释原文写的是「two values set horizontal and vertical separately」,
  // 照它写会**左右颠倒**。实测对照(Grid 布局,节点值 "40px 20px"):
  // Framer 属性面板显示 Gap X=40 Y=20
  // 按「横在前」解析则得 X=40? 否 —— 实测 X 对应的是第二个分量
  // 所以以**实际行为**为准,不以注释为准。
  //
  // 注意 SLOTS 的顺序 = CSS 字符串里的分量顺序,不是 UI 上的排列顺序;
  // UI 里仍然先显示 X 再显示 Y(见 BoxControl)。
  gap: ["vertical", "horizontal"],
  // CSS 简写顺序:top-left top-right bottom-right bottom-left
  borderRadius: ["topLeft", "topRight", "bottomRight", "bottomLeft"],
  // 粘性只有一个分量:顶部偏移。开启 / 关闭由值本身表达(`"off"` = 关闭)。
  sticky: ["top"],
  // Grid 的四个分量各自是独立原生字段(不是一条 CSS 简写),写入见 core/grid.ts。
  // 顺序 = 面板显示顺序;是否显示由当前生效的类型决定(BRIEF C)。
  grid: ["columns", "columnWidth", "columnMinWidth", "rowHeight"],
  // Size 的六个分量同样各是一个独立原生字段,写入见 core/size.ts。
  // 分量表只有一份(SIZE_SLOTS),不许在这里另抄一遍。
  size: SIZE_SLOTS,
  // Anchor 的四条 pin 同样是独立原生字段,写入见 core/anchor.ts。
  anchor: ANCHOR_SLOTS,
} as const satisfies Record<FusedProperty, readonly string[]>

export type Slot<P extends FusedProperty> = (typeof SLOTS)[P][number]

/** 绑定可以指向单个分量,也可以指向「全部」 */
export const ALL_SLOTS = "all" as const
export type SlotRef<P extends FusedProperty> = Slot<P> | typeof ALL_SLOTS

/**
 * 一个分量的「对面」分量 —— 用于「成对绑定」。
 *
 * padding 上↔下、左↔右 —— 对称留白是最常见的诉求
 * radius **没有**成对概念:对角圆角相等在设计上没有意义,
 * 圆角要么四角同值,要么各角独立。UI 只给「四角同值」。
 * gap 只有两个分量,「对面」等同于「全部」,返回 null 让 UI 隐藏这个选项
 */
export function oppositeSlot<P extends FusedProperty>(
  property: P,
  slot: SlotRef<P>
): Slot<P> | null {
  if (slot === ALL_SLOTS) return null

  const pairs: Record<FusedProperty, Record<string, string>> = {
    padding: { top: "bottom", bottom: "top", left: "right", right: "left" },
    borderRadius: {},
    gap: {},
    sticky: {},
    grid: {},
    size: {},
    anchor: {},
  }

  return (pairs[property][slot as string] as Slot<P>) ?? null
}

/**
 * 把 CSS 简写展开成完整分量数组。
 *
 * 4 分量属性遵循 CSS 简写规则:
 * 1 值 → 四边相同
 * 2 值 → [上下, 左右]
 * 3 值 → [上, 左右, 下]
 * 4 值 → 原样
 * 2 分量属性:1 值 → 两个都一样。
 *
 * `null`(Framer 表示「未设置」)按 0px 处理。
 */
export function expand<P extends FusedProperty>(property: P, value: string | null): string[] {
  const count = SLOTS[property].length
  const parts = value?.trim() ? value.trim().split(/\s+/) : ["0px"]

  // 单分量属性(sticky 的 top):值本身就只有一个分量
  if (count === 1) return [parts[0]]

  if (count === 2) {
    return parts.length >= 2 ? [parts[0], parts[1]] : [parts[0], parts[0]]
  }

  // 六个分量(size):各分量本来就是独立的,不套 CSS 简写规则;
  // 这条分支只服务审计 / 撤销的「一条字符串 → 逐分量」读法,写入不走 applyPatch。
  if (count > 4) {
    return Array.from({ length: count }, (_, index) => parts[index] ?? parts[0])
  }

  switch (parts.length) {
    case 1:
      return [parts[0], parts[0], parts[0], parts[0]]
    case 2:
      return [parts[0], parts[1], parts[0], parts[1]]
    case 3:
      return [parts[0], parts[1], parts[2], parts[1]]
    default:
      return [parts[0], parts[1], parts[2], parts[3]]
  }
}

/**
 * 把分量数组合回 CSS 字符串。
 *
 * ⚠️ **只产出 1 值或全量形式,绝不产出 2 值 / 3 值的 CSS 简写。**
 *
 * Framer 的类型定义把 padding 限死成这两种:
 *
 * ```typescript
 * padding: CSSDimension<Pixel> | `${px} ${px} ${px} ${px}` | null
 * ```
 *
 * `"80px 40px"` 这种合法 CSS 在 Framer 这里是**类型外的形式**,写进去可能被忽略
 * (表现就是「插件里改了画布没反应」)。borderRadius / gap 同理。
 *
 * @param forceFull 强制写全量形式,即使各分量相同。
 * 用于让 Framer 属性面板显示「分别」态 —— 值本身编码了这个状态:
 * 1 值 → Framer 显示统一,4 值 → Framer 显示分别。
 */
export function collapse<P extends FusedProperty>(
  property: P,
  parts: string[],
  forceFull = false
): string {
  const count = SLOTS[property].length
  const uniform = parts.slice(0, count).every(p => p === parts[0])

  if (uniform && !forceFull) return parts[0]
  return parts.slice(0, count).join(" ")
}

/** px 数值 → CSS 分量 */
export function toPx(value: number): string {
  return `${value}px`
}

/**
 * 在一个融合值上应用若干「分量 → 新值」的改动。
 *
 * 这是给同步逻辑用的核心函数:一个节点上所有绑定先收集成 patch,再一次性算出新字符串。
 * 返回 `null` 表示算出来和原值一样,调用方应当**跳过写入**。
 */
export function applyPatch<P extends FusedProperty>(
  property: P,
  current: string | null,
  patch: ReadonlyMap<SlotRef<P>, number>,
  forceFull = false
): string | null {
  if (patch.size === 0) return null

  const slots = SLOTS[property] as readonly string[]
  const parts = expand(property, current)

  const all = patch.get(ALL_SLOTS as SlotRef<P>)
  if (all !== undefined) {
    parts.fill(toPx(all))
  }

  for (const [slot, value] of patch) {
    if (slot === ALL_SLOTS) continue
    const index = slots.indexOf(slot as string)
    // 分量名对不上就跳过,不要写坏整串
    if (index >= 0) parts[index] = toPx(value)
  }

  const next = collapse(property, parts, forceFull)
  return next === current ? null : next
}

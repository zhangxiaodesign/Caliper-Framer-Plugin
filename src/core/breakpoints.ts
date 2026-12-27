/**
 * 逻辑断点 ↔ 物理断点节点。
 *
 * 纯函数,不 import framer —— 适配层负责把画布上的断点节点读成 PhysicalBreakpoint[]。
 *
 * 为什么需要这一层(实测依据见 ../FINDINGS.md P4):
 * 一个 4 页的项目有 12 个断点节点,4 个都叫 "Desktop"、4 个都是主断点。
 * variable 的响应式值只该有一份,不能按节点存。
 */

import type { LogicalBreakpoint } from "./types.ts"

/** 从画布上读到的一个真实断点节点 */
export interface PhysicalBreakpoint {
  nodeId: string
  name: string
  /** 像素宽度;读不出来时为 null */
  width: number | null
  isPrimary: boolean
}

/**
 * 把物理断点节点归纳成逻辑断点表。
 *
 * 规则:
 * - **按名字归组** —— 同名的算同一个逻辑断点,不管它们宽度是否一致
 * - 数量不限,项目里有几种名字就有几个逻辑断点(支持任意自定义断点)
 * - 排序按该名字下**观测到的最大宽度**降序;宽度全缺失时退回主断点优先、再按名字稳定排序
 *
 * 宽度只用来排序,不用来匹配 —— 同名断点在不同页面可以有不同宽度。
 */
export function deriveBreakpoints(
  physical: readonly PhysicalBreakpoint[]
): LogicalBreakpoint[] {
  const groups = new Map<string, { widths: number[]; anyPrimary: boolean }>()

  for (const bp of physical) {
    let group = groups.get(bp.name)
    if (!group) {
      group = { widths: [], anyPrimary: false }
      groups.set(bp.name, group)
    }
    if (bp.width !== null) group.widths.push(bp.width)
    if (bp.isPrimary) group.anyPrimary = true
  }

  const entries = [...groups].map(([name, group]) => ({
    name,
    // 用最大观测宽度当标称宽度 —— 同名不同宽时取最宽的那个作代表
    width: group.widths.length > 0 ? Math.max(...group.widths) : null,
    anyPrimary: group.anyPrimary,
  }))

  entries.sort((a, b) => {
    if (a.width !== null && b.width !== null) return b.width - a.width
    // 宽度缺失的排后面
    if (a.width !== null) return -1
    if (b.width !== null) return 1
    // 都没宽度:主断点优先,否则按名字稳定排序
    if (a.anyPrimary !== b.anyPrimary) return a.anyPrimary ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  // 一个都没标主断点时(理论上不该发生),把最宽的当主断点,
  // 否则继承链断掉,所有非精确匹配的值都会掉到 "*"
  const hasPrimary = entries.some(e => e.anyPrimary)

  return entries.map((entry, index) => ({
    id: slugify(entry.name),
    name: entry.name,
    // order 越大越宽。用 length-index 让最宽的拿到最大值。
    order: entry.width ?? entries.length - index,
    isPrimary: hasPrimary ? entry.anyPrimary : index === 0,
  }))
}

/**
 * 把画布上的物理断点**按名字合并**进现有逻辑断点表。
 *
 * 为什么不能整表替换:`DesignVariable.values` 按逻辑断点 id 作键,deriveBreakpoints
 * 每次都会重新生成 id —— 整表替换会让所有 variable 值变成孤儿,用户的库直接废掉。
 *
 * 合并规则:
 * - 物理断点的名字在旧表里有 → **保留旧的 id**,只更新 order / isPrimary
 * - 名字是新的 → 追加一条,生成新 id
 * - 旧表里有、画布上已经没了 → **保留不删**(可能只是暂时删了断点,
 * variable 值还挂在上面),排在最后
 */
export function mergeBreakpoints(
  existing: readonly LogicalBreakpoint[],
  physical: readonly PhysicalBreakpoint[]
): LogicalBreakpoint[] {
  const fresh = deriveBreakpoints(physical)
  const merged: LogicalBreakpoint[] = []
  const seen = new Set<string>()

  for (const f of fresh) {
    const old = existing.find(e => e.name === f.name)
    merged.push(old ? { ...old, order: f.order, isPrimary: f.isPrimary } : f)
    seen.add(f.name)
  }

  // 旧表里有、画布上没了的 —— 保留,不清理
  for (const e of existing) {
    if (!seen.has(e.name)) merged.push(e)
  }

  return merged
}

/** "Desktop XL" → "desktop-xl";用作 variable.values 的键,要稳定且可读 */
export function slugify(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  // 全是非 ASCII(比如中文断点名)时 slug 会变空,退回原名保证键唯一
  return slug || name.trim()
}

/**
 * 一个物理断点节点属于哪个逻辑断点。**按名字匹配。**
 */
export function matchLogical(
  physicalName: string,
  breakpoints: readonly LogicalBreakpoint[]
): LogicalBreakpoint | null {
  return breakpoints.find(b => b.name === physicalName) ?? null
}

/**
 * 把逻辑断点表按从宽到窄排列 —— UI 里列 variable 的响应式值时用这个顺序,
 * 和「向更大一级继承」的方向一致。
 */
export function widestFirst(
  breakpoints: readonly LogicalBreakpoint[]
): LogicalBreakpoint[] {
  return [...breakpoints].sort((a, b) => b.order - a.order)
}

/**
 * 选区断点推导(设计提案 / )。
 *
 * 之前的四行推导只看 `snapshots[0]` —— 选了 Desktop + Phone 两个图层时
 * 它在撒谎。规则:全部快照的断点一致才取那一档;跨断点 = mixed(不标档)。
 */
export interface SelectionBreakpointInfo {
  /** 唯一断点 id;没选中 / 不在响应式页 / 跨断点时为 null */
  id: string | null
  /** 选区跨了多个断点 —— UI 不许默认把它当某一档 */
  mixed: boolean
}

export function selectionBreakpoint(
  names: readonly (string | null)[],
  breakpoints: readonly LogicalBreakpoint[]
): SelectionBreakpointInfo {
  const distinct = [...new Set(names.filter((n): n is string => n !== null))]
  if (distinct.length === 0) return { id: null, mixed: false }
  if (distinct.length > 1) return { id: null, mixed: true }
  return { id: matchLogical(distinct[0], breakpoints)?.id ?? null, mixed: false }
}

/**
 * Library 列表的分组 / 排序纯逻辑 —— 不碰 framer,可单测。
 *
 * 层级:一层 category(大写、不带计数);二层 namespace(小写、带计数),
 * 由 variable 名第一个点之前的部分切出来,只嵌一层。
 * 🔴 排序永远发生在分组内部 —— 「Most used」也不能把 Spacing 和 Radius 混在一起。
 */

import type { DesignVariable, LogicalBreakpoint, VariableCategory } from "./types.ts"
import { resolveVariableValue } from "./types.ts"
import { isAutoVariableName } from "./autoName.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "./valueModel.ts"

export type VariableGroupBy = "category" | "namespace" | "none"
export type VariableSortBy = "name" | "mostUsed" | "valueAsc" | "valueDesc"

export const CATEGORY_ORDER: VariableCategory[] = [
  "spacing",
  "radius",
  "layout",
  "position",
  "sticky",
  "size",
]

/** variable 名里第一个点之前是命名空间;没点就没有命名空间 */
export function namespaceOf(name: string): string | null {
  const dot = name.indexOf(".")
  return dot > 0 ? name.slice(0, dot) : null
}

export interface VariableNamespaceGroup {
  /** null = variable 名里没有命名空间,直接挂在 category 下面 */
  namespace: string | null
  variables: DesignVariable[]
}

export interface VariableCategoryGroup {
  category: VariableCategory
  /** category 模式:一层直接装 variable;namespace 模式为 null */
  flat: DesignVariable[] | null
  /** namespace 模式:二层子组;category 模式为 null */
  nested: VariableNamespaceGroup[] | null
}

/** 值排序的参照 —— 主断点解析值(给了文档才跟引用;没给按旧的纯数字读法) */
function sortValue(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[],
  doc?: ResolveContext | null
): number | null {
  const primary = breakpoints.find(b => b.isPrimary)
  if (!doc) return resolveVariableValue(variable, primary?.id ?? null, breakpoints)
  return resolvedNumber(resolveVariable(doc, variable, primary?.id ?? null))
}

/** 数字感知的名字排序 —— variable 大量以数字命名(spacing.4/8/12…),纯字典序会把 "12" 排在 "4" 前面 */
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })

export function compareVariables(
  a: DesignVariable,
  b: DesignVariable,
  sortBy: VariableSortBy,
  counts: ReadonlyMap<string, number>,
  breakpoints: readonly LogicalBreakpoint[],
  doc?: ResolveContext | null
): number {
  switch (sortBy) {
    case "name":
      return byName(a.name, b.name)
    case "mostUsed":
      return (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || byName(a.name, b.name)
    case "valueAsc":
    case "valueDesc": {
      const va = sortValue(a, breakpoints, doc)
      const vb = sortValue(b, breakpoints, doc)
      if (va === null && vb === null) return byName(a.name, b.name)
      if (va === null) return 1
      if (vb === null) return -1
      const d = sortBy === "valueAsc" ? va - vb : vb - va
      return d || byName(a.name, b.name)
    }
  }
}

/**
 * 自动命名(名字仍是 `autoVariableName` 算出来的那个)排在已命名之后。
 *
 * 判据和「改值后要不要跟着改名」同一个函数(`isAutoVariableName`),不另写一条规则。
 * 只影响列表顺序:名字、值、绑定都不动。
 */
export function autoNameRank(
  variable: DesignVariable,
  breakpoints: readonly LogicalBreakpoint[]
): 0 | 1 {
  return isAutoVariableName(variable.name, variable, breakpoints) ? 1 : 0
}

/**
 * 分类折叠「一次只开一个」要写的视图记忆键值。
 *
 * 打开某一类时**把其它类全部显式写成 false** —— 默认态(没记忆时第一组展开)
 * 也得被这一下关掉,不然会出现两个同时展开。纯函数,便于单测;
 * 调用方按返回顺序逐个写(App 的视图记忆逐条合并,顺序写不会互相覆盖)。
 */
export function categoryToggleWrites(
  categories: readonly VariableCategory[],
  target: VariableCategory,
  open: boolean
): { key: string; value: boolean }[] {
  if (!open) return [{ key: target, value: false }]
  return [
    ...categories.filter(category => category !== target).map(category => ({ key: category, value: false })),
    { key: target, value: true },
  ]
}

export interface GroupResult {
  /** none(flat) 模式:整个列表铺平,没有组 */
  flat: DesignVariable[] | null
  /** category / namespace 模式下的分组 */
  groups: VariableCategoryGroup[]
  /** 0 次引用的 variable —— 恒在最后;counts 为空(算不出)时为 [] */
  unused: DesignVariable[]
}

export function groupVariables(
  variables: readonly DesignVariable[],
  groupBy: VariableGroupBy,
  sortBy: VariableSortBy,
  counts: ReadonlyMap<string, number>,
  breakpoints: readonly LogicalBreakpoint[],
  doc?: ResolveContext | null
): GroupResult {
  // 自动命名的一律排在已命名之后(之二 库界面);其余顺序照所选排序
  const sorted = [...variables].sort((a, b) =>
    autoNameRank(a, breakpoints) - autoNameRank(b, breakpoints) ||
    compareVariables(a, b, sortBy, counts, breakpoints, doc)
  )

  if (groupBy === "none") {
    return { flat: sorted, groups: [], unused: [] }
  }

  const groups: VariableCategoryGroup[] = []

  for (const category of CATEGORY_ORDER) {
    const catVariables = sorted.filter(t => t.category === category)
    if (catVariables.length === 0) continue

    if (groupBy === "category") {
      groups.push({ category, flat: catVariables, nested: null })
    } else {
      const byNs = new Map<string, DesignVariable[]>()
      for (const t of catVariables) {
        const ns = namespaceOf(t.name) ?? ""
        if (!byNs.has(ns)) byNs.set(ns, [])
        byNs.get(ns)!.push(t)
      }
      const nested = [...byNs.entries()]
        .sort((a, b) => byName(a[0], b[0]))
        .map(([ns, list]) => ({ namespace: ns === "" ? null : ns, variables: list }))
      groups.push({ category, flat: null, nested })
    }
  }

  // Unused —— 有计数才算得出来;恒在最后、默认收起(渲染层处理)
  const unused = counts.size > 0 ? sorted.filter(t => (counts.get(t.id) ?? 0) === 0) : []

  return { flat: null, groups, unused }
}

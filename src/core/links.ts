/**
 * 分量之间的「联动」关系。
 *
 * ⚠️ **联动是独立存储的状态,不是从绑定推导出来的。**
 *
 * 早先版本把「四边同值」做成「四条边都绑同一个 variable」的推导结果,于是有个死结:
 * 取消联动后如果保留各边的 variable(用户想要的行为),四条边仍然都绑着同一个 variable,
 * 勾选框立刻又显示为勾上 —— 取消不掉。
 *
 * 分开存之后,两种情况才能区分:
 * **联动中** 改一条边,同组的其它边跟着改
 * **碰巧都一样** 各边独立,改一条不影响别的
 */

import { SLOTS, type FusedProperty } from "./cssValue.ts"

/** 每个属性下的若干联动组。同一组里的分量共进退。 */
export type LinkGroups = Partial<Record<FusedProperty, string[][]>>

/** 这个分量所在的联动组(含自己);没联动返回 null */
export function groupOf(
  links: LinkGroups,
  property: FusedProperty,
  slot: string
): string[] | null {
  return links[property]?.find(group => group.includes(slot)) ?? null
}

/**
 * 改这几个分量时,实际要一起改的分量全集。
 *
 * 绑定和改数值都要先过这一步 —— 这就是「联动」在行为上的全部含义。
 */
export function expandThroughLinks(
  links: LinkGroups,
  property: FusedProperty,
  slots: readonly string[]
): string[] {
  const result = new Set<string>()
  for (const slot of slots) {
    result.add(slot)
    for (const partner of groupOf(links, property, slot) ?? []) result.add(partner)
  }
  return [...result]
}

/** 这几个分量是不是恰好构成一个联动组 */
export function isLinked(
  links: LinkGroups,
  property: FusedProperty,
  slots: readonly string[]
): boolean {
  if (slots.length < 2) return false
  const group = groupOf(links, property, slots[0])
  if (!group) return false
  return group.length === slots.length && slots.every(s => group.includes(s))
}

/**
 * 建立一个联动组。
 *
 * 会先把这些分量从原有的组里摘出来 —— 一个分量只能属于一个组,
 * 否则「改 A 带动 B、改 B 带动 C」会连成意外的传递链。
 */
export function link(
  links: LinkGroups,
  property: FusedProperty,
  slots: readonly string[]
): LinkGroups {
  const cleaned = removeSlots(links, property, slots)
  const groups = cleaned[property] ?? []
  return { ...cleaned, [property]: [...groups, [...slots]] }
}

/** 解散包含这些分量的联动组。**不动任何绑定** —— 各边保留原有 variable,只是不再跟随。 */
export function unlink(
  links: LinkGroups,
  property: FusedProperty,
  slots: readonly string[]
): LinkGroups {
  const groups = (links[property] ?? []).filter(
    group => !slots.some(slot => group.includes(slot))
  )
  return normalize({ ...links, [property]: groups })
}

/** 把这些分量从所有组里摘掉,顺手清理掉只剩一个成员的残组 */
function removeSlots(
  links: LinkGroups,
  property: FusedProperty,
  slots: readonly string[]
): LinkGroups {
  const groups = (links[property] ?? [])
    .map(group => group.filter(s => !slots.includes(s)))
    .filter(group => group.length > 1)
  return normalize({ ...links, [property]: groups })
}

/** 删掉空数组,免得存量数据越积越多没用的键 */
function normalize(links: LinkGroups): LinkGroups {
  const out: LinkGroups = {}
  for (const [property, groups] of Object.entries(links) as [FusedProperty, string[][]][]) {
    if (groups && groups.length > 0) out[property] = groups
  }
  return out
}

/** 该属性的全部分量是否连成一个组 */
export function isAllLinked(links: LinkGroups, property: FusedProperty): boolean {
  return isLinked(links, property, SLOTS[property] as readonly string[])
}

/** 多选时:所有节点的联动状态一致才算数,否则按「未联动」处理 */
export function commonLinks(all: readonly LinkGroups[]): LinkGroups {
  if (all.length === 0) return {}
  const [first, ...rest] = all
  if (rest.length === 0) return first

  const out: LinkGroups = {}
  for (const property of Object.keys(first) as FusedProperty[]) {
    const groups = first[property]
    if (!groups) continue
    // 每个组必须在所有节点上都存在
    const shared = groups.filter(group =>
      rest.every(other => (other[property] ?? []).some(g => sameSet(g, group)))
    )
    if (shared.length > 0) out[property] = shared
  }
  return out
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(x => b.includes(x))
}

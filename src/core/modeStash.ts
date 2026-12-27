/**
 * 「统一」和「分别」各存一套,互不干扰。
 *
 * 起因:Framer 的 `padding` 只有**一个**字符串属性,统一态和分别态共用它。
 * 于是点「统一」会把四边压成一个数,四边原本绑着的不同 variable 立刻变成「已偏离」(橙色),
 * 切回「分别」时那套值已经没了,只能重新输一遍。
 *
 * Framer 自己的属性面板不是这样 —— 两组数值是分开记的,开关只决定哪组生效。
 *
 * 做法:Framer 那边仍然只有一个值(改不了),但**插件自己在节点 plugin data 里
 * 把不生效的那一组暂存起来**,切回去时还原。
 *
 * 存储体积上的取舍:
 * 统一态天然只需要「一个值 + 一个 variable」,极小;
 * 分别态才需要完整的分量绑定列表。
 * 节点 plugin data 每条上限 2048 B,所以暂存写不下时**宁可丢暂存也不能丢绑定**
 * (见 framerAdapter 的写入逻辑)。
 */

import type { FusedProperty } from "./cssValue.ts"
import { isVariableBinding, type Binding } from "./types.ts"

export type BoxMode = "unified" | "individual"

/** 统一态那一份 —— 四个分量同值同 variable,所以只要记一份 */
export interface UnifiedStash {
  value: string | null
  variable?: string
}

/** 分别态那一份 */
export interface IndividualStash {
  value: string | null
  bindings: Binding[]
}

export interface PropertyStash {
  unified?: UnifiedStash
  individual?: IndividualStash
}

export type ModeStash = Partial<Record<FusedProperty, PropertyStash>>
export type ModeMap = Partial<Record<FusedProperty, BoxMode>>

/** 当前生效的是哪一组;没记录过就按「值本身的形式」推断 */
export function currentMode(
  modes: ModeMap,
  property: FusedProperty,
  value: string | null
): BoxMode {
  const recorded = modes[property]
  if (recorded) return recorded
  // 没记录过(存量数据):1 值 = 统一,多值 = 分别
  return !value || value.trim().split(/\s+/).length === 1 ? "unified" : "individual"
}

/** 把**当前**这一组存进暂存区,供以后切回来时还原 */
export function stashCurrent(
  stash: ModeStash,
  property: FusedProperty,
  mode: BoxMode,
  value: string | null,
  bindings: readonly Binding[]
): ModeStash {
  const forProperty = bindings.filter(b => b.property === property)
  const entry: PropertyStash = { ...stash[property] }

  if (mode === "unified") {
    // 统一态下四个分量绑的是同一个 variable,取第一条就够。
    // 第一条可能是字面量 —— 暂存里只有 value,没有 variable 可记。
    entry.unified = {
      value,
      ...(forProperty[0] && isVariableBinding(forProperty[0])
        ? { variable: forProperty[0].variable }
        : {}),
    }
  } else {
    entry.individual = { value, bindings: [...forProperty] }
  }

  return { ...stash, [property]: entry }
}

export interface Restored {
  /** 要写回节点的 CSS 值;null 表示暂存区没有这一组,保持现状 */
  value: string | null | undefined
  /** 该属性下要恢复的绑定;undefined 表示没有暂存 */
  bindings: Binding[] | undefined
}

/**
 * 取出某一组暂存。
 *
 * `slots` 是该属性的全部分量 —— 统一态还原时要把那个 variable 铺回每个分量。
 */
export function restore(
  stash: ModeStash,
  property: FusedProperty,
  mode: BoxMode,
  slots: readonly string[]
): Restored {
  const entry = stash[property]
  if (!entry) return { value: undefined, bindings: undefined }

  if (mode === "unified") {
    const saved = entry.unified
    if (!saved) return { value: undefined, bindings: undefined }
    return {
      value: saved.value,
      bindings: saved.variable
        ? slots.map(slot => ({ property, slot, variable: saved.variable }) as Binding)
        : [],
    }
  }

  const saved = entry.individual
  if (!saved) return { value: undefined, bindings: undefined }
  return { value: saved.value, bindings: [...saved.bindings] }
}

/**
 * 把某个属性的绑定换成新的一组,其它属性原样保留。
 *
 * 切换模式时只该动当前属性 —— 别把别的属性的绑定连累掉。
 */
export function replacePropertyBindings(
  all: readonly Binding[],
  property: FusedProperty,
  next: readonly Binding[]
): Binding[] {
  return [...all.filter(b => b.property !== property), ...next]
}

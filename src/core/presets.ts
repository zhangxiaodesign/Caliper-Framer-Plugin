/**
 * 预设(Preset)—— variable 之上的一层。
 *
 * 一个预设 = **一整套命名的绑定**,例如:
 *
 * 卡片 padding 四边 → 间距.卡片
 * radius 四角 → 圆角.卡片
 * gap 两向 → 间距.紧凑
 *
 * 选中图层一键套用,图层记住自己用的是哪个预设。
 * 之后改预设的组成,所有用它的图层自动重新绑定。
 *
 * 命名取舍:调研过 Tokens Studio 的 "Composition Variable"(几乎同一个概念),
 * 但它已被标为 legacy,而且 W3C 设计令牌规范里 "composite variable" 指的是
 * **另一回事**(值本身由多部分组成,如 shadow = 颜色+偏移+模糊),
 * 沿用会踩名词冲突。「模板/Template」在设计工具语境里通常指整页起点,也不贴。
 * 最后取「预设 / Preset」—— 无歧义,不和任何既有概念撞车。
 */

import { SLOTS, expand, type FusedProperty, type Slot } from "./cssValue.ts"
import { link as linkSlots, unlink as unlinkSlots, type LinkGroups } from "./links.ts"
import {
  replacePropertyBindings,
  restore,
  stashCurrent,
  type BoxMode,
  type ModeMap,
  type ModeStash,
  type PropertyStash,
} from "./modeStash.ts"
import { parseSlotPx } from "./slotView.ts"
import {
  isVariableBinding,
  type Binding,
  type DesignVariable,
  type LogicalBreakpoint,
  type ScaleRule,
} from "./types.ts"
import { resolveVariable, resolvedNumber } from "./valueModel.ts"
import type { CurrentValues } from "./sync.ts"

/**
 * 被 − Remove property 搁置的一个属性—— 移除那一刻的完整切片,
 * 和 preset 里已有的四处状态一一对应,还原时原样贴回去。不发明新结构。
 */
export interface ShelvedProperty {
  /** 该属性的全部槽:variable 槽和字面量槽都要 */
  bindings: Binding[]
  /** 该属性的联动组(LinkGroups[property]) */
  links?: string[][]
  /** 移除那一刻的 All/Each(ModeMap[property]) */
  mode?: BoxMode
  /** 该属性的模式暂存(ModeStash[property]) */
  stash?: PropertyStash
}

export type Shelved = Partial<Record<FusedProperty, ShelvedProperty>>


export interface Preset {
  id: string
  name: string
  /** 这套预设包含哪些绑定 */
  bindings: Binding[]
  /** 套用时一并设置的联动关系 */
  links?: LinkGroups
  /**
   * 每个属性当前生效的是「统一」还是「分别」。
   *
   * 和 Layer 页的 NodeBindingData 同一套形状/语义 —— 预设没有节点可挂,
   * 就存在 Preset 自己身上,重开插件也还在。老数据没有这两个字段 = undefined,
   * 按当前绑定形式推导,所以 SCHEMA_VERSION 不用升。
   */
  modes?: ModeMap
  /** 不生效的那一组的暂存,切回去时还原。见 modeStash.ts。 */
  stash?: ModeStash
  /**
   * 被 − Remove property 搁置起来的属性 —— 加回来时原样还原。
   * 可选字段、老数据没有 = undefined,SCHEMA_VERSION 不用升(和 modes/stash 同一先例)。
   * 🔴 applyPreset / matchesPreset / updatePresetFromLayer 一个字都不许看它 ——
   * 搁置的东西在预设里的身份就是「不在这个预设里」。
   */
  shelved?: Shelved
}

/**
 * 预设编辑器里「分格改绑定」—— 把指定几个格子的旧绑定清掉,再按需写新绑定。
 *
 * `variableId` 为 null = 解绑(只清掉这几格);否则这整批格子都绑到同一个 variable。
 * 这是 preset.bindings 的纯函数版本,UI 层(整属性 + Add property / 分格 picker)都走它。
 */
export function setSlots(
  bindings: readonly Binding[],
  property: FusedProperty,
  slots: readonly Slot<FusedProperty>[],
  variableId: string | null
): Binding[] {
  const rest = bindings.filter(
    b => !(b.property === property && slots.includes(b.slot as Slot<FusedProperty>))
  )
  return variableId === null
    ? rest
    : [...rest, ...slots.map(slot => ({ property, slot, variable: variableId }))]
}

/**
 * 解绑 Preset 中的 variable 时保留当前可见数值。
 *
 * Preset 的纯数值不是「无绑定」的空洞状态,而是字面量 binding;直接调用
 * `setSlots(..., null)` 会把槽删掉,导致 property 消失。解除 variable 时由
 * UI 传入当前档解析值,这里把 variable 槽转换成同一槽位的全局字面量槽。
 * 已经是字面量的槽保持原值(包括 0),没有可解析值的孤儿槽才会被移除。
 */
export function unbindSlotsPreservingValues(
  bindings: readonly Binding[],
  property: FusedProperty,
  slots: readonly Slot<FusedProperty>[],
  valueForSlot: (slot: Slot<FusedProperty>) => number | null
): Binding[] {
  const targetSlots = new Set(slots)
  const rest = bindings.filter(
    b => !(b.property === property && targetSlots.has(b.slot as Slot<FusedProperty>))
  )
  const preserved = slots.flatMap(slot => {
    const current = bindings.find(b => b.property === property && b.slot === slot)
    if (!current) return []
    const value = isVariableBinding(current) ? valueForSlot(slot) : current.value
    return value !== null && Number.isFinite(value) ? [{ property, slot, value }] : []
  })
  return [...rest, ...preserved]
}

/**
 * 把指定几个格子写成**字面量**—— 与 setSlots(绑 variable)平级,
 * preset 编辑器「填数字」走它。
 *
 * 🔴 断点语义:字面量是**跨断点共享的
 * 全局纯数值**,没有断点轴 —— 套用时会写进配对组里的每一个节点。所以对一个
 * 三档数值不同的图层套用带字面量槽的预设,会把三档抹平成一个数。这是有意的,
 * 兜底交互(弹窗问「绑成 variable」还是「采用当前档」)见
 * docs/规格-预设与断点冲突的兜底交互.md,尚未实现。
 */
export function setSlotValues(
  bindings: readonly Binding[],
  property: FusedProperty,
  slots: readonly Slot<FusedProperty>[],
  value: number
): Binding[] {
  const rest = bindings.filter(
    b => !(b.property === property && slots.includes(b.slot as Slot<FusedProperty>))
  )
  return [...rest, ...slots.map(slot => ({ property, slot, value }))]
}

/**
 * 某个具体分量上绑的 variable;没绑 / 是字面量都为 null。
 * 字面量槽不是 variable 引用 —— 一律从这里读,不许裸写 `b.variable`。
 */
export function boundVariable(bindings: readonly Binding[], slot: string): string | null {
  const b = bindings.find(x => x.slot === slot)
  return b && isVariableBinding(b) ? b.variable : null
}

/** 某个具体分量上的绑定(可能是 variable 引用,也可能是字面量);没有为 null */
export function slotBinding(bindings: readonly Binding[], slot: string): Binding | null {
  return bindings.find(x => x.slot === slot) ?? null
}

/** 全部分量绑同一个 variable 才算「统一绑定」;否则 null */
export function allBoundVariable(
  bindings: readonly Binding[],
  property: FusedProperty
): string | null {
  const slots = SLOTS[property] as readonly string[]
  const variables = slots.map(s => boundVariable(bindings, s))
  return variables[0] !== null && variables.every(t => t === variables[0]) ? variables[0] : null
}

/** 预设当前生效的是统一还是分别 —— 有记录用记录,没记录按绑定形式推 */
export function presetCurrentMode(
  modes: ModeMap | undefined,
  property: FusedProperty,
  bindings: readonly Binding[]
): BoxMode {
  const recorded = modes?.[property]
  if (recorded) return recorded
  return allBoundVariable(bindings, property) !== null ? "unified" : "individual"
}

/**
 * 切换预设某个属性的「统一 / 分别」。
 *
 * 和 Layer 页 setUnifiedMode **同一语义**:先把要离开的那一组暂存起来,
 * 切回去时原样还原,数值/绑定不被压平;目标组没存过就按当前绑定推导。
 * 暂存存在 Preset 自己身上(code file),重开插件也还在。
 */
export function switchPresetMode(
  preset: Pick<Preset, "bindings" | "modes" | "stash">,
  property: FusedProperty,
  unified: boolean
): { bindings: Binding[]; modes: ModeMap; stash: ModeStash } {
  const target: BoxMode = unified ? "unified" : "individual"
  const from = presetCurrentMode(preset.modes, property, preset.bindings)
  if (from === target) {
    return {
      bindings: [...preset.bindings],
      modes: preset.modes ?? {},
      stash: preset.stash ?? {},
    }
  }

  const slots = SLOTS[property] as readonly Slot<FusedProperty>[]
  const stash = stashCurrent(preset.stash ?? {}, property, from, null, preset.bindings)
  const saved = restore(stash, property, target, slots)

  let bindings = preset.bindings
  if (saved.bindings !== undefined) {
    // 有存档 —— 原样还原
    bindings = replacePropertyBindings(bindings, property, saved.bindings)
  } else if (target === "unified") {
    // 头一次切到统一:取第一个分量的绑定铺满(与 Layer 页「压成第一个值」同一语义)。
    // 第一个分量可能是字面量 —— 那就把数字铺满,不硬凑 variable。
    const first = bindings.find(b => b.property === property)
    bindings = first
      ? replacePropertyBindings(
          bindings,
          property,
          slots.map(slot =>
            isVariableBinding(first)
              ? ({ property, slot, variable: first.variable } as Binding)
              : ({ property, slot, value: first.value } as Binding)
          )
        )
      : replacePropertyBindings(bindings, property, [])
  }

  return {
    bindings,
    modes: { ...(preset.modes ?? {}), [property]: target },
    stash,
  }
}

/**
 * 预设里联动一对分量的纯函数版 —— 与 Layer 页 setLinked 同一语义:
 * 建立联动时把「主动那一格」的绑定铺到全组(联动的含义就是「它们现在一样」);
 * 解散只动 links,不动任何绑定(各格保留原有 variable,只是不再跟随)。
 */
export function linkPresetSlots(
  preset: Pick<Preset, "bindings" | "links">,
  property: FusedProperty,
  slots: readonly Slot<FusedProperty>[],
  linked: boolean
): { bindings: Binding[]; links: LinkGroups } {
  const current = preset.links ?? {}
  const links = linked
    ? linkSlots(current, property, slots)
    : unlinkSlots(current, property, slots)

  let bindings = preset.bindings
  if (linked) {
    const source = slots[0]
    const sourceBinding = preset.bindings.find(b => b.property === property && b.slot === source)
    const rest = preset.bindings.filter(
      b => !(b.property === property && slots.includes(b.slot as Slot<FusedProperty>))
    )
    // 主动格可能是字面量 —— 联动的含义是「它们现在一样」,数字也一起铺
    bindings = sourceBinding
      ? [
          ...rest,
          ...slots.map(slot =>
            isVariableBinding(sourceBinding)
              ? ({ property, slot, variable: sourceBinding.variable } as Binding)
              : ({ property, slot, value: sourceBinding.value } as Binding)
          ),
        ]
      : rest
  }
  return { bindings, links }
}

/**
 * 预设覆盖了哪些「属性 + 分量」。
 *
 * 套用时只动这些格子,**不碰预设没提到的属性** ——
 * 一个只管 padding 的预设不该把图层的圆角清掉。
 */
export function coveredSlots(preset: Preset): Map<FusedProperty, Set<string>> {
  const covered = new Map<FusedProperty, Set<string>>()
  for (const binding of preset.bindings) {
    let set = covered.get(binding.property)
    if (!set) {
      set = new Set()
      covered.set(binding.property, set)
    }
    set.add(binding.slot)
  }
  return covered
}

/**
 * 把预设套到一个节点的现有绑定上。
 *
 * 规则:预设覆盖到的格子按预设走,其余格子**原样保留**。
 */
export function applyPreset(existing: readonly Binding[], preset: Preset): Binding[] {
  const covered = coveredSlots(preset)
  const kept = existing.filter(b => !covered.get(b.property)?.has(b.slot))
  return [...kept, ...preset.bindings]
}

/**
 * 某个属性某个分量在当前画布值里的 px 值;读不出(没值 / auto / 百分比)为 null。
 *
 * `presetFromBindings` 收字面量槽和 `hasCapturableContent` 算默认勾选共用这同一个判据
 * (同源复用铁律,)—— 不许两处各写一遍 expand + parseSlotPx。
 */
function slotPxOf(
  values: CurrentValues,
  property: FusedProperty,
  index: number
): number | null {
  const raw = values[property]
  // 空(没值 / 空串)—— 不收;expand(null) 会展开成 0px,不能拿它当「有值」
  if (raw === null || raw === undefined || raw.trim() === "") return null
  const parts = expand(property, raw)
  return parseSlotPx(parts[index] ?? null)
}

/**
 * 这个图层在该属性上有没有可收进预设的内容:有绑定,或画布值至少一格读得出 px。
 *
 * 新建预设属性勾选行的**默认勾选**依据 —— 保证默认行为和 之前完全一致
 * (今天就是有内容才收,勾选框只是把既有行为显形)。和 `presetFromBindings` 同源。
 */
export function hasCapturableContent(
  bindings: readonly Binding[],
  values: CurrentValues,
  property: FusedProperty
): boolean {
  if (bindings.some(b => b.property === property)) return true
  const slots = SLOTS[property] as readonly string[]
  return slots.some((_, index) => slotPxOf(values, property, index) !== null)
}

/**
 * 从一个节点的当前绑定**反向**生成预设内容 —— 「用这个图层的设置新建预设」。
 *
 * 纯数值的格子现在**收进预设**(决策 #4 早定了「两种都存」,
 * 之前的注释是代码自己下的相反结论,连同行为一起改掉)。
 * 只收录「有值」的数值格子 —— 空的不收。
 *
 * `properties` 是**新建时勾选的属性集合** —— 勾掉的属性,它的变量绑定、
 * 字面量槽、联动组一律不进预设。`values` 和 `properties` 都必填、不许给默认值
 * (操作规范 「失效开放」:给了默认值,漏改的调用点会静默回到旧行为,闸门一声不吭)。
 */
export function presetFromBindings(
  name: string,
  id: string,
  bindings: readonly Binding[],
  links: LinkGroups,
  /** 节点的当前 CSS 值 —— 没绑定的格子用它判断有没有「有值」 */
  values: CurrentValues,
  /** 收哪些属性 —— 新建预设的属性勾选 */
  properties: readonly FusedProperty[]
): Preset {
  // 🔴 过滤要作用于三处:bindings / 字面量循环 / links —— 少一处都是 bug
  const filteredBindings = bindings.filter(b => properties.includes(b.property))
  const covered = new Set(filteredBindings.map(b => `${b.property}:${b.slot}`))
  const literals: Binding[] = []
  for (const property of properties) {
    const slots = SLOTS[property] as readonly string[]
    slots.forEach((slot, index) => {
      if (covered.has(`${property}:${slot}`)) return
      const px = slotPxOf(values, property, index)
      if (px === null) return // 读不出 px(比如 auto / 百分比)—— 不收
      literals.push({ property, slot: slot as Slot<FusedProperty>, value: px })
    })
  }
  const filteredLinks: LinkGroups = {}
  for (const property of properties) {
    if (links[property]) filteredLinks[property] = links[property]
  }
  return {
    id,
    name,
    bindings: [...filteredBindings, ...literals],
    ...(Object.keys(filteredLinks).length > 0 ? { links: filteredLinks } : {}),
  }
}

/**
 * 节点当前状态和预设是否一致。
 *
 * 用来在 UI 上标出「这个图层用着预设 X,但已经被改过了」。
 *
 * 字面量槽和「节点当前画布值」比,variable 槽仍和 bindings 比。
 * 创建预设(presetFromBindings)把画布数值收成字面量槽存进 preset、但一个字都不
 * 写回节点;套用预设(applyPreset)才把字面量槽写进节点。拿 preset 的每一条去节点
 * bindings 里找,那些字面量槽在 bindings 里根本不存在 → 新建的预设立刻 Modified。
 * 语义本来就该这样:字面量槽描述的是「这一格就是这个数字」,那个数字住在画布上。
 * 顺带补上的漏洞:用户在画布上把字面量槽的数字改掉,旧实现也不亮(改的是画布,
 * 不是 bindings)—— 现在会亮,这才是 Modified 该有的含义。
 *
 * @param values 节点当前的画布值 —— 必填,不许给默认值退回旧行为(操作规范
 * 「失效开放」:给了默认值,漏传的调用点就静默回到旧行为,闸门一声不吭)。
 */
export function matchesPreset(
  bindings: readonly Binding[],
  preset: Preset,
  /** 节点当前的画布值 —— 字面量槽要和它比 */
  values: CurrentValues
): boolean {
  return preset.bindings.every(want => {
    // 字面量槽 → 和节点当前画布值比。
    // 读不出 px(auto / 百分比)→ 当作不匹配,不许当成相等。
    if (!isVariableBinding(want)) {
      const raw = values[want.property]
      const parts = expand(want.property, raw ?? null)
      const slots = SLOTS[want.property] as readonly string[]
      const index = slots.indexOf(want.slot as string)
      if (index < 0) return false
      const px = parseSlotPx(parts[index] ?? null)
      return px !== null && px === want.value
    }
    // variable 槽对 variable 槽—— 行为不变
    return bindings.some(
      have =>
        have.property === want.property &&
        have.slot === want.slot &&
        isVariableBinding(have) &&
        have.variable === want.variable
    )
  })
}

/**
 * 找出当前选中图层上真正偏离 Preset 的数值槽。
 *
 * `matchesPreset` 仍负责兼容旧的「variable id 是否一致」判定;UI 的 Modified
 * 标示需要更精细的目标,所以这里把每一条 Preset binding 与当前画布值比较。
 * 字面量直接比较全局数字,variable 则比较当前断点的有效解析值。解析不出
 * variable 数值时不制造琥珀标示,交给 unresolved 状态表达。
 */
export function presetDriftSlots(
  preset: Pick<Preset, "bindings">,
  values: CurrentValues,
  variables: readonly DesignVariable[],
  breakpoints: readonly LogicalBreakpoint[],
  breakpointId: string | null,
  /** 第 3a 期:引用刻度要基准才能算出期望值 */
  scale?: ScaleRule
): Set<string> {
  const drifted = new Set<string>()
  const context = { variables, breakpoints, scale }

  for (const want of preset.bindings) {
    const slots = SLOTS[want.property] as readonly string[]
    const index = slots.indexOf(want.slot as string)
    if (index < 0) continue

    const actual = parseSlotPx(expand(want.property, values[want.property] ?? null)[index] ?? null)
    const expected = isVariableBinding(want)
      ? (() => {
          const variable = variables.find(candidate => candidate.id === want.variable)
          return variable ? resolvedNumber(resolveVariable(context, variable, breakpointId)) : null
        })()
      : want.value

    // 没有有效 variable 数值时已有 unresolved 语义,不要把未知误标成数值漂移。
    if (expected !== null && (actual === null || actual !== expected)) {
      drifted.add(`${want.property}:${want.slot}`)
    }
  }

  return drifted
}

/** 预设覆盖了哪些属性、各覆盖了几个分量 —— 文案由 UI 层组装,core 不知道界面语言 */
export interface PresetCoverage {
  property: FusedProperty
  covered: number
  total: number
}

export function describePreset(preset: Preset): PresetCoverage[] {
  const covered = coveredSlots(preset)
  const parts: PresetCoverage[] = []
  for (const [property, slots] of covered) {
    parts.push({
      property,
      covered: slots.size,
      total: (SLOTS[property] as readonly string[]).length,
    })
  }
  return parts
}

// ── 一步移除属性(搁置)—— 可逆的「− Remove property」────────────────

/**
 * 移除预设里的一个属性 —— 把该属性的绑定 / 联动 / 模式 / 暂存**原样搬进快照**,
 * 不是清掉。加回来时(`restorePresetProperty`)原样贴回。
 *
 * 🔴 活状态四处都清干净(清 bindings 走既有 `setSlots(..., null)`,不许另写 filter),
 * 同时四处都要进 `shelved[property]` —— 只清不搬 = 还原后东西全没了,等于没救回来;
 * 只搬不清 = 属性还留在预设里,`describePreset` 仍算覆盖。
 * 同一属性再次移除 → 覆盖旧快照,只留最近一次(没有 undo 就别假装有历史栈)。
 */
export function removePresetProperty(
  preset: Pick<Preset, "bindings" | "links" | "modes" | "stash" | "shelved">,
  property: FusedProperty
): { bindings: Binding[]; links: LinkGroups; modes: ModeMap; stash: ModeStash; shelved: Shelved } {
  const allSlots = SLOTS[property] as readonly Slot<FusedProperty>[]
  const snapshot: ShelvedProperty = {
    // 该属性的全部槽:variable 槽和字面量槽都要
    bindings: preset.bindings.filter(b => b.property === property),
    ...(preset.links?.[property] ? { links: preset.links[property] } : {}),
    ...(preset.modes?.[property] ? { mode: preset.modes[property] } : {}),
    ...(preset.stash?.[property] ? { stash: preset.stash[property] } : {}),
  }

  const links: LinkGroups = { ...(preset.links ?? {}) }
  delete links[property]
  const modes: ModeMap = { ...(preset.modes ?? {}) }
  delete modes[property]
  const stash: ModeStash = { ...(preset.stash ?? {}) }
  delete stash[property]

  return {
    bindings: setSlots(preset.bindings, property, allSlots, null),
    links,
    modes,
    stash,
    shelved: { ...(preset.shelved ?? {}), [property]: snapshot },
  }
}

/**
 * 还原一个被搁置的属性 —— 把快照原样贴回活状态,快照随即删掉。
 * 没有快照时返回 null(调用方回落到「选变量」那条路)。
 */
export function restorePresetProperty(
  preset: Pick<Preset, "bindings" | "links" | "modes" | "stash" | "shelved">,
  property: FusedProperty
): { bindings: Binding[]; links: LinkGroups; modes: ModeMap; stash: ModeStash; shelved: Shelved } | null {
  const snap = preset.shelved?.[property]
  if (!snap) return null

  const shelved: Shelved = { ...(preset.shelved ?? {}) }
  delete shelved[property]

  return {
    // 移除时活状态已经清干净 → 直接把快照的绑定贴回去(其它属性原样保留)
    bindings: replacePropertyBindings(preset.bindings, property, snap.bindings),
    links: snap.links
      ? { ...(preset.links ?? {}), [property]: snap.links }
      : (preset.links ?? {}),
    modes: snap.mode
      ? { ...(preset.modes ?? {}), [property]: snap.mode }
      : (preset.modes ?? {}),
    stash: snap.stash
      ? { ...(preset.stash ?? {}), [property]: snap.stash }
      : (preset.stash ?? {}),
    shelved,
  }
}

/**
 * 用图层现状更新一个已有预设 —— 作用域 = 这个预设**已经管着的那些属性**()。
 *
 * 三条语义,逐条都有测试:
 * 1. 🔴 作用域 = `coveredSlots(preset)` 的 key。一个只管 padding + gap 的预设,
 * Update 之后不许把 radius 加回来 —— 用户在 / 里表达过的范围,
 * 不能被一次 Update 悄悄推翻。
 * 2. 收字面量,和新建同一条路 —— 内部调 `presetFromBindings(…, scope)`,不另写捕获逻辑。
 * 3. 被重写的那些属性,`stash` 要清掉(`modes` 保留)。暂存的是「上一版绑定的非生效
 * 那一组」,绑定整批换掉后它已经过期;留着的话用户切一次 All/Each,旧值会倒回来。
 * 4. 兜底:scope 为空(空预设)→ 回落到「图层上有内容的全部属性」。
 * 5. 🔴 一个字都不许碰 `shelved`。被搁置的属性不在 scope 里,Update 既不会把它加回来,
 * 也不会把它的快照冲掉。
 */
export function updatePresetFromLayer(
  preset: Preset,
  bindings: readonly Binding[],
  links: LinkGroups,
  values: CurrentValues
): Preset {
  const scope = [...coveredSlots(preset).keys()]
  const properties =
    scope.length > 0
      ? scope
      : (["padding", "gap", "borderRadius"] as FusedProperty[]).filter(p =>
          hasCapturableContent(bindings, values, p)
        )

  const rebuilt = presetFromBindings(preset.name, preset.id, bindings, links, values, properties)

  // 被重写的属性 stash 清掉;不在 scope 里的(含被搁置的)stash 原样保留
  const scopeSet = new Set(properties)
  const stash: ModeStash = {}
  for (const [prop, entry] of Object.entries(preset.stash ?? {})) {
    if (!scopeSet.has(prop as FusedProperty)) stash[prop as FusedProperty] = entry
  }

  return {
    ...rebuilt,
    modes: preset.modes,
    // 始终带 stash(空对象也带)—— 调用方用 `updatePreset({ stash: next.stash })`
    // 整体替换暂存;这里省略会导致 next.stash === undefined,spread 时把旧 stash 整个删掉
    stash,
    ...(preset.shelved ? { shelved: preset.shelved } : {}),
  }
}

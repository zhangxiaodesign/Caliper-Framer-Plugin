import { test } from "node:test"
import assert from "node:assert/strict"

import {
  applyPreset,
  coveredSlots,
  describePreset,
  hasCapturableContent,
  linkPresetSlots,
  matchesPreset,
  presetDriftSlots,
  presetCurrentMode,
  presetFromBindings,
  removePresetProperty,
  restorePresetProperty,
  setSlotValues,
  setSlots,
  switchPresetMode,
  unbindSlotsPreservingValues,
  updatePresetFromLayer,
  type Preset,
} from "./presets.ts"
import {
  isVariableBinding,
  type Binding,
  type DesignVariable,
  type LogicalBreakpoint,
} from "./types.ts"
import type { CurrentValues } from "./sync.ts"
import type { FusedProperty } from "./cssValue.ts"
import type { LinkGroups } from "./links.ts"

/** 测试断言辅助:后 Binding 是联合类型,取 variable 名要过判别函数 */
const tok = (b: Binding) => (isVariableBinding(b) ? b.variable : null)

const cardPreset: Preset = {
  id: "p1",
  name: "卡片",
  bindings: [
    ...(["top", "right", "bottom", "left"] as const).map(slot => ({
      property: "padding" as const,
      slot,
      variable: "spacing.card",
    })),
    ...(["topLeft", "topRight", "bottomRight", "bottomLeft"] as const).map(slot => ({
      property: "borderRadius" as const,
      slot,
      variable: "radius.card",
    })),
  ],
}

test("coveredSlots: 列出预设管到的格子", () => {
  const covered = coveredSlots(cardPreset)
  assert.equal(covered.get("padding")?.size, 4)
  assert.equal(covered.get("borderRadius")?.size, 4)
  // 没提到 gap
  assert.equal(covered.get("gap"), undefined)
})

test("applyPreset: 覆盖到的格子按预设走", () => {
  const result = applyPreset([], cardPreset)
  assert.equal(result.length, 8)
  assert.ok(result.every(b => tok(b) === "spacing.card" || tok(b) === "radius.card"))
})

test("applyPreset: 预设没提到的属性原样保留", () => {
  const existing: Binding[] = [{ property: "gap", slot: "horizontal", variable: "spacing.tight" }]
  const result = applyPreset(existing, cardPreset)

  // gap 绑定必须还在 —— 只管 padding/radius 的预设不该把 gap 清掉
  assert.ok(
    result.some(b => b.property === "gap" && tok(b) === "spacing.tight"),
    "预设没覆盖的 gap 应该保留"
  )
  assert.equal(result.length, 9)
})

test("applyPreset: 同一个格子上的旧绑定被替换,不会重复", () => {
  const existing: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.old" }]
  const result = applyPreset(existing, cardPreset)

  const topBindings = result.filter(b => b.property === "padding" && b.slot === "top")
  assert.equal(topBindings.length, 1)
  assert.equal(tok(topBindings[0]), "spacing.card")
})

test("applyPreset: 部分覆盖的预设只动它管的那几格", () => {
  const partial: Preset = {
    id: "p2",
    name: "只管左右",
    bindings: [
      { property: "padding", slot: "left", variable: "spacing.gutter" },
      { property: "padding", slot: "right", variable: "spacing.gutter" },
    ],
  }
  const existing: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.keep" },
    { property: "padding", slot: "left", variable: "spacing.old" },
  ]
  const result = applyPreset(existing, partial)

  assert.equal(tok(result.find(b => b.slot === "top")!), "spacing.keep")
  assert.equal(tok(result.find(b => b.slot === "left")!), "spacing.gutter")
})

test("matchesPreset: 一致 / 被改过", () => {
  const applied = applyPreset([], cardPreset)
  // cardPreset 全是 variable 槽,和 bindings 比;values 传空即可(没有字面量槽要查)
  assert.equal(matchesPreset(applied, cardPreset, {}), true)

  const tampered = applied.map(b =>
    b.property === "padding" && b.slot === "top" ? { ...b, variable: "spacing.other" } : b
  )
  assert.equal(matchesPreset(tampered, cardPreset, {}), false)
})

test("matchesPreset: 多出来的绑定不影响判定", () => {
  const applied = [
    ...applyPreset([], cardPreset),
    { property: "gap" as const, slot: "horizontal" as const, variable: "spacing.extra" },
  ]
  assert.equal(matchesPreset(applied, cardPreset, {}), true)
})

/**
 * 的四种情形 —— 复现「新建预设立刻 Modified」的真实路径:
 * 节点 padding 全绑 spacing.card;borderRadius 没有绑定,但画布上有 40·15·40·40。
 * presetFromBindings 把 borderRadius 的四个画布值收成**字面量槽**存进 preset,
 * 一个字都不写回节点 → 字面量槽只住在 preset 里,不在节点 bindings 里。
 */
function literalScenario(): {
  nodeBindings: Binding[]
  values: CurrentValues
  preset: Preset
} {
  const nodeBindings: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.card" },
    { property: "padding", slot: "right", variable: "spacing.card" },
    { property: "padding", slot: "bottom", variable: "spacing.card" },
    { property: "padding", slot: "left", variable: "spacing.card" },
  ]
  const values: CurrentValues = {
    padding: "40px 15px 40px 40px",
    borderRadius: "40px 15px 40px 40px",
  }
  const preset = presetFromBindings("test 1", "p-new", nodeBindings, {}, values, ["padding", "borderRadius"])
  assert.ok(
    preset.bindings.some(b => !isVariableBinding(b)),
    "预设里应有 radius 的字面量槽,才能复现本轮的病"
  )
  return { nodeBindings, values, preset }
}

test("matchesPreset #1:刚建出的预设,节点一个字没改 → 不 Modified(本轮的病)", () => {
  const { nodeBindings, values, preset } = literalScenario()
  // 旧实现拿字面量槽去节点 bindings 里找必然落空 → every 立刻 false → Modified。
  // 新实现:字面量槽和节点当前画布值比 → 相等 → 不 Modified。
  assert.equal(matchesPreset(nodeBindings, preset, values), true)
})

test("matchesPreset #2:画布上把字面量槽的数字改了 → Modified(今天漏的)", () => {
  const { nodeBindings, values, preset } = literalScenario()
  // 用户在画布上把 radius 的 topLeft 从 40 改成 60 —— bindings 没变,旧实现不亮
  assert.equal(
    matchesPreset(nodeBindings, preset, { ...values, borderRadius: "60px 15px 40px 40px" }),
    false
  )
})

test("matchesPreset #3:variable 槽被解绑 / 改绑别的 variable → Modified(旧行为不回归)", () => {
  const { nodeBindings, values, preset } = literalScenario()
  const rebind = nodeBindings.map(b =>
    b.slot === "top" ? { ...b, variable: "spacing.other" } : b
  )
  assert.equal(matchesPreset(rebind, preset, values), false)
  const unbind = nodeBindings.filter(b => b.slot !== "top")
  assert.equal(matchesPreset(unbind, preset, values), false)
})

test("matchesPreset #4:某格读不出 px(auto)→ 不匹配 → Modified,不许当成相等", () => {
  const { nodeBindings, values, preset } = literalScenario()
  // radius 在画布上变成 auto —— 读不出 px,不许当「相等」糊过去
  assert.equal(matchesPreset(nodeBindings, preset, { ...values, borderRadius: "auto" }), false)
})

test("presetFromBindings: 从图层反向建预设", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.a" }]
  const preset = presetFromBindings("我的", "p3", bindings, { padding: [["top", "bottom"]] }, {}, ["padding"])

  assert.equal(preset.name, "我的")
  assert.deepEqual(preset.bindings, bindings)
  assert.deepEqual(preset.links, { padding: [["top", "bottom"]] })
})

test("presetFromBindings: 没有联动时不写 links 字段", () => {
  const preset = presetFromBindings("空", "p4", [], {}, {}, [])
  assert.equal("links" in preset, false)
})

test("describePreset: 全覆盖 vs 部分覆盖", () => {
  assert.deepEqual(describePreset(cardPreset), [
    { property: "padding", covered: 4, total: 4 },
    { property: "borderRadius", covered: 4, total: 4 },
  ])

  const partial: Preset = {
    id: "p5",
    name: "半个",
    bindings: [{ property: "padding", slot: "left", variable: "t" }],
  }
  assert.deepEqual(describePreset(partial), [{ property: "padding", covered: 1, total: 4 }])
})

test("describePreset: 空预设不崩", () => {
  assert.deepEqual(describePreset({ id: "p6", name: "空", bindings: [] }), [])
})

test("setSlots: 单格绑 variable 会替换旧绑定、不重复", () => {
  const before: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.old" },
    { property: "padding", slot: "bottom", variable: "spacing.card" },
  ]
  const after = setSlots(before, "padding", ["top"], "spacing.new")
  assert.deepEqual(
    after.filter(b => b.property === "padding" && b.slot === "top"),
    [{ property: "padding", slot: "top", variable: "spacing.new" }]
  )
  // 没动的格子原样保留
  assert.ok(after.some(b => b.slot === "bottom" && tok(b) === "spacing.card"))
})

test("setSlots: 整属性绑同一 variable(传全部格子)", () => {
  const after = setSlots([], "padding", ["top", "right", "bottom", "left"], "spacing.card")
  assert.equal(after.length, 4)
  assert.ok(after.every(b => tok(b) === "spacing.card"))
})

test("setSlots: variableId null = 只解绑这几格,别的属性不受影响", () => {
  const before: Binding[] = [
    { property: "padding", slot: "top", variable: "a" },
    { property: "padding", slot: "bottom", variable: "b" },
    { property: "gap", slot: "horizontal", variable: "c" },
  ]
  const after = setSlots(before, "padding", ["top"], null)
  assert.equal(after.some(b => b.property === "padding" && b.slot === "top"), false)
  assert.ok(after.some(b => b.property === "padding" && b.slot === "bottom"))
  assert.ok(after.some(b => b.property === "gap" && b.slot === "horizontal"))
})

test("unbindSlotsPreservingValues: variable 全部解绑后变成全局字面量,且保留 0", () => {
  const before: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.card" },
    { property: "padding", slot: "right", variable: "spacing.card" },
    { property: "padding", slot: "bottom", variable: "spacing.card" },
    { property: "padding", slot: "left", value: 0 },
  ]
  const after = unbindSlotsPreservingValues(
    before,
    "padding",
    ["top", "right", "bottom", "left"],
    slot => (slot === "left" ? null : 24)
  )
  assert.deepEqual(after, [
    { property: "padding", slot: "top", value: 24 },
    { property: "padding", slot: "right", value: 24 },
    { property: "padding", slot: "bottom", value: 24 },
    { property: "padding", slot: "left", value: 0 },
  ])
})

test("linkPresetSlots: 建立联动把主动格的绑定铺到全组", () => {
  const p: Preset = {
    id: "p7",
    name: "半联动",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.card" },
      { property: "padding", slot: "bottom", variable: "spacing.md" },
    ],
  }
  const next = linkPresetSlots(p, "padding", ["top", "bottom"], true)
  // top 是主动格 → bottom 跟着换成 card
  assert.equal(tok(next.bindings.filter(b => b.slot === "top")[0]), "spacing.card")
  assert.equal(tok(next.bindings.filter(b => b.slot === "bottom")[0]), "spacing.card")
  assert.deepEqual(next.links.padding, [["top", "bottom"]])
})

test("linkPresetSlots: 主动格没绑定 → 全组解绑(它们现在一样)", () => {
  const p: Preset = {
    id: "p8",
    name: "没绑的",
    bindings: [{ property: "padding", slot: "left", variable: "spacing.card" }],
  }
  const next = linkPresetSlots(p, "padding", ["top", "bottom"], true)
  assert.equal(next.bindings.some(b => b.slot === "top" || b.slot === "bottom"), false)
  // 没动的 left 原样保留
  assert.ok(next.bindings.some(b => b.slot === "left" && tok(b) === "spacing.card"))
})

test("linkPresetSlots: 解散只动 links,绑定一个都不动", () => {
  const p: Preset = {
    id: "p9",
    name: "联动中",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.card" },
      { property: "padding", slot: "bottom", variable: "spacing.card" },
    ],
    links: { padding: [["top", "bottom"]] },
  }
  const next = linkPresetSlots(p, "padding", ["top", "bottom"], false)
  assert.deepEqual(next.bindings, p.bindings)
  assert.deepEqual(next.links, {})
})

// ── Preset All/Sides 暂存 ──────────────────────────────

const sidesBindings: Binding[] = [
  { property: "padding", slot: "top", variable: "spacing.card" },
  { property: "padding", slot: "right", variable: "spacing.page" },
  { property: "padding", slot: "bottom", variable: "spacing.card" },
  { property: "padding", slot: "left", variable: "spacing.page" },
]

test("预设切换 All/Sides —— 四个不同 variable 压成 All 后再切回 Sides 原样还原", () => {
  let preset: Preset = { id: "p10", name: "四边分开", bindings: sidesBindings }

  // 初始:混绑 → individual
  assert.equal(presetCurrentMode(undefined, "padding", preset.bindings), "individual")

  // 切到 All:没有存档 → 取第一个分量的 variable 铺满
  const toAll = switchPresetMode(preset, "padding", true)
  assert.equal(toAll.modes.padding, "unified")
  assert.equal(
    toAll.bindings.filter(b => b.property === "padding").every(b => tok(b) === "spacing.card"),
    true
  )
  assert.ok(toAll.stash.padding?.individual, "离开的 individual 组要存进暂存")

  preset = { ...preset, ...toAll }

  // 切回 Sides:individual 存档还原 —— 四个不同 variable 回来了
  const back = switchPresetMode(preset, "padding", false)
  assert.equal(back.modes.padding, "individual")
  assert.deepEqual(
    back.bindings.filter(b => b.property === "padding").sort((a, b) => a.slot.localeCompare(b.slot)),
    [...sidesBindings].sort((a, b) => a.slot.localeCompare(b.slot))
  )
})

test("切换不改动其它属性的绑定", () => {
  const preset: Preset = {
    id: "p11",
    name: "带 gap",
    bindings: [
      ...sidesBindings,
      { property: "gap", slot: "horizontal", variable: "spacing.md" },
    ],
  }
  const next = switchPresetMode(preset, "padding", true)
  assert.ok(next.bindings.some(b => b.property === "gap" && b.slot === "horizontal" && tok(b) === "spacing.md"))
})

test("记录过的模式不再从绑定推断 —— 四边同 variable 也保持 individual", () => {
  const preset: Preset = {
    id: "p12",
    name: "记录过",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.card" },
      { property: "padding", slot: "right", variable: "spacing.card" },
      { property: "padding", slot: "bottom", variable: "spacing.card" },
      { property: "padding", slot: "left", variable: "spacing.card" },
    ],
    modes: { padding: "individual" },
  }
  assert.equal(presetCurrentMode(preset.modes, "padding", preset.bindings), "individual")
  // 切到 All 再切回 Sides:模式记录跟着走,不会因为绑定一样就跳回 All
  const toAll = switchPresetMode(preset, "padding", true)
  assert.equal(toAll.modes.padding, "unified")
  const back = switchPresetMode({ ...preset, ...toAll }, "padding", false)
  assert.equal(back.modes.padding, "individual")
})

test("老数据没有 modes/stash(undefined)按当前绑定推导,不崩", () => {
  const preset: Preset = { id: "p13", name: "老数据", bindings: sidesBindings }
  const next = switchPresetMode(preset, "padding", true)
  assert.equal(next.modes.padding, "unified")
  assert.equal(next.stash.padding?.individual?.bindings.length, 4)
})

// ── preset 槽位支持字面量 ───────────────────────────────

test("setSlotValues: 把格子写成字面量,替换旧绑定不重复", () => {
  const before: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.old" },
    { property: "padding", slot: "bottom", variable: "spacing.card" },
  ]
  const after = setSlotValues(before, "padding", ["top"], 24)
  assert.deepEqual(
    after.filter(b => b.property === "padding" && b.slot === "top"),
    [{ property: "padding", slot: "top", value: 24 }]
  )
  // 没动的 bottom 原样保留
  assert.equal(tok(after.find(b => b.slot === "bottom")!), "spacing.card")
})

test("applyPreset: 同时含 variable 槽和数字槽,两种都落到节点上", () => {
  const preset: Preset = {
    id: "p-literal-1",
    name: "混合",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.card" },
      { property: "padding", slot: "left", value: 12 },
    ],
  }
  const result = applyPreset([], preset)
  const top = result.find(b => b.property === "padding" && b.slot === "top")
  const left = result.find(b => b.property === "padding" && b.slot === "left")
  assert.equal(tok(top!), "spacing.card")
  assert.deepEqual(left, { property: "padding", slot: "left", value: 12 })
})

test("applyPreset: 数字槽覆盖节点上旧的 variable 绑定", () => {
  const existing: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.old" }]
  const preset: Preset = {
    id: "p-literal-2",
    name: "数字优先",
    bindings: [{ property: "padding", slot: "top", value: 8 }],
  }
  const result = applyPreset(existing, preset)
  const top = result.find(b => b.property === "padding" && b.slot === "top")
  assert.deepEqual(top, { property: "padding", slot: "top", value: 8 })
})

test("presetFromBindings: 收录有值的数值格子;空的不收", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.a" }]
  const preset = presetFromBindings("我的", "p-literal-3", bindings, {}, {
    padding: "80px 40px 80px 40px", // top 已绑;right/bottom/left 收字面量
    gap: null,                       // 空 → 不收
  }, ["padding", "gap"])
  const bySlot = (slot: string) => preset.bindings.find(b => b.slot === slot)
  assert.equal(tok(bySlot("top")!), "spacing.a")
  assert.deepEqual(bySlot("right"), { property: "padding", slot: "right", value: 40 })
  assert.deepEqual(bySlot("bottom"), { property: "padding", slot: "bottom", value: 80 })
  assert.deepEqual(bySlot("left"), { property: "padding", slot: "left", value: 40 })
  assert.equal(preset.bindings.some(b => b.property === "gap"), false)
})

test("presetFromBindings: 读不出 px 的格子(非 px / 空)不收", () => {
  const preset = presetFromBindings("空", "p-literal-4", [], {}, {
    borderRadius: "50%", // 读不出 px → 不收
    gap: "auto",          // 读不出 px → 不收
  }, ["borderRadius", "gap"])
  assert.deepEqual(preset.bindings, [])
})

test("presetFromBindings: 节点上已有的字面量绑定原样收", () => {
  const bindings: Binding[] = [
    { property: "padding", slot: "top", value: 12 },
  ]
  const preset = presetFromBindings("已有字面量", "p-literal-5", bindings, {}, {}, ["padding"])
  assert.deepEqual(preset.bindings, [{ property: "padding", slot: "top", value: 12 }])
})

test("matchesPreset: variable 槽和字面量槽各自判得对", () => {
  const preset: Preset = {
    id: "p-literal-6",
    name: "混合",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.card" },
      { property: "padding", slot: "left", value: 12 },
    ],
  }
  // 字面量槽和「节点当前画布值」比,variable 槽仍和 bindings 比。
  // top 的 spacing.card 在节点 bindings 里;left 的 12 住在画布上(不在 bindings 里)。
  const nodeBindings: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.card" },
  ]
  const values: CurrentValues = { padding: "24px 0px 0px 12px" }
  // 两种都对齐 → 一致(节点 bindings 里有 top 的 variable;画布 left = 12)
  assert.equal(matchesPreset(nodeBindings, preset, values), true)

  // variable 槽被解绑(top 不在 bindings 里)→ 不一致
  assert.equal(matchesPreset([], preset, values), false)

  // variable 槽被改成别的 variable → 不一致
  assert.equal(
    matchesPreset(
      [{ property: "padding", slot: "top", variable: "spacing.other" }],
      preset,
      values
    ),
    false
  )

  // 字面量槽在画布上被改掉(left 从 12 变 99)→ 不一致(今天漏的那条)
  assert.equal(matchesPreset(nodeBindings, preset, { padding: "24px 0px 0px 99px" }), false)

  // 画布值读不出 px(auto)→ 不匹配,不许当成相等
  assert.equal(matchesPreset(nodeBindings, preset, { padding: "auto" }), false)
})

test("presetDriftSlots: 只标出当前 canvas 与 Preset 有效值不一致的槽", () => {
  const breakpoints: LogicalBreakpoint[] = [
    { id: "desktop", name: "Desktop", order: 100, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 50, isPrimary: false },
  ]
  const variables: DesignVariable[] = [
    { id: "spacing.responsive", name: "responsive", category: "spacing", values: { desktop: 24, tablet: 16 } },
  ]
  const preset: Preset = {
    id: "p-drift",
    name: "Drift",
    bindings: [
      { property: "padding", slot: "top", value: 20 },
      { property: "padding", slot: "right", value: 12 },
      { property: "padding", slot: "bottom", variable: "spacing.responsive" },
    ],
  }

  assert.deepEqual(
    [...presetDriftSlots(preset, { padding: "20px 99px 16px 0px" }, variables, breakpoints, "tablet")],
    ["padding:right"]
  )
  assert.deepEqual(
    [...presetDriftSlots(preset, { padding: "20px 12px 24px 0px" }, variables, breakpoints, "tablet")],
    ["padding:bottom"]
  )
  assert.deepEqual(
    [...presetDriftSlots(preset, { padding: "20px 12px 16px 0px" }, variables, breakpoints, "tablet")],
    []
  )
})

test("switchPresetMode: 第一个分量是字面量时,切统一把数字铺满", () => {
  const preset: Preset = {
    id: "p-literal-7",
    name: "字面量统一",
    bindings: [
      { property: "padding", slot: "top", value: 24 },
      { property: "padding", slot: "right", value: 24 },
      { property: "padding", slot: "bottom", value: 24 },
      { property: "padding", slot: "left", value: 24 },
    ],
  }
  const next = switchPresetMode(preset, "padding", true)
  assert.equal(next.modes.padding, "unified")
  assert.ok(
    next.bindings
      .filter(b => b.property === "padding")
      .every(b => !isVariableBinding(b) && b.value === 24)
  )
})

test("linkPresetSlots: 主动格是字面量 → 联动把数字铺到全组", () => {
  const p: Preset = {
    id: "p-literal-8",
    name: "字面量联动",
    bindings: [
      { property: "padding", slot: "top", value: 12 },
      { property: "padding", slot: "bottom", variable: "spacing.md" },
    ],
  }
  const next = linkPresetSlots(p, "padding", ["top", "bottom"], true)
  const top = next.bindings.find(b => b.slot === "top")
  const bottom = next.bindings.find(b => b.slot === "bottom")
  assert.deepEqual(top, { property: "padding", slot: "top", value: 12 })
  assert.deepEqual(bottom, { property: "padding", slot: "bottom", value: 12 })
  assert.deepEqual(next.links.padding, [["top", "bottom"]])
})

// ── 新建预设的属性勾选 ──────────────────────────────────

test("#1:只勾 padding+gap → radius 的字面量槽和变量绑定都不进 preset", () => {
  const bindings: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.a" },
    { property: "borderRadius", slot: "topLeft", variable: "radius.card" },
  ]
  const values: CurrentValues = { padding: "80px", gap: "12px", borderRadius: "16px" }
  const preset = presetFromBindings("间距", "p-r32-1", bindings, {}, values, ["padding", "gap"])
  // radius 的变量绑定被过滤掉,字面量槽也不收
  assert.equal(preset.bindings.some(b => b.property === "borderRadius"), false)
  // padding + gap 照常收
  assert.ok(preset.bindings.some(b => b.property === "padding" && isVariableBinding(b)))
  assert.ok(preset.bindings.some(b => b.property === "gap"))
})

test("#2:只勾 padding → links 里 gap 的联动组被丢掉;全丢完时不写 links 字段", () => {
  const links: LinkGroups = {
    padding: [["top", "bottom"]],
    gap: [["horizontal", "vertical"]],
  }
  const preset = presetFromBindings("间距", "p-r32-2", [], links, {}, ["padding"])
  assert.deepEqual(preset.links, { padding: [["top", "bottom"]] })
  // 全勾掉 → 不写 links
  const none = presetFromBindings("空", "p-r32-3", [], links, {}, [])
  assert.equal("links" in none, false)
})

test("#3:三个都勾 + 三个都有值 → 和改动前逐字节一致(回归护栏)", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.a" }]
  const links: LinkGroups = { padding: [["top", "bottom"]] }
  const values: CurrentValues = { padding: "80px 40px 80px 40px", gap: "12px", borderRadius: "0px" }
  const preset = presetFromBindings("全勾", "p-r32-4", bindings, links, values, [
    "padding",
    "gap",
    "borderRadius",
  ])
  // 和 之前(properties 参数不存在时 = 全部属性都收)逐字节一致
  assert.deepEqual(preset.bindings, [
    { property: "padding", slot: "top", variable: "spacing.a" },
    { property: "padding", slot: "right", value: 40 },
    { property: "padding", slot: "bottom", value: 80 },
    { property: "padding", slot: "left", value: 40 },
    { property: "gap", slot: "vertical", value: 12 },
    { property: "gap", slot: "horizontal", value: 12 },
    { property: "borderRadius", slot: "topLeft", value: 0 },
    { property: "borderRadius", slot: "topRight", value: 0 },
    { property: "borderRadius", slot: "bottomRight", value: 0 },
    { property: "borderRadius", slot: "bottomLeft", value: 0 },
  ])
  assert.deepEqual(preset.links, links)
})

test("#4:hasCapturableContent 四种输入(0px 也算有内容 —— 用户遇到的那个坑)", () => {
  // 有绑定但画布值 null → true
  const withBind: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.a" }]
  assert.equal(hasCapturableContent(withBind, { padding: null }, "padding"), true)
  // 无绑定 + "0px" → true —— Framer 的 borderRadius 默认是 0px 而不是 null
  assert.equal(hasCapturableContent([], { borderRadius: "0px" }, "borderRadius"), true)
  // 无绑定 + null → false
  assert.equal(hasCapturableContent([], { padding: null }, "padding"), false)
  // 无绑定 + "auto"(读不出 px)→ false
  assert.equal(hasCapturableContent([], { gap: "auto" }, "gap"), false)
})

// ── 一步移除属性(搁置)──────────────────────────────────

/** radius 带完整状态(两角绑变量 + 两角字面量 + 联动 + Each 模式 + 暂存)的预设 */
function removeFixture(): Preset {
  return {
    id: "p-r32-remove",
    name: "带 radius",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.a" },
      { property: "borderRadius", slot: "topLeft", variable: "radius.card" },
      { property: "borderRadius", slot: "topRight", value: 8 },
      { property: "borderRadius", slot: "bottomRight", value: 8 },
      { property: "borderRadius", slot: "bottomLeft", variable: "radius.card" },
    ],
    links: { borderRadius: [["topLeft", "bottomLeft"]] },
    modes: { borderRadius: "individual" },
    stash: { borderRadius: { unified: { value: "16px", variable: "radius.card" } } },
  }
}

/** 移除后的 Pick<Preset, 五字段> —— restore 的参数形状 */
function removedPick(removed: ReturnType<typeof removePresetProperty>) {
  return {
    bindings: removed.bindings,
    links: removed.links,
    modes: removed.modes,
    stash: removed.stash,
    shelved: removed.shelved,
  }
}

test("#1:removePresetProperty 活状态四处空干净 + 四处都进快照(两侧都断言)", () => {
  const next = removePresetProperty(removeFixture(), "borderRadius")
  // 活状态:绑定的四处一个都不剩
  assert.equal(next.bindings.some(b => b.property === "borderRadius"), false)
  assert.equal("borderRadius" in next.links, false)
  assert.equal("borderRadius" in next.modes, false)
  assert.equal("borderRadius" in next.stash, false)
  // 快照:四处都在
  const snap = next.shelved.borderRadius!
  assert.equal(snap.bindings.length, 4)
  assert.deepEqual(snap.links, [["topLeft", "bottomLeft"]])
  assert.equal(snap.mode, "individual")
  assert.deepEqual(snap.stash, { unified: { value: "16px", variable: "radius.card" } })
})

test("#2:移除 → 还原后四处和移除前深比较完全相同(本节最关键的一条)", () => {
  const preset = removeFixture()
  const removed = removePresetProperty(preset, "borderRadius")
  const restored = restorePresetProperty(removedPick(removed), "borderRadius")!
  assert.deepEqual(restored.bindings, preset.bindings)
  assert.deepEqual(restored.links, preset.links)
  assert.deepEqual(restored.modes, preset.modes)
  assert.deepEqual(restored.stash, preset.stash)
  // 快照删干净,不留空壳
  assert.equal("borderRadius" in restored.shelved, false)
})

test("#3:还原后快照已删;对没有快照的属性返回 null", () => {
  const preset = removeFixture()
  const removed = removePresetProperty(preset, "borderRadius")
  const restored = restorePresetProperty(removedPick(removed), "borderRadius")!
  assert.equal("borderRadius" in restored.shelved, false)
  // 没被移除过 / 没有快照的属性 → null(调用方回落到「选变量」那条路)
  assert.equal(restorePresetProperty(preset, "gap"), null)
})

test("#4:同一属性移除两次 → 只留最近一次快照", () => {
  const preset = removeFixture()
  const once = removePresetProperty(preset, "borderRadius")
  assert.equal(once.shelved.borderRadius!.bindings.length, 4)
  // 移除后 radius 已在活状态外;再放一条进来、再移除一次 → 快照覆盖成这条
  const slim: Preset = {
    ...preset,
    ...once,
    bindings: [
      ...once.bindings,
      { property: "borderRadius", slot: "topLeft", variable: "radius.card" },
    ],
  }
  const twice = removePresetProperty(slim, "borderRadius")
  assert.equal(twice.shelved.borderRadius!.bindings.length, 1)
})

test("#5:移除只动指定属性,padding 的绑定/联动/模式/暂存/快照一点不牵连", () => {
  const preset: Preset = {
    id: "p-r32-5",
    name: "带 padding",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.a" },
      { property: "padding", slot: "left", value: 12 },
      { property: "borderRadius", slot: "topLeft", variable: "radius.card" },
    ],
    links: { padding: [["top", "bottom"]] },
    modes: { padding: "individual" },
    stash: { padding: { unified: { value: "24px", variable: "spacing.a" } } },
  }
  const next = removePresetProperty(preset, "borderRadius")
  assert.deepEqual(
    next.bindings.filter(b => b.property === "padding"),
    [
      { property: "padding", slot: "top", variable: "spacing.a" },
      { property: "padding", slot: "left", value: 12 },
    ]
  )
  assert.deepEqual(next.links, { padding: [["top", "bottom"]] })
  assert.deepEqual(next.modes, { padding: "individual" })
  assert.deepEqual(next.stash, { padding: { unified: { value: "24px", variable: "spacing.a" } } })
  assert.equal("padding" in next.shelved, false)
})

test("#6:移除后 describePreset 不再算覆盖;全删完覆盖为空", () => {
  const preset = removeFixture()
  const removed = removePresetProperty(preset, "borderRadius")
  const after: Preset = { ...preset, ...removed }
  assert.equal(describePreset(after).some(c => c.property === "borderRadius"), false)

  // 三个都删完 → 覆盖为空(UI 显示既有的 preset.emptySummary)
  let acc: Preset = preset
  for (const p of ["padding", "gap", "borderRadius"] as FusedProperty[]) {
    const r = removePresetProperty(acc, p)
    acc = { ...acc, ...r }
  }
  assert.deepEqual(describePreset(acc), [])
})

test("#7:applyPreset / matchesPreset 对带 shelved 和不带 shelved 的结果完全一致", () => {
  const base: Preset = {
    id: "p-r32-7",
    name: "n",
    bindings: [{ property: "padding", slot: "top", variable: "spacing.a" }],
  }
  const withShelved: Preset = {
    ...base,
    shelved: {
      borderRadius: {
        bindings: [{ property: "borderRadius", slot: "topLeft", value: 8 }],
      },
    },
  }
  const nodeBindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.a" }]
  // 搁置不参与套用
  assert.deepEqual(applyPreset(nodeBindings, base), applyPreset(nodeBindings, withShelved))
  // 搁置不参与 Modified 判定
  assert.equal(matchesPreset(nodeBindings, base, {}), matchesPreset(nodeBindings, withShelved, {}))
})

// ── Update preset 与新建对齐 ───────────────────────────

const sortBindings = (arr: readonly Binding[]): string[] =>
  [...arr]
    .map(b => `${b.property}:${b.slot}:${isVariableBinding(b) ? b.variable : String((b as { value: number }).value)}`)
    .sort()

test("防漂移:updatePresetFromLayer 和 presetFromBindings(同 scope)产出的 bindings 完全一致", () => {
  const bindings: Binding[] = [{ property: "padding", slot: "top", variable: "spacing.a" }]
  const links: LinkGroups = { padding: [["top", "bottom"]] }
  const values: CurrentValues = { padding: "80px 40px 80px 40px", gap: "12px", borderRadius: "0px" }
  const preset: Preset = {
    id: "p-update-1",
    name: "间距",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.a" },
      { property: "gap", slot: "vertical", variable: "spacing.tight" },
    ],
  }
  const viaCreate = presetFromBindings("间距", "p-update-1", bindings, links, values, ["padding", "gap"])
  const viaUpdate = updatePresetFromLayer(preset, bindings, links, values)
  assert.deepEqual(sortBindings(viaUpdate.bindings), sortBindings(viaCreate.bindings))
})

test("只管 padding+gap 的预设 Update 之后不许把 radius 加回来", () => {
  const preset: Preset = {
    id: "p-update-2",
    name: "间距",
    bindings: [{ property: "padding", slot: "top", variable: "spacing.a" }],
  }
  const values: CurrentValues = { padding: "80px", gap: "12px", borderRadius: "16px" }
  const next = updatePresetFromLayer(preset, preset.bindings, {}, values)
  assert.equal(next.bindings.some(b => b.property === "borderRadius"), false)
  assert.equal(next.bindings.some(b => b.property === "gap"), false)
})

test("被重写的属性 stash 清掉,modes 保留", () => {
  const preset: Preset = {
    id: "p-update-3",
    name: "n",
    bindings: [
      { property: "padding", slot: "top", variable: "spacing.a" },
      { property: "gap", slot: "vertical", variable: "spacing.tight" },
    ],
    modes: { padding: "unified", gap: "individual" },
    stash: {
      padding: {
        individual: {
          value: "40px 40px 40px 40px",
          bindings: [{ property: "padding", slot: "left", variable: "spacing.b" }],
        },
      },
      gap: { unified: { value: "16px", variable: "spacing.g" } },
    },
  }
  const next = updatePresetFromLayer(preset, preset.bindings, {}, { padding: "80px", gap: "12px" })
  assert.equal("padding" in (next.stash ?? {}), false)
  assert.equal("gap" in (next.stash ?? {}), false)
  assert.deepEqual(next.modes, preset.modes)
})

test("兜底:空预设 → 回落到「图层上有内容的全部属性」,不许产出空预设", () => {
  const empty: Preset = { id: "p-update-4", name: "空", bindings: [] }
  const values: CurrentValues = { padding: "80px", gap: null, borderRadius: "0px" }
  const next = updatePresetFromLayer(empty, [], {}, values)
  // padding 和 radius(0px 也算)收进来;gap 没内容不收
  assert.ok(next.bindings.some(b => b.property === "padding"))
  assert.ok(next.bindings.some(b => b.property === "borderRadius"))
  assert.equal(next.bindings.some(b => b.property === "gap"), false)
})

test("一个字都不许碰 shelved —— 被搁置的 radius 更新后既不加回来、快照也还在", () => {
  const preset: Preset = {
    id: "p-update-5",
    name: "间距",
    bindings: [{ property: "padding", slot: "top", variable: "spacing.a" }],
    shelved: {
      borderRadius: {
        bindings: [
          { property: "borderRadius", slot: "topLeft", variable: "radius.card" },
          { property: "borderRadius", slot: "topRight", value: 8 },
          { property: "borderRadius", slot: "bottomRight", value: 8 },
          { property: "borderRadius", slot: "bottomLeft", variable: "radius.card" },
        ],
      },
    },
  }
  const values: CurrentValues = { padding: "80px", gap: "12px", borderRadius: "16px" }
  const next = updatePresetFromLayer(preset, preset.bindings, {}, values)
  // 不在 scope 里 → 没加回来
  assert.equal(next.bindings.some(b => b.property === "borderRadius"), false)
  // 快照没被冲掉 → radius 还是能还原回来
  assert.equal(next.shelved?.borderRadius?.bindings.length, 4)
})

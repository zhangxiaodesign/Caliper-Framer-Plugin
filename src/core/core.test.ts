/**
 * 跑法:npm test
 * Node 24 原生支持 TypeScript 类型剥离,不需要额外的测试工具链。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { SLOTS, expand, collapse, applyPatch, ALL_SLOTS, type SlotRef } from "./cssValue.ts"

/** 测试里构造 patch 用,省掉每处都写一遍泛型参数 */
function paddingPatch(entries: [SlotRef<"padding">, number][]) {
  return new Map<SlotRef<"padding">, number>(entries)
}
import {
  resolveVariableValue,
  staticVariableValues,
  ANY_BREAKPOINT,
  type DesignVariable,
  type LogicalBreakpoint,
} from "./types.ts"
import { computeNodeUpdate, countUnresolvedByReason, type UnresolvedBinding } from "./sync.ts"
import {
  deriveBreakpoints,
  selectionBreakpoint,
  slugify,
  matchLogical,
  type PhysicalBreakpoint,
} from "./breakpoints.ts"

// ── expand ────────────────────────────────────────────────────

test("expand: CSS 简写规则", () => {
  assert.deepEqual(expand("padding", "10px"), ["10px", "10px", "10px", "10px"])
  assert.deepEqual(expand("padding", "10px 20px"), ["10px", "20px", "10px", "20px"])
  assert.deepEqual(expand("padding", "10px 20px 30px"), ["10px", "20px", "30px", "20px"])
  assert.deepEqual(expand("padding", "10px 20px 30px 40px"), ["10px", "20px", "30px", "40px"])
})

test("expand: null 当 0px(Framer 用 null 表示未设置)", () => {
  assert.deepEqual(expand("padding", null), ["0px", "0px", "0px", "0px"])
  assert.deepEqual(expand("padding", "  "), ["0px", "0px", "0px", "0px"])
})

test("expand: gap 是 2 分量", () => {
  assert.deepEqual(expand("gap", "10px"), ["10px", "10px"])
  assert.deepEqual(expand("gap", "10px 20px"), ["10px", "20px"])
})

// ── collapse ──────────────────────────────────────────────────

test("collapse: 只产出 1 值或全量,绝不产出 2/3 值简写", () => {
  // Framer 的类型只认这两种形式,2/3 值简写虽然是合法 CSS 但写进去可能被忽略
  assert.equal(collapse("padding", ["10px", "10px", "10px", "10px"]), "10px")
  assert.equal(collapse("padding", ["10px", "20px", "10px", "20px"]), "10px 20px 10px 20px")
  assert.equal(collapse("padding", ["10px", "20px", "30px", "20px"]), "10px 20px 30px 20px")
  assert.equal(collapse("padding", ["10px", "20px", "30px", "40px"]), "10px 20px 30px 40px")
})

test("collapse: forceFull 即使全等也写全量 —— 让 Framer 显示「分别」态", () => {
  assert.equal(collapse("padding", ["10px", "10px", "10px", "10px"], true), "10px 10px 10px 10px")
  assert.equal(collapse("gap", ["8px", "8px"], true), "8px 8px")
})

test("gap 的分量顺序是 [纵, 横] —— 实测确认,别照 Framer 的注释改回去", () => {
  // Framer 类型注释说「horizontal vertical」,但实际行为是 CSS 原生的 row-gap column-gap。
  // 照注释写会导致插件里的 X/Y 和 Framer 属性面板左右颠倒(已在 Grid 布局上实测)。
  assert.deepEqual(SLOTS.gap, ["vertical", "horizontal"])

  // "40px 20px" → 纵 40、横 20
  assert.deepEqual(expand("gap", "40px 20px"), ["40px", "20px"])
  const patch = new Map<SlotRef<"gap">, number>([["horizontal", 99]])
  assert.equal(applyPatch("gap", "40px 20px", patch), "40px 99px")
})

test("collapse: gap 是两分量,不会多写", () => {
  assert.equal(collapse("gap", ["8px", "8px"]), "8px")
  assert.equal(collapse("gap", ["8px", "16px"]), "8px 16px")
})

test("expand → collapse 往返:2/3 值输入会被规范化成全量", () => {
  // 读进来的 2/3 值(Framer 之外的来源)展开后写回一律是全量,语义不变
  assert.equal(collapse("padding", expand("padding", "10px")), "10px")
  assert.equal(collapse("padding", expand("padding", "10px 20px")), "10px 20px 10px 20px")
  assert.equal(collapse("padding", expand("padding", "10px 20px 30px")), "10px 20px 30px 20px")
  assert.equal(
    collapse("padding", expand("padding", "10px 20px 30px 40px")),
    "10px 20px 30px 40px"
  )
})

// ── applyPatch ────────────────────────────────────────────────

test("applyPatch: 改单边 —— 实测场景 padding 100px → left 123px", () => {
  // 实测 Framer 读回的就是这一串
  assert.equal(
    applyPatch("padding", "100px", paddingPatch([["left", 123]])),
    "100px 100px 100px 123px"
  )
})

test("applyPatch: 值没变就返回 null,避免无意义写入", () => {
  assert.equal(applyPatch("padding", "10px", paddingPatch([["left", 10]])), null)
  assert.equal(applyPatch("padding", null, paddingPatch([])), null)
})

test("applyPatch: all 会被具体分量覆盖", () => {
  const patch = paddingPatch([
    [ALL_SLOTS, 10],
    ["left", 99],
  ])
  assert.equal(applyPatch("padding", null, patch), "10px 10px 10px 99px")
})

test("applyPatch: 认不出的分量名不写坏整串", () => {
  const patch = new Map([["nonsense", 5]]) as unknown as Map<SlotRef<"padding">, number>
  assert.equal(applyPatch("padding", "8px", patch), null)
})

// ── variable 解析 ────────────────────────────────────────────────

const BPS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

const variable: DesignVariable = {
  id: "spacing.page",
  name: "Page",
  category: "spacing",
  values: { desktop: 80, tablet: 48, [ANY_BREAKPOINT]: 24 },
}

test("resolveVariableValue: 精确匹配优先", () => {
  assert.equal(resolveVariableValue(variable, "desktop", BPS), 80)
  assert.equal(resolveVariableValue(variable, "tablet", BPS), 48)
})

test("resolveVariableValue: 缺值时逐级向主断点方向继承", () => {
  // phone 没定义 → 沿「phone → tablet → desktop(primary)」方向找,第一个有值的是
  // tablet 的 48(旧规则直接跳主断点会拿到 80 —— 用户 2026-08-15 拍的板)
  assert.equal(resolveVariableValue(variable, "phone", BPS), 48)

  const onlyDesktop: DesignVariable = { ...variable, values: { desktop: 80 } }
  assert.equal(resolveVariableValue(onlyDesktop, "tablet", BPS), 80)
  assert.equal(resolveVariableValue(onlyDesktop, "phone", BPS), 80)
})

test("resolveVariableValue: 比主断点更宽的档逐级走到主断点", () => {
  const custom: LogicalBreakpoint[] = [
    { id: "tv", name: "TV", order: 2560, isPrimary: false },
    { id: "desktop-xl", name: "Desktop XL", order: 1440, isPrimary: false },
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
    { id: "phone", name: "Phone", order: 390, isPrimary: false },
  ]
  const t: DesignVariable = { ...variable, values: { "desktop-xl": 90, desktop: 80, tablet: 48 } }

  // desktop-xl 有自有值 → 用它;tv 没写 → 往 primary 方向第一站是 desktop-xl → 90
  assert.equal(resolveVariableValue(t, "desktop-xl", custom), 90)
  assert.equal(resolveVariableValue(t, "tv", custom), 90)
  // phone → tablet(48),不跳过中间档直接拿 desktop 的 80
  assert.equal(resolveVariableValue(t, "phone", custom), 48)
})

test("selectionBreakpoint 全部快照一致才取档;跨断点 = mixed", () => {
  assert.deepEqual(selectionBreakpoint([], BPS), { id: null, mixed: false })
  assert.deepEqual(selectionBreakpoint(["Tablet"], BPS), { id: "tablet", mixed: false })
  assert.deepEqual(selectionBreakpoint(["Desktop", "Phone"], BPS), { id: null, mixed: true })
  assert.deepEqual(selectionBreakpoint(["Tablet", "Tablet", null], BPS), { id: "tablet", mixed: false })
  // 断点名不存在 → 取不到 id,但不是 mixed
  assert.deepEqual(selectionBreakpoint(["Not A Breakpoint"], BPS), { id: null, mixed: false })
})

test("staticVariableValues 建的 variable(默认 \"*\")在任何断点都解析得到值", () => {
  // 回归:手动「+ Save N as variable」之前只写当前那一档,
  // 在 Tablet 下建的 variable 到 Desktop 解析成 null。
  const t: DesignVariable = { id: "spacing.page", name: "Page", category: "spacing", values: staticVariableValues(24) }
  for (const bp of BPS) {
    assert.equal(resolveVariableValue(t, bp.id, BPS), 24)
  }
  assert.equal(resolveVariableValue(t, null, BPS), 24)
})

test("resolveVariableValue: 比主断点更宽的断点也继承主断点", () => {
  // 这是改成「继承主断点」的核心理由:Desktop XL 该跟 Desktop 走,不是反过来
  const custom: LogicalBreakpoint[] = [
    { id: "tv", name: "TV", order: 2560, isPrimary: false },
    { id: "desktop-xl", name: "Desktop XL", order: 1440, isPrimary: false },
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "fold", name: "Fold", order: 280, isPrimary: false },
  ]
  const t: DesignVariable = { ...variable, values: { desktop: 80, fold: 8 } }

  assert.equal(resolveVariableValue(t, "desktop", custom), 80)
  // 更宽的两档都继承 Desktop,而不是互相继承
  assert.equal(resolveVariableValue(t, "desktop-xl", custom), 80)
  assert.equal(resolveVariableValue(t, "tv", custom), 80)
  // 有自己的值就用自己的
  assert.equal(resolveVariableValue(t, "fold", custom), 8)
})

test("resolveVariableValue: 主断点自己没值时才回退到 *", () => {
  const withStar: DesignVariable = { ...variable, values: { phone: 12, [ANY_BREAKPOINT]: 99 } }
  // desktop 是主断点但没值 → 回退 *
  assert.equal(resolveVariableValue(withStar, "desktop", BPS), 99)
  // tablet 没值,往 primary 方向走(desktop 也没值)→ 回退 *
  assert.equal(resolveVariableValue(withStar, "tablet", BPS), 99)
  // phone 有自己的值
  assert.equal(resolveVariableValue(withStar, "phone", BPS), 12)
})

test("resolveVariableValue: 主断点没值、中间档有值 → 中间档生效,再回退 * ", () => {
  const t: DesignVariable = { ...variable, values: { tablet: 48, [ANY_BREAKPOINT]: 99 } }
  // phone → tablet → desktop(primary,没值)→ 逐级先到 tablet → 48
  assert.equal(resolveVariableValue(t, "phone", BPS), 48)
  // desktop 是主断点且没值 → 回退 *
  assert.equal(resolveVariableValue(t, "desktop", BPS), 99)
})

test("resolveVariableValue: 没有 * 兜底且继承链空时返回 null", () => {
  const strict: DesignVariable = { ...variable, values: {} }
  assert.equal(resolveVariableValue(strict, "phone", BPS), null)
})

// ── 断点归纳 ──────────────────────────────────────────────────

test("deriveBreakpoints: 同名归一组 —— 4 页 12 节点归成 3 个逻辑断点", () => {
  const physical: PhysicalBreakpoint[] = []
  for (let page = 0; page < 4; page++) {
    physical.push(
      { nodeId: `d${page}`, name: "Desktop", width: 1200, isPrimary: true },
      { nodeId: `t${page}`, name: "Tablet", width: 810, isPrimary: false },
      { nodeId: `p${page}`, name: "Phone", width: 390, isPrimary: false }
    )
  }

  const logical = deriveBreakpoints(physical)
  assert.equal(logical.length, 3)
  assert.deepEqual(
    logical.map(b => b.name),
    ["Desktop", "Tablet", "Phone"]
  )
  // 从宽到窄
  assert.ok(logical[0].order > logical[1].order)
  // 主断点标记要传递上来
  assert.deepEqual(
    logical.map(b => b.isPrimary),
    [true, false, false]
  )
})

test("deriveBreakpoints: 一个都没标主断点时,最宽的当主断点", () => {
  const logical = deriveBreakpoints([
    { nodeId: "a", name: "Wide", width: 1400, isPrimary: false },
    { nodeId: "b", name: "Narrow", width: 400, isPrimary: false },
  ])
  assert.deepEqual(
    logical.map(b => b.isPrimary),
    [true, false]
  )
})

test("deriveBreakpoints: 同名不同宽时取最宽的当标称值", () => {
  const logical = deriveBreakpoints([
    { nodeId: "a", name: "Tablet", width: 810, isPrimary: false },
    { nodeId: "b", name: "Tablet", width: 834, isPrimary: false },
  ])
  assert.equal(logical.length, 1)
  assert.equal(logical[0].order, 834)
})

test("deriveBreakpoints: 支持任意自定义断点", () => {
  const logical = deriveBreakpoints([
    { nodeId: "a", name: "TV", width: 2560, isPrimary: false },
    { nodeId: "b", name: "Desktop XL", width: 1440, isPrimary: true },
    { nodeId: "c", name: "Fold", width: 280, isPrimary: false },
  ])
  assert.deepEqual(
    logical.map(b => b.id),
    ["tv", "desktop-xl", "fold"]
  )
})

test("slugify: 非 ASCII 断点名不会塌成空键", () => {
  assert.equal(slugify("Desktop XL"), "desktop-xl")
  assert.equal(slugify("手机"), "手机")
})

test("matchLogical: 按名字匹配,不按宽度", () => {
  assert.equal(matchLogical("Tablet", BPS)?.id, "tablet")
  assert.equal(matchLogical("Nonexistent", BPS), null)
})

// ── 聚合(整套设计的关键) ──────────────────────────────────────

test("computeNodeUpdate: 同节点两条绑定合成一次写入,不互相覆盖", () => {
  const result = computeNodeUpdate(
    [
      { property: "padding", slot: "left", variable: "spacing.page" },
      { property: "padding", slot: "right", variable: "spacing.gutter" },
    ],
    { padding: "0px" },
    id => (id === "spacing.page" ? 80 : 40)
  )

  // 两条绑定 → 一个 padding 字符串。这正是「必须按节点聚合」的意思。
  assert.deepEqual(result.update, { padding: "0px 40px 0px 80px" })
  assert.equal(result.unresolved.length, 0)
})

test("computeNodeUpdate: 不同属性各自成串", () => {
  const result = computeNodeUpdate(
    [
      // 「统一」= 四条相同的分量绑定,不再有 slot:"all"
      ...(["top", "right", "bottom", "left"] as const).map(slot => ({
        property: "padding" as const,
        slot,
        variable: "spacing.page",
      })),
      ...(["horizontal", "vertical"] as const).map(slot => ({
        property: "gap" as const,
        slot,
        variable: "spacing.gutter",
      })),
    ],
    { padding: null, gap: null },
    id => (id === "spacing.page" ? 80 : 16)
  )

  // 四条相同的绑定合成后应折叠成简写
  assert.deepEqual(result.update, { padding: "80px", gap: "16px" })
})

test("computeNodeUpdate: 解析不了的绑定要报出来,不能默默吞掉", () => {
  const result = computeNodeUpdate(
    [
      { property: "padding", slot: "left", variable: "gone" },
      { property: "padding", slot: "right", variable: "spacing.page" },
    ],
    { padding: "0px" },
    id => (id === "spacing.page" ? 80 : undefined)
  )

  assert.deepEqual(result.update, { padding: "0px 80px 0px 0px" })
  assert.equal(result.unresolved.length, 1)
  assert.equal(result.unresolved[0].reason, "variable-missing")
})

test("computeNodeUpdate: 无变化时不产生写入", () => {
  const result = computeNodeUpdate(
    (["top", "right", "bottom", "left"] as const).map(slot => ({
      property: "padding" as const,
      slot,
      variable: "spacing.page",
    })),
    { padding: "80px" },
    () => 80
  )
  assert.deepEqual(result.update, {})
})

// ── countUnresolvedByReason ─────────────────────────

test("#1:countUnresolvedByReason 空列表 → 两个都是 0", () => {
  assert.deepEqual(countUnresolvedByReason([]), { variableMissing: 0, noValueForBreakpoint: 0 })
})

test("#2:混合列表分开计数,且两数之和 = 列表长度(不许有第三类被吞掉)", () => {
  const list = [
    { binding: { property: "padding", slot: "left", variable: "gone" }, reason: "variable-missing" },
    { binding: { property: "padding", slot: "left", variable: "gone" }, reason: "variable-missing" },
    { binding: { property: "padding", slot: "left", variable: "gone" }, reason: "variable-missing" },
    { binding: { property: "gap", slot: "vertical", variable: "bp" }, reason: "no-value-for-breakpoint" },
    { binding: { property: "gap", slot: "vertical", variable: "bp" }, reason: "no-value-for-breakpoint" },
  ] as UnresolvedBinding[]
  const counts = countUnresolvedByReason(list)
  assert.equal(counts.variableMissing, 3)
  assert.equal(counts.noValueForBreakpoint, 2)
  assert.equal(counts.variableMissing + counts.noValueForBreakpoint, list.length)
})

test("#3:只有 no-value → variableMissing === 0(正常状态不许冒出 Clear 按钮的护栏)", () => {
  const list = [
    { binding: { property: "gap", slot: "vertical", variable: "bp" }, reason: "no-value-for-breakpoint" },
  ] as UnresolvedBinding[]
  const counts = countUnresolvedByReason(list)
  assert.equal(counts.variableMissing, 0)
  assert.equal(counts.noValueForBreakpoint, 1)
})

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  belongsToGroup,
  groupViewMemoryKey,
  migrateGroupViewMemory,
  planGroupRename,
} from "./groupRename.ts"
import { isAutoVariableName } from "./autoName.ts"
import { NAME_MAX, type CaliperDocument, type DesignVariable } from "./types.ts"

const BREAKPOINTS: CaliperDocument["breakpoints"] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
]

function variable(
  id: string,
  name: string,
  category: DesignVariable["category"] = "spacing",
  values: DesignVariable["values"] = { "*": 16 }
): DesignVariable {
  return { id, name, category, values }
}

function okIds(plan: ReturnType<typeof planGroupRename>): string[] {
  if (!plan.ok) assert.fail(`expected ok, got ${plan.code}: ${plan.message}`)
  return plan.changes.map(change => change.id)
}

test("正常改名:整段前缀换掉,id 和值都不动", () => {
  const plan = planGroupRename(
    [variable("v1", "spacing.md", "spacing", { desktop: 16 }), variable("v2", "spacing.lg", "spacing", { desktop: 24 })],
    { from: "spacing", to: "space" }
  )
  if (!plan.ok) assert.fail(plan.message)
  assert.equal(plan.to, "space")
  assert.deepEqual(plan.changes, [
    { id: "v2", from: "spacing.lg", to: "space.lg" },
    { id: "v1", from: "spacing.md", to: "space.md" },
  ])
})

test("只改给定分类:同组名在别的分类里原样保留", () => {
  const variables = [
    variable("v1", "space.md", "spacing"),
    variable("v2", "space.md", "radius"),
    variable("v3", "space.lg", "radius"),
  ]
  assert.deepEqual(okIds(planGroupRename(variables, { from: "space", to: "gap", category: "spacing" })), ["v1"])
  // 不带 category:两个分类里同名的组都改;顺序按新名字(spacing.lg → gap.lg 先于 gap.md)
  assert.deepEqual(okIds(planGroupRename(variables, { from: "space", to: "gap" })), ["v3", "v1", "v2"])
})

test("撞上组外已有名字:整批拒绝并列出撞到的名字", () => {
  const plan = planGroupRename(
    [variable("v1", "spacing.md"), variable("v2", "spacing.lg"), variable("v3", "space.md")],
    { from: "spacing", to: "space" }
  )
  assert.equal(plan.ok, false)
  if (plan.ok) return
  assert.equal(plan.code, "NAME_COLLISION")
  assert.deepEqual(plan.names, ["space.md"])
  assert.match(plan.message, /space\.md/)
  assert.match(plan.message, /Nothing was changed/)
})

test("组内重复不算撞名:撞名判据只看组外", () => {
  const plan = planGroupRename([variable("v1", "spacing.md"), variable("v2", "spacing.md")], {
    from: "spacing",
    to: "space",
  })
  assert.equal(plan.ok, true)
})

test("新组名非法:空 / 含空白 / 含点 / 超长 / 与旧名相同都整批拒绝", () => {
  const variables = [variable("v1", "spacing.md")]
  const cases: [string, string][] = [
    ["", "EMPTY_TO"],
    ["   ", "EMPTY_TO"],
    ["spa ce", "TO_HAS_WHITESPACE"],
    ["space.md", "TO_HAS_DOT"],
    ["x".repeat(NAME_MAX + 1), "TO_TOO_LONG"],
    ["spacing", "FROM_EQUALS_TO"],
  ]
  for (const [to, code] of cases) {
    const plan = planGroupRename(variables, { from: "spacing", to })
    assert.equal(plan.ok, false, `should reject ${JSON.stringify(to)}`)
    if (plan.ok) continue
    assert.equal(plan.code, code, `wrong code for ${JSON.stringify(to)}`)
  }
})

test("新名字超过名字长度上限也算超长(前缀变长时)", () => {
  const long = "s".repeat(NAME_MAX - "spacing".length) + "tail"
  const plan = planGroupRename([variable("v1", `spacing.${long}`)], { from: "spacing", to: "space" })
  assert.equal(plan.ok, false)
  if (plan.ok) return
  assert.equal(plan.code, "TO_TOO_LONG")
  assert.equal(plan.names?.length, 1)
})

test("组不存在 / 该分类里没有:拒绝并说清范围", () => {
  const empty = planGroupRename([variable("v1", "radius.8", "radius")], { from: "spacing", to: "space" })
  assert.equal(empty.ok, false)
  if (!empty.ok) {
    assert.equal(empty.code, "EMPTY_GROUP")
    assert.match(empty.message, /spacing\./)
  }
  const wrongCategory = planGroupRename([variable("v1", "spacing.md")], {
    from: "spacing",
    to: "space",
    category: "radius",
  })
  assert.equal(wrongCategory.ok, false)
  if (!wrongCategory.ok) assert.equal(wrongCategory.code, "EMPTY_GROUP")
})

test("from 本身非法:空 / 含点拒绝", () => {
  const variables = [variable("v1", "spacing.md")]
  const empty = planGroupRename(variables, { from: " ", to: "space" })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.code, "EMPTY_FROM")
  const dotted = planGroupRename(variables, { from: "a.b", to: "space" })
  assert.equal(dotted.ok, false)
  if (!dotted.ok) assert.equal(dotted.code, "FROM_HAS_DOT")
})

test("组名首尾空白去掉后再比较和写入", () => {
  const plan = planGroupRename([variable("v1", "spacing.md")], { from: "spacing", to: "  space  " })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.equal(plan.to, "space")
  assert.equal(plan.changes[0]?.to, "space.md")
})

test("自动名:新前缀不再等于按值算出的自动名 → 从此算用户改过名", () => {
  const auto = variable("v1", "spacing.16", "spacing", { "*": 16 })
  assert.equal(isAutoVariableName(auto.name, auto, BREAKPOINTS), true, "改名前是自动名")
  const plan = planGroupRename([auto], { from: "spacing", to: "space" })
  if (!plan.ok) assert.fail(plan.message)
  const renamed = { ...auto, name: plan.changes[0]!.to }
  assert.equal(renamed.name, "space.16")
  assert.equal(isAutoVariableName(renamed.name, renamed, BREAKPOINTS), false, "改完不再随值变")
})

test("旧的组展开记忆跟到新组名;没有记忆时不写", () => {
  const open = { "spacing:md": false, "spacing:lg": true }
  assert.deepEqual(migrateGroupViewMemory(open, "spacing", "md", "space"), [
    { key: "spacing:space", value: false },
  ])
  assert.deepEqual(migrateGroupViewMemory(open, "spacing", "none", "space"), [])
  assert.equal(groupViewMemoryKey("radius", "4"), "radius:4")
})

test("belongsToGroup 只认第一个点之前整段相等", () => {
  assert.equal(belongsToGroup("spacing.md", "spacing"), true)
  assert.equal(belongsToGroup("spacing.md.extra", "spacing"), true, "组名仍是 spacing,后缀原样")
  assert.equal(belongsToGroup("spacings.md", "spacing"), false)
  assert.equal(belongsToGroup("spacing", "spacing"), false, "没有点就不是组里的名字")
})

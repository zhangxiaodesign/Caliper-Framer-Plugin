/**
 * 验收:随机短码 id —— 格式固定、长度固定;不与现存对象 / 退休名单重复;
 * 撞名对话靠「同 category、同名」在退休名单里找记录。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  PRESET_ID_PREFIX,
  SHORT_ID_LENGTH,
  VARIABLE_ID_PREFIX,
  findRetired,
  findRetiredById,
  isValidPresetId,
  isValidVariableId,
  newPresetId,
  newVariableId,
  randomShortId,
} from "./idgen.ts"
import type { CaliperDocument } from "./types.ts"

function doc(over: Partial<CaliperDocument> = {}): CaliperDocument {
  return { schema: 4, breakpoints: [], variables: [], presets: [], retired: [], ...over }
}

/** 确定性 RNG:循环给定的小数序列,避免测试靠运气 */
function seeded(values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]
}

test("randomShortId: 前缀 + 固定 6 位 base36,只用 ASCII", () => {
  for (let i = 0; i < 200; i++) {
    const id = randomShortId(VARIABLE_ID_PREFIX)
    assert.match(id, /^v_[0-9a-z]{6}$/)
    assert.equal(id.length, VARIABLE_ID_PREFIX.length + SHORT_ID_LENGTH)
    assert.ok(isValidVariableId(id))
  }
  assert.match(randomShortId(PRESET_ID_PREFIX), /^p_[0-9a-z]{6}$/)
})

test("isValidVariableId / isValidPresetId: 旧格式和坏格式一律不认", () => {
  assert.ok(isValidVariableId("v_abc123"))
  assert.ok(isValidPresetId("p_abc123"))
  assert.ok(!isValidVariableId("spacing.page"))
  assert.ok(!isValidVariableId("v_ABC123"))
  assert.ok(!isValidVariableId("v_abc12"))
  assert.ok(!isValidPresetId("v_abc123"))
  assert.ok(!isValidVariableId(null))
})

test("newVariableId: 与现存 id 冲突时重新生成", () => {
  // 第一次摇到 abc123,已被占用;第二次摇到 xyz789,空闲
  const rand = seeded([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9])
  const first = randomShortId(VARIABLE_ID_PREFIX, rand)
  const d = doc({
    variables: [{ id: first, name: "card", category: "spacing", values: {} }],
  })
  const id = newVariableId(d, rand)
  assert.notEqual(id, first)
  assert.match(id, /^v_[0-9a-z]{6}$/)
})

test("newVariableId / newPresetId: 退休名单里的 id 不重新分配", () => {
  const rand = seeded([0, 0, 0, 0, 0, 0, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9])
  const first = randomShortId(VARIABLE_ID_PREFIX, rand)
  const d = doc({ retired: [{ id: first, name: "card", category: "spacing" }] })
  assert.notEqual(newVariableId(d, rand), first)

  const rand2 = seeded([0, 0, 0, 0, 0, 0, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9])
  const firstPreset = randomShortId(PRESET_ID_PREFIX, rand2)
  const d2 = doc({ retired: [{ id: firstPreset, name: "Card", category: "preset" }] })
  assert.notEqual(newPresetId(d2, rand2), firstPreset)
})

test("findRetired: 按同 category + 同名匹配 —— 撞名对话的判据", () => {
  const d = doc({
    retired: [
      { id: "v_aaaaaa", name: "card", category: "spacing" },
      { id: "v_bbbbbb", name: "radius", category: "radius" },
    ],
  })
  assert.equal(findRetired(d, "spacing", "card")?.id, "v_aaaaaa")
  // 同名不同类别不算撞名
  assert.equal(findRetired(d, "radius", "card"), undefined)
  assert.equal(findRetired(d, "spacing", "other"), undefined)
})

test("findRetiredById: 孤儿格子显示原名字用", () => {
  const d = doc({ retired: [{ id: "v_aaaaaa", name: "card", category: "spacing" }] })
  assert.equal(findRetiredById(d, "v_aaaaaa")?.name, "card")
  assert.equal(findRetiredById(d, "v_zzzzzz"), undefined)
})

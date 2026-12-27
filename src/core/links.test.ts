import { test } from "node:test"
import assert from "node:assert/strict"

import {
  commonLinks,
  expandThroughLinks,
  groupOf,
  isAllLinked,
  isLinked,
  link,
  unlink,
  type LinkGroups,
} from "./links.ts"

const FOUR = ["top", "right", "bottom", "left"]

test("link: 建组后同组分量互相带动", () => {
  const links = link({}, "padding", ["left", "right"])
  assert.deepEqual(expandThroughLinks(links, "padding", ["left"]).sort(), ["left", "right"])
  assert.deepEqual(expandThroughLinks(links, "padding", ["right"]).sort(), ["left", "right"])
})

test("未联动的分量只影响自己", () => {
  const links = link({}, "padding", ["left", "right"])
  assert.deepEqual(expandThroughLinks(links, "padding", ["top"]), ["top"])
})

test("联动不跨属性", () => {
  const links = link({}, "padding", ["left", "right"])
  assert.deepEqual(expandThroughLinks(links, "borderRadius", ["topLeft"]), ["topLeft"])
})

test("unlink: 解散后各自独立", () => {
  let links = link({}, "padding", FOUR)
  assert.equal(isAllLinked(links, "padding"), true)

  links = unlink(links, "padding", ["left"])
  assert.equal(isAllLinked(links, "padding"), false)
  // 整组一起解散,不是只摘掉点击的那一个
  for (const slot of FOUR) {
    assert.deepEqual(expandThroughLinks(links, "padding", [slot]), [slot])
  }
})

test("一个分量只能属于一个组 —— 否则会连成意外的传递链", () => {
  let links = link({}, "padding", ["left", "right"])
  links = link(links, "padding", ["right", "top"])

  // right 被摘出旧组,旧组只剩 left 一个成员应被清理
  assert.equal(groupOf(links, "padding", "left"), null)
  assert.deepEqual(expandThroughLinks(links, "padding", ["right"]).sort(), ["right", "top"])
})

test("isLinked: 要恰好构成一组才算", () => {
  const links = link({}, "padding", FOUR)
  assert.equal(isLinked(links, "padding", FOUR), true)
  // 是子集,不算「这两个联动」
  assert.equal(isLinked(links, "padding", ["left", "right"]), false)
})

test("isLinked: 单个分量不算联动", () => {
  assert.equal(isLinked(link({}, "padding", FOUR), "padding", ["left"]), false)
})

test("两组并存:左右一组、上下一组", () => {
  let links = link({}, "padding", ["left", "right"])
  links = link(links, "padding", ["top", "bottom"])

  assert.deepEqual(expandThroughLinks(links, "padding", ["left"]).sort(), ["left", "right"])
  assert.deepEqual(expandThroughLinks(links, "padding", ["top"]).sort(), ["bottom", "top"])
  // 但四边并没有连成一体
  assert.equal(isAllLinked(links, "padding"), false)
})

test("unlink 幂等,解不存在的组不报错", () => {
  const links = unlink({}, "padding", ["left"])
  assert.deepEqual(expandThroughLinks(links, "padding", ["left"]), ["left"])
})

test("解散后不留空数组,存量数据不会越积越多", () => {
  let links = link({}, "padding", FOUR)
  links = unlink(links, "padding", FOUR)
  assert.deepEqual(links, {})
})

// ── 多选 ──────────────────────────────────────────────────────

test("commonLinks: 所有节点都有的组才保留", () => {
  const a: LinkGroups = { padding: [["left", "right"]] }
  const b: LinkGroups = { padding: [["left", "right"]] }
  assert.deepEqual(commonLinks([a, b]), { padding: [["left", "right"]] })
})

test("commonLinks: 有一个节点没这组就不算联动", () => {
  const a: LinkGroups = { padding: [["left", "right"]] }
  const b: LinkGroups = {}
  assert.deepEqual(commonLinks([a, b]), {})
})

test("commonLinks: 组的成员不同也不算", () => {
  const a: LinkGroups = { padding: [["left", "right"]] }
  const b: LinkGroups = { padding: [["top", "bottom"]] }
  assert.deepEqual(commonLinks([a, b]), {})
})

test("commonLinks: 单节点原样返回;空输入不崩", () => {
  const a: LinkGroups = { padding: [["left", "right"]] }
  assert.deepEqual(commonLinks([a]), a)
  assert.deepEqual(commonLinks([]), {})
})

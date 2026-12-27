/**
 * / 节点 plugin data 紧凑编解码的确定性测试。
 *
 * 目标之一是「最坏情况 ≤ 1 kB」——「所有属性」从 SLOTS 自动枚举,
 * 以后 CSS 加新属性,这条测试会自动把它算进去。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { SLOTS, type FusedProperty, type Slot } from "./cssValue.ts"
import type { LinkGroups } from "./links.ts"
import type { ModeMap, ModeStash } from "./modeStash.ts"
import { SCHEMA_VERSION, type Binding, type NodeData } from "./types.ts"
import { decodeNodeData, encodeNodeData, isEmptyNodeData } from "./nodeDataCodec.ts"

const PROPERTIES = Object.keys(SLOTS) as FusedProperty[]

function empty(): NodeData {
  return { bindings: [], links: {}, modes: {}, stash: {}, presetId: null }
}

function roundtrip(data: NodeData): NodeData {
  const result = encodeNodeData(data)
  assert.equal(result.ok, true)
  return decodeNodeData(result.ok ? result.payload : null)
}

test("往返:字面量、空位、links / modes / 两种暂存、presetId 全部保真", () => {
  const data: NodeData = {
    bindings: [
      { property: "padding", slot: "top", variable: "v_k3x9q2" },
      { property: "padding", slot: "bottom", value: 0 },
      { property: "gap", slot: "horizontal", variable: "v_a81mz0" },
      { property: "borderRadius", slot: "topLeft", value: 12 },
    ],
    links: { padding: [["top", "bottom"]] },
    modes: { padding: "individual", gap: "unified" },
    stash: {
      padding: {
        unified: { value: "8px", variable: "v_k3x9q2" },
        individual: { value: "8px 0px", bindings: [{ property: "padding", slot: "top", value: 8 }] },
      },
      gap: { individual: { value: "4px 6px", bindings: [{ property: "gap", slot: "vertical", value: 4 }] } },
    },
    presetId: "p_7fm2ad",
  }
  const back = roundtrip(data)
  // 解码按 SLOTS 顺序产出,比较时对 bindings 排序
  const key = (b: Binding) => `${b.property}:${b.slot}`
  assert.deepEqual(
    [...back.bindings].sort((a, b) => key(a).localeCompare(key(b))),
    [...data.bindings].sort((a, b) => key(a).localeCompare(key(b)))
  )
  assert.deepEqual(back.links, data.links)
  assert.deepEqual(back.modes, data.modes)
  assert.deepEqual(back.stash, data.stash)
  assert.equal(back.presetId, "p_7fm2ad")
})

test("往返:空位(null)不被当成字面量,字面量 0 不丢", () => {
  const data: NodeData = {
    ...empty(),
    bindings: [
      { property: "padding", slot: "top", value: 0 },
      { property: "padding", slot: "left", variable: "v_000001" },
    ],
  }
  const back = roundtrip(data)
  const top = back.bindings.find(b => b.property === "padding" && b.slot === "top")
  assert.deepEqual(top, { property: "padding", slot: "top", value: 0 })
  const right = back.bindings.find(b => b.property === "padding" && b.slot === "right")
  assert.equal(right, undefined, "没绑的位不产出绑定")
})

test("空节点数据 → payload null(调用方删键),往返为空", () => {
  assert.equal(isEmptyNodeData(empty()), true)
  const result = encodeNodeData(empty())
  assert.equal(result.ok, true)
  assert.equal(result.ok ? result.payload : "x", null)
  assert.deepEqual(decodeNodeData(null), empty())
})

// 第 7 行:size 六个分量让「所有分量绑满」的多出六条绑定,预算从 1024 提到 1152 B。
// B4:anchor 四条 pin 再多四条绑定,预算提到 1408 B(仍低于单条 2048 B 上限的 70%)。
// anchor 的 links / modes / stash 不编码(和 grid / size 一样):没有联动 / 统一分别,暂存白占预算。
test("最坏情况:所有属性所有分量绑满 + links/modes 写满 + 每个属性暂存都满 + preset → ≤ 1.375 kB", () => {
  const id = "v_zzzzzz"
  const bindings: Binding[] = []
  const links: LinkGroups = {}
  const modes: ModeMap = {}
  const stash: ModeStash = {}
  for (const property of PROPERTIES) {
    const slots = SLOTS[property] as readonly Slot<FusedProperty>[]
    for (const slot of slots) bindings.push({ property, slot, variable: id })
    // grid 的四个分量、size 的六个分量互相独立:没有联动,也没有统一 / 分别与暂存;
    // anchor 四条 pin 同理(备注 3)
    if (property === "grid" || property === "size" || property === "anchor") continue
    // 单分量属性(sticky)没有「联动」可言 —— 一个只有一格的分量组没有意义
    if (slots.length > 1) links[property] = [[...slots]]
    modes[property] = "individual"
    stash[property] = {
      unified: { value: "9999px", variable: id },
      individual: {
        value: "9999px 9999px 9999px 9999px",
        bindings: slots.map(slot => ({ property, slot, variable: id })),
      },
    }
  }
  const worst: NodeData = { bindings, links, modes, stash, presetId: "p_zzzzzz" }
  const result = encodeNodeData(worst)
  assert.equal(result.ok, true)
  console.log(`[node-data] worst-case encoded = ${result.bytes} B (budget 1408)`)
  assert.ok(result.bytes <= 1408, `最坏情况编码后 ${result.bytes} B,超过 1408 B 预算`)
  // 双保险:确实放得下当前单条上限
  assert.ok(result.bytes <= 2048)
  assert.deepEqual(decodeNodeData(result.payload), worst)
})

test("remark 3:anchor 的 links / modes / stash 不编码,现有数据字节不变", () => {
  const withAnchorBoxes: NodeData = {
    ...empty(),
    bindings: [{ property: "anchor", slot: "top", variable: "v_zzzzzz" }],
    links: { anchor: [["top", "bottom"]] },
    modes: { anchor: "individual" },
    stash: {
      anchor: { individual: { value: "24px", bindings: [{ property: "anchor", slot: "top", variable: "v_zzzzzz" }] } },
    },
  }
  const encoded = encodeNodeData(withAnchorBoxes)
  assert.equal(encoded.ok, true)
  const back = decodeNodeData(encoded.ok ? encoded.payload : null)
  // 绑定照常编码;三块「盒装」数据一律丢掉
  assert.deepEqual(back.bindings, [{ property: "anchor", slot: "top", variable: "v_zzzzzz" }])
  assert.deepEqual(back.links, {})
  assert.deepEqual(back.modes, {})
  assert.deepEqual(back.stash, {})
  // 和「一开始就没有 anchor 盒装数据」逐字节一致 —— 对现有数据零影响
  const plain = encodeNodeData({
    ...withAnchorBoxes,
    links: {},
    modes: {},
    stash: {},
  })
  assert.equal(encoded.ok && plain.ok ? encoded.payload : null, plain.ok ? plain.payload : null)
})

test("旧格式(schema 3)按「没有绑定」处理,不崩溃", () => {
  const legacy = JSON.stringify({
    schema: 3,
    bindings: [{ property: "padding", slot: "top", variable: "spacing.page" }],
    links: { padding: "all" },
    stash: { padding: { top: 4 } },
  })
  assert.deepEqual(decodeNodeData(legacy), empty())
})

test("坏 JSON / 未来格式 → 空状态,不抛错", () => {
  assert.deepEqual(decodeNodeData("{ not json"), empty())
  assert.deepEqual(decodeNodeData(JSON.stringify({ v: SCHEMA_VERSION + 1, b: { padding: ["v_aaa111"] } })), empty())
})

test("超限时 encode 返回 ok:false,不产出 payload", () => {
  const data: NodeData = {
    ...empty(),
    bindings: [
      { property: "padding", slot: "top", variable: "v_zzzzzz" },
      { property: "padding", slot: "right", variable: "v_zzzzzz" },
    ],
    presetId: "p_zzzzzz",
  }
  // 把上限压到 10 B 逼出失败路径
  const result = encodeNodeData(data, 10)
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.ok(result.bytes > result.limit)
    assert.equal(result.limit, 10)
  }
})

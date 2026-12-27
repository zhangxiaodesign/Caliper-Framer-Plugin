/**
 * 第 3c 期:面板合流的纯函数测试。
 *
 * 覆盖:成功合流 / 墓碑删绑定 / 同分量冲突点名 / 节点不存在 / 节点读不出。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import type { PendingBinding } from "./bindingIndex.ts"
import { confirmedPendingEntries, planPendingMerge, type PendingNodeState } from "./pendingMerge.ts"
import type { NodeData } from "./types.ts"

const T = "2026-11-11T10:15:30.000Z"
const BATCH = "20261111T101530-ab12"

function nodeData(overrides: Partial<NodeData> = {}): NodeData {
  return { bindings: [], links: {}, modes: {}, stash: {}, presetId: null, ...overrides }
}

function entry(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "n1",
    property: "gap",
    slot: "vertical",
    variable: "v_agent",
    batchId: BATCH,
    at: T,
    ...overrides,
  }
}

function states(map: Record<string, Partial<PendingNodeState>>): (nodeId: string) => PendingNodeState {
  return nodeId => {
    const found = map[nodeId]
    if (!found) return { exists: false, name: nodeId, data: null }
    return {
      exists: true,
      name: found.name ?? nodeId,
      data: found.data === undefined ? nodeData() : found.data,
    }
  }
}

test("合流:待合流盖住节点,保留 links / modes / stash / preset", () => {
  const data = nodeData({
    bindings: [{ property: "gap", slot: "vertical", variable: "v_node" }],
    links: { gap: [["vertical", "horizontal"]] },
    modes: { gap: "unified" },
    stash: { gap: { unified: { value: "8px" } } },
    presetId: "p_1",
  })
  const plan = planPendingMerge([entry()], states({ n1: { name: "Card", data } }))

  assert.equal(plan.writes.length, 1)
  const written = plan.writes[0]!
  assert.equal(written.name, "Card")
  assert.deepEqual(written.data.bindings, [{ property: "gap", slot: "vertical", variable: "v_agent" }])
  assert.deepEqual(written.data.links, data.links)
  assert.deepEqual(written.data.modes, data.modes)
  assert.deepEqual(written.data.stash, data.stash)
  assert.equal(written.data.presetId, "p_1")
})

test("合流:墓碑删掉节点上对应分量的绑定,其它分量不动", () => {
  const data = nodeData({
    bindings: [
      { property: "gap", slot: "vertical", variable: "v_node" },
      { property: "gap", slot: "horizontal", value: 12 },
    ],
  })
  const plan = planPendingMerge([entry({ variable: null })], states({ n1: { data } }))
  assert.deepEqual(plan.writes[0]?.data.bindings, [{ property: "gap", slot: "horizontal", value: 12 }])
  assert.equal(plan.kept.length, 0, "墓碑不是「和节点值冲突」")
})

test("合流:同一分量节点上绑的是另一个 variable → 用待合流,并按图层名点名", () => {
  const data = nodeData({ bindings: [{ property: "padding", slot: "top", variable: "v_node" }] })
  const plan = planPendingMerge(
    [entry({ property: "padding", slot: "top" }), entry({ property: "padding", slot: "top", variable: "v_again" })],
    states({ n1: { name: "Hero", data } })
  )

  const written = plan.writes[0]?.data.bindings[0]
  assert.ok(written && "variable" in written)
  assert.equal(written.variable, "v_again", "同一分量只留最后一条")
  assert.deepEqual(plan.kept, [{ nodeId: "n1", name: "Hero" }], "同一节点只点名一次")
})

test("合流:节点已不存在 → 条目进 dropped,不写节点", () => {
  const plan = planPendingMerge([entry(), entry({ nodeId: "gone" })], states({}))
  assert.equal(plan.writes.length, 0)
  assert.equal(plan.dropped.length, 2)
})

test("合流:节点在但读不出数据 → unreadable,留着下次重试(不能当节点没了清掉)", () => {
  const plan = planPendingMerge(
    [entry()],
    states({ n1: { name: "Card", data: null } })
  )
  assert.equal(plan.dropped.length, 0)
  assert.equal(plan.unreadable.length, 1)
  assert.equal(plan.writes.length, 0)
})

test("读回确认:分量上正好是待合流的结果才算确认,返回条目本身", () => {
  const entries = [entry(), entry({ property: "padding", slot: "top", variable: null })]
  const confirmed = confirmedPendingEntries(
    nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_agent" }] }),
    entries
  )
  assert.equal(confirmed.length, 2, "变量到位 + 墓碑对应的分量确实没有绑定")
  assert.deepEqual(confirmed.map(item => `${item.property}.${item.slot}`), ["gap.vertical", "padding.top"])

  const partial = confirmedPendingEntries(nodeData(), [entry({ variable: null })])
  assert.equal(partial.length, 1, "墓碑条目在空的分量上算确认")
  const wrong = confirmedPendingEntries(
    nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_other" }] }),
    [entry()]
  )
  assert.equal(wrong.length, 0)
})

// ─────────────────────────────────────────────────────────────
// 第 4a 期 E.1 / E.2
// ─────────────────────────────────────────────────────────────

test("E.1 同一逻辑图层的 4 个断点副本 → 只点一次名,不出现 Text, Text, Text and Text", () => {
  const data = nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_human_changed" }] })
  const plan = planPendingMerge(
    [
      entry({ nodeId: "n1", baseline: "v_human" }),
      entry({ nodeId: "n2", baseline: "v_human" }),
      entry({ nodeId: "n3", baseline: "v_human" }),
      entry({ nodeId: "n4", baseline: "v_human" }),
    ],
    states({
      n1: { name: "Text", data },
      n2: { name: "Text", data },
      n3: { name: "Text", data },
      n4: { name: "Text", data },
    })
  )

  assert.deepEqual(plan.kept.map(item => item.name), ["Text"])
})

test("E.2 Agent 改自己先前已合流的绑定:节点值等于基线 → 不提示「人改过」", () => {
  const data = nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_agent_old" }] })
  const plan = planPendingMerge(
    [entry({ variable: "v_agent_new", baseline: "v_agent_old" })],
    states({ n1: { name: "Card", data } })
  )

  assert.equal(plan.kept.length, 0)
  assert.ok(plan.writes[0]?.data.bindings.some(binding => "variable" in binding && binding.variable === "v_agent_new"))
})

test("E.2 人确实改过(节点值 ≠ 基线)→ 仍然点名", () => {
  const data = nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_human" }] })
  const plan = planPendingMerge(
    [entry({ variable: "v_agent", baseline: "v_agent_old" })],
    states({ n1: { name: "Card", data } })
  )

  assert.deepEqual(plan.kept, [{ nodeId: "n1", name: "Card" }])
})

test("E.2 基线是「无」,人也没绑 → 不点名;人绑了别的 → 点名", () => {
  const clean = planPendingMerge(
    [entry({ baseline: null })],
    states({ n1: { name: "Card", data: nodeData() } })
  )
  assert.equal(clean.kept.length, 0)

  const changed = planPendingMerge(
    [entry({ baseline: null })],
    states({ n1: { name: "Card", data: nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_human" }] }) } })
  )
  assert.deepEqual(changed.kept, [{ nodeId: "n1", name: "Card" }])
})

test("E.2 旧条目(没有 baseline)沿用第 3c 的行为", () => {
  const data = nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_old" }] })
  const plan = planPendingMerge([entry({ variable: "v_new" })], states({ n1: { name: "Card", data } }))
  assert.deepEqual(plan.kept, [{ nodeId: "n1", name: "Card" }])
})

test("E.2 墓碑也按基线判断:人改过才点名", () => {
  const data = nodeData({ bindings: [{ property: "gap", slot: "vertical", variable: "v_human" }] })
  const plan = planPendingMerge(
    [entry({ variable: null, baseline: "v_agent_old" })],
    states({ n1: { name: "Card", data } })
  )
  assert.deepEqual(plan.kept, [{ nodeId: "n1", name: "Card" }])
})

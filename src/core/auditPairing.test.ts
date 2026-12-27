/**
 * 审计聚合 —— 响应式签名条目 + Mixed 组。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { aggregateAudit, type PairFrame } from "./auditPairing.ts"

const f = (
  id: string,
  bpId: string,
  bpName: string,
  values: PairFrame["values"],
  bound: PairFrame["bound"] = new Set()
): PairFrame => ({ id, bpId, bpName, values, bound })

/** bound 键是 `${property}:${slot}`,测试里造数据的简写 */
const b = (...keys: string[]) => new Set(keys)

test("跨断点同签名 → 一条 80·48·24,nodeIds 装全部断点的 node", () => {
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "80px", gap: null, borderRadius: null }),
      f("t1", "tablet", "Tablet", { padding: "48px", gap: null, borderRadius: null }),
      f("p1", "phone", "Phone", { padding: "24px", gap: null, borderRadius: null }),
    ]],
  ])
  const { entries, mixed } = aggregateAudit(pairs, [], ["padding"])
  assert.equal(entries.length, 1)
  const e = entries[0]
  assert.deepEqual(e.signature, { desktop: 80, tablet: 48, phone: 24 })
  assert.deepEqual(e.nodeIds.sort(), ["d1", "p1", "t1"])
  assert.deepEqual(e.nodeBreakpoints, { d1: "desktop", t1: "tablet", p1: "phone" })
  assert.equal(mixed.length, 0)
})

test("同一签名跨多组聚合,alreadyBound 去重", () => {
  // padding 四条边都算同一签名,绑任意一条边都算已绑
  const all = b("padding:top", "padding:right", "padding:bottom", "padding:left")
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "80px" }, all),
      f("p1", "phone", "Phone", { padding: "24px" }, all),
    ]],
    ["1", [
      f("d2", "desktop", "Desktop", { padding: "80px" }),
      f("p2", "phone", "Phone", { padding: "24px" }, all),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["padding"])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].nodeIds.length, 4)
  // alreadyBound 现在按**逻辑图层**计 —— 绑过的组 "0" / "1" = 2 个
  assert.equal(entries[0].logicalLayers, 2)
  assert.equal(entries[0].alreadyBound, 2)
})

test("只绑 top,40 签名 alreadyBound = 0,80 签名 = 1", () => {
  // 上下 80 / 左右 40,只绑 padding:top
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "80px 40px 80px 40px" }, b("padding:top")),
      f("p1", "phone", "Phone", { padding: "24px 16px 24px 16px" }),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["padding"])
  assert.equal(entries.length, 2)
  const byValue = new Map(entries.map(e => [e.signature.desktop, e]))
  // 左右 40 的条目:top 绑了不等于左右绑了 —— 0
  assert.equal(byValue.get(40)!.alreadyBound, 0)
  // 上下 80 的条目:top 绑了 —— 1
  assert.equal(byValue.get(80)!.alreadyBound, 1)
})

test("全部槽位绑完才 fully bound", () => {
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "80px 40px 80px 40px" }, b("padding:top", "padding:bottom")),
      f("p1", "phone", "Phone", { padding: "24px 16px 24px 16px" }, b("padding:top", "padding:bottom")),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["padding"])
  const byValue = new Map(entries.map(e => [e.signature.desktop, e]))
  // 上下 80 全绑 → fullyBound;左右 40 一条没绑 → 0
  // alreadyBound 按逻辑图层计,这个组只有 1 个逻辑图层
  assert.equal(byValue.get(80)!.alreadyBound, 1)
  assert.equal(byValue.get(80)!.logicalLayers, 1)
  assert.equal(byValue.get(80)!.nodeIds.length, 2)
  assert.equal(byValue.get(40)!.alreadyBound, 0)
})

test("alreadyBound 按逻辑图层计(与同一组内多个 frame 无关)", () => {
  // 同一逻辑图层(组 "0")的两个断点副本都绑了 top —— 只算 1 个已绑图层
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "80px 40px 80px 40px" }, b("padding:top")),
      f("p1", "phone", "Phone", { padding: "24px 16px 24px 16px" }, b("padding:top")),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["padding"])
  const byValue = new Map(entries.map(e => [e.signature.desktop, e]))
  // 上下 80:top 绑了 → 1 个逻辑图层已绑;left/right 40 未绑 → 0
  assert.equal(byValue.get(80)!.alreadyBound, 1)
  assert.equal(byValue.get(40)!.alreadyBound, 0)
  // 两个条目都只有 1 个逻辑图层
  assert.equal(byValue.get(80)!.logicalLayers, 1)
  assert.equal(byValue.get(40)!.logicalLayers, 1)
})

test("0 与 null 不收编;签名里缺了某一档就不算该档", () => {
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "0px" }),
      f("p1", "phone", "Phone", { padding: "24px" }),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["padding"])
  // desktop 是 0 → 整组不收
  assert.equal(entries.length, 0)
})

test("配不上的 node 进 Mixed,按断点+属性+值归组", () => {
  const singles = [
    f("only-d", "desktop", "Desktop", { padding: "80px", borderRadius: "8px" }),
    f("only-d2", "desktop", "Desktop", { padding: "80px" }),
  ]
  const { entries, mixed } = aggregateAudit(new Map(), singles, ["padding", "borderRadius"])
  assert.equal(entries.length, 0)
  assert.equal(mixed.length, 2)
  const pad = mixed.find(m => m.property === "padding")
  assert.ok(pad)
  assert.equal(pad.bpName, "Desktop")
  assert.equal(pad.value, 80)
  assert.deepEqual(pad.nodeIds.sort(), ["only-d", "only-d2"])
})

test("同节点多槽位:同签名合并成一条,不同签名拆开", () => {
  // padding: top/bottom 80, left/right 40 —— 两条签名
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { padding: "80px 40px 80px 40px" }),
      f("p1", "phone", "Phone", { padding: "24px 16px 24px 16px" }),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["padding"])
  assert.equal(entries.length, 2)
  const sigs = entries.map(e => e.signature).sort((a, b) => a.desktop - b.desktop)
  assert.deepEqual(sigs[0], { desktop: 40, phone: 16 })
  assert.deepEqual(sigs[1], { desktop: 80, phone: 24 })
  // 同一组 node 进两条条目(不同槽位的值)
  assert.deepEqual(entries[0].nodeIds.sort(), ["d1", "p1"])
  assert.deepEqual(entries[1].nodeIds.sort(), ["d1", "p1"])
})

test("gap 两个分量同样按签名聚合", () => {
  const pairs = new Map([
    ["0", [
      f("d1", "desktop", "Desktop", { gap: "40px 20px" }),
      f("p1", "phone", "Phone", { gap: "24px 12px" }),
    ]],
  ])
  const { entries } = aggregateAudit(pairs, [], ["gap"])
  assert.equal(entries.length, 2)
  const sigs = entries.map(e => e.signature).sort((a, b) => a.desktop - b.desktop)
  assert.deepEqual(sigs[0], { desktop: 20, phone: 12 })
  assert.deepEqual(sigs[1], { desktop: 40, phone: 24 })
})

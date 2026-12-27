/**
 * 第 3b 期:sticky 参与绑定的核心口径(A/B/C)。
 *
 * 覆盖:BRIEF A 的三种写法(数字 / off / 引用先解析成数字)与写入语义、
 * BRIEF B 的「只对在流里的图层」、BRIEF C 的读回 / 审计 / 覆盖率。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { aggregateAudit, type PairFrame } from "./auditPairing.ts"
import { calculateCoverage, type CoverageNode } from "./coverage.ts"
import { computeSlotView } from "./slotView.ts"
import { computeNodeUpdate } from "./sync.ts"
import {
  isStickyOff,
  stickyAttributes,
  stickyBindableAt,
  stickyCanvasValue,
  stickySectionState,
  stickySingleColumnHint,
  stickySingleColumnRisk,
  stickyValueFromPx,
} from "./sticky.ts"
import { emptyDocument, resolveVariableValue, type Binding, type CaliperDocument } from "./types.ts"
import { resolveVariable } from "./valueModel.ts"

const doc: CaliperDocument = {
  ...emptyDocument(),
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 800, isPrimary: false },
    { id: "phone", name: "Phone", order: 400, isPrimary: false },
  ],
  variables: [
    {
      id: "v_sticky",
      name: "sticky.nav",
      category: "sticky",
      values: { desktop: 12, tablet: 8, phone: "off" },
    },
    {
      id: "v_ref",
      name: "sticky.ref",
      category: "sticky",
      values: { "*": { ref: "variable", id: "v_sticky" } },
    },
  ],
}

function stickyBinding(variable: string): Binding[] {
  return [{ property: "sticky", slot: "top", variable }]
}

test("A:sticky 规范值 —— sticky+top / relative / absolute", () => {
  assert.equal(stickyCanvasValue("sticky", "12px"), "12px")
  assert.equal(stickyCanvasValue("sticky", null), "0px")
  assert.equal(stickyCanvasValue("relative", null), "off")
  assert.equal(stickyCanvasValue("absolute", "12px"), null)
  assert.equal(stickyCanvasValue("fixed", null), null)
  assert.equal(stickyValueFromPx(8), "8px")
})

test("A:写画布 —— 数字写 position+top,off 只写 position", () => {
  assert.deepEqual(stickyAttributes("12px"), { position: "sticky", top: "12px" })
  assert.deepEqual(stickyAttributes("off"), { position: "relative" })
  assert.equal(isStickyOff("off"), true)
})

test("A:数字 / off / 引用三种写法都落在同一个规范值上", () => {
  const resolution = (breakpoint: string | null) => {
    const variable = doc.variables[0]
    return resolveVariable(doc, variable, breakpoint)
  }
  assert.equal(resolveVariableValue(doc.variables[0], "desktop", doc.breakpoints), 12)
  const desktop = resolution("desktop")
  assert.equal(desktop.kind === "value" ? desktop.value : null, 12)
  assert.equal(resolution("phone").kind, "off")

  const referenced = doc.variables[1]
  const resolved = resolveVariable(doc, referenced, "tablet")
  assert.equal(resolved.kind, "value")
  assert.equal(resolved.kind === "value" && resolved.value, 8)
})

test("A:computeNodeUpdate —— off 断点写 relative、不写 top;开着写两条", () => {
  const on = computeNodeUpdate(
    stickyBinding("v_sticky"),
    { sticky: "off" },
    () => 12,
    () => ({ kind: "on", top: 12 })
  )
  assert.deepEqual(on.update, { position: "sticky", top: "12px" })

  const off = computeNodeUpdate(
    stickyBinding("v_sticky"),
    { sticky: "12px" },
    () => null,
    () => ({ kind: "off" })
  )
  assert.deepEqual(off.update, { position: "relative" })
  assert.equal("top" in off.update, false, "关闭时不写 top(保留原值)")

  // 已经一样 → 一条都不写
  const same = computeNodeUpdate(
    stickyBinding("v_sticky"),
    { sticky: "12px" },
    () => 12,
    () => ({ kind: "on", top: 12 })
  )
  assert.deepEqual(same.update, {})
})

test("A:引用解析成数字后再写,不是把引用写进画布", () => {
  const update = computeNodeUpdate(
    stickyBinding("v_ref"),
    { sticky: "off" },
    () => 8,
    () => ({ kind: "on", top: 8 })
  )
  assert.deepEqual(update.update, { position: "sticky", top: "8px" })
})

test("A:没值 / 变量缺失进 unresolved,不动画布", () => {
  const missing = computeNodeUpdate(stickyBinding("v_missing"), { sticky: "off" }, () => undefined, () =>
    undefined
  )
  assert.deepEqual(missing.update, {})
  assert.equal(missing.unresolved[0]?.reason, "variable-missing")

  const empty = computeNodeUpdate(stickyBinding("v_sticky"), { sticky: "off" }, () => null, () => null)
  assert.deepEqual(empty.update, {})
  assert.equal(empty.unresolved[0]?.reason, "no-value-for-breakpoint")
})

test("B:只对在流里的图层开放", () => {
  assert.equal(stickyBindableAt("relative"), true)
  assert.equal(stickyBindableAt("sticky"), true)
  assert.equal(stickyBindableAt("absolute"), false)
  assert.equal(stickyBindableAt("fixed"), false)
  assert.equal(stickyBindableAt(null), false)
})

test("B/D:分区显示条件 —— 不在流里压过 trapped 提示", () => {
  assert.deepEqual(stickySectionState(["relative"], false), { notInFlow: false, showTrapped: false })
  assert.deepEqual(stickySectionState(["relative"], true), { notInFlow: false, showTrapped: true })
  assert.deepEqual(stickySectionState(["relative", "absolute"], true), {
    notInFlow: true,
    showTrapped: false,
  })
})

test("C:格子读回 —— sticky 读 top 像素,relative 读成关闭", () => {
  const on = computeSlotView([{ values: { sticky: "12px" }, bindings: [] }], "sticky", "top")
  assert.equal(on.value, "12px")
  const off = computeSlotView([{ values: { sticky: "off" }, bindings: [] }], "sticky", "top")
  assert.equal(off.value, "off")
})

test("C:审计把 sticky 当一个普通分量", () => {
  const pairs = new Map<string, PairFrame[]>([
    [
      "card",
      [
        { id: "n1", bpId: "desktop", bpName: "Desktop", values: { sticky: "12px" }, bound: new Set() },
        { id: "n2", bpId: "tablet", bpName: "Tablet", values: { sticky: "8px" }, bound: new Set() },
      ],
    ],
  ])
  const { entries } = aggregateAudit(pairs, [])
  const sticky = entries.find(entry => entry.property === "sticky")
  assert.ok(sticky, "sticky 12 · 8 应成为一条审计签名")
  assert.deepEqual(sticky?.signature, { desktop: 12, tablet: 8 })
})

test("C:覆盖率把 sticky 当一个普通分量", () => {
  const base = { originalId: null, isReplica: false, isBreakpoint: false, hasLayout: true }
  const node = (id: string, bp: string, bindings: Binding[], replica = false): CoverageNode => ({
    ...base,
    originalId: replica ? "n1" : null,
    isReplica: replica,
    id,
    breakpointId: `bp-${bp}`,
    breakpointName: bp,
    values: { padding: null, gap: null, borderRadius: null, sticky: "12px" },
    bindings,
  })
  const bound = calculateCoverage(
    [
      node("n1", "Desktop", stickyBinding("v_sticky")),
      node("n2", "Tablet", stickyBinding("v_sticky"), true),
    ],
    ["bp-Desktop", "bp-Tablet"],
    doc
  )
  assert.equal(bound.total, 1)
  assert.equal(bound.bound, 1)

  const unbound = calculateCoverage(
    [node("n1", "Desktop", []), node("n2", "Tablet", [], true)],
    ["bp-Desktop", "bp-Tablet"],
    doc
  )
  assert.equal(unbound.bound, 0)
  assert.ok(unbound.issues.some(issue => issue.reason === "unbound-slot" && issue.slot === "sticky:top"))
})

// ─────────────────────────────────────────────────────────────
// 路线图 B 段 2'':单列上下叠排时的 sticky 提示(只提示,不自动关)
// ─────────────────────────────────────────────────────────────

const verticalStack = {
  layout: "stack",
  stackDirection: "vertical",
  gridColumnCount: null,
  childCount: 2,
}

test("2'':竖向 stack 里 sticky 且偏移非 0 → 提示", () => {
  assert.equal(
    stickySingleColumnRisk({ position: "sticky", stickyTop: "12px", parent: verticalStack }),
    true
  )
  // 规范值和原生 top 两种写法都认
  assert.equal(
    stickySingleColumnRisk({ position: "sticky", stickyTop: "12", parent: verticalStack }),
    true
  )
})

test("2'':横向 stack 不提示", () => {
  assert.equal(
    stickySingleColumnRisk({
      position: "sticky",
      stickyTop: "12px",
      parent: { ...verticalStack, stackDirection: "horizontal" },
    }),
    false
  )
})

test("2'':grid 一列提示、两列不提示", () => {
  assert.equal(
    stickySingleColumnRisk({
      position: "sticky",
      stickyTop: "12px",
      parent: { layout: "grid", stackDirection: null, gridColumnCount: 1, childCount: 2 },
    }),
    true
  )
  assert.equal(
    stickySingleColumnRisk({
      position: "sticky",
      stickyTop: "12px",
      parent: { layout: "grid", stackDirection: null, gridColumnCount: 2, childCount: 2 },
    }),
    false
  )
  // auto-fill 算不出列数:不猜
  assert.equal(
    stickySingleColumnRisk({
      position: "sticky",
      stickyTop: "12px",
      parent: { layout: "grid", gridColumnCount: "auto-fill", childCount: 2 },
    }),
    false
  )
})

test("2'':父级只有一个子图层不提示", () => {
  assert.equal(
    stickySingleColumnRisk({
      position: "sticky",
      stickyTop: "12px",
      parent: { ...verticalStack, childCount: 1 },
    }),
    false
  )
})

test("2'':top 0 的吸顶首图不提示", () => {
  assert.equal(
    stickySingleColumnRisk({ position: "sticky", stickyTop: "0px", parent: verticalStack }),
    false
  )
  assert.equal(stickySingleColumnRisk({ position: "sticky", parent: verticalStack }), false)
  assert.equal(
    stickySingleColumnRisk({ position: "sticky", stickyTop: "0", parent: verticalStack }),
    false
  )
})

test("2'':非 sticky(relative / absolute / 读不到)不提示", () => {
  for (const position of ["relative", "absolute", "fixed", null, undefined]) {
    assert.equal(stickySingleColumnRisk({ position, stickyTop: "12px", parent: verticalStack }), false)
  }
})

test("2'':父级读不到 → false,不猜", () => {
  assert.equal(stickySingleColumnRisk({ position: "sticky", stickyTop: "12px", parent: null }), false)
})

test("2'':面板提示和「不在流里」互斥", () => {
  assert.equal(stickySingleColumnHint(false, true), true)
  assert.equal(stickySingleColumnHint(true, true), false)
  assert.equal(stickySingleColumnHint(false, false), false)
  assert.equal(stickySingleColumnHint(false, null), false)
})

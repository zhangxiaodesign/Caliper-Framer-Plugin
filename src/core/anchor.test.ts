/**
 * B4:anchor 参与绑定的核心口径(A–D)。
 *
 * 覆盖:BRIEF A 的值形状 / 自动命名、B 的可绑判定、C 的分量写法与「绝不写 null」、
 * D 的读回 / 审计 / 覆盖率,以及「没有锚点绑定时库文件与节点数据逐字节不变」。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  ANCHOR_NAME_PREFIX,
  anchorAutoName,
  anchorBindableAt,
  anchorCanvasText,
  anchorCanvasValue,
  anchorCategoryVariables,
  anchorNamePrefixOf,
  anchorSectionState,
  anchorValueToken,
  anchorWriteValue,
  isAnchorSlot,
  normalizeAnchorCanvasValue,
  parseCanvasAnchorPx,
} from "./anchor.ts"
import { aggregateAudit, auditableSlotPx, type PairFrame } from "./auditPairing.ts"
import { autoVariableName } from "./autoName.ts"
import { calculateCoverage, type CoverageNode } from "./coverage.ts"
import { computeSlotView } from "./slotView.ts"
import { computeNodeUpdate } from "./sync.ts"
import { encodeNodeData } from "./nodeDataCodec.ts"
import { HEADER, serialize } from "../storage/serialize.ts"
import {
  SCHEMA_VERSION,
  documentSchema,
  emptyDocument,
  isValueAllowedForCategory,
  type Binding,
  type CaliperDocument,
} from "./types.ts"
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
      id: "v_anchor",
      name: "anchor.top.24-16-12",
      category: "position",
      values: { desktop: 24, tablet: 16, phone: 12 },
    },
    {
      id: "v_percent",
      name: "size.half",
      category: "size",
      values: { "*": { unit: "%", value: 50 } },
    },
  ],
}

const canvas = (top: string | null, right: string | null, bottom: string | null, left: string | null) => ({
  top,
  right,
  bottom,
  left,
})

function anchorBindings(variable: string): Binding[] {
  return (["top", "right", "bottom", "left"] as const).map(slot => ({
    property: "anchor",
    slot,
    variable,
  }))
}

// ── A:值形状与自动命名 ────────────────────────────────────────

test("A:position 分类只接受像素数字(含引用 / 算式),拒绝 % / fit / fill / off", () => {
  assert.equal(isValueAllowedForCategory(24, "position"), true)
  assert.equal(isValueAllowedForCategory({ ref: "variable", id: "v_anchor" }, "position"), true)
  assert.equal(isValueAllowedForCategory({ ref: "scale", step: 6 }, "position"), true)
  assert.equal(isValueAllowedForCategory({ expr: [{ coef: 2, ref: { ref: "variable", id: "v_anchor" } }] }, "position"), true)
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, "position"), false)
  assert.equal(isValueAllowedForCategory({ unit: "fr", value: 2 }, "position"), false)
  assert.equal(isValueAllowedForCategory("fit", "position"), false)
  assert.equal(isValueAllowedForCategory("fill", "position"), false)
  assert.equal(isValueAllowedForCategory("off", "position"), false)
})

test("A:画布规范值 —— px 原样 / 数字补 px / 非 px 原样保留,写入永不返回 null", () => {
  assert.equal(normalizeAnchorCanvasValue("24px"), "24px")
  assert.equal(normalizeAnchorCanvasValue(24), "24px")
  assert.equal(normalizeAnchorCanvasValue(" 24 "), "24px")
  assert.equal(normalizeAnchorCanvasValue("50%"), "50%")
  assert.equal(normalizeAnchorCanvasValue(null), null)
  assert.equal(normalizeAnchorCanvasValue({ type: "reference" }), null)
  assert.equal(anchorWriteValue(24), "24px")
  assert.equal(anchorWriteValue(0), "0px")
  assert.equal(anchorWriteValue(-8), "-8px")
  assert.notEqual(anchorWriteValue(24), null)
  assert.equal(parseCanvasAnchorPx("24px"), 24)
  assert.equal(parseCanvasAnchorPx("50%"), null)
})

test("A:自动命名用 anchor.<分量>.各断点值,且值变了仍按同一前缀", () => {
  assert.equal(ANCHOR_NAME_PREFIX.top, "anchor.top")
  assert.equal(anchorNamePrefixOf("anchor.left.24"), "anchor.left")
  assert.equal(anchorNamePrefixOf("spacing.24"), null)
  assert.equal(
    anchorAutoName("top", { desktop: 24, tablet: 16, phone: 12 }, doc.breakpoints),
    "anchor.top.24-16-12"
  )
  assert.equal(
    autoVariableName(
      {
        name: "anchor.top.24-16-12",
        category: "position",
        values: { desktop: 32, tablet: 24 },
      },
      doc.breakpoints
    ),
    "anchor.top.32-24"
  )
  assert.equal(anchorValueToken({ ref: "variable", id: "v_anchor" }), "var")
})

// ── 没有锚点绑定时:节点数据与库文件逐字节不变 ───────────────

test("A:没有 anchor 绑定时节点数据仍写 schema 4、payload 逐字节不变", () => {
  const result = encodeNodeData({
    bindings: [{ property: "padding", slot: "top", variable: "v_zzzzzz" }],
    links: {},
    modes: {},
    stash: {},
    presetId: null,
  })
  assert.equal(result.ok, true)
  assert.equal(result.ok ? result.payload : null, `{"v":${SCHEMA_VERSION},"b":{"padding":["v_zzzzzz"]}}`)
})

test("A:只有 position 分类数字值的库不升 schema,序列化逐字节固定", () => {
  const library: CaliperDocument = {
    ...emptyDocument(),
    breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
    variables: [
      { id: "v_anchor", name: "anchor.top.24", category: "position", values: { desktop: 24 } },
    ],
  }
  assert.equal(documentSchema(library), 4)
  assert.equal(
    serialize(library),
    `${HEADER}
export const caliper = {"schema":4,"breakpoints":[{"id":"desktop","name":"Desktop","order":1200,"isPrimary":true}],"variables":[{"id":"v_anchor","name":"anchor.top.24","category":"position","values":{"desktop":24}}],"presets":[],"retired":[]} as const
`
  )
})

// ── B:能不能绑 ────────────────────────────────────────────────

test("B:只有 absolute / fixed 能绑;relative / sticky 置灰并说明原因", () => {
  assert.equal(anchorBindableAt("absolute"), true)
  assert.equal(anchorBindableAt("fixed"), true)
  assert.equal(anchorBindableAt("relative"), false)
  assert.equal(anchorBindableAt("sticky"), false)
  assert.equal(anchorBindableAt(null), false)
  assert.deepEqual(anchorSectionState(["absolute", "fixed"]), { notPositioned: false })
  assert.deepEqual(anchorSectionState(["absolute", "relative"]), { notPositioned: true })
  assert.equal(isAnchorSlot("top"), true)
  assert.equal(isAnchorSlot("centerX"), false)
})

/// ── C:写画布 ─────────────────────────────────────────────────

test("C:四个分量各写自己的原生字段,按断点取值,绝不写 null", () => {
  const result = computeNodeUpdate(
    anchorBindings("v_anchor"),
    { anchorState: canvas(null, null, null, null), anchorPosition: "absolute" },
    () => null,
    undefined,
    undefined,
    undefined,
    variableId => resolveVariable(doc, doc.variables.find(v => v.id === variableId)!, "tablet")
  )
  assert.deepEqual(result.update, {
    top: "16px",
    right: "16px",
    bottom: "16px",
    left: "16px",
  })
  assert.equal(Object.values(result.update).includes(null as never), false)
  assert.deepEqual(result.anchorSkipped, [])
})

test("C:现值已经等于目标 → 不写;图层不在绝对 / 固定定位 → 全部跳过并点名", () => {
  const even = computeNodeUpdate(
    [{ property: "anchor", slot: "top", variable: "v_anchor" }],
    { anchorState: canvas("24px", null, null, null), anchorPosition: "absolute" },
    () => null,
    undefined,
    undefined,
    undefined,
    () => resolveVariable(doc, doc.variables[0], "desktop")
  )
  assert.deepEqual(even.update, {})

  const inFlow = computeNodeUpdate(
    [{ property: "anchor", slot: "top", variable: "v_anchor" }],
    { anchorState: canvas(null, null, null, null), anchorPosition: "relative" },
    () => null,
    undefined,
    undefined,
    undefined,
    () => resolveVariable(doc, doc.variables[0], "desktop")
  )
  assert.deepEqual(inFlow.update, {})
  assert.equal(inFlow.anchorSkipped[0]?.code, "anchor.notPositioned")
})

test("C:值不是像素(% / fit / off)→ 该断点跳过并点名,不写画布", () => {
  const result = computeNodeUpdate(
    [{ property: "anchor", slot: "top", variable: "v_percent" }],
    { anchorState: canvas(null, null, null, null), anchorPosition: "absolute" },
    () => null,
    undefined,
    undefined,
    undefined,
    variableId => resolveVariable(doc, doc.variables.find(v => v.id === variableId)!, "desktop")
  )
  assert.deepEqual(result.update, {})
  assert.equal(result.anchorSkipped[0]?.code, "anchor.invalidValue")
})

// ── D:读回 / 审计 / 覆盖率 ───────────────────────────────────

test("D:读回 px 数字;null 读成未固定(不是 0)", () => {
  assert.equal(anchorCanvasValue(canvas("24px", null, "0px", null), "top"), "24px")
  assert.equal(anchorCanvasValue(canvas("24px", null, "0px", null), "right"), null)
  assert.equal(anchorCanvasValue(canvas("24px", null, "0px", null), "bottom"), "0px")
  assert.equal(anchorCanvasText("24px"), "24")
  assert.equal(anchorCanvasText(null), "—")
  const view = computeSlotView(
    [{ values: { anchorState: canvas("24px", null, null, null) }, bindings: [] }],
    "anchor",
    "top"
  )
  assert.equal(view.value, "24px")
  const unpinned = computeSlotView(
    [{ values: { anchorState: canvas("24px", null, null, null) }, bindings: [] }],
    "anchor",
    "right"
  )
  assert.equal(unpinned.value, null)
})

test("D:审计只收编固定的边;未固定的 0 占位不进签名", () => {
  const pairs = new Map<string, PairFrame[]>([
    [
      "card",
      [
        { id: "n1", bpId: "desktop", bpName: "Desktop", values: { anchor: "24px unset unset unset" }, bound: new Set() },
        { id: "n2", bpId: "tablet", bpName: "Tablet", values: { anchor: "16px unset unset unset" }, bound: new Set() },
      ],
    ],
  ])
  const { entries } = aggregateAudit(pairs, [])
  const top = entries.find(entry => entry.property === "anchor")
  assert.ok(top, "top 的 24 · 16 应成为一条审计签名")
  assert.deepEqual(top?.signature, { desktop: 24, tablet: 16 })
  // 未固定的 right / left 全是 0,没有签名
  assert.equal(entries.filter(entry => entry.property === "anchor").length, 1)
})

test("D:覆盖率只算固定的边;未固定不计,也不会报 unbound", () => {
  const base = { originalId: null, isReplica: false, isBreakpoint: false, hasLayout: true }
  const node = (id: string, bp: string, bindings: Binding[], replica = false): CoverageNode => ({
    ...base,
    originalId: replica ? "n1" : null,
    isReplica: replica,
    id,
    breakpointId: `bp-${bp}`,
    breakpointName: bp,
    values: { padding: null, gap: null, borderRadius: null, anchor: "24px unset unset unset" },
    bindings,
  })
  const bound = calculateCoverage(
    [
      node("n1", "Desktop", [{ property: "anchor", slot: "top", variable: "v_anchor" }]),
      node("n2", "Tablet", [{ property: "anchor", slot: "top", variable: "v_anchor" }], true),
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
  assert.ok(unbound.issues.some(issue => issue.reason === "unbound-slot" && issue.slot === "anchor:top"))
})

test("D:固定到 0 是真实值 —— 审计与覆盖率都保留,未固定才不计", () => {
  const pairs = new Map<string, PairFrame[]>([
    [
      "card",
      [
        { id: "n1", bpId: "desktop", bpName: "Desktop", values: { anchor: "0px unset unset unset" }, bound: new Set() },
        { id: "n2", bpId: "tablet", bpName: "Tablet", values: { anchor: "0px unset unset unset" }, bound: new Set() },
      ],
    ],
  ])
  const entry = aggregateAudit(pairs, []).entries.find(item => item.property === "anchor")
  assert.deepEqual(entry?.signature, { desktop: 0, tablet: 0 })

  const base = { originalId: null, isReplica: false, isBreakpoint: false, hasLayout: true }
  const node = (id: string, bp: string, replica = false): CoverageNode => ({
    ...base,
    originalId: replica ? "n1" : null,
    isReplica: replica,
    id,
    breakpointId: `bp-${bp}`,
    breakpointName: bp,
    values: { padding: null, gap: null, borderRadius: null, anchor: "0px unset unset unset" },
    bindings: [{ property: "anchor", slot: "top", variable: "v_anchor" }],
  })
  const coverage = calculateCoverage(
    [node("n1", "Desktop"), node("n2", "Tablet", true)],
    ["bp-Desktop", "bp-Tablet"],
    doc
  )
  assert.equal(coverage.total, 1)
  assert.equal(coverage.bound, 1)
})

test("D:选值列表只列 position 分类", () => {
  const list = anchorCategoryVariables([
    { category: "position", id: "a" },
    { category: "spacing", id: "b" },
    { category: "size", id: "c" },
  ])
  assert.deepEqual(list.map(v => v.id), ["a"])
})

// ── BRIEF 2 / 3 / 6:收编口径与 sticky 抢 top ──────────────────

test("BRIEF 3:sticky 写 position 时 anchor 的 top 不写,四条边都跳过并点名", () => {
  const stickyDoc: CaliperDocument = {
    ...doc,
    variables: [
      ...doc.variables,
      { id: "v_sticky", name: "sticky.top.40", category: "sticky", values: { "*": 40 } },
    ],
  }
  const resolveVariableAt = (variableId: string) =>
    resolveVariable(stickyDoc, stickyDoc.variables.find(v => v.id === variableId)!, "desktop")
  const bindings: Binding[] = [
    { property: "sticky", slot: "top", variable: "v_sticky" },
    { property: "anchor", slot: "top", variable: "v_anchor" },
    { property: "anchor", slot: "right", variable: "v_anchor" },
  ]
  const on = computeNodeUpdate(
    bindings,
    { sticky: null, anchorState: canvas(null, null, null, null), anchorPosition: "absolute" },
    () => null,
    variableId => {
      const resolution = resolveVariableAt(variableId)
      return resolution.kind === "value" ? { kind: "on" as const, top: resolution.value } : null
    },
    undefined,
    undefined,
    resolveVariableAt
  )
  // sticky 的 40px 保留;anchor 的 24px 不能覆盖它,四条 pin 一条都不写
  assert.deepEqual(on.update, { position: "sticky", top: "40px" })
  assert.deepEqual(
    on.anchorSkipped.map(skip => skip.code),
    ["anchor.notPositioned", "anchor.notPositioned"]
  )
  assert.deepEqual(on.unresolved, [])

  // sticky 解析成 off(写 position: relative)时 anchor 同样不写
  const off = computeNodeUpdate(
    bindings,
    { sticky: "40px", anchorState: canvas(null, null, null, null), anchorPosition: "absolute" },
    () => null,
    () => ({ kind: "off" as const }),
    undefined,
    undefined,
    resolveVariableAt
  )
  assert.deepEqual(off.update, { position: "relative" })
  assert.equal(off.anchorSkipped.length, 2)
})

test("BRIEF 2:覆盖率只收编绝对 / 固定定位;某档没固定这条边跳过,不判 missing-slot", () => {
  const node = (
    id: string,
    bp: string,
    position: string,
    anchor: string,
    bindings: Binding[],
    replica = false
  ): CoverageNode => ({
    id,
    originalId: replica ? "n1" : null,
    isReplica: replica,
    isBreakpoint: false,
    hasLayout: true,
    breakpointId: `bp-${bp}`,
    breakpointName: bp,
    position,
    values: { padding: null, gap: null, borderRadius: null, anchor },
    bindings,
  })
  const top: Binding = { property: "anchor", slot: "top", variable: "v_anchor" }

  // 在流图层:top 是偏移,不是 pin → 没有可收编分量
  const relativeOnly = calculateCoverage(
    [node("n_rel", "Desktop", "relative", "12px unset unset unset", [top])],
    ["bp-Desktop"],
    doc
  )
  assert.equal(relativeOnly.total, 0)
  assert.equal(relativeOnly.issues.length, 0)

  // Desktop 固定 top 且绑了;Phone 在流里 → Phone 这一档没有这个分量,不算缺失
  const mixed = calculateCoverage(
    [
      node("n1", "Desktop", "absolute", "24px unset unset unset", [top]),
      node("n2", "Phone", "relative", "12px unset unset unset", [top], true),
    ],
    ["bp-Desktop", "bp-Phone"],
    doc
  )
  assert.equal(mixed.total, 1)
  assert.equal(mixed.bound, 1)
  assert.deepEqual(mixed.issues, [])

  // 合法设计:Desktop 固定 top,Phone 故意不固定 → 同样跳过,不判 missing-slot
  const unpinned = calculateCoverage(
    [
      node("n1", "Desktop", "absolute", "24px unset unset unset", [top]),
      node("n2", "Phone", "absolute", "unset unset unset unset", [top], true),
    ],
    ["bp-Desktop", "bp-Phone"],
    doc
  )
  assert.equal(unpinned.total, 1)
  assert.equal(unpinned.bound, 1)
  assert.deepEqual(unpinned.issues, [])
})

test("BRIEF 2 / 6:审计不收编在流图层;锚点固定 0 仍收编,其它属性的 0 不收编", () => {
  const frame = (
    id: string,
    bpId: string,
    bpName: string,
    position: string,
    anchor: string
  ): PairFrame => ({
    id,
    bpId,
    bpName,
    position,
    values: { anchor },
    bound: new Set<string>(),
  })

  const inFlow = new Map<string, PairFrame[]>([
    [
      "card",
      [
        frame("n1", "desktop", "Desktop", "relative", "12px unset unset unset"),
        frame("n2", "phone", "Phone", "sticky", "12px unset unset unset"),
      ],
    ],
  ])
  assert.equal(aggregateAudit(inFlow, [], ["anchor"]).entries.length, 0)

  const zero = new Map<string, PairFrame[]>([
    [
      "card",
      [
        frame("n1", "desktop", "Desktop", "absolute", "0px unset unset unset"),
        frame("n2", "phone", "Phone", "fixed", "0px unset unset unset"),
      ],
    ],
  ])
  assert.deepEqual(aggregateAudit(zero, [], ["anchor"]).entries[0]?.signature, {
    desktop: 0,
    phone: 0,
  })

  // 单断点页面的回退审计用同一个 0 判定
  assert.equal(auditableSlotPx("padding", "0px"), null)
  assert.equal(auditableSlotPx("anchor", "0px"), 0)
  const { mixed } = aggregateAudit(
    new Map(),
    [
      frame("n1", "desktop", "Desktop", "absolute", "0px unset unset unset"),
      frame("n2", "phone", "Phone", "relative", "0px unset unset unset"),
    ],
    ["anchor"]
  )
  assert.deepEqual(
    mixed.map(item => [item.bpName, item.value]),
    [["Desktop", 0]]
  )
})

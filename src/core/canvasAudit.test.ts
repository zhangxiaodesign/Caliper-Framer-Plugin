import { test } from "node:test"
import assert from "node:assert/strict"

import {
  auditBindingSignature,
  auditContentChanged,
  type AuditNodeState,
  shouldMarkAuditOutdated,
} from "./canvasAudit.ts"

test("静默窗口内收到多次画布回调也不会置 Outdated", () => {
  for (let i = 0; i < 3; i++) {
    assert.equal(
      shouldMarkAuditOutdated({ suppressed: true, first: false, hasAudit: true }),
      false
    )
  }
})

test("静默窗口外收到一次画布回调会置 Outdated", () => {
  assert.equal(
    shouldMarkAuditOutdated({ suppressed: false, first: false, hasAudit: true }),
    true
  )
})

test("订阅后的第一次回调永远只当基线", () => {
  assert.equal(
    shouldMarkAuditOutdated({ suppressed: false, first: true, hasAudit: true }),
    false
  )
})

test("没有审计结果时不置 Outdated", () => {
  assert.equal(
    shouldMarkAuditOutdated({ suppressed: false, first: false, hasAudit: false }),
    false
  )
})

// ─────────────────────────────────────────────
// 用实际画布内容差异判定 Outdated(替代时间猜测)
//
// 插件自身写画布会产生迟到且无法按来源归属的 canvas-root 回执(真机可分成多波,
// 间隔到 4s+)。旧的“静默窗外回调一律当用户编辑”会把插件自己的回波误判成 Outdated。
// 正确做法:对比「审计快照对应时的画布内容指纹」与当前,内容没变就不标。
// ─────────────────────────────────────────────

const mk = (
  rows: [string, { css: Record<string, string | null>; bindings?: string }][]
): Map<string, AuditNodeState> =>
  new Map(rows.map(([id, v]) => [id, { css: v.css, bindings: v.bindings ?? "" }]))

test("内容没变(插件写的迟到回波)→ 不视为 Outdated", () => {
  const a = mk([
    ["n1", { css: { padding: "10", gap: "5" } }],
    ["n2", { css: { padding: "20", borderRadius: "8" } }],
  ])
  const b = mk([
    ["n1", { css: { padding: "10", gap: "5" } }],
    ["n2", { css: { padding: "20", borderRadius: "8" } }],
  ])
  assert.equal(auditContentChanged(a, b), false, "css 与绑定都一致 ≠ 变化")
})

test("某节点某 css 属性值变了 → 视为变化", () => {
  const a = mk([["n1", { css: { padding: "10", gap: "5" } }]])
  const b = mk([["n1", { css: { padding: "10", gap: "6" } }]])
  assert.equal(auditContentChanged(a, b), true, "gap 变了")
})

test("新增节点 → 视为变化", () => {
  const a = mk([["n1", { css: { padding: "10" } }]])
  const b = mk([
    ["n1", { css: { padding: "10" } }],
    ["n2", { css: { padding: "0" } }],
  ])
  assert.equal(auditContentChanged(a, b), true, "多了个节点也算")
})

test("节点被删 / 被移到页外 → 视为变化", () => {
  const a = mk([
    ["n1", { css: { padding: "10" } }],
    ["n2", { css: { padding: "0" } }],
  ])
  const b = mk([["n1", { css: { padding: "10" } }]])
  assert.equal(auditContentChanged(a, b), true, "少了节点也算")
})

test("值从有到 null / 从 null 到有 → 视为变化", () => {
  const a = mk([["n1", { css: { padding: "10" } }]])
  const b = mk([["n1", { css: { padding: null } }]])
  assert.equal(auditContentChanged(a, b), true, "padding 清掉了")
})

test("数值不变但解除/改绑 variable → 视为变化", () => {
  // css 的值一样,但绑定槽从 v:varA 换成 v:varB(或解开)L 都算变化
  const same = mk([["n1", { css: { padding: "10" }, bindings: "padding:top=v:varA" }]])
  const rebound = mk([["n1", { css: { padding: "10" }, bindings: "padding:top=v:varB" }]])
  const unbound = mk([["n1", { css: { padding: "10" }, bindings: "" }]]) // 数值仍 10,但解开绑定
  assert.equal(auditContentChanged(same, rebound), true, "改绑 variable 即使数值不变也算")
  assert.equal(auditContentChanged(same, unbound), true, "解开绑定即使数值不变也算")
})

test("auditBindingSignature —— variable 用 id、literal 用值,且排序无关绑定顺序", () => {
  const a = auditBindingSignature([
    { property: "padding", slot: "top", variable: "varA" },
    { property: "gap", slot: "vertical", value: 8 },
  ])
  const b = auditBindingSignature([
    { property: "gap", slot: "vertical", value: 8 },
    { property: "padding", slot: "top", variable: "varA" },
  ])
  assert.equal(a, b, "顺序无关")
  const c = auditBindingSignature([
    { property: "padding", slot: "top", value: 8 },
  ])
  assert.notEqual(a, c, "variable vs literal 也算不同")
})

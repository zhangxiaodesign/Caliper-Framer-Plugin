/**
 * ：`prepareBind` 的控件分支（假 Framer exec）。
 *
 * 覆盖：control.<key> 走到控件读脚本、按副本断点算计划、报告身份正确；
 * 固定属性快照脚本不会被误当成控件脚本。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import type { CaliperDocument } from "../../src/core/types.ts"
import { prepareBind } from "./bindFlow.ts"
import type { CliDeps } from "./framer.ts"
import { CONTROL_READ_MARKER } from "./controlScripts.ts"

const PROJECT = "projExample123456789"
const SESSION = { id: "2", projectId: PROJECT }
const T = "2026-12-02T10:00:00.000Z"

const doc: CaliperDocument = {
  schema: 4,
  breakpoints: [
    { id: "bp-d", name: "Desktop", order: 4, isPrimary: true },
    { id: "bp-t", name: "Tablet", order: 3, isPrimary: false },
  ],
  variables: [
    { id: "v_gap", name: "spacing.gap", category: "spacing", values: { "bp-d": 64, "bp-t": 48 } },
  ],
  presets: [],
  retired: [],
}

function control(type: string, value: unknown) {
  return { type, title: "Title", value, reference: false }
}

const instances = {
  main: {
    id: "main",
    exists: true,
    name: "test 1",
    originalId: null,
    isReplica: false,
    breakpointName: "Desktop",
    pagePath: "/page",
    controls: { B_4UPsru0: control("number", 64) },
    error: null,
  },
  replica: {
    id: "replica",
    exists: true,
    name: "test 1",
    originalId: "main",
    isReplica: true,
    breakpointName: "Tablet",
    pagePath: "/page",
    controls: { B_4UPsru0: control("number", 64) },
    error: null,
  },
}

function deps(): CliDeps {
  return {
    openSession: async () => SESSION,
    exec: async (_sessionId, source) => {
      if (source.includes("ComponentInstanceNode")) {
        return `${CONTROL_READ_MARKER}${JSON.stringify({ instances, errors: [] })}\n`
      }
      if (source.includes("CALIPER_READ:")) {
        return `CALIPER_READ:${JSON.stringify({ content: null, exists: false, error: null })}\n`
      }
      return `CALIPER_JSON:${JSON.stringify({
        codeFiles: [],
        codeFileErrors: [],
        document: null,
        index: null,
        nodes: {},
      })}\n`
    },
  }
}

test("prepareBind control.<key>：试运行列出两个副本，按断点解析", async () => {
  const work = await prepareBind({
    deps: deps(),
    session: SESSION,
    projectId: PROJECT,
    request: {
      action: "bind",
      nodeId: "main",
      target: "control.B_4UPsru0",
      variableId: "v_gap",
    },
    withHistory: false,
    doc,
    now: () => new Date(T),
  })
  assert.equal(work.property, "control")
  assert.equal(work.slot, "B_4UPsru0")
  assert.equal(work.plan.pending.length, 2)
  assert.deepEqual(
    work.plan.canvas.map(item => [item.nodeId, item.current, item.next]),
    // main 的 Desktop 值已经是 64；Tablet 副本 64→48
    [["replica", "64", "48"]]
  )
  assert.equal(work.effectiveCanvas, 1)
  assert.equal(work.effectivePending, 2)
})

test("t-qr56c P1:prepareBind 的留底覆盖 same-as-main 跳写副本", async () => {
  // 两个断点都解析成 48：主 64→48，副本 64→48 也一致 → 副本跳写
  const flat: CaliperDocument = {
    ...doc,
    variables: [
      { id: "v_gap", name: "spacing.gap", category: "spacing", values: { "bp-d": 48, "bp-t": 48 } },
    ],
  }
  const work = await prepareBind({
    deps: deps(),
    session: SESSION,
    projectId: PROJECT,
    request: {
      action: "bind",
      nodeId: "main",
      target: "control.B_4UPsru0",
      variableId: "v_gap",
    },
    withHistory: true,
    doc: flat,
    now: () => new Date(T),
  })
  assert.deepEqual(work.plan.canvas.map(item => item.nodeId), ["main"])
  const bindings = work.history.bindings ?? []
  assert.equal(bindings.length, 2, "主 + 副本都要有留底")
  const replica = bindings.find(entry => entry.nodeId === "replica")
  assert.ok(replica, "跳写副本必须有历史条目")
  assert.equal(replica.canvasBefore, "64")
  assert.equal(replica.canvasAfter, "48")
  assert.equal(replica.controlType, "number")
  assert.equal(replica.controlSameAsMain, true)
})

test("prepareBind control.<key>：解绑写墓碑，不写画布", async () => {
  const work = await prepareBind({
    deps: deps(),
    session: SESSION,
    projectId: PROJECT,
    request: {
      action: "unbind",
      nodeId: "main",
      target: "control.B_4UPsru0",
      variableId: null,
    },
    withHistory: false,
    doc,
    now: () => new Date(T),
  })
  assert.equal(work.plan.pending.length, 2)
  assert.ok(work.plan.pending.every(entry => entry.variable === null))
  assert.equal(work.plan.canvas.length, 0)
})

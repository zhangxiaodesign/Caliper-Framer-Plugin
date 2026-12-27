/**
 * B4:anchor 的 CLI 那半(E)。
 *
 * 覆盖:bind / unbind 规划、按断点写四条 pin、拒绝在流里的图层、
 * sync 规划、快照脚本读回、画布写程序、off-page 程序、check 认 anchor。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import { encodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import type { CaliperDocument, DesignVariable } from "../../src/core/types.ts"
import { buildBindPlan, type BindNodeInput } from "./bind.ts"
import { buildCanvasWriteScript, parseCanvasWrite } from "./bindScripts.ts"
import { bindingSnapshotsFor, type BindNodeView } from "./bindFlow.ts"
import { buildSpecCheck, type CheckLayerInput } from "./check.ts"
import { CliError } from "./errors.ts"
import { buildOffpageWriteProgram, parseOffpageResult, parseOffpageSnapshot } from "./offpage.ts"
import { buildSnapshotScript, parseSnapshot } from "./scripts.ts"
import { buildSyncPlan } from "./sync.ts"

const BATCH = "20261117T010000-ab12"
const T = "2026-11-17T01:00:00.000Z"
const BPS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

function doc(variables: DesignVariable[]): CaliperDocument {
  return { schema: 4, breakpoints: BPS, variables, presets: [] }
}

const ANCHOR: DesignVariable = {
  id: "v_anchor",
  name: "anchor.top.24-16-12",
  category: "position",
  values: { desktop: 24, tablet: 16, phone: 12 },
}

const STICKY: DesignVariable = {
  id: "v_sticky",
  name: "sticky.top.40",
  category: "sticky",
  values: { "*": 40 },
}

const SPACING: DesignVariable = {
  id: "v_space",
  name: "space.card",
  category: "spacing",
  values: { "*": 24 },
}

const EMPTY_ANCHOR = { top: null, right: null, bottom: null, left: null }

function node(
  id: string,
  breakpointName: string,
  overrides: Partial<BindNodeInput> = {}
): BindNodeInput {
  return {
    id,
    name: "Card",
    breakpointName,
    position: "absolute",
    values: {
      padding: null,
      gap: null,
      borderRadius: null,
      sticky: null,
      anchorState: EMPTY_ANCHOR,
    },
    ...overrides,
  }
}

test("E:bind anchor.top —— 四个副本按各自断点写自己的 top,主图层先写", () => {
  const plan = buildBindPlan({
    doc: doc([ANCHOR]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      node("n_desktop", "Desktop", { isReplica: false }),
      node("n_tablet", "Tablet", { isReplica: true }),
      node("n_phone", "Phone", { isReplica: true }),
    ],
    property: "anchor",
    slot: "top",
    variableId: "v_anchor",
    batchId: BATCH,
    at: T,
  })
  const byNode = new Map(plan.canvas.map(item => [item.nodeId, item]))
  assert.equal(byNode.get("n_desktop")?.next, "24px")
  assert.equal(byNode.get("n_tablet")?.next, "16px")
  assert.equal(byNode.get("n_phone")?.next, "12px")
  assert.equal(byNode.get("n_desktop")?.current, null, "未固定的边读成 null")
  // 四条 pin 都是「主图层先写、副本随后显式覆盖」
  assert.deepEqual(plan.canvas.map(item => item.nodeId), ["n_desktop", "n_tablet", "n_phone"])
  assert.equal(plan.pending.length, 3)
  assert.ok(plan.pending.every(entry => entry.slot === "top"))
})

test("E:bind anchor 在 relative 图层上被拒绝,不写账本也不写画布", () => {
  const plan = buildBindPlan({
    doc: doc([ANCHOR]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [node("n_rel", "Desktop", { position: "relative" })],
    property: "anchor",
    slot: "top",
    variableId: "v_anchor",
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending.length, 0)
  assert.equal(plan.canvas.length, 0)
  assert.match(plan.skipped[0]?.reason ?? "", /absolute or fixed/)
})

test("BRIEF 4:留底认出副本的继承(主图层这条边有 pin),不认主图层自己", () => {
  const plan = buildBindPlan({
    doc: doc([ANCHOR]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [
      node("n_desktop", "Desktop", {
        isReplica: false,
        values: {
          padding: null,
          gap: null,
          borderRadius: null,
          sticky: null,
          anchorState: { top: "24px", right: null, bottom: null, left: null },
        },
      }),
      node("n_phone", "Phone", { isReplica: true }),
    ],
    property: "anchor",
    slot: "top",
    variableId: "v_anchor",
    batchId: BATCH,
    at: T,
  })
  const snapshots = bindingSnapshotsFor(plan, emptyBindingIndex("9.9.9"))
  assert.equal(snapshots.find(entry => entry.nodeId === "n_phone")?.anchorInherited, true)
  assert.equal(snapshots.find(entry => entry.nodeId === "n_desktop")?.anchorInherited, undefined)
})

test("E:anchor 只接受 position 分类;spacing variable 被拒", () => {
  assert.throws(
    () =>
      buildBindPlan({
        doc: doc([SPACING]),
        index: emptyBindingIndex("9.9.9"),
        nodes: [node("n1", "Desktop")],
        property: "anchor",
        slot: "top",
        variableId: "v_space",
        batchId: BATCH,
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  )
})

test("E:unbind anchor.top —— 写墓碑、不改画布;图层后来改成在流里也能解绑", () => {
  const plan = buildBindPlan({
    doc: doc([ANCHOR]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [node("n1", "Desktop")],
    property: "anchor",
    slot: "top",
    variableId: null,
    batchId: BATCH,
    at: T,
  })
  assert.equal(plan.pending[0]?.variable, null)
  assert.equal(plan.pending[0]?.slot, "top")
  assert.equal(plan.canvas.length, 0)

  const relative = buildBindPlan({
    doc: doc([ANCHOR]),
    index: emptyBindingIndex("9.9.9"),
    nodes: [node("n_rel", "Desktop", { position: "relative" })],
    property: "anchor",
    slot: "top",
    variableId: null,
    batchId: BATCH,
    at: T,
  })
  assert.equal(relative.pending.length, 1, "解绑仍要写墓碑,否则绑定清不掉")
  assert.equal(relative.canvas.length, 0)
})

test("E:sync 认识 anchor —— 按索引里的绑定写四条 pin,副本带主图层 id", () => {
  const index = emptyBindingIndex("9.9.9")
  index.nodes.n_desktop = encodeBindingsCompact([
    { property: "anchor", slot: "top", variable: "v_anchor" },
  ])!
  index.nodes.n_tablet = encodeBindingsCompact([
    { property: "anchor", slot: "top", variable: "v_anchor" },
  ])!
  const raw = (bp: string, replica: boolean) => ({
    exists: true,
    name: "Card",
    breakpointName: bp,
    hasLayout: true,
    position: "absolute",
    values: {
      padding: null,
      gap: null,
      borderRadius: null,
      sticky: null,
      anchorState: EMPTY_ANCHOR,
    },
    originalId: replica ? "n_desktop" : null,
    isReplica: replica,
    isBreakpoint: false,
  })
  const plan = buildSyncPlan({
    doc: doc([ANCHOR]),
    index,
    nodes: { n_desktop: raw("Desktop", false), n_tablet: raw("Tablet", true) },
    vars: [],
  })
  const canvas = new Map(plan.canvas.map(item => [item.nodeId, item]))
  assert.equal(canvas.get("n_desktop")?.next, "24px")
  assert.equal(canvas.get("n_tablet")?.next, "16px")
  assert.equal(canvas.get("n_tablet")?.mainNodeId, "n_desktop")
})

test("BRIEF 3:sync 里 sticky 写 position 时 anchor 的四条边都不写,skipped 点名", () => {
  const index = emptyBindingIndex("9.9.9")
  index.nodes.n1 = encodeBindingsCompact([
    { property: "sticky", slot: "top", variable: "v_sticky" },
    { property: "anchor", slot: "top", variable: "v_anchor" },
    { property: "anchor", slot: "right", variable: "v_anchor" },
  ])!
  const plan = buildSyncPlan({
    doc: doc([ANCHOR, STICKY]),
    index,
    nodes: {
      n1: {
        exists: true,
        name: "Card",
        breakpointName: "Desktop",
        hasLayout: true,
        position: "absolute",
        values: {
          padding: null,
          gap: null,
          borderRadius: null,
          sticky: null,
          anchorState: EMPTY_ANCHOR,
        },
        originalId: null,
        isReplica: false,
        isBreakpoint: false,
      },
    },
    vars: [],
  })
  // sticky 的 40px 写下去;锚点一条都不进画布计划
  assert.deepEqual(
    plan.canvas.map(item => [item.property, item.next]),
    [["sticky", "40px"]]
  )
  assert.equal(plan.skipped.filter(reason => /sticky binding writes/.test(reason)).length, 2)
})

test("E:画布写程序把 anchor 写到对应原生字段,读回一致", async () => {
  const state: Record<string, unknown> = { top: null, right: null, bottom: null, left: null }
  const fake = {
    getNode: async () => ({
      top: state.top,
      right: state.right,
      bottom: state.bottom,
      left: state.left,
      async setAttributes(update: Record<string, unknown>) {
        Object.assign(state, update)
      },
    }),
  }
  const script = buildCanvasWriteScript({
    items: [{ nodeId: "n1", property: "anchor", slot: "top", expected: null, next: "24px" }],
  })
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<unknown>
  const logged: string[] = []
  await new AsyncFunction("framer", "console", script)(fake, {
    log: (value: unknown) => logged.push(String(value)),
  })
  const results = parseCanvasWrite(logged.join("\n"))
  assert.equal(results[0]?.status, "written")
  assert.equal(results[0]?.readback, "24px")
  assert.equal(state.top, "24px")
})

test("BRIEF 4:撤销「恢复继承」的 off 哨兵写成 null(删掉副本覆盖值)", async () => {
  const state: Record<string, unknown> = { top: "24px", right: null, bottom: null, left: null }
  const fake = {
    getNode: async () => ({
      top: state.top,
      right: state.right,
      bottom: state.bottom,
      left: state.left,
      async setAttributes(update: Record<string, unknown>) {
        Object.assign(state, update)
      },
    }),
  }
  const script = buildCanvasWriteScript({
    items: [{ nodeId: "n1", property: "anchor", slot: "top", expected: "24px", next: "off" }],
  })
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<unknown>
  const logged: string[] = []
  await new AsyncFunction("framer", "console", script)(fake, {
    log: (value: unknown) => logged.push(String(value)),
  })
  const results = parseCanvasWrite(logged.join("\n"))
  assert.equal(results[0]?.status, "written")
  assert.equal(results[0]?.readback, null)
  assert.equal(state.top, null, "恢复继承要写 null,不能写回显式 24px")
})

test("E:快照脚本读回 anchorState,引用记为 framerVariable", async () => {
  const nodes: Record<string, unknown> = {
    n1: {
      id: "n1",
      name: "Card",
      position: "absolute",
      top: "24px",
      right: null,
      bottom: "0px",
      left: null,
      layout: null,
    },
    n2: {
      id: "n2",
      name: "Pinned",
      position: "fixed",
      top: { type: "reference" },
      right: "8px",
      bottom: null,
      left: null,
      layout: null,
    },
  }
  const framer = {
    getCodeFiles: async () => [],
    getNode: async (id: string) => nodes[id] ?? null,
    getParent: async () => null,
  }
  const logged: string[] = []
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<unknown>
  await new AsyncFunction("framer", "console", buildSnapshotScript(["n1", "n2"]))(framer, {
    log: (value: unknown) => logged.push(String(value)),
  })
  const snapshot = parseSnapshot(logged.join("\n"))
  assert.deepEqual(snapshot.nodes.n1?.values?.anchorState, {
    top: "24px",
    right: null,
    bottom: "0px",
    left: null,
  })
  assert.equal(snapshot.nodes.n2?.values?.anchorState?.top, null)
  assert.ok(snapshot.nodes.n2?.framerVariables?.includes("anchor"))
})

test("E:off-page 程序按同名字段读写 anchor,写后读回", async () => {
  const state: Record<string, unknown> = { name: "Card", position: "absolute", top: null, right: null, bottom: null, left: null }
  const tree = {
    get: (id: string) => (id === "n1" ? { ...state } : null),
    async patch(id: string, update: Record<string, unknown>) {
      if (id === "n1") Object.assign(state, update)
    },
  }
  const program = buildOffpageWriteProgram({
    batchId: BATCH,
    items: [{ nodeId: "n1", property: "anchor", expected: null, next: "24px", slot: "top" }],
  })
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<unknown>
  const output = await new AsyncFunction("api", program)({ tree })
  const result = parseOffpageResult(JSON.stringify(output))
  assert.equal(result.items[0]?.status, "written")
  assert.equal(result.items[0]?.readBack, "24px")
  assert.equal(state.top, "24px")
})

test("E:off-page 快照解析 anchorState", () => {
  const snapshot = parseOffpageSnapshot(
    JSON.stringify({
      format: "caliper-offpage-snapshot",
      version: 1,
      nodes: [
        {
          requestedId: "n1",
          id: "n1",
          name: "Card",
          scope: { id: null, kind: "unknown", name: null },
          variantId: "v1",
          variantName: "Desktop",
          isMainVariant: true,
          breakpointName: null,
          position: "absolute",
          values: {
            padding: null,
            gap: null,
            borderRadius: null,
            sticky: null,
            anchorState: { top: "24px", right: null, bottom: "0px", left: null },
          },
          framerVariables: [],
        },
      ],
    })
  )
  assert.deepEqual(snapshot.nodes[0]?.values.anchorState, {
    top: "24px",
    right: null,
    bottom: "0px",
    left: null,
  })
})

test("E:check 认识 anchor,按分量推荐 position 分类的 variable", () => {
  const inputs: CheckLayerInput = {
    target: {
      id: "n1",
      name: "Card",
      breakpointName: "Desktop",
      values: {
        padding: null,
        gap: null,
        borderRadius: null,
        sticky: null,
        anchorState: { top: "24px", right: null, bottom: null, left: null },
      },
    },
    copies: [
      {
        id: "n1",
        name: "Card",
        breakpointName: "Desktop",
        values: {
          padding: null,
          gap: null,
          borderRadius: null,
          sticky: null,
          anchorState: { top: "24px", right: null, bottom: null, left: null },
        },
      },
    ],
    offpage: false,
    unreadableCopies: [],
  }
  const body = buildSpecCheck({
    projectId: "p1",
    sessionId: "s1",
    doc: doc([ANCHOR]),
    index: emptyBindingIndex("9.9.9"),
    indexPresent: true,
    layers: [inputs],
  })
  const item = body.layers[0]?.items.find(entry => entry.property === "anchor")
  assert.ok(item, "anchor 的 top 应成为一条检查项")
  assert.equal(item?.slots[0], "top")
  assert.equal(item?.status, "exact")
})

test("BRIEF 2:check 对在流图层不出 anchor 项;多副本只按绝对 / 固定定位的档", () => {
  const copy = (id: string, position: string, top: string | null): BindNodeView => ({
    id,
    name: "Card",
    breakpointName: "Desktop",
    position,
    values: {
      padding: null,
      gap: null,
      borderRadius: null,
      sticky: null,
      anchorState: { top, right: null, bottom: null, left: null },
    },
  })
  const build = (copies: BindNodeView[]) =>
    buildSpecCheck({
      projectId: "p1",
      sessionId: "s1",
      doc: doc([ANCHOR]),
      index: emptyBindingIndex("9.9.9"),
      indexPresent: true,
      layers: [
        {
          target: copies[0]!,
          copies,
          offpage: false,
          unreadableCopies: [],
        },
      ],
    })

  const relative = build([copy("n1", "relative", "12px")])
  assert.equal(relative.layers[0]?.items.filter(item => item.property === "anchor").length, 0)

  const mixed = build([copy("n1", "absolute", "24px"), copy("n2", "relative", "12px")])
  const item = mixed.layers[0]?.items.find(entry => entry.property === "anchor")
  assert.ok(item)
  assert.deepEqual(item?.signature, { Desktop: 24 })
})

/**
 * ：控件绑定计划层（纯函数）。
 *
 * 覆盖：按副本断点解析、继承时跳过写副本、不支持的类型 / 消失的控件明确拒绝、
 * 解绑墓碑、sync 计划。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, setPendingBindings } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import type { ControlNodeRecord } from "./controlScripts.ts"
import { CliError } from "./errors.ts"
import { buildControlBindPlan, buildControlSyncPlan } from "./controlPlan.ts"

const T = "2026-12-02T10:00:00.000Z"

const doc: CaliperDocument = {
  schema: 4,
  breakpoints: [
    { id: "bp-xl", name: "Desktop XL", order: 5, isPrimary: false },
    { id: "bp-d", name: "Desktop", order: 4, isPrimary: true },
    { id: "bp-t", name: "Tablet", order: 3, isPrimary: false },
    { id: "bp-p", name: "Phone", order: 2, isPrimary: false },
  ],
  variables: [
    {
      id: "v_gap",
      name: "spacing.gap",
      category: "spacing",
      values: { "bp-d": 64, "bp-xl": 80, "bp-t": 48, "bp-p": 48 },
    },
    {
      id: "v_pad",
      name: "spacing.padding",
      category: "spacing",
      values: { "bp-d": 24, "bp-xl": 24, "bp-t": 16, "bp-p": 16 },
    },
    {
      id: "v_color",
      name: "sticky.top",
      category: "sticky",
      values: { "bp-d": 8 },
    },
  ],
  presets: [],
  retired: [],
}

function record(input: {
  id: string
  originalId?: string | null
  isReplica?: boolean
  bp?: string | null
  gap?: number | string | null
  padding?: string | null
  gapType?: string
}): ControlNodeRecord {
  return {
    id: input.id,
    exists: true,
    name: "test 1",
    originalId: input.originalId ?? null,
    isReplica: input.isReplica === true,
    breakpointName: input.bp === undefined ? "Desktop" : input.bp,
    pagePath: "/page",
    controls: {
      B_4UPsru0: {
        type: input.gapType ?? "number",
        title: "Gap",
        value: input.gap === undefined ? 64 : input.gap,
        reference: false,
      },
      YyuwtPdKq: {
        type: "padding",
        title: "Padding",
        value: input.padding === undefined ? "64px" : input.padding,
        reference: false,
      },
    },
    error: null,
  }
}

function records(): ControlNodeRecord[] {
  return [
    record({ id: "main", bp: "Desktop", gap: 64 }),
    record({ id: "rep-xl", originalId: "main", isReplica: true, bp: "Desktop XL", gap: 64 }),
    record({ id: "rep-t", originalId: "main", isReplica: true, bp: "Tablet", gap: 64 }),
    record({ id: "rep-p", originalId: "main", isReplica: true, bp: "Phone", gap: 64 }),
  ]
}

test("bind number：每个副本按自己的断点解析；主图层值没变就不写", () => {
  const plan = buildControlBindPlan({
    doc,
    index: emptyBindingIndex("9.9.9"),
    records: records(),
    targetId: "main",
    controlKey: "B_4UPsru0",
    variableId: "v_gap",
    batchId: "b1",
    at: T,
  })
  assert.deepEqual(
    plan.pending.map(entry => [entry.nodeId, entry.property, entry.slot, entry.variable]),
    [
      ["main", "control", "B_4UPsru0", "v_gap"],
      ["rep-xl", "control", "B_4UPsru0", "v_gap"],
      ["rep-t", "control", "B_4UPsru0", "v_gap"],
      ["rep-p", "control", "B_4UPsru0", "v_gap"],
    ]
  )
  // main 当前 64 = Desktop 64；xl 写 80；t / p 写 48
  assert.deepEqual(
    plan.canvas.map(item => [item.nodeId, item.current, item.next, item.controlType]),
    [
      ["rep-xl", "64", "80", "number"],
      ["rep-t", "64", "48", "number"],
      ["rep-p", "64", "48", "number"],
    ]
  )
  assert.equal(plan.skipped.length, 0)
})

test("bind 继承：副本当前值和目标值都与主图层相同时不写，只留绑定", () => {
  const docCopy: CaliperDocument = {
    ...doc,
    variables: doc.variables.map(variable =>
      variable.id === "v_gap"
        ? { ...variable, values: { "bp-d": 80, "bp-xl": 80, "bp-t": 80, "bp-p": 80 } }
        : variable
    ),
  }
  const plan = buildControlBindPlan({
    doc: docCopy,
    index: emptyBindingIndex("9.9.9"),
    records: records(),
    targetId: "main",
    controlKey: "B_4UPsru0",
    variableId: "v_gap",
    batchId: "b1",
    at: T,
  })
  assert.equal(plan.pending.length, 4)
  // 主图层 64→80 要写；三个副本当前 64、目标 80，和主图层一起变 → 留给继承
  assert.deepEqual(plan.canvas.map(item => item.nodeId), ["main"])
  assert.equal(plan.notes.filter(note => note.includes("left untouched")).length, 3)
})

test("t-qr56c P1:same-as-main 跳写的副本也进留底（前后值与类型都在）", () => {
  const docCopy: CaliperDocument = {
    ...doc,
    variables: doc.variables.map(variable =>
      variable.id === "v_gap"
        ? { ...variable, values: { "bp-d": 80, "bp-xl": 80, "bp-t": 80, "bp-p": 80 } }
        : variable
    ),
  }
  const plan = buildControlBindPlan({
    doc: docCopy,
    index: emptyBindingIndex("9.9.9"),
    records: records(),
    targetId: "main",
    controlKey: "B_4UPsru0",
    variableId: "v_gap",
    batchId: "b1",
    at: T,
  })
  // 真写只有主图层；跳写的三个副本不能混进 canvas（否则会被当成要写）
  assert.deepEqual(plan.canvas.map(item => item.nodeId), ["main"])
  assert.deepEqual(
    plan.historyCanvas.map(item => [item.nodeId, item.current, item.next, item.controlType, item.controlSameAsMain]),
    [
      ["rep-xl", "64", "80", "number", true],
      ["rep-t", "64", "80", "number", true],
      ["rep-p", "64", "80", "number", true],
    ]
  )
  // 全组都被跳写时，不能说「每个副本都已是目标值」
  assert.equal(plan.notes.some(note => note.includes("Every copy already has the target value")), false)
})

test("bind padding：写单值 CSS", () => {
  const plan = buildControlBindPlan({
    doc,
    index: emptyBindingIndex("9.9.9"),
    records: [record({ id: "main", padding: "64px" })],
    targetId: "main",
    controlKey: "YyuwtPdKq",
    variableId: "v_pad",
    batchId: "b1",
    at: T,
  })
  assert.deepEqual(
    plan.canvas.map(item => [item.current, item.next, item.controlType]),
    [["64px", "24px", "padding"]]
  )
})

test("不支持的类型 / 消失的控件：明确拒绝", () => {
  assert.throws(
    () =>
      buildControlBindPlan({
        doc,
        index: emptyBindingIndex("9.9.9"),
        records: [record({ id: "main", gapType: "gap" })],
        targetId: "main",
        controlKey: "B_4UPsru0",
        variableId: "v_gap",
        batchId: "b1",
        at: T,
      }),
    (error: unknown) =>
      error instanceof CliError && error.code === "CONTROL_TYPE_UNSUPPORTED"
  )

  assert.throws(
    () =>
      buildControlBindPlan({
        doc,
        index: emptyBindingIndex("9.9.9"),
        records: [record({ id: "main" })],
        targetId: "main",
        controlKey: "missing",
        variableId: "v_gap",
        batchId: "b1",
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CONTROL_NOT_FOUND"
  )

  assert.throws(
    () =>
      buildControlBindPlan({
        doc,
        index: emptyBindingIndex("9.9.9"),
        records: [record({ id: "main" })],
        targetId: "nope",
        controlKey: "B_4UPsru0",
        variableId: "v_gap",
        batchId: "b1",
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "NODE_NOT_FOUND"
  )
})

test("类型和变量分类不匹配：拒绝", () => {
  assert.throws(
    () =>
      buildControlBindPlan({
        doc,
        index: emptyBindingIndex("9.9.9"),
        records: [record({ id: "main" })],
        targetId: "main",
        controlKey: "B_4UPsru0",
        variableId: "v_color",
        batchId: "b1",
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  )
})

test("unbind：每个副本一条墓碑，不写画布", () => {
  const plan = buildControlBindPlan({
    doc,
    index: emptyBindingIndex("9.9.9"),
    records: records(),
    targetId: "main",
    controlKey: "B_4UPsru0",
    variableId: null,
    batchId: "b1",
    at: T,
  })
  assert.equal(plan.pending.length, 4)
  assert.ok(plan.pending.every(entry => entry.variable === null))
  assert.equal(plan.canvas.length, 0)
})

test("sync：按索引 + 待合流解析，继承副本不写", () => {
  let index = setPendingBindings(
    emptyBindingIndex("9.9.9"),
    [
      { nodeId: "main", property: "control", slot: "B_4UPsru0", variable: "v_gap", batchId: "b1", at: T },
      { nodeId: "rep-t", property: "control", slot: "B_4UPsru0", variable: "v_gap", batchId: "b1", at: T },
      { nodeId: "rep-p", property: "control", slot: "B_4UPsru0", variable: "v_gap", batchId: "b1", at: T },
    ],
    T
  )
  index = {
    ...index,
    // 模拟面板已把 main / rep-xl 合进索引
    nodes: {
      main: { "control.B_4UPsru0": ["v_gap"] },
      "rep-xl": { "control.B_4UPsru0": ["v_gap"] },
      "frame-x": { gap: ["v_gap"] },
    },
  }
  const plan = buildControlSyncPlan({
    doc,
    index,
    records: [
      record({ id: "main", gap: 64 }),
      record({ id: "rep-xl", originalId: "main", isReplica: true, bp: "Desktop XL", gap: 64 }),
      record({ id: "rep-t", originalId: "main", isReplica: true, bp: "Tablet", gap: 64 }),
      record({ id: "rep-p", originalId: "main", isReplica: true, bp: "Phone", gap: 48 }),
    ],
    vars: [],
  })
  // main: 64 = 64 unchanged；xl: 64→80 写（主图层没变，不能靠继承）；
  // t: 64→48 写；p: 48==48 unchanged
  assert.deepEqual(
    plan.canvas.map(item => [item.nodeId, item.expected, item.next]),
    [
      ["rep-xl", "64", "80"],
      ["rep-t", "64", "48"],
    ]
  )
  assert.ok(plan.items.some(item => item.status === "write" && item.nodeId === "rep-t"))
  // 只有固定属性绑定的节点不能被控件同步误报「实例不存在」
  assert.equal(plan.skipped.some(line => line.includes("frame-x")), false)
})

// ─────────────────────────────────────────────────────────────
// 复核回归:控件读取异常与空控件必须区分
// ─────────────────────────────────────────────────────────────

function brokenRecord(): ControlNodeRecord {
  return {
    id: "main",
    exists: true,
    name: "test 1",
    originalId: null,
    isReplica: false,
    breakpointName: "Desktop",
    pagePath: "/page",
    controls: {},
    error: "controls read failed: Node not found",
  }
}

test("读失败回归:bind 报 CONTROL_READ_FAILED,不冒充「找不到控件」", () => {
  assert.throws(
    () =>
      buildControlBindPlan({
        doc,
        index: emptyBindingIndex("9.9.9"),
        records: [brokenRecord()],
        targetId: "main",
        controlKey: "B_4UPsru0",
        variableId: "v_gap",
        batchId: "b1",
        at: T,
      }),
    (error: unknown) =>
      error instanceof CliError &&
      error.code === "CONTROL_READ_FAILED" &&
      /controls read failed/.test(error.message)
  )
})

test("读失败回归:sync 点名跳过读失败实例,不报「控件不存在」", () => {
  const index = setPendingBindings(emptyBindingIndex("9.9.9"), [
    {
      nodeId: "main",
      property: "control",
      slot: "B_4UPsru0",
      variable: "v_gap",
      batchId: "b1",
      at: T,
      baseline: null,
    },
  ], T)
  const plan = buildControlSyncPlan({ doc, index, records: [brokenRecord()], vars: [] })
  assert.equal(plan.items.length, 0)
  assert.equal(plan.canvas.length, 0)
  assert.match(plan.skipped[0] ?? "", /controls read failed/)
})

test("空控件回归:typedControls 真的是空 → 仍然报「找不到控件」(不是读失败)", () => {
  const emptyControls: ControlNodeRecord = { ...brokenRecord(), error: null }
  assert.throws(
    () =>
      buildControlBindPlan({
        doc,
        index: emptyBindingIndex("9.9.9"),
        records: [emptyControls],
        targetId: "main",
        controlKey: "B_4UPsru0",
        variableId: "v_gap",
        batchId: "b1",
        at: T,
      }),
    (error: unknown) => error instanceof CliError && error.code === "CONTROL_NOT_FOUND"
  )
})

test("提示语回归:同值副本跳写不声称已同步 —— 点名可能仍显示旧值", () => {
  // 主与副本写前同值(60),两个断点解析到同一个目标 64 —— 副本走 same-as-main 跳写
  const flat: CaliperDocument = {
    ...doc,
    variables: [
      { id: "v_flat", name: "spacing.flat", category: "spacing", values: { "bp-d": 64, "bp-t": 64 } },
    ],
  }
  const same = [
    record({ id: "main", bp: "Desktop", gap: 60 }),
    record({ id: "rep-t", originalId: "main", isReplica: true, bp: "Tablet", gap: 60 }),
  ]
  const plan = buildControlBindPlan({
    doc: flat,
    index: emptyBindingIndex("9.9.9"),
    records: same,
    targetId: "main",
    controlKey: "B_4UPsru0",
    variableId: "v_flat",
    batchId: "b1",
    at: T,
  })
  assert.equal(plan.canvas.length, 1)
  assert.equal(plan.canvas[0]?.nodeId, "main")
  const note = plan.notes.join("\n")
  assert.match(note, /may still show the old number/)
  assert.doesNotMatch(note, /is now in sync/)
})

test("F4 回归:sync 计划副本先、主图层后(避免主先写把副本 expected 带跑)", () => {
  let index = emptyBindingIndex("9.9.9")
  index = {
    ...index,
    nodes: {
      main: { "control.B_4UPsru0": ["v_gap"] },
      "rep-t": { "control.B_4UPsru0": ["v_gap"] },
    },
    pending: [],
  }
  const plan = buildControlSyncPlan({
    doc,
    index,
    records: [
      record({ id: "main", bp: "Desktop", gap: 72 }),
      record({ id: "rep-t", originalId: "main", isReplica: true, bp: "Tablet", gap: 72 }),
    ],
    vars: [],
  })
  assert.deepEqual(
    plan.canvas.map(item => [item.nodeId, item.expected, item.next]),
    [
      ["rep-t", "72", "48"],
      ["main", "72", "64"],
    ]
  )
})

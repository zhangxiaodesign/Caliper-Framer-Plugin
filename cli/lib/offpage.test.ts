/**
 * 第 4c 期:off-page 程序生成 / 解析 / 计算口径。
 *
 * 生成的程序用 `AsyncFunction` 喂一个假 `api.tree` 真跑,覆盖:
 * conflict、reference、unchanged、missing、副本先写主变体最后、不写 null、
 * 读回不一致;快照的两种文件形状 / 坏数据拒收;留底往返与撤销反向程序。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyBindingIndex, setPendingBindings } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { buildBindPlan } from "./bind.ts"
import { planBindingUndo } from "./bindFlow.ts"
import { parseHistory, serializeHistory, type BatchRecord } from "./history.ts"
import {
  buildOffpageSnapshotProgram,
  buildOffpageWriteProgram,
  offpageBindNodes,
  offpageNodeIds,
  offpageRawNodes,
  parseOffpageResult,
  parseOffpageSnapshot,
  type OffpageSnapshot,
} from "./offpage.ts"
import { CliError } from "./errors.ts"

const BATCH = "20261116T101530-ab12"
const T = "2026-11-16T10:15:30.000Z"

interface FakeNode {
  id: string
  name: string
  padding?: string | null | { type: "reference"; id: string; providerId: string }
  gap?: string | null | { type: "reference"; id: string; providerId: string }
  radius?: string | null | { type: "reference"; id: string; providerId: string }
}

interface FakeTree {
  get: (id: string) => FakeNode | null
  serialize: (id: string, options?: { depth?: number }) => Promise<Record<string, unknown>>
  getScopeNodeFor: (id: string) => Promise<{ id: string } | null>
  patch: (id: string, update: Record<string, unknown>) => Promise<void>
}

interface FakeWorld {
  tree: FakeTree
  patches: { id: string; update: Record<string, unknown> }[]
}

function componentWorld(): FakeWorld {
  const nodes: Record<string, FakeNode> = {
    tD9z_hlgS: { id: "tD9z_hlgS", name: "Card", padding: "8px", gap: "40px", radius: "16px" },
    GlKuMwr9YtD9z_hlgS: {
      id: "GlKuMwr9YtD9z_hlgS",
      name: "Card",
      padding: { type: "reference", id: "ref_padding", providerId: "framer" },
      gap: "32px",
      radius: { type: "reference", id: "ref_radius", providerId: "framer" },
    },
  }
  const patches: FakeWorld["patches"] = []
  const tree: FakeTree = {
    get: id => nodes[id] ?? null,
    serialize: async id => {
      if (id === "SCOPE_COMP") {
        return {
          name: "Card",
          $variants: [
            { id: "KMqlnuL8x", name: "Desktop XL" },
            { id: "GlKuMwr9Y", name: "Desktop" },
          ],
        }
      }
      if (id === "KMqlnuL8x") return { $isReplica: false }
      if (id === "GlKuMwr9Y") return { $isReplica: true }
      return {}
    },
    getScopeNodeFor: async id => (id.endsWith("tD9z_hlgS") ? { id: "SCOPE_COMP" } : null),
    patch: async (id, update) => {
      patches.push({ id, update })
      const node = nodes[id]
      if (node) Object.assign(node, update)
    },
  }
  return { tree, patches }
}

function templateWorld(): FakeWorld {
  const nodes: Record<string, FakeNode> = {
    mCTgVDKTj: { id: "mCTgVDKTj", name: "Footer", padding: null, gap: "64px", radius: null },
    qXIBy961BmCTgVDKTj: { id: "qXIBy961BmCTgVDKTj", name: "Footer", padding: null, gap: "48px", radius: null },
  }
  const patches: FakeWorld["patches"] = []
  const tree: FakeTree = {
    get: id => nodes[id] ?? null,
    serialize: async id => {
      if (id === "SCOPE_TPL") {
        return {
          name: "Template 1",
          $breakpoints: [
            { id: "R8Znz7zPJ", name: "Desktop" },
            { id: "qXIBy961B", name: "Tablet" },
          ],
        }
      }
      return {}
    },
    getScopeNodeFor: async id => (id.endsWith("mCTgVDKTj") ? { id: "SCOPE_TPL" } : null),
    patch: async (id, update) => {
      patches.push({ id, update })
      const node = nodes[id]
      if (node) Object.assign(node, update)
    },
  }
  return { tree, patches }
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>

async function run(program: string, tree: FakeTree): Promise<unknown> {
  const fn = new AsyncFunction("api", program)
  return fn({ tree })
}

test("快照程序:组件变体用复合 id、主变体按 $isReplica 判定、reference 记成 framerVariable", async () => {
  const world = componentWorld()
  const output = (await run(
    buildOffpageSnapshotProgram({ nodeIds: ["tD9z_hlgS"], primaryBreakpointNames: [] }),
    world.tree
  )) as { format: string; nodes: Record<string, unknown>[] }

  assert.equal(output.format, "caliper-offpage-snapshot")
  assert.deepEqual(
    output.nodes.map(node => [node.id, node.variantName, node.isMainVariant, node.breakpointName]),
    [
      ["tD9z_hlgS", "Desktop XL", true, null],
      ["GlKuMwr9YtD9z_hlgS", "Desktop", false, null],
    ]
  )
  assert.deepEqual(output.nodes[0]?.values, {
    padding: "8px",
    gap: "40px",
    borderRadius: "16px",
    sticky: null,
    gridState: {
      layout: null,
      columnCount: null,
      columnWidthType: null,
      columnWidth: null,
      columnMinWidth: null,
      rowHeightType: null,
      rowHeight: null,
    },
    sizeState: {
      parentIsStack: false,
      width: null,
      height: null,
      maxWidth: null,
      minWidth: null,
      maxHeight: null,
      minHeight: null,
    },
    anchorState: { top: null, right: null, bottom: null, left: null },
  })
  assert.deepEqual(
    output.nodes[1]?.framerVariables,
    ["padding", "borderRadius"],
    "Framer 自己的变量不写;圆角看的是 MCP 的 radius 字段"
  )
  assert.equal(output.nodes[1]?.values && (output.nodes[1].values as Record<string, unknown>).padding, null)
})

test("快照程序:模板断点用断点名;从副本 id 反推主变体里的图层 id", async () => {
  const world = templateWorld()
  const output = (await run(
    buildOffpageSnapshotProgram({ nodeIds: ["qXIBy961BmCTgVDKTj"], primaryBreakpointNames: ["Desktop"] }),
    world.tree
  )) as { nodes: Record<string, unknown>[] }

  assert.deepEqual(
    output.nodes.map(node => [node.id, node.breakpointName, node.isMainVariant]),
    [
      ["mCTgVDKTj", "Desktop", true],
      ["qXIBy961BmCTgVDKTj", "Tablet", false],
    ]
  )
})

test("快照解析:整段 MCP 结果 / 只有 result / 裸对象都能读,坏数据拒收", () => {
  const snapshot = {
    format: "caliper-offpage-snapshot",
    version: 1,
    nodes: [
      {
        requestedId: "tD9z_hlgS",
        id: "GlKuMwr9YtD9z_hlgS",
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "GlKuMwr9Y",
        variantName: "Desktop",
        isMainVariant: false,
        breakpointName: null,
        position: "relative",
        values: { padding: null, gap: "32px", borderRadius: "16px" , sticky: null},
        framerVariables: ["padding"],
      },
    ],
  }

  for (const text of [
    JSON.stringify(snapshot),
    JSON.stringify({ output: { result: snapshot } }),
    JSON.stringify({ result: snapshot }),
  ]) {
    const parsed = parseOffpageSnapshot(text)
    assert.equal(parsed.nodes.length, 1)
    assert.equal(parsed.nodes[0]?.id, "GlKuMwr9YtD9z_hlgS")
    assert.deepEqual(parsed.nodes[0]?.framerVariables, ["padding"])
  }

  const bad = [
    "not json",
    JSON.stringify({ format: "something-else", version: 1, nodes: [] }),
    JSON.stringify({ ...snapshot, version: 2 }),
    JSON.stringify({ ...snapshot, nodes: [{ ...snapshot.nodes[0], id: undefined }] }),
    JSON.stringify({ ...snapshot, nodes: [{ ...snapshot.nodes[0], values: { padding: 4 } }] }),
  ]
  for (const text of bad) {
    assert.throws(
      () => parseOffpageSnapshot(text),
      (error: unknown) => error instanceof CliError && error.code === "SNAPSHOT_INVALID",
      text
    )
  }
})

test("写程序:conflict / reference / unchanged / missing 都不写;相等才 patch", async () => {
  const world = templateWorld()
  const program = buildOffpageWriteProgram({
    batchId: BATCH,
    items: [
      { nodeId: "mCTgVDKTj", property: "gap", expected: "64px", next: "40px" },
      { nodeId: "qXIBy961BmCTgVDKTj", property: "gap", expected: "64px", next: "40px" },
      { nodeId: "nope", property: "gap", expected: null, next: "40px" },
      { nodeId: "mCTgVDKTj", property: "padding", expected: null, next: "8px" },
    ],
  })
  // 第二项现值 48px ≠ expected → conflict;第四项 padding 不是 reference,相等才写
  const output = (await run(program, world.tree)) as {
    batchId: string
    items: { id: string; property: string; status: string }[]
  }

  assert.equal(output.batchId, BATCH)
  assert.deepEqual(
    output.items.map(item => [item.id, item.property, item.status]),
    [
      ["mCTgVDKTj", "gap", "written"],
      ["qXIBy961BmCTgVDKTj", "gap", "conflict"],
      ["nope", "gap", "missing"],
      ["mCTgVDKTj", "padding", "written"],
    ]
  )
  assert.deepEqual(
    world.patches.map(patch => [patch.id, patch.update]),
    [
      ["mCTgVDKTj", { gap: "40px" }],
      ["mCTgVDKTj", { padding: "8px" }],
    ],
    "conflict / missing 的不写"
  )
})

test("写程序:reference 跳过;现值已经是目标值算 unchanged;顺序照调用方(副本在前)", async () => {
  const world = componentWorld()
  const program = buildOffpageWriteProgram({
    batchId: BATCH,
    items: [
      { nodeId: "GlKuMwr9YtD9z_hlgS", property: "gap", expected: "32px", next: "24px" },
      { nodeId: "GlKuMwr9YtD9z_hlgS", property: "padding", expected: null, next: "4px" },
      { nodeId: "tD9z_hlgS", property: "gap", expected: "40px", next: "40px" },
    ],
  })
  const output = (await run(program, world.tree)) as {
    items: { status: string }[]
  }

  assert.deepEqual(
    output.items.map(item => item.status),
    ["written", "framer-variable", "unchanged"]
  )
  assert.deepEqual(world.patches, [{ id: "GlKuMwr9YtD9z_hlgS", update: { gap: "24px" } }])
  assert.ok(
    world.patches.every(patch => Object.values(patch.update).every(value => value !== null)),
    "绝不写 null"
  )
})

test("MCP 圆角字段名:程序内部用 radius 读写,对外的属性名仍是 borderRadius", async () => {
  const world = componentWorld()
  const output = (await run(
    buildOffpageWriteProgram({
      batchId: BATCH,
      attempts: 1,
      items: [{ nodeId: "tD9z_hlgS", property: "borderRadius", expected: "16px", next: "50%" }],
    }),
    world.tree
  )) as { items: { status: string; before: string | null; readBack: string | null }[] }

  assert.equal(output.items[0]?.status, "written")
  assert.equal(output.items[0]?.before, "16px", "从 MCP 的 radius 字段读到现值")
  assert.equal(output.items[0]?.readBack, "50%")
  assert.deepEqual(
    world.patches,
    [{ id: "tD9z_hlgS", update: { radius: "50%" } }],
    "patch 写到 radius;写 borderRadius MCP 会报不支持"
  )

  const snapshot = (await run(
    buildOffpageSnapshotProgram({ nodeIds: ["tD9z_hlgS"], primaryBreakpointNames: [] }),
    world.tree
  )) as { nodes: { values: Record<string, unknown> }[] }
  assert.equal(
    snapshot.nodes[0]?.values.borderRadius,
    "50%",
    "读 MCP 的 radius,交回 CLI 的仍叫 borderRadius"
  )
})

test("写程序:读回不一致报 error,不是 written", async () => {
  const world = componentWorld()
  const realPatch = world.tree.patch
  world.tree.patch = async () => {
    // 假装 canvas 没接受这次写入
  }
  const output = (await run(
    buildOffpageWriteProgram({
      batchId: BATCH,
      attempts: 1,
      items: [{ nodeId: "tD9z_hlgS", property: "gap", expected: "40px", next: "24px" }],
    }),
    world.tree
  )) as { items: { status: string; readBack: string | null }[] }

  assert.equal(output.items[0]?.status, "error")
  assert.equal(output.items[0]?.readBack, "40px")
  world.tree.patch = realPatch
})

test("写结果解析:两种文件形状,坏状态拒收", () => {
  const result = {
    format: "caliper-offpage-result",
    version: 1,
    batchId: BATCH,
    items: [{ id: "n1", property: "gap", status: "written", before: "40px", after: "24px", readBack: "24px" }],
  }
  assert.equal(parseOffpageResult(JSON.stringify({ output: { result } })).items[0]?.status, "written")
  assert.equal(parseOffpageResult(JSON.stringify(result)).batchId, BATCH)
  assert.throws(
    () =>
      parseOffpageResult(
        JSON.stringify({ ...result, items: [{ ...result.items[0], status: "maybe" }] })
      ),
    (error: unknown) => error instanceof CliError && error.code === "SNAPSHOT_INVALID"
  )
})

function snapshotFixture(): OffpageSnapshot {
  return {
    format: "caliper-offpage-snapshot",
    version: 1,
    nodes: [
      {
        requestedId: "tD9z_hlgS",
        id: "tD9z_hlgS",
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "KMqlnuL8x",
        variantName: "Desktop XL",
        isMainVariant: true,
        breakpointName: null,
        position: "relative",
        values: { padding: "8px", gap: "40px", borderRadius: "16px" , sticky: null},
        framerVariables: [],
      },
      {
        requestedId: "tD9z_hlgS",
        id: "GlKuMwr9YtD9z_hlgS",
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "GlKuMwr9Y",
        variantName: "Desktop",
        isMainVariant: false,
        breakpointName: null,
        position: "relative",
        values: { padding: null, gap: "32px", borderRadius: "16px" , sticky: null},
        framerVariables: ["padding"],
      },
    ],
  }
}

function doc(): CaliperDocument {
  return {
    schema: 4,
    breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
    variables: [{ id: "v_gap", name: "spacing.24", category: "spacing", values: { "*": 24 } }],
    presets: [],
  }
}

test("off-page 和页面路径用同一套 buildBindPlan:目标值 / 状态完全一致", () => {
  const pageNodes = [
    { id: "tD9z_hlgS", name: "Card", breakpointName: null, values: { padding: "8px", gap: "40px", borderRadius: "16px" , sticky: null}, isReplica: false },
    {
      id: "GlKuMwr9YtD9z_hlgS",
      name: "Card",
      breakpointName: null,
      values: { padding: null, gap: "32px", borderRadius: "16px" , sticky: null},
      isReplica: true,
      framerVariables: ["padding" as const],
    },
  ]
  const offpageNodes = offpageBindNodes(snapshotFixture(), "tD9z_hlgS")
  const base = {
    doc: doc(),
    index: emptyBindingIndex("0.0.0-cli"),
    property: "gap" as const,
    slot: "vertical",
    variableId: "v_gap",
    batchId: BATCH,
    at: T,
  }
  const pagePlan = buildBindPlan({ ...base, nodes: pageNodes })
  const offpagePlan = buildBindPlan({ ...base, nodes: offpageNodes })

  assert.deepEqual(
    offpagePlan.canvas.map(item => [item.nodeId, item.px, item.current, item.next]),
    pagePlan.canvas.map(item => [item.nodeId, item.px, item.current, item.next])
  )
  assert.deepEqual(
    offpagePlan.skipped.map(item => [item.nodeId, item.status]),
    pagePlan.skipped.map(item => [item.nodeId, item.status])
  )
  assert.deepEqual(
    offpagePlan.pending.map(item => item.nodeId),
    pagePlan.pending.map(item => item.nodeId)
  )
})

test("快照 → RawNode 形状:sync 看到的是同一份原值", () => {
  const snapshot = snapshotFixture()
  const raw = offpageRawNodes(snapshot)
  assert.deepEqual(raw.GlKuMwr9YtD9z_hlgS?.values, { padding: null, gap: "32px", borderRadius: "16px", sticky: null })
  assert.equal(raw.GlKuMwr9YtD9z_hlgS?.isReplica, true)
  assert.deepEqual([...offpageNodeIds(snapshot)].sort(), ["GlKuMwr9YtD9z_hlgS", "tD9z_hlgS"])
})

test("留底:off-page 标记往返,旧文件照常解析", () => {
  const record: BatchRecord = {
    version: 1,
    batchId: BATCH,
    projectId: "p1",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: ["bind tD9z_hlgS gap.vertical v_gap"],
    bindings: [
      {
        nodeId: "GlKuMwr9YtD9z_hlgS",
        property: "gap",
        slot: "vertical",
        beforeVariable: null,
        afterVariable: "v_gap",
        beforePending: null,
        afterPending: {
          nodeId: "GlKuMwr9YtD9z_hlgS",
          property: "gap",
          slot: "vertical",
          variable: "v_gap",
          batchId: BATCH,
          at: T,
        },
        canvasBefore: "32px",
        canvasAfter: "24px",
        offpage: true,
      },
    ],
    offpage: {
      confirmedAt: T,
      items: [{ id: "GlKuMwr9YtD9z_hlgS", property: "gap", status: "written", before: "32px", after: "24px", readBack: "24px" }],
    },
  }
  const parsed = parseHistory(serializeHistory({ schemaVersion: 1, updatedAt: T, batches: [record] }))
  assert.equal(parsed.batches[0]?.bindings?.[0]?.offpage, true)
  assert.equal(parsed.batches[0]?.offpage?.items[0]?.status, "written")

  const old = serializeHistory({
    schemaVersion: 1,
    updatedAt: T,
    batches: [{ ...record, bindings: undefined, offpage: undefined }],
  })
  assert.equal(parseHistory(old).batches[0]?.offpage, undefined)
})

test("撤销:off-page 项生成反向值(expected=写后,next=写前),不混进页面画布", () => {
  const index = setPendingBindings(
    emptyBindingIndex("0.0.0-cli"),
    [
      {
        nodeId: "GlKuMwr9YtD9z_hlgS",
        property: "gap",
        slot: "vertical",
        variable: "v_gap",
        batchId: BATCH,
        at: T,
      },
    ],
    T
  )
  const record: BatchRecord = {
    version: 1,
    batchId: BATCH,
    projectId: "p1",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [],
    bindings: [
      {
        nodeId: "GlKuMwr9YtD9z_hlgS",
        property: "gap",
        slot: "vertical",
        beforeVariable: null,
        afterVariable: "v_gap",
        beforePending: null,
        afterPending: {
          nodeId: "GlKuMwr9YtD9z_hlgS",
          property: "gap",
          slot: "vertical",
          variable: "v_gap",
          batchId: BATCH,
          at: T,
        },
        canvasBefore: "32px",
        canvasAfter: "24px",
        offpage: true,
      },
    ],
  }
  const undo = planBindingUndo(record, index)
  assert.deepEqual(undo.canvas, [])
  assert.deepEqual(undo.offpage, [
    { nodeId: "GlKuMwr9YtD9z_hlgS", property: "gap", expected: "24px", next: "32px" },
  ])
})

test("撤销程序:现值是写后值就写回,是原值就 unchanged,其他 conflict", async () => {
  const world = componentWorld()
  const program = buildOffpageWriteProgram({
    batchId: BATCH,
    items: [
      { nodeId: "GlKuMwr9YtD9z_hlgS", property: "gap", expected: "32px", next: "24px" },
      { nodeId: "tD9z_hlgS", property: "gap", expected: "24px", next: "40px" },
      { nodeId: "tD9z_hlgS", property: "padding", expected: "24px", next: "16px" },
    ],
  })
  const output = (await run(program, world.tree)) as { items: { status: string }[] }

  assert.deepEqual(
    output.items.map(item => item.status),
    ["written", "unchanged", "conflict"]
  )
  assert.deepEqual(world.patches, [{ id: "GlKuMwr9YtD9z_hlgS", update: { gap: "24px" } }])
})

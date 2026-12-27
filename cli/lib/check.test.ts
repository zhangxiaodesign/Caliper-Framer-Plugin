/**
 * `caliper check` —— Agent 侧规范检查(只读)。
 *
 * 覆盖 BRIEF 要求的每一类:exact / near / 无推荐 / 已绑跳过 / Framer 变量跳过 /
 * % 圆角 not-px / 四分量合并 / 圆角整体写法 / 漏改 / bindCommands / off-page 快照。
 * 推荐和漏改必须来自 core/specCheck.ts —— 这里只验证 CLI 把数据喂对了。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { parseArgs } from "./args.ts"
import type { BindNodeView } from "./bindFlow.ts"
import { buildSpecCheck, type CheckLayerInput } from "./check.ts"
import { execute } from "./cli.ts"
import type { ErrorBody } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import { OUTPUT_MARKER, type RawSnapshot } from "./scripts.ts"

function doc(overrides: Partial<CaliperDocument> = {}): CaliperDocument {
  return {
    schema: 4,
    breakpoints: [
      { id: "desktop-xl", name: "Desktop XL", order: 1440, isPrimary: false },
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
      { id: "phone", name: "Phone", order: 390, isPrimary: false },
    ],
    variables: [],
    presets: [],
    ...overrides,
  }
}

function copy(
  breakpointName: string | null,
  values: Partial<{ padding: string | null; gap: string | null; borderRadius: string | null }> = {},
  extra: Partial<BindNodeView> = {}
): BindNodeView {
  return {
    id: `n_${breakpointName ?? "all"}`,
    name: "Card",
    breakpointName,
    values: {
      padding: values.padding ?? null,
      gap: values.gap ?? null,
      borderRadius: values.borderRadius ?? null,
      sticky: null,
    },
    ...extra,
  }
}

function layer(copies: BindNodeView[], unreadableCopies: string[] = []): CheckLayerInput {
  return { target: copies[0] as BindNodeView, copies, offpage: false, unreadableCopies }
}

function build(input: {
  doc: CaliperDocument
  layers: CheckLayerInput[]
  index?: ReturnType<typeof emptyBindingIndex>
  indexPresent?: boolean
  offpageSnapshot?: string | null
}) {
  return buildSpecCheck({
    projectId: "p1",
    sessionId: "s1",
    doc: input.doc,
    index: input.index ?? emptyBindingIndex("9.9.9"),
    indexPresent: input.indexPresent ?? true,
    layers: input.layers,
    offpageSnapshot: input.offpageSnapshot ?? null,
  })
}

test("exact:各断点都相等的 spacing variable 被推荐", () => {
  const body = build({
    doc: doc({
      variables: [
        { id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 24 } },
      ],
    }),
    layers: [
      layer([
        copy("Desktop", { padding: "40px 0px 0px 0px" }),
        copy("Tablet", { padding: "24px 0px 0px 0px" }),
      ]),
    ],
  })

  assert.equal(body.layers[0]?.items.length, 1)
  const item = body.layers[0]?.items[0]
  assert.equal(item?.property, "padding")
  assert.deepEqual(item?.slots, ["top"])
  assert.equal(item?.status, "exact")
  assert.deepEqual(item?.signature, { Desktop: 40, Tablet: 24 })
  assert.deepEqual(item?.recommendation, {
    variableId: "v_pad",
    name: "space.card",
    kind: "exact",
    maxDelta: 0,
  })
  assert.equal(body.summary.exact, 1)
})

test("near:每个断点都在 2px 以内时给近似推荐", () => {
  const body = build({
    doc: doc({
      variables: [
        { id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 41, tablet: 25 } },
      ],
    }),
    layers: [
      layer([
        copy("Desktop", { padding: "40px 0px 0px 0px" }),
        copy("Tablet", { padding: "24px 0px 0px 0px" }),
      ]),
    ],
  })

  const item = body.layers[0]?.items[0]
  assert.equal(item?.status, "near")
  assert.equal(item?.recommendation?.kind, "near")
  assert.equal(item?.recommendation?.maxDelta, 1)
  assert.equal(body.summary.near, 1)
})

test("无推荐:没有在刻度上的 variable 时 recommendation 为 null", () => {
  const body = build({
    doc: doc({
      variables: [
        { id: "v_far", name: "space.wide", category: "spacing", values: { desktop: 60, tablet: 30 } },
      ],
    }),
    layers: [
      layer([
        copy("Desktop", { padding: "40px 0px 0px 0px" }),
        copy("Tablet", { padding: "24px 0px 0px 0px" }),
      ]),
    ],
  })

  const item = body.layers[0]?.items[0]
  assert.equal(item?.status, "none")
  assert.equal(item?.recommendation, null)
  assert.deepEqual(item?.bindCommands, [])
  assert.equal(body.summary.none, 1)
})

test("已绑:索引里这个分量绑着 Caliper variable → 标 bound,不再推荐", () => {
  const index = {
    ...emptyBindingIndex("9.9.9"),
    nodes: { n_Desktop: { padding: ["v_pad"] } },
  }
  const body = build({
    index,
    doc: doc({
      variables: [
        { id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 24 } },
      ],
    }),
    layers: [
      layer([
        copy("Desktop", { padding: "40px 0px 0px 0px" }),
        copy("Tablet", { padding: "24px 0px 0px 0px" }),
      ]),
    ],
  })

  const item = body.layers[0]?.items[0]
  assert.equal(item?.status, "bound")
  assert.equal(item?.recommendation, null)
  assert.deepEqual(item?.boundVariable, { variableId: "v_pad", name: "space.card" })
  assert.equal(body.summary.bound, 1)
})

test("Framer 变量:属性绑着 Framer 自己的变量 → 标 framer-variable,不推荐", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_gap", name: "space.gap", category: "spacing", values: { "*": 12 } }],
    }),
    layers: [
      layer([
        copy("Desktop", { gap: "12px" }, { framerVariables: ["gap"] }),
        copy("Tablet", { gap: "12px" }, { framerVariables: ["gap"] }),
      ]),
    ],
  })

  const item = body.layers[0]?.items[0]
  assert.equal(item?.status, "framer-variable")
  assert.equal(item?.recommendation, null)
  assert.deepEqual(item?.bindCommands, [])
  assert.equal(body.summary.framerVariable, 1)
})

test("% 圆角:读不出 px → not-px,不推荐,四个角合成一项", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_radius", name: "radius.card", category: "radius", values: { "*": 8 } }],
    }),
    layers: [
      layer([
        copy("Desktop", { borderRadius: "50%" }),
        copy("Tablet", { borderRadius: "50%" }),
      ]),
    ],
  })

  const item = body.layers[0]?.items[0]
  assert.equal(item?.status, "not-px")
  assert.equal(item?.recommendation, null)
  assert.deepEqual(item?.signature, {})
  assert.deepEqual(item?.slots, ["topLeft", "topRight", "bottomRight", "bottomLeft"])
  assert.equal(body.summary.notPx, 1)
})

test("四分量相同 → 合并成一项,bindCommands 逐分量给四条", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_pad", name: "space.all", category: "spacing", values: { "*": 24 } }],
    }),
    layers: [layer([copy("Desktop", { padding: "24px" }), copy("Tablet", { padding: "24px" })])],
  })

  const item = body.layers[0]?.items[0]
  assert.deepEqual(item?.slots, ["top", "right", "bottom", "left"])
  assert.deepEqual(item?.bindCommands, [
    "caliper bind n_Desktop padding.top v_pad --project p1",
    "caliper bind n_Desktop padding.right v_pad --project p1",
    "caliper bind n_Desktop padding.bottom v_pad --project p1",
    "caliper bind n_Desktop padding.left v_pad --project p1",
  ])
})

test("圆角四角相同 → 用整体写法 borderRadius 给一条命令", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_radius", name: "radius.card", category: "radius", values: { "*": 8 } }],
    }),
    layers: [layer([copy("Desktop", { borderRadius: "8px" }), copy("Tablet", { borderRadius: "8px" })])],
  })

  const item = body.layers[0]?.items[0]
  assert.equal(item?.property, "borderRadius")
  assert.deepEqual(item?.slots, ["topLeft", "topRight", "bottomRight", "bottomLeft"])
  assert.deepEqual(item?.bindCommands, [
    "caliper bind n_Desktop borderRadius v_radius --project p1",
  ])
})

test("漏改:比主断点窄的档取值相同 → 提示;比主断点宽的档相同 → 不提示", () => {
  const narrower = build({
    doc: doc(),
    layers: [layer([copy("Desktop", { padding: "24px" }), copy("Tablet", { padding: "24px" })])],
  })
  assert.deepEqual(narrower.layers[0]?.items[0]?.missedChange, {
    primary: "Desktop",
    narrower: ["Tablet"],
  })
  assert.equal(narrower.summary.missedChange, 1)

  const wider = build({
    doc: doc(),
    layers: [
      layer([
        copy("Desktop XL", { padding: "24px" }),
        copy("Desktop", { padding: "24px" }),
        copy("Tablet", { padding: "16px" }),
      ]),
    ],
  })
  assert.equal(wider.layers[0]?.items[0]?.missedChange, null)
  assert.equal(wider.summary.missedChange, 0)
})

test("bindCommands:推荐 + off-page 快照时带上快照路径,路径有空格要加引号", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { "*": 16 } }],
    }),
    layers: [
      layer([
        copy("Desktop", { padding: "16px 0px 0px 0px" }),
        copy("Tablet", { padding: "16px 0px 0px 0px" }),
      ]),
    ],
    offpageSnapshot: "/tmp/my snapshot.json",
  })

  assert.deepEqual(body.layers[0]?.items[0]?.bindCommands, [
    'caliper bind n_Desktop padding.top v_pad --offpage-snapshot "/tmp/my snapshot.json" --project p1',
  ])
})

test("没有索引时照样给推荐,但说明已绑状态读不到", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { "*": 16 } }],
    }),
    layers: [layer([copy("Desktop", { padding: "16px 0px 0px 0px" }), copy("Tablet", { padding: "16px 0px 0px 0px" })])],
    indexPresent: false,
  })

  assert.equal(body.indexPresent, false)
  assert.equal(body.summary.exact, 1)
  assert.match(body.notes[0] ?? "", /CaliperBindings\.ts was not found/)
})

test("参数:check 至少一个 nodeId;不接受写选项", () => {
  const parsed = parseArgs(["check", "n1", "n2", "--project", "p1"])
  assert.deepEqual(parsed.command, { kind: "check", nodeIds: ["n1", "n2"] })
  assert.throws(() => parseArgs(["check", "--project", "p1"]), /at least one node id/)
  assert.throws(() => parseArgs(["check", "n1", "--apply", "--project", "p1"]), /Unknown option: --apply/)
})

// ─────────────────────────────────────────────────────────────
// 只读命令接线:off-page 快照路径 / NODE_OFF_PAGE
// ─────────────────────────────────────────────────────────────

const NODE = "tD9z_hlgS"

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [{ id: "v_pad", name: "spacing.8", category: "spacing", values: { "*": 8 } }],
  presets: [],
  retired: [],
})} as const
`

const INDEX = `export const caliperBindings = ${JSON.stringify({
  schemaVersion: 1,
  updatedAt: "2026-11-16T10:00:00.000Z",
  fullScanAt: "2026-11-16T10:00:00.000Z",
  pluginVersion: "1.0.1",
  nodes: {},
})} as const
`

function snapshot(overrides: Partial<RawSnapshot> = {}): RawSnapshot {
  return {
    codeFiles: ["CaliperVariables.ts"],
    codeFileErrors: [],
    document: DOCUMENT,
    index: INDEX,
    nodes: {},
    ...overrides,
  }
}

function payload(value: RawSnapshot): string {
  return `${OUTPUT_MARKER}${JSON.stringify(value)}`
}

function fakeDeps(outputs: string[]): { deps: CliDeps; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    deps: {
      openSession: async () => ({ id: "s1", projectId: "p1" }),
      exec: async (_sessionId: string, script: string) => {
        calls.push(script)
        return outputs[Math.min(calls.length - 1, outputs.length - 1)] ?? ""
      },
    },
  }
}

function offpageSnapshotText(): string {
  return JSON.stringify({
    format: "caliper-offpage-snapshot",
    version: 1,
    nodes: [
      {
        requestedId: NODE,
        id: NODE,
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "KMqlnuL8x",
        variantName: "Desktop XL",
        isMainVariant: true,
        breakpointName: null,
        values: { padding: "8px", gap: "40px", borderRadius: "16px" },
        framerVariables: [],
      },
      {
        requestedId: NODE,
        id: "GlKuMwr9YtD9z_hlgS",
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "GlKuMwr9Y",
        variantName: "Desktop",
        isMainVariant: false,
        breakpointName: null,
        values: { padding: "8px", gap: "32px", borderRadius: "16px" },
        framerVariables: [],
      },
    ],
  })
}

test("off-page 快照:check 用快照里的副本算出同样的结果,命令带快照路径", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caliper-check-"))
  const path = join(directory, "snapshot.json")
  await writeFile(path, offpageSnapshotText(), "utf8")

  const { deps } = fakeDeps([
    payload(snapshot()),
    payload(snapshot({ nodes: { [NODE]: { exists: false, offPage: true, name: "Card" } } })),
  ])
  const result = await execute(["check", NODE, "--offpage-snapshot", path, "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as ReturnType<typeof buildSpecCheck>
  assert.equal(body.mode, "check")
  assert.equal(body.layers[0]?.offpage, true)
  assert.deepEqual(
    body.layers[0]?.copies.map(entry => entry.nodeId),
    [NODE, "GlKuMwr9YtD9z_hlgS"]
  )
  const padding = body.layers[0]?.items.find(item => item.property === "padding")
  assert.equal(padding?.status, "exact")
  assert.equal(padding?.recommendation?.variableId, "v_pad")
  assert.deepEqual(padding?.signature, { "*": 8 })
  assert.equal(padding?.bindCommands.length, 4)
  assert.ok(padding?.bindCommands.every(command => command.includes(`--offpage-snapshot ${path}`)))
})

test("页面外的图层没给快照 → 和 bind 一样的 NODE_OFF_PAGE 提示", async () => {
  const { deps } = fakeDeps([
    payload(snapshot()),
    payload(snapshot({ nodes: { [NODE]: { exists: false, offPage: true, name: "Card" } } })),
  ])
  const result = await execute(["check", NODE, "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.code, "NODE_OFF_PAGE")
  assert.match(body.hint ?? "", new RegExp(`caliper offpage snapshot ${NODE}`))
})

// ─────────────────────────────────────────────────────────────
// 路线图 B 段 2'':单列上下叠排时的 sticky 提示
// ─────────────────────────────────────────────────────────────

function stickyCopy(extra: Partial<BindNodeView>, sticky = "12px"): BindNodeView {
  return copy("Phone", {}, {
    values: { padding: null, gap: null, borderRadius: null, sticky },
    ...extra,
  })
}

const VERTICAL_STACK = {
  layout: "stack",
  stackDirection: "vertical",
  gridColumnCount: null,
  childCount: 3,
}

test("2'':单列 stack 里 sticky → stickySingleColumn 命中,summary 计数,给关闭命令", () => {
  const index = {
    ...emptyBindingIndex("9.9.9"),
    nodes: { n_Phone: { sticky: ["v_sticky"] } },
  }
  const body = build({
    index,
    doc: doc({
      variables: [{ id: "v_sticky", name: "sticky.nav", category: "sticky", values: { phone: 12 } }],
    }),
    layers: [layer([stickyCopy({ position: "sticky", parentLayout: VERTICAL_STACK })])],
  })

  const hits = body.layers[0]?.stickySingleColumn ?? []
  assert.deepEqual(
    hits.map(hit => [hit.breakpointName, hit.nodeId]),
    [["Phone", "n_Phone"]]
  )
  assert.equal(hits[0]?.variableId, "v_sticky")
  assert.equal(hits[0]?.variableName, "sticky.nav")
  assert.equal(hits[0]?.offCommand, "caliper variables set v_sticky --bp Phone=off --project p1")
  assert.equal(body.summary.stickySingleColumn, 1)
  assert.equal(body.layers[0]?.stickyParentUnknown, undefined)
})

test("2'':横向 stack / 两列 grid / top 0 / 没绑 variable → 不命中", () => {
  for (const parentLayout of [
    { ...VERTICAL_STACK, stackDirection: "horizontal" },
    { layout: "grid", stackDirection: null, gridColumnCount: 2, childCount: 3 },
    { ...VERTICAL_STACK, childCount: 1 },
  ]) {
    const body = build({
      doc: doc(),
      layers: [layer([stickyCopy({ position: "sticky", parentLayout })])],
    })
    assert.deepEqual(body.layers[0]?.stickySingleColumn, [], JSON.stringify(parentLayout))
    assert.equal(body.summary.stickySingleColumn, 0)
  }

  const zero = build({
    doc: doc(),
    layers: [layer([stickyCopy({ position: "sticky", parentLayout: VERTICAL_STACK }, "0px")])],
  })
  assert.deepEqual(zero.layers[0]?.stickySingleColumn, [])

  // 命中但没绑 sticky variable:只提示,没有可复制的关闭命令
  const unbound = build({
    doc: doc(),
    layers: [layer([stickyCopy({ position: "sticky", parentLayout: VERTICAL_STACK })])],
  })
  const hit = unbound.layers[0]?.stickySingleColumn[0]
  assert.equal(hit?.variableId, null)
  assert.equal(hit?.offCommand, null)
})

test("2'':父级读不到(off-page 快照没有父级信息)→ 不判,标 stickyParentUnknown", () => {
  const body = build({
    doc: doc(),
    layers: [layer([stickyCopy({ position: "sticky" })])],
  })
  assert.deepEqual(body.layers[0]?.stickySingleColumn, [])
  assert.equal(body.layers[0]?.stickyParentUnknown, true)
  assert.equal(body.summary.stickySingleColumn, 0)
  // 不报错,也不进 items
  assert.equal(body.summary.items, 0)
})

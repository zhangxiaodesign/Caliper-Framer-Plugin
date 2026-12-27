/**
 * S5 DEV-only fixture 通道的确定性测试。
 *
 * 覆盖:注入只改目标 node 的 plugin-data、capture/restore 逐字节往返、
 * 场景命中 plan 的 Desktop/Tablet/Phone → 不同 valid variable、以及
 * 「只经 DEV 探针可达 / 不经过产品整组传播」的结构闸门。
 *
 * 宿主通道(fixtureInject.ts)依赖 @framer/plugin,这里不导入它 —— 只读源码做闸门。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { calculateCoverage, type CoverageNode } from "./core/coverage.ts"
import { STORAGE_KEYS, type Binding, type CaliperDocument, type NodeData } from "./core/types.ts"
import {
  injectFixture,
  parseNodeBindingData,
  readBackFixture,
  restoreFixture,
  replaceSlotBinding,
  serializeNodeBindingData,
  summarizeTargetCoverage,
  S5_FIXTURE_SCENARIO,
  type FixtureCapture,
  type FixtureMember,
  type FixtureStore,
} from "./fixtureBinding.ts"

const SRC = fileURLToPath(new URL(".", import.meta.url))
const read = (relative: string) => readFileSync(join(SRC, relative), "utf8")

// ── 内存 store:模拟 node.setPluginData(null) 删键 ──────────────

function createStore(seed: Record<string, Record<string, string>> = {}) {
  const data = new Map<string, Map<string, string>>()
  for (const [nodeId, keys] of Object.entries(seed)) {
    data.set(nodeId, new Map(Object.entries(keys)))
  }
  const writes: { nodeId: string; key: string; value: string | null }[] = []
  const store: FixtureStore = {
    read: async (nodeId, key) => data.get(nodeId)?.get(key) ?? null,
    write: async (nodeId, key, value) => {
      const keys = data.get(nodeId) ?? new Map<string, string>()
      data.set(nodeId, keys)
      if (value === null) keys.delete(key)
      else keys.set(key, value)
      writes.push({ nodeId, key, value })
    },
  }
  return { store, data, writes }
}

function member(overrides: Partial<FixtureMember> & Pick<FixtureMember, "nodeId">): FixtureMember {
  return {
    name: overrides.nodeId,
    breakpointName: null,
    originalId: null,
    isReplica: false,
    hasLayout: true,
    native: { padding: null, gap: null, borderRadius: null },
    rawBindings: null,
    ...overrides,
  }
}

/** 用编解码器构造一份「只有 padding:top 绑 variable」的真实编码串 */
const rawTop = (variable: string) =>
  serializeNodeBindingData({
    bindings: [{ property: "padding", slot: "top", variable }],
    links: {},
    modes: {},
    stash: {},
    presetId: null,
  })

// ── 1. 注入只改变目标 node 的 plugin-data ──────────────────────

test("fixture 注入只写目标 node 的 caliper.bindings,且保留 links/modes/stash/preset", async () => {
  const richData: NodeData = {
    bindings: [{ property: "padding", slot: "left", variable: "old.left" }],
    links: { padding: [["left", "right"]] },
    modes: { padding: "individual" },
    stash: {
      padding: { individual: { value: "4px", bindings: [{ property: "padding", slot: "top", value: 4 }] } },
    },
    presetId: "p_preset1",
  }
  const richA = serializeNodeBindingData(richData)
  const { store, writes } = createStore({
    a: { [STORAGE_KEYS.nodeBindings]: richA },
    b: { [STORAGE_KEYS.nodeBindings]: rawTop("untouched.b") },
  })
  const capture: FixtureCapture = {
    primaryId: "a",
    members: [
      member({ nodeId: "a", breakpointName: "Desktop", rawBindings: richA }),
      member({ nodeId: "b", breakpointName: "Tablet", rawBindings: rawTop("untouched.b") }),
    ],
  }

  const report = await injectFixture(store, capture, {
    property: "padding",
    slot: "top",
    variableByBreakpoint: { Desktop: "spacing.64" },
  })

  assert.deepEqual(
    writes.map(w => `${w.nodeId}:${w.key}`),
    ["a:caliper.bindings"],
    "只允许写目标 node 的 caliper.bindings,不许碰其它 node"
  )
  assert.deepEqual(report.skipped, [
    { nodeId: "b", breakpointName: "Tablet", reason: "no-variable-for-breakpoint" },
  ], "断点名无映射的成员必须跳过")

  const b = await store.read("b", STORAGE_KEYS.nodeBindings)
  assert.equal(b, rawTop("untouched.b"), "未被映射的 node 必须逐字节不变")

  const parsedA = parseNodeBindingData(await store.read("a", STORAGE_KEYS.nodeBindings))
  assert.deepEqual(
    parsedA.links,
    { padding: [["left", "right"]] },
    "links 必须原样保留"
  )
  assert.deepEqual(parsedA.modes, { padding: "individual" }, "modes 必须原样保留")
  assert.deepEqual(
    parsedA.stash,
    { padding: { individual: { value: "4px", bindings: [{ property: "padding", slot: "top", value: 4 }] } } },
    "stash 必须原样保留"
  )
  assert.equal(parsedA.presetId, "p_preset1", "注入不碰 presetId")
  assert.deepEqual(
    parsedA.bindings,
    [
      { property: "padding", slot: "top", variable: "spacing.64" },
      { property: "padding", slot: "left", variable: "old.left" },
    ],
    "只替换目标 property:slot,其余绑定保留"
  )
})

test("replaceSlotBinding 只移除同名 property:slot 的一条", () => {
  const bindings: Binding[] = [
    { property: "padding", slot: "top", variable: "a" },
    { property: "padding", slot: "left", variable: "b" },
    { property: "gap", slot: "vertical", variable: "c" },
  ]
  assert.deepEqual(replaceSlotBinding(bindings, "padding", "top", "next"), [
    { property: "padding", slot: "left", variable: "b" },
    { property: "gap", slot: "vertical", variable: "c" },
    { property: "padding", slot: "top", variable: "next" },
  ])
})

// ── 2. capture / restore 逐字节往返 ───────────────────────────

test("capture/restore 逐字节往返,原始缺失的键恢复后仍缺失", async () => {
  const rawA = serializeNodeBindingData({
    bindings: [{ property: "padding", slot: "top", variable: "spacing.64" }],
    links: { padding: [["top", "bottom"]] },
    modes: {},
    stash: {},
    presetId: "p_preset1",
  })
  const rawB = serializeNodeBindingData({
    bindings: [{ property: "padding", slot: "top", value: 12 }],
    links: {},
    modes: {},
    stash: {},
    presetId: null,
  })
  const { store } = createStore({
    a: { [STORAGE_KEYS.nodeBindings]: rawA },
    b: { [STORAGE_KEYS.nodeBindings]: rawB },
  })
  const capture: FixtureCapture = {
    primaryId: "a",
    members: [
      member({ nodeId: "a", breakpointName: "Desktop", rawBindings: rawA }),
      member({ nodeId: "b", breakpointName: "Tablet", rawBindings: rawB }),
    ],
  }

  const injected = await injectFixture(store, capture, S5_FIXTURE_SCENARIO)
  assert.equal(injected.entries.length, 2)
  assert.notEqual(await store.read("b", STORAGE_KEYS.nodeBindings), rawB, "注入后应发生变化")

  await restoreFixture(store, capture)
  assert.equal(await store.read("a", STORAGE_KEYS.nodeBindings), rawA, "A bindings 必须逐字节恢复")
  assert.equal(await store.read("b", STORAGE_KEYS.nodeBindings), rawB, "B bindings 必须逐字节恢复")

  const readBack = await readBackFixture(store, capture)
  assert.equal(readBack.ok, true)
  assert.equal(readBack.checked, 2)
  assert.deepEqual(readBack.mismatches, [])
})

test("read-back 在恢复不完整时能报出具体键", async () => {
  const rawA = rawTop("spacing.64")
  const { store } = createStore({ a: { [STORAGE_KEYS.nodeBindings]: rawA } })
  const capture: FixtureCapture = {
    primaryId: "a",
    members: [member({ nodeId: "a", breakpointName: "Desktop", rawBindings: rawA })],
  }
  await store.write("a", STORAGE_KEYS.nodeBindings, rawTop("spacing.48"))
  const readBack = await readBackFixture(store, capture)
  assert.equal(readBack.ok, false)
  assert.equal(readBack.mismatches.length, 1)
  assert.equal(readBack.mismatches[0].key, STORAGE_KEYS.nodeBindings)
})

// ── 3. plan 场景 + Coverage 期望 ─────────────────────────

const scenarioDoc: CaliperDocument = {
  schema: 3,
  presets: [],
  breakpoints: [
    { id: "bp-desktop", name: "Desktop", order: 1000, isPrimary: true },
    { id: "bp-tablet", name: "Tablet", order: 800, isPrimary: false },
    { id: "bp-phone", name: "Phone", order: 400, isPrimary: false },
  ],
  variables: [
    { id: "spacing.64", name: "64", category: "spacing", values: { "*": 64 } },
    { id: "spacing.48", name: "48", category: "spacing", values: { "*": 48 } },
    { id: "spacing.32", name: "32", category: "spacing", values: { "*": 32 } },
  ],
}

function scenarioCapture(): FixtureCapture {
  return {
    primaryId: "n-desktop",
    members: [
      member({ nodeId: "n-desktop", breakpointName: "Desktop", rawBindings: rawTop("spacing.64") }),
      member({
        nodeId: "n-tablet",
        breakpointName: "Tablet",
        originalId: "n-desktop",
        isReplica: true,
        rawBindings: rawTop("spacing.64"),
      }),
      member({
        nodeId: "n-phone",
        breakpointName: "Phone",
        originalId: "n-desktop",
        isReplica: true,
        rawBindings: rawTop("spacing.64"),
      }),
    ],
  }
}

async function coverageNodes(store: FixtureStore, capture: FixtureCapture): Promise<CoverageNode[]> {
  const [desktop, tablet, phone] = capture.members
  const meta = [
    { m: desktop, breakpointId: "bp-desktop", padding: "64px 0px 0px 0px" },
    { m: tablet, breakpointId: "bp-tablet", padding: "48px 0px 0px 0px" },
    { m: phone, breakpointId: "bp-phone", padding: "32px 0px 0px 0px" },
  ]
  return Promise.all(
    meta.map(async ({ m, breakpointId, padding }) => ({
      id: m.nodeId,
      originalId: m.originalId,
      isReplica: m.isReplica,
      isBreakpoint: false,
      hasLayout: true,
      breakpointId,
      breakpointName: m.breakpointName,
      values: { padding, gap: "0px", borderRadius: "0px", sticky: null },
      bindings: parseNodeBindingData(await store.read(m.nodeId, STORAGE_KEYS.nodeBindings)).bindings,
    }))
  )
}

test("S5 场景:Desktop=spacing.64 / Tablet=spacing.48 / Phone=spacing.32,产出 2 条 different-variable", async () => {
  assert.deepEqual(S5_FIXTURE_SCENARIO.variableByBreakpoint, {
    Desktop: "spacing.64",
    Tablet: "spacing.48",
    Phone: "spacing.32",
  })

  const capture = scenarioCapture()
  const { store } = createStore({
    "n-desktop": { [STORAGE_KEYS.nodeBindings]: capture.members[0].rawBindings! },
    "n-tablet": { [STORAGE_KEYS.nodeBindings]: capture.members[1].rawBindings! },
    "n-phone": { [STORAGE_KEYS.nodeBindings]: capture.members[2].rawBindings! },
  })

  await injectFixture(store, capture, S5_FIXTURE_SCENARIO)

  const byBreakpoint: Record<string, string> = {}
  for (const m of capture.members) {
    const parsed = parseNodeBindingData(await store.read(m.nodeId, STORAGE_KEYS.nodeBindings))
    const top = parsed.bindings.find(b => b.property === "padding" && b.slot === "top")
    assert.ok(top && "variable" in top)
    byBreakpoint[m.breakpointName!] = top.variable
  }
  assert.deepEqual(byBreakpoint, {
    Desktop: "spacing.64",
    Tablet: "spacing.48",
    Phone: "spacing.32",
  })

  const coverage = calculateCoverage(
    await coverageNodes(store, capture),
    ["bp-desktop", "bp-tablet", "bp-phone"],
    scenarioDoc
  )
  assert.equal(coverage.bound, 0)
  assert.equal(coverage.total, 1)
  assert.deepEqual(coverage.slots, { bound: 3, total: 3 })
  assert.deepEqual(
    coverage.issues.map(i => `${i.reason}:${i.nodeId}:${i.slot}`),
    ["different-variable:n-tablet:padding:top", "different-variable:n-phone:padding:top"]
  )
})

test("对照:三副本同绑 spacing.64 时该组完整绑定", async () => {
  const capture = scenarioCapture()
  const { store } = createStore({
    "n-desktop": { [STORAGE_KEYS.nodeBindings]: rawTop("spacing.64") },
    "n-tablet": { [STORAGE_KEYS.nodeBindings]: rawTop("spacing.64") },
    "n-phone": { [STORAGE_KEYS.nodeBindings]: rawTop("spacing.64") },
  })
  const coverage = calculateCoverage(
    await coverageNodes(store, capture),
    ["bp-desktop", "bp-tablet", "bp-phone"],
    scenarioDoc
  )
  assert.equal(coverage.bound, 1)
  assert.deepEqual(coverage.slots, { bound: 3, total: 3 })
  assert.deepEqual(coverage.issues, [])
})

// ── 4. DEV-only 可达性 / 生产摇树闸门 ─────────────────────────

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

test("fixture 宿主模块只被 DEV 诊断面板引用,且依赖 App 的 import.meta.env.DEV 分支", () => {
  const srcFiles = sourceFiles(SRC).filter(f => !f.endsWith(".test.ts"))
  const importers = srcFiles
    .filter(f => /from\s+["'][^"']*fixtureInject(\.ts)?["']/.test(readFileSync(f, "utf8")))
    .map(f => f.slice(SRC.length))

  assert.deepEqual(importers, ["ui/ProbePanel.tsx"], "除 DEV 诊断面板外不许有引用者")

  const panel = read("ui/ProbePanel.tsx")
  assert.match(panel, /from\s+["']\.\.\/fixtureInject\.ts["']/)

  const app = read("App.tsx")
  assert.match(app, /import\s+\{\s*ProbePanel\s*\}\s+from\s+["']\.\/ui\/ProbePanel\.tsx["']/)
  const probeIndex = app.indexOf("<ProbePanel")
  assert.ok(probeIndex > 0)
  const gate = app.slice(Math.max(0, probeIndex - 160), probeIndex)
  assert.match(
    gate,
    /import\.meta\.env\.DEV\s*&&\s*tab\s*===\s*"diagnostics"\s*\?/,
    "ProbePanel 必须仍在 import.meta.env.DEV && tab === diagnostics 分支内"
  )
})

test("fixture 纯逻辑只被宿主模块引用,宿主带 DEV 断言与摇树哨兵", () => {
  const srcFiles = sourceFiles(SRC).filter(f => !f.endsWith(".test.ts"))
  const importers = srcFiles
    .filter(f => /from\s+["'][^"']*fixtureBinding(\.ts)?["']/.test(readFileSync(f, "utf8")))
    .map(f => f.slice(SRC.length))

  assert.deepEqual(importers, ["fixtureInject.ts"], "纯逻辑只允许经 DEV 宿主进入构建")

  const host = read("fixtureInject.ts")
  assert.match(host, /import\.meta\.env\.DEV/, "宿主必须有 DEV 运行时断言")
  assert.ok(host.includes("S5-FIXTURE-HOOK"), "宿主保留生产构建 grep 用的哨兵")
})

// ── 5. 不经过产品整组传播 ─────────────────────────────────────

test("fixture 不进入产品绑定路径,不调用 applyToPairedGroup / writeNodeData", () => {
  const host = read("fixtureInject.ts")
  const pure = read("fixtureBinding.ts")
  for (const forbidden of ["applyToPairedGroup", "writeNodeData(", "writeBindings(", "writePresetId("]) {
    assert.ok(!host.includes(forbidden), `fixtureInject 不许出现 ${forbidden}`)
    assert.ok(!pure.includes(forbidden), `fixtureBinding 不许出现 ${forbidden}`)
  }
  assert.ok(host.includes(".setPluginData("), "fixture 只能直接写单节点 plugin-data")
  assert.ok(!read("ui/useCaliper.ts").includes("fixture"), "产品绑定路径不许引用 fixture")
})

// ── 6. target-only Coverage 报告(只读) ────────────────────────

const fourMemberDoc: CaliperDocument = {
  schema: 3,
  presets: [],
  breakpoints: [
    { id: "bp-desktop-xl", name: "Desktop XL", order: 1200, isPrimary: false },
    { id: "bp-desktop", name: "Desktop", order: 1000, isPrimary: true },
    { id: "bp-tablet", name: "Tablet", order: 800, isPrimary: false },
    { id: "bp-phone", name: "Phone", order: 400, isPrimary: false },
  ],
  variables: [
    { id: "spacing.64", name: "64", category: "spacing", values: { "*": 64 } },
    { id: "spacing.48", name: "48", category: "spacing", values: { "*": 48 } },
    { id: "spacing.32", name: "32", category: "spacing", values: { "*": 32 } },
    { id: "spacing.24", name: "24", category: "spacing", values: { "*": 24 } },
  ],
}

const PADDING_SLOTS = ["top", "right", "bottom", "left"] as const

const rawPadding = (variable: string) =>
  serializeNodeBindingData({
    bindings: PADDING_SLOTS.map(slot => ({ property: "padding", slot, variable })),
    links: {},
    modes: {},
    stash: {},
    presetId: null,
  })

const FOUR_MEMBER_META = [
  { nodeId: "n-desktop", breakpointId: "bp-desktop", breakpointName: "Desktop" },
  { nodeId: "n-tablet", breakpointId: "bp-tablet", breakpointName: "Tablet" },
  { nodeId: "n-phone", breakpointId: "bp-phone", breakpointName: "Phone" },
  { nodeId: "n-xl", breakpointId: "bp-desktop-xl", breakpointName: "Desktop XL" },
] as const

function fourMemberCapture(): FixtureCapture {
  return {
    primaryId: "n-desktop",
    members: [
      member({ nodeId: "n-desktop", name: "Desktop", breakpointName: "Desktop", rawBindings: rawPadding("spacing.24") }),
      member({
        nodeId: "n-tablet",
        name: "Tablet",
        breakpointName: "Tablet",
        originalId: "n-desktop",
        isReplica: true,
        rawBindings: rawPadding("spacing.24"),
      }),
      member({
        nodeId: "n-phone",
        name: "Phone",
        breakpointName: "Phone",
        originalId: "n-desktop",
        isReplica: true,
        rawBindings: rawPadding("spacing.24"),
      }),
      member({
        nodeId: "n-xl",
        name: "Desktop XL",
        breakpointName: "Desktop XL",
        originalId: "n-desktop",
        isReplica: true,
        rawBindings: rawPadding("spacing.24"),
      }),
    ],
  }
}

function fourMemberSeed(): Record<string, Record<string, string>> {
  const seed: Record<string, Record<string, string>> = {}
  for (const { nodeId } of FOUR_MEMBER_META) {
    seed[nodeId] = { [STORAGE_KEYS.nodeBindings]: rawPadding("spacing.24") }
  }
  return seed
}

async function fourMemberNodes(store: FixtureStore): Promise<CoverageNode[]> {
  return Promise.all(
    FOUR_MEMBER_META.map(async meta => ({
      id: meta.nodeId,
      originalId: meta.nodeId === "n-desktop" ? null : "n-desktop",
      isReplica: meta.nodeId !== "n-desktop",
      isBreakpoint: false,
      hasLayout: true,
      breakpointId: meta.breakpointId,
      breakpointName: meta.breakpointName,
      values: { padding: "24px 24px 24px 24px", gap: "0px", borderRadius: "0px", sticky: null },
      bindings: parseNodeBindingData(await store.read(meta.nodeId, STORAGE_KEYS.nodeBindings)).bindings,
    }))
  )
}

test("target 报告:4 成员组注入后 0/1、slots 16/16、3 条 different-variable、0 条 invalid-variable", async () => {
  const capture = fourMemberCapture()
  const { store } = createStore(fourMemberSeed())

  await injectFixture(store, capture, S5_FIXTURE_SCENARIO)

  const report = summarizeTargetCoverage(capture, await fourMemberNodes(store), fourMemberDoc)
  assert.equal(report.layerId, "n-desktop")
  assert.equal(report.bound, 0)
  assert.equal(report.total, 1)
  assert.deepEqual(report.slots, { bound: 16, total: 16 })
  assert.equal(report.differentVariableCount, 3)
  assert.equal(report.invalidVariableCount, 0)
  assert.deepEqual(
    report.issues.map(i => `${i.reason}:${i.nodeId}:${i.slot}`),
    [
      "different-variable:n-tablet:padding:top",
      "different-variable:n-phone:padding:top",
      "different-variable:n-xl:padding:top",
    ],
    "Desktop XL 未在 scenario 映射内,保留 spacing.24,与 Desktop 的 spacing.64 不同"
  )
  assert.deepEqual(
    report.members.map(m => `${m.breakpointName}:${m.nodeId}`),
    ["Desktop:n-desktop", "Tablet:n-tablet", "Phone:n-phone", "Desktop XL:n-xl"]
  )
})

test("target 报告:restore 基线后 1/1、slots 16/16、issues 空", async () => {
  const capture = fourMemberCapture()
  const { store } = createStore(fourMemberSeed())

  await injectFixture(store, capture, S5_FIXTURE_SCENARIO)
  await restoreFixture(store, capture)

  const report = summarizeTargetCoverage(capture, await fourMemberNodes(store), fourMemberDoc)
  assert.equal(report.bound, 1)
  assert.equal(report.total, 1)
  assert.deepEqual(report.slots, { bound: 16, total: 16 })
  assert.deepEqual(report.issues, [])
  assert.equal(report.differentVariableCount, 0)
  assert.equal(report.invalidVariableCount, 0)
})

test("target 报告只含 target group,同页其它 logical group 不计入", async () => {
  const capture = fourMemberCapture()
  const { store } = createStore(fourMemberSeed())

  await injectFixture(store, capture, S5_FIXTURE_SCENARIO)

  const foreign: CoverageNode = {
    id: "foreign-a",
    originalId: null,
    isReplica: false,
    isBreakpoint: false,
    hasLayout: true,
    breakpointId: "bp-desktop",
    breakpointName: "Desktop",
    values: { padding: "40px 0px 0px 0px", gap: "0px", borderRadius: "0px", sticky: null },
    bindings: [],
  }

  const report = summarizeTargetCoverage(
    capture,
    [...(await fourMemberNodes(store)), foreign],
    fourMemberDoc
  )
  assert.equal(report.total, 1, "只计 target 这一个 logical group")
  assert.ok(report.issues.every(i => i.nodeId !== "foreign-a"), "不许出现非 target 成员")
  assert.ok(
    report.issues.every(i => (i.nodeId ?? "").startsWith("n-")),
    "issues 只属于 target 成员"
  )
  assert.equal(report.bound, 0)
  assert.equal(report.differentVariableCount, 3)
})

test("target 报告入口是 DEV-only 只读,且复用 fixture 纯逻辑与现有 describe", () => {
  const panel = read("ui/ProbePanel.tsx")
  assert.match(panel, /fixtureTargetReport/, "DEV 面板必须挂载 target report")
  assert.match(panel, /copyTargetReport/, "DEV 面板必须有「复制 target 报告」动作")

  const host = read("fixtureInject.ts")
  const start = host.indexOf("export async function fixtureTargetReport")
  assert.ok(start > 0, "fixtureInject 必须导出 fixtureTargetReport")
  const nextExport = host.indexOf("export ", start + 1)
  const body = host.slice(start, nextExport === -1 ? undefined : nextExport)
  assert.match(body, /assertDev\(\)/, "target report 必须 DEV-only")
  assert.match(body, /summarizeTargetCoverage/, "必须复用 fixture 纯逻辑")
  assert.match(body, /describeCoverageNode/, "必须复用现有 describe 逻辑")
  for (const forbidden of [
    "setPluginData",
    "writeNodeData",
    "writeBindings",
    "writePresetId",
    "applyToPairedGroup",
  ]) {
    assert.ok(!body.includes(forbidden), `target report 不许出现 ${forbidden}`)
  }
})

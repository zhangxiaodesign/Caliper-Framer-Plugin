/**
 * sticky 写入恢复「比较后再写」—— 规则 7:只写仍是预期状态的部分。
 *
 * 这里**真跑**生成的 Framer 脚本(用 vm + 假 framer / api.tree),锁住行为:
 * · 副本现值 = 试运行时的值 → 写;
 * · 副本现值 = 本批刚写到主图层的新值(继承带过来的)→ 写,并显式落成目标;
 * · 其他任何值 → conflict,点名,不写;
 * · 主图层现值 ≠ 试运行值 → conflict,同组副本一个都不写。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { RawSnapshot } from "./scripts.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import {
  CANVAS_MARKER,
  PAIRING_MARKER,
  buildCanvasWriteScript,
  parseCanvasWrite,
  type CanvasWriteItemResult,
  type CanvasWritePlanItem,
} from "./bindScripts.ts"
import { buildOffpageWriteProgram, type OffpageWriteItem } from "./offpage.ts"
import { buildBindPlan } from "./bind.ts"
import { buildSyncPlan } from "./sync.ts"
import { execute } from "./cli.ts"
import type { BindReport } from "./bindFlow.ts"
import { OUTPUT_MARKER } from "./scripts.ts"
import { HISTORY_FILE } from "./history.ts"

const BATCH = "20261116T101530-ab12"
const T = "2026-11-16T10:15:30.000Z"

/** 假画布的 sticky 状态:own = null 表示没写自己的值(跟随主图层) */
interface StickyWorld {
  mainId: string
  own: Record<string, string | null>
  writes: Record<string, number>
}

function readSticky(world: StickyWorld, id: string): { position: string; top?: string } {
  const value = world.own[id] ?? world.own[world.mainId] ?? "off"
  return value === "off" ? { position: "relative" } : { position: "sticky", top: value }
}

function writeSticky(world: StickyWorld, id: string, update: { position?: string; top?: string }): void {
  world.writes[id] = (world.writes[id] ?? 0) + 1
  world.own[id] = update.position === "relative" ? "off" : (update.top ?? "0px")
}

async function runCanvasScript(
  items: readonly CanvasWritePlanItem[],
  world: StickyWorld
): Promise<CanvasWriteItemResult[]> {
  const lines: string[] = []
  const context = vm.createContext({
    console: { log: (line: string) => lines.push(line) },
    setTimeout,
    framer: {
      getNode: async (id: string) => {
        if (!(id in world.own)) return null
        const read = readSticky(world, id)
        return {
          id,
          position: read.position,
          top: read.top,
          setAttributes: async (update: { position?: string; top?: string }) => {
            writeSticky(world, id, update)
          },
        }
      },
    },
  })
  const source = buildCanvasWriteScript({ items, waitMs: 1, attempts: 1 })
  await vm.runInContext(`(async () => {\n${source}\n})()`, context)
  return parseCanvasWrite(lines.join("\n"))
}

async function runOffpageScript(items: readonly OffpageWriteItem[], world: StickyWorld) {
  const context = vm.createContext({
    setTimeout,
    api: {
      tree: {
        get: (id: string) => {
          if (!(id in world.own)) return null
          const read = readSticky(world, id)
          return {
            id,
            position: read.position,
            positionStickyTop: read.top,
          }
        },
        patch: async (id: string, update: { position?: string; positionStickyTop?: string }) => {
          world.writes[id] = (world.writes[id] ?? 0) + 1
          world.own[id] = update.position === "relative" ? "off" : (update.positionStickyTop ?? "0px")
        },
      },
    },
  })
  const source = buildOffpageWriteProgram({ batchId: BATCH, items, waitMs: 1, attempts: 1 })
  const result = (await vm.runInContext(`(async () => {\n${source}\n})()`, context)) as {
    items: { id: string; property: string; status: string; detail?: string | null }[]
  }
  return result.items
}

function byId<T extends { nodeId: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map(item => [item.nodeId, item]))
}

test("画布脚本:副本现值等于试运行值 → 写", async () => {
  const world: StickyWorld = {
    mainId: "n_desktop",
    // Tablet 有自己的值 8px,试运行看到的就是它
    own: { n_desktop: "off", n_xl: "off", n_tablet: "8px", n_phone: "off" },
    writes: {},
  }
  const items: CanvasWritePlanItem[] = [
    { nodeId: "n_desktop", property: "sticky", expected: "off", next: "12px" },
    { nodeId: "n_xl", property: "sticky", expected: "off", next: "12px", mainNodeId: "n_desktop" },
    { nodeId: "n_tablet", property: "sticky", expected: "8px", next: "8px", mainNodeId: "n_desktop" },
    { nodeId: "n_phone", property: "sticky", expected: "off", next: "off", mainNodeId: "n_desktop" },
  ]
  const results = byId(await runCanvasScript(items, world))
  assert.deepEqual(
    items.map(item => results.get(item.nodeId)?.status),
    ["written", "written", "written", "written"]
  )
  assert.equal(world.own.n_desktop, "12px")
  assert.equal(world.own.n_tablet, "8px")
  assert.equal(world.own.n_phone, "off")
})

test("画布脚本:副本现值等于本批刚写到主图层的新值(继承)→ 写,显式落成目标", async () => {
  const world: StickyWorld = {
    mainId: "n_desktop",
    // Tablet / Phone 没有自己的值 → 试运行时读到 off(继承),主图层写完后读到 12px
    own: { n_desktop: "off", n_xl: null, n_tablet: null, n_phone: null },
    writes: {},
  }
  const items: CanvasWritePlanItem[] = [
    { nodeId: "n_desktop", property: "sticky", expected: "off", next: "12px" },
    { nodeId: "n_xl", property: "sticky", expected: "off", next: "12px", mainNodeId: "n_desktop" },
    { nodeId: "n_tablet", property: "sticky", expected: "off", next: "8px", mainNodeId: "n_desktop" },
    { nodeId: "n_phone", property: "sticky", expected: "off", next: "off", mainNodeId: "n_desktop" },
  ]
  const results = byId(await runCanvasScript(items, world))
  assert.deepEqual(
    items.map(item => results.get(item.nodeId)?.status),
    ["written", "written", "written", "written"]
  )
  // 每个副本现在都有自己的覆盖值,主图层以后再改也带不走它们
  assert.equal(world.own.n_tablet, "8px")
  assert.equal(world.own.n_phone, "off")
})

test("画布脚本:副本现值既不是试运行值也不是继承值 → conflict,点名不写", async () => {
  const world: StickyWorld = {
    mainId: "n_desktop",
    // 试运行之后人在 Tablet 上把 sticky 改成了 20px
    own: { n_desktop: "off", n_tablet: "20px" },
    writes: {},
  }
  const items: CanvasWritePlanItem[] = [
    { nodeId: "n_desktop", property: "sticky", expected: "off", next: "12px" },
    { nodeId: "n_tablet", property: "sticky", expected: "off", next: "8px", mainNodeId: "n_desktop" },
  ]
  const results = byId(await runCanvasScript(items, world))
  const tablet = results.get("n_tablet")
  assert.equal(tablet?.status, "conflict")
  assert.equal(tablet?.current, "20px")
  assert.match(tablet?.detail ?? "", /changed after the dry run/)
  assert.equal(world.own.n_tablet, "20px", "被改过的副本不覆盖")
  assert.equal(world.writes.n_tablet, undefined)
})

test("画布脚本:主图层现值 ≠ 试运行值 → conflict,同组副本都不写", async () => {
  const world: StickyWorld = {
    mainId: "n_desktop",
    // 主图层被人改成 24px;Tablet 自己的值还是试运行时的 8px
    own: { n_desktop: "24px", n_tablet: "8px", n_phone: "off" },
    writes: {},
  }
  const items: CanvasWritePlanItem[] = [
    { nodeId: "n_desktop", property: "sticky", expected: "off", next: "12px" },
    { nodeId: "n_tablet", property: "sticky", expected: "8px", next: "8px", mainNodeId: "n_desktop" },
    { nodeId: "n_phone", property: "sticky", expected: "off", next: "off", mainNodeId: "n_desktop" },
  ]
  const results = byId(await runCanvasScript(items, world))
  assert.equal(results.get("n_desktop")?.status, "conflict")
  assert.match(results.get("n_desktop")?.detail ?? "", /changed after the dry run/)
  assert.equal(results.get("n_tablet")?.status, "conflict")
  assert.match(results.get("n_tablet")?.detail ?? "", /main layer n_desktop was not written/)
  assert.equal(results.get("n_phone")?.status, "conflict")
  assert.deepEqual(world.writes, {}, "主图层 conflict 时副本一个都不写")
  assert.equal(world.own.n_tablet, "8px")
})

test("画布脚本:现值已等于目标也显式写一次(副本要有自己的覆盖值)", async () => {
  const world: StickyWorld = {
    mainId: "n_desktop",
    // 单个图层,现值与目标相同;没有主图层可继承
    own: { n1: "8px" },
    writes: {},
  }
  const items: CanvasWritePlanItem[] = [{ nodeId: "n1", property: "sticky", expected: "8px", next: "8px" }]
  const results = byId(await runCanvasScript(items, world))
  assert.equal(results.get("n1")?.status, "written")
  assert.equal(world.writes.n1, 1, "值相等也要写一次")
})

test("画布脚本:主图层不在这一批时副本只认试运行值", async () => {
  const world: StickyWorld = {
    mainId: "n_desktop",
    own: { n_desktop: "off", n_tablet: "20px" },
    writes: {},
  }
  const items: CanvasWritePlanItem[] = [
    // 主图层由 MCP 程序写,不在这次 exec 里
    { nodeId: "n_tablet", property: "sticky", expected: "off", next: "8px", mainNodeId: "n_desktop" },
  ]
  const results = byId(await runCanvasScript(items, world))
  assert.equal(results.get("n_tablet")?.status, "conflict")
  assert.equal(world.writes.n_tablet, undefined)
})

test("offpage 程序:继承来的新值照写,改过的 conflict,主变体 conflict 时副本不写", async () => {
  const okItems: OffpageWriteItem[] = [
    { nodeId: "main", property: "sticky", expected: "off", next: "12px" },
    { nodeId: "copy", property: "sticky", expected: "off", next: "8px", mainNodeId: "main" },
  ]
  const inherited: StickyWorld = { mainId: "main", own: { main: "off", copy: null }, writes: {} }
  const ok = await runOffpageScript(okItems, inherited)
  assert.deepEqual([...ok].map(item => item.status), ["written", "written"])
  assert.equal(inherited.own.copy, "8px")

  const changed: StickyWorld = { mainId: "main", own: { main: "off", copy: "20px" }, writes: {} }
  const conflicted = await runOffpageScript(okItems, changed)
  assert.equal(conflicted[1]?.status, "conflict")
  assert.match(conflicted[1]?.detail ?? "", /changed since the snapshot/)
  assert.equal(changed.own.copy, "20px")

  const mainChanged: StickyWorld = { mainId: "main", own: { main: "24px", copy: "8px" }, writes: {} }
  const blocked = await runOffpageScript(okItems, mainChanged)
  assert.equal(blocked[0]?.status, "conflict")
  assert.equal(blocked[1]?.status, "conflict")
  assert.match(blocked[1]?.detail ?? "", /main copy main was not written/)
  assert.deepEqual(mainChanged.writes, {})
})

test("绑定计划:sticky 副本带主图层 id,主图层自己不带", () => {
  const plan = buildBindPlan({
    doc: stickyDoc(),
    index: emptyBindingIndex("9.9.9"),
    nodes: [stickyNode("n_desktop", "Desktop", false), stickyNode("n_tablet", "Tablet", true)],
    property: "sticky",
    slot: "top",
    variableId: "v_sticky",
    batchId: BATCH,
    at: T,
  })
  const items = byId(plan.canvas)
  assert.equal(items.get("n_desktop")?.mainNodeId, undefined)
  assert.equal(items.get("n_tablet")?.mainNodeId, "n_desktop")
})

test("同步计划:sticky 副本用原生 originalId 当主图层 id", () => {
  const plan = buildSyncPlan({
    doc: stickyDoc(),
    index: {
      ...emptyBindingIndex("9.9.9"),
      nodes: { n_desktop: { sticky: ["v_sticky"] }, n_tablet: { sticky: ["v_sticky"] } },
    },
    nodes: {
      n_desktop: {
        exists: true,
        name: "Nav",
        breakpointName: "Desktop",
        values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
        isReplica: false,
      },
      n_tablet: {
        exists: true,
        name: "Nav",
        breakpointName: "Tablet",
        values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
        isReplica: true,
        originalId: "n_desktop",
      },
    },
    vars: [],
  })
  const items = byId(plan.canvas)
  assert.equal(items.get("n_desktop")?.mainNodeId, undefined)
  assert.equal(items.get("n_tablet")?.mainNodeId, "n_desktop")
})

test("bind --apply:written 不算画布失败,conflict 点名进 canvasFailures", async () => {
  const sources: string[] = []
  const deps = fakeBindDeps(source => {
    sources.push(source)
    return `${CANVAS_MARKER}${JSON.stringify({
      items: [
        { nodeId: "n_desktop", property: "sticky", status: "written", current: "off", readback: "12px", detail: null },
        {
          nodeId: "n_tablet",
          property: "sticky",
          status: "conflict",
          current: "20px",
          readback: null,
          detail: "canvas value changed after the dry run",
        },
      ],
    })}`
  })
  const result = await execute(["bind", "n_desktop", "sticky.top", "v_sticky", "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as BindReport
  assert.deepEqual(
    body.canvasFailures.map(item => [item.nodeId, item.status]),
    [["n_tablet", "conflict"]]
  )
  assert.equal(sources.length, 1)
  assert.match(sources[0] ?? "", /"mainNodeId":"n_desktop"/)
})

test("parseCanvasWrite:认 written", () => {
  const stdout = `${CANVAS_MARKER}${JSON.stringify({
    items: [{ nodeId: "n1", property: "sticky", status: "written", current: "off", readback: "12px" }],
  })}`
  assert.equal(parseCanvasWrite(stdout)[0]?.status, "written")
})

function stickyDoc(): CaliperDocument {
  return {
    schema: 5,
    breakpoints: [
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
    ],
    variables: [
      { id: "v_sticky", name: "sticky.nav", category: "sticky", values: { desktop: 12, tablet: 8 } },
    ],
    presets: [],
  }
}

function stickyNode(id: string, breakpointName: string, isReplica: boolean) {
  return {
    id,
    name: "Nav",
    breakpointName,
    position: "relative",
    values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
    isReplica,
  }
}

const DOC_TEXT = `// header\nexport const caliper = ${JSON.stringify(stickyDoc())} as const\n`

const INDEX_TEXT = `export const caliperBindings = ${JSON.stringify({
  schemaVersion: 1,
  updatedAt: "2026-11-16T00:00:00.000Z",
  fullScanAt: "2026-11-16T00:00:00.000Z",
  pluginVersion: "1.0.1",
  nodes: {},
})} as const`

const BIND_NODES: RawSnapshot["nodes"] = {
  n_desktop: {
    exists: true,
    name: "Nav",
    breakpointName: "Desktop",
    hasLayout: true,
    values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
    isReplica: false,
    position: "relative",
  },
  n_tablet: {
    exists: true,
    name: "Nav",
    breakpointName: "Tablet",
    hasLayout: true,
    values: { padding: null, gap: null, borderRadius: null, sticky: "off" },
    isReplica: true,
    position: "relative",
    originalId: "n_desktop",
  },
}

function fakeBindDeps(onCanvas: (source: string) => string) {
  const files = new Map<string, string | null>([
    ["CaliperVariables.ts", DOC_TEXT],
    ["CaliperBindings.ts", INDEX_TEXT],
    [HISTORY_FILE, null],
  ])
  return {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId: string, source: string) => {
      if (source.includes(PAIRING_MARKER)) {
        return `${PAIRING_MARKER}${JSON.stringify({
          nodes: [
            { id: "n_desktop", originalId: null, isReplica: false, isBreakpoint: false },
            { id: "n_tablet", originalId: "n_desktop", isReplica: true, isBreakpoint: false },
          ],
          errors: [],
        })}`
      }
      if (source.includes(CANVAS_MARKER)) return onCanvas(source)
      const writeName = /^const fileName = (.*)$/m.exec(source)?.[1]
      if (source.includes("CALIPER_WRITE:") && writeName) {
        const name = JSON.parse(writeName) as string
        const next = JSON.parse(/^const next = (.*)$/m.exec(source)?.[1] ?? '""') as string
        files.set(name, next)
        return `CALIPER_WRITE:${JSON.stringify({ status: "ok", current: null, readback: next, wrote: true, detail: null })}`
      }
      if (source.includes("CALIPER_READ:") && writeName) {
        const name = JSON.parse(writeName) as string
        const content = files.get(name) ?? null
        return `CALIPER_READ:${JSON.stringify({ content, exists: content !== null, error: null })}`
      }
      return `${OUTPUT_MARKER}${JSON.stringify({
        codeFiles: [...files.keys()],
        codeFileErrors: [],
        document: files.get("CaliperVariables.ts") ?? null,
        index: files.get("CaliperBindings.ts") ?? null,
        nodes: BIND_NODES,
      })}`
    },
  }
}

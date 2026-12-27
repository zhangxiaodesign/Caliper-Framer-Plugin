/**
 * BRIEF A/B/C/E:CLI 认识 grid 的四个分量。
 *
 * 覆盖 `bind` 的四个分量(数字不带 px、列数校验、auto-fill、只对 grid 开放、
 * 分类规则、不生效分量的 notes)、`sync`、以及**真跑**生成的画布 / MCP 脚本
 * (副本继承主图层的新值、冲突不写)。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import type { GridCanvas } from "../../src/core/grid.ts"
import { buildBindPlan, parsePropertySlot } from "./bind.ts"
import {
  buildCanvasWriteScript,
  parseCanvasWrite,
  type CanvasWriteItemResult,
  type CanvasWritePlanItem,
} from "./bindScripts.ts"
import { buildOffpageSnapshotProgram, buildOffpageWriteProgram, type OffpageWriteItem } from "./offpage.ts"
import { buildSyncPlan } from "./sync.ts"
import type { RawNode } from "./scripts.ts"
import { CliError } from "./errors.ts"

const BATCH = "20261116T101530-ab12"
const T = "2026-11-16T10:15:30.000Z"

const BASE_GRID: GridCanvas = {
  layout: "grid",
  columnCount: 2,
  columnWidthType: "minmax",
  columnWidth: null,
  columnMinWidth: 200,
  rowHeightType: "fit",
  rowHeight: null,
}

function doc(): CaliperDocument {
  return {
    schema: 5,
    breakpoints: [
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "desktop-xl", name: "Desktop XL", order: 1600, isPrimary: false },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
      { id: "phone", name: "Phone", order: 400, isPrimary: false },
    ],
    variables: [
      { id: "v_cols", name: "grid.cols.3-2-1", category: "layout", values: { desktop: 3, "desktop-xl": 3, tablet: 2, phone: 1 } },
      { id: "v_min", name: "grid.min-width.240-200-120", category: "layout", values: { desktop: 240, "desktop-xl": 240, tablet: 200, phone: 120 } },
      { id: "v_bad", name: "grid.cols.bad", category: "layout", values: { desktop: 1.5, "desktop-xl": 0, tablet: -1, phone: 2 } },
      { id: "v_space", name: "spacing.card", category: "spacing", values: { "*": 24 } },
    ],
    presets: [],
  }
}

function node(id: string, breakpointName: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: "Grid",
    breakpointName,
    values: { padding: null, gap: null, borderRadius: null, sticky: null, gridState: { ...BASE_GRID } },
    ...overrides,
  }
}

function plan(target: string, variableId: string | null, nodes = [
  node("n_desktop", "Desktop", { isReplica: false }),
  node("n_xl", "Desktop XL", { isReplica: true }),
  node("n_tablet", "Tablet", { isReplica: true }),
  node("n_phone", "Phone", { isReplica: true }),
]) {
  const { property, slot } = parsePropertySlot(target)
  return buildBindPlan({
    doc: doc(),
    index: emptyBindingIndex("9.9.9"),
    nodes,
    property,
    slot,
    variableId,
    batchId: BATCH,
    at: T,
  })
}

test("E:parsePropertySlot 认 grid 的四个分量", () => {
  assert.deepEqual(parsePropertySlot("grid.columns"), { property: "grid", slot: "columns" })
  assert.deepEqual(parsePropertySlot("grid.columnWidth"), { property: "grid", slot: "columnWidth" })
  assert.throws(() => parsePropertySlot("grid.rows"), CliError)
})

test("E:bind grid.columns —— 四个副本按各自断点取列数,主图层先写", () => {
  const built = plan("grid.columns", "v_cols")
  const byId = new Map(built.canvas.map(item => [item.nodeId, item]))
  assert.equal(byId.get("n_desktop")?.next, "3")
  assert.equal(byId.get("n_xl")?.next, "3")
  assert.equal(byId.get("n_tablet")?.next, "2")
  assert.equal(byId.get("n_phone")?.next, "1")
  assert.equal(byId.get("n_desktop")?.slot, "columns")
  // 副本带主图层 id(继承来的新值也算「没人改过」)
  assert.equal(byId.get("n_tablet")?.mainNodeId, "n_desktop")
  assert.equal(byId.get("n_desktop")?.mainNodeId, undefined)
  // 主图层先写,副本随后
  assert.deepEqual(built.canvas.map(item => item.nodeId), ["n_desktop", "n_xl", "n_tablet", "n_phone"])
  assert.equal(built.pending.length, 4)
  assert.equal(built.notes.length, 0)
})

test("E:bind grid.columnMinWidth —— 数字不带 px", () => {
  const built = plan("grid.columnMinWidth", "v_min")
  const byId = new Map(built.canvas.map(item => [item.nodeId, item]))
  assert.equal(byId.get("n_desktop")?.next, "240")
  assert.equal(byId.get("n_tablet")?.next, "200")
  assert.equal(byId.get("n_phone")?.next, "120")
  assert.equal(byId.get("n_phone")?.px, 120)
})

test("A:列数不是正整数 → 该断点跳过并点名,notes 汇总 grid.countInvalid", () => {
  const built = plan("grid.columns", "v_bad")
  assert.deepEqual(built.canvas.map(item => item.nodeId), ["n_phone"])
  const skipped = built.skipped.map(item => item.breakpointName)
  assert.deepEqual(skipped.sort(), ["Desktop", "Desktop XL", "Tablet"])
  assert.match(built.notes[0] ?? "", /Columns must be a whole number/)
  assert.match(built.notes[0] ?? "", /Desktop/)
})

test("A:现值是 auto-fill → 不写,点名", () => {
  const built = plan("grid.columns", "v_cols", [
    node("n_desktop", "Desktop", { isReplica: false, values: { padding: null, gap: null, borderRadius: null, sticky: null, gridState: { ...BASE_GRID, columnCount: "auto-fill" } } }),
  ])
  assert.equal(built.canvas.length, 0)
  assert.match(built.skipped[0]?.reason ?? "", /auto-fill/)
  // 绑定仍会记入待合流(Agent 可以先绑好再改类型)
  assert.equal(built.pending.length, 1)
})

test("B:非 grid 布局的图层拒绝并写明原因", () => {
  const built = plan("grid.columns", "v_cols", [
    node("n_stack", "Desktop", { isReplica: false, values: { padding: null, gap: null, borderRadius: null, sticky: null, gridState: { ...BASE_GRID, layout: "stack" } } }),
  ])
  assert.equal(built.canvas.length, 0)
  assert.equal(built.pending.length, 0)
  assert.match(built.skipped[0]?.reason ?? "", /grid layout/)
})

test("E:分类规则 —— spacing 变量不能绑 grid,layout 变量不能绑 padding", () => {
  assert.throws(() => plan("grid.columns", "v_space"), (error: unknown) => {
    return error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  })
  assert.throws(() => plan("padding.top", "v_cols"), (error: unknown) => {
    return error instanceof CliError && error.code === "CATEGORY_MISMATCH"
  })
})

test("C:当前不生效的分量在试运行里加 notes", () => {
  const built = plan("grid.columnWidth", "v_min")
  assert.match(built.notes.join("\n"), /gridColumnWidthType is minmax/)
})

test("C:试运行报告把 notes 输出给调用方", () => {
  const source = readFileSync(new URL("./bindFlow.ts", import.meta.url), "utf8")
  assert.match(source, /notes: \[\.\.\.work\.plan\.notes\]/)
})

test("E:sync 认识 grid —— 每个分量一笔,带 slot,主图层先写", () => {
  const nodes: Record<string, RawNode> = {}
  const index = emptyBindingIndex("9.9.9")
  const docs = doc()
  for (const [id, bp, replica, originalId] of [
    ["n_desktop", "Desktop", false, null],
    ["n_tablet", "Tablet", true, "n_desktop"],
  ] as const) {
    nodes[id] = {
      exists: true,
      name: id,
      breakpointName: bp,
      hasLayout: true,
      values: { padding: null, gap: null, borderRadius: null, sticky: null, gridState: { ...BASE_GRID } },
      isReplica: replica,
      originalId,
      isBreakpoint: false,
    }
  }
  index.nodes = {
    n_desktop: { grid: ["v_cols", null, "v_min", null] },
    n_tablet: { grid: ["v_cols", null, "v_min", null] },
  }
  const built = buildSyncPlan({ doc: docs, index, nodes, vars: [] })
  const desktop = built.items.filter(item => item.nodeId === "n_desktop" && item.status === "write")
  assert.deepEqual(desktop.map(item => item.slot).sort(), ["columnMinWidth", "columns"])
  const canvas = built.canvas.filter(item => item.nodeId === "n_desktop")
  assert.deepEqual(canvas.map(item => item.slot).sort(), ["columnMinWidth", "columns"])
  assert.equal(canvas.find(item => item.slot === "columns")?.next, "3")
  assert.equal(canvas.find(item => item.slot === "columnMinWidth")?.next, "240")
  // 主图层先写
  assert.equal(built.canvas[0]?.nodeId, "n_desktop")
  assert.ok(built.canvas.filter(item => item.nodeId === "n_tablet").every(item => item.mainNodeId === "n_desktop"))
})

// ── 真跑画布脚本:原生字段 + 断点继承 ────────────────────────

interface GridWorld {
  mainId: string
  /** 每个图层自己写过的字段;没写的字段继承主图层 */
  own: Record<string, Record<string, number | "auto-fill" | null>>
  writes: Record<string, number>
}

function readField(world: GridWorld, id: string, field: string): number | "auto-fill" | null {
  const own = world.own[id] ?? {}
  if (field in own) return own[field]
  return world.own[world.mainId]?.[field] ?? null
}

async function runCanvas(items: readonly CanvasWritePlanItem[], world: GridWorld): Promise<CanvasWriteItemResult[]> {
  const lines: string[] = []
  const context = vm.createContext({
    console: { log: (line: string) => lines.push(line) },
    setTimeout,
    framer: {
      getNode: async (id: string) => {
        if (!(id in world.own)) return null
        const fields = ["gridColumnCount", "gridColumnWidth", "gridColumnMinWidth", "gridRowHeight"]
        return {
          id,
          gridColumnCount: readField(world, id, "gridColumnCount"),
          gridColumnWidth: readField(world, id, "gridColumnWidth"),
          gridColumnMinWidth: readField(world, id, "gridColumnMinWidth"),
          gridRowHeight: readField(world, id, "gridRowHeight"),
          setAttributes: async (update: Record<string, number>) => {
            world.writes[id] = (world.writes[id] ?? 0) + 1
            for (const field of fields) {
              if (field in update) {
                world.own[id] = { ...(world.own[id] ?? {}), [field]: update[field] }
              }
            }
          },
        }
      },
    },
  })
  const source = buildCanvasWriteScript({ items, waitMs: 1, attempts: 1 })
  await vm.runInContext(`(async () => {\n${source}\n})()`, context)
  return parseCanvasWrite(lines.join("\n"))
}

test("E:画布脚本 —— 副本继承主图层刚写的新值,显式落成自己的覆盖", async () => {
  const world: GridWorld = {
    mainId: "n_desktop",
    own: { n_desktop: { gridColumnCount: 2 }, n_tablet: {} },
    writes: {},
  }
  const results = await runCanvas(
    [
      { nodeId: "n_desktop", property: "grid", slot: "columns", expected: "2", next: "3" },
      { nodeId: "n_tablet", property: "grid", slot: "columns", expected: "2", next: "2", mainNodeId: "n_desktop" },
    ],
    world
  )
  assert.deepEqual(results.map(item => item.status), ["written", "written"])
  assert.equal(world.own.n_desktop.gridColumnCount, 3)
  assert.equal(world.own.n_tablet.gridColumnCount, 2, "副本必须显式写自己的值")
})

test("E:画布脚本 —— 别人改过的副本 / 主图层 conflict 不写", async () => {
  const changedCopy: GridWorld = {
    mainId: "n_desktop",
    own: { n_desktop: { gridColumnCount: 2 }, n_tablet: { gridColumnCount: 99 } },
    writes: {},
  }
  const copy = await runCanvas(
    [
      { nodeId: "n_desktop", property: "grid", slot: "columns", expected: "2", next: "3" },
      { nodeId: "n_tablet", property: "grid", slot: "columns", expected: "2", next: "2", mainNodeId: "n_desktop" },
    ],
    changedCopy
  )
  assert.equal(copy[1]?.status, "conflict")
  assert.equal(changedCopy.own.n_tablet.gridColumnCount, 99)

  const changedMain: GridWorld = {
    mainId: "n_desktop",
    own: { n_desktop: { gridColumnCount: 5 }, n_tablet: {} },
    writes: {},
  }
  const main = await runCanvas(
    [
      { nodeId: "n_desktop", property: "grid", slot: "columns", expected: "2", next: "3" },
      { nodeId: "n_tablet", property: "grid", slot: "columns", expected: "2", next: "2", mainNodeId: "n_desktop" },
    ],
    changedMain
  )
  assert.equal(main[0]?.status, "conflict")
  assert.equal(main[1]?.status, "conflict")
  assert.equal(changedMain.own.n_desktop.gridColumnCount, 5)
  assert.equal("gridColumnCount" in (changedMain.own.n_tablet ?? {}), false)
})

test("E:画布脚本 —— 现值已经是目标(继承来的)也算可写,不报 conflict", async () => {
  const world: GridWorld = {
    mainId: "n_desktop",
    own: { n_desktop: { gridColumnCount: 2 }, n_tablet: {} },
    writes: {},
  }
  const results = await runCanvas(
    [
      { nodeId: "n_desktop", property: "grid", slot: "columns", expected: "3", next: "2" },
      { nodeId: "n_tablet", property: "grid", slot: "columns", expected: "3", next: "2" },
    ],
    world
  )
  // 主图层写成 2 之后,Tablet 继承读到的就是 2 —— 正是目标值,不该报冲突
  assert.deepEqual(results.map(item => item.status), ["written", "written"])
  assert.equal(world.own.n_tablet.gridColumnCount, 2)
})

test("E:画布脚本 —— 现值 auto-fill 按冲突处理", async () => {
  const world: GridWorld = {
    mainId: "n_desktop",
    own: { n_desktop: { gridColumnCount: "auto-fill" } },
    writes: {},
  }
  const results = await runCanvas(
    [{ nodeId: "n_desktop", property: "grid", slot: "columns", expected: "auto-fill", next: "3" }],
    world
  )
  assert.equal(results[0]?.status, "conflict")
  assert.match(results[0]?.detail ?? "", /auto-fill/)
  assert.equal(world.own.n_desktop.gridColumnCount, "auto-fill")
  assert.equal(world.writes.n_desktop, undefined)
})

/**
 * MCP 里宽高类是 "200px" 字符串、列数是数字(负责人 11-16 只读核对 Grid d28jjKKNM)。
 * 下面的假 tree 照这个格式给值,真跑生成的程序。
 */
const MCP_GRID_FIELDS = ["gridColumnCount", "gridColumnWidth", "gridColumnMinWidth", "gridRowHeight"]

function readOwnField(
  own: Record<string, Record<string, unknown>>,
  mainId: string,
  id: string,
  field: string
): unknown {
  const node = own[id] ?? {}
  if (field in node) return node[field]
  return own[mainId]?.[field] ?? null
}

async function runOffpageWrite(
  items: readonly OffpageWriteItem[],
  own: Record<string, Record<string, unknown>>,
  mainId: string
): Promise<{ statuses: string[]; own: Record<string, Record<string, unknown>>; patches: Record<string, unknown>[] }> {
  const patches: Record<string, unknown>[] = []
  const context = vm.createContext({
    setTimeout,
    api: {
      tree: {
        get: (id: string) => {
          if (!(id in own)) return null
          const node: Record<string, unknown> = { id }
          for (const field of MCP_GRID_FIELDS) node[field] = readOwnField(own, mainId, id, field)
          return node
        },
        patch: async (id: string, update: Record<string, unknown>) => {
          patches.push({ id, ...update })
          own[id] = { ...(own[id] ?? {}), ...update }
        },
      },
    },
  })
  const source = buildOffpageWriteProgram({ batchId: BATCH, items, waitMs: 1, attempts: 1 })
  const output = (await vm.runInContext(`(async () => {\n${source}\n})()`, context)) as {
    items: { status: string }[]
  }
  return { statuses: Array.from(output.items, item => item.status), own, patches }
}

test("E:off-page 程序写原生字段,读回一致(MCP 宽高是 px 字符串)", async () => {
  const own: Record<string, Record<string, unknown>> = {
    m_desktop: { gridColumnMinWidth: "200px" },
    m_tablet: {},
  }
  const items: OffpageWriteItem[] = [
    { nodeId: "m_desktop", property: "grid", slot: "columnMinWidth", expected: "200", next: "240" },
    { nodeId: "m_tablet", property: "grid", slot: "columnMinWidth", expected: "200", next: "200", mainNodeId: "m_desktop" },
  ]
  const result = await runOffpageWrite(items, own, "m_desktop")
  assert.deepEqual(result.statuses, ["written", "written"])
  // 宽高类写成 "240px",不是数字
  assert.equal(result.own.m_desktop?.gridColumnMinWidth, "240px")
  assert.equal(result.own.m_tablet?.gridColumnMinWidth, "200px")
})

test("MCP:现值 \"260px\" 与快照 200 不同 → conflict,不写", async () => {
  const own: Record<string, Record<string, unknown>> = { m_desktop: { gridColumnMinWidth: "260px" } }
  const result = await runOffpageWrite(
    [{ nodeId: "m_desktop", property: "grid", slot: "columnMinWidth", expected: "200", next: "240" }],
    own,
    "m_desktop"
  )
  assert.deepEqual(result.statuses, ["conflict"])
  assert.equal(result.own.m_desktop?.gridColumnMinWidth, "260px")
  assert.equal(result.patches.length, 0)
})

test("MCP:列数写数字,不写 \"3px\"", async () => {
  const own: Record<string, Record<string, unknown>> = { m_desktop: { gridColumnCount: 2 } }
  const result = await runOffpageWrite(
    [{ nodeId: "m_desktop", property: "grid", slot: "columns", expected: "2", next: "3" }],
    own,
    "m_desktop"
  )
  assert.deepEqual(result.statuses, ["written"])
  assert.equal(result.own.m_desktop?.gridColumnCount, 3)
  assert.equal(result.patches[0]?.gridColumnCount, 3)
})

test("MCP:off-page 快照把 \"200px\" 读成数字,列数照原样,缺类型记 null", async () => {
  const copies: Record<string, Record<string, unknown>> = {
    R8Znz7zPJmCTgVDKTj: {
      id: "R8Znz7zPJmCTgVDKTj",
      name: "Grid",
      layout: "grid",
      gridColumnCount: 2,
      gridColumnWidth: "320px",
      gridColumnMinWidth: "200px",
      gridRowHeight: "200px",
    },
  }
  const context = vm.createContext({
    api: {
      tree: {
        get: (id: string) => copies[id] ?? null,
        getScopeNodeFor: async () => ({ id: "SCOPE_PAGE" }),
        serialize: async (id: string) =>
          id === "SCOPE_PAGE"
            ? { name: "Home", $breakpoints: [{ id: "R8Znz7zPJ", name: "Desktop" }] }
            : { id },
      },
    },
  })
  const source = buildOffpageSnapshotProgram({
    nodeIds: ["R8Znz7zPJmCTgVDKTj"],
    primaryBreakpointNames: ["Desktop"],
  })
  const output = (await vm.runInContext(`(async () => {\n${source}\n})()`, context)) as {
    nodes: { values: { gridState: Record<string, unknown> } }[]
  }
  assert.equal(output.nodes.length, 1)
  // vm 里造的对象原型不同,先转成本 realm 的普通对象再比
  assert.deepEqual(JSON.parse(JSON.stringify(output.nodes[0]?.values.gridState)), {
    layout: "grid",
    columnCount: 2,
    columnWidthType: null,
    columnWidth: 320,
    columnMinWidth: 200,
    rowHeightType: null,
    rowHeight: 200,
  })
})

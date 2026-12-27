/**
 * 第 4a 期 A:CLI 编排层 —— `caliper sync` 与 `variables set --sync`。
 *
 * 用假 exec 模拟 Framer:按脚本里的标记分派,不联网。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { CANVAS_MARKER } from "./bindScripts.ts"
import { execute } from "./cli.ts"
import type { CliDeps } from "./framer.ts"
import { OUTPUT_MARKER } from "./scripts.ts"
import { READ_MARKER, WRITE_MARKER } from "./writeScripts.ts"

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  ],
  variables: [{ id: "v_space", name: "space.card", category: "spacing", values: { desktop: 24, tablet: 16 } }],
  presets: [],
})} as const
`

const INDEX = `export const caliperBindings = ${JSON.stringify({
  schemaVersion: 1,
  updatedAt: "2026-11-15T10:00:00.000Z",
  fullScanAt: "2026-11-15T10:00:00.000Z",
  pluginVersion: "1.0.1",
  nodes: {
    n_desktop: { gap: ["v_space", null] },
    n_tablet: { gap: ["v_space", null] },
  },
})} as const
`

interface Recorded {
  nodeSnapshots: number
  canvasItems: { nodeId: string; property: string; expected: string | null; next: string }[]
}

function fakeDeps(): { deps: CliDeps; recorded: Recorded } {
  const recorded: Recorded = { nodeSnapshots: 0, canvasItems: [] }
  const deps: CliDeps = {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId: string, source: string) => {
      if (source.includes(CANVAS_MARKER)) {
        const match = /const items = (\[[\s\S]*?\])\nconst waitMs/.exec(source)
        const items = match ? (JSON.parse(match[1]!) as Recorded["canvasItems"]) : []
        recorded.canvasItems.push(...items)
        return `${CANVAS_MARKER}${JSON.stringify({
          items: items.map(item => ({
            nodeId: item.nodeId,
            property: item.property,
            status: "ok",
            current: item.next,
            readback: item.next,
            detail: null,
          })),
        })}`
      }
      if (source.includes(READ_MARKER)) {
        return `${READ_MARKER}${JSON.stringify({ content: null, exists: false, error: null })}`
      }
      if (source.includes(WRITE_MARKER)) {
        return `${WRITE_MARKER}${JSON.stringify({
          status: "ok",
          current: null,
          readback: "written",
          wrote: true,
          detail: null,
        })}`
      }
      if (source.includes(OUTPUT_MARKER)) {
        const match = /const nodeIds = (\[[^\]]*\])/.exec(source)
        const ids: string[] = match ? (JSON.parse(match[1]!) as string[]) : []
        const nodes: Record<string, unknown> = {}
        for (const id of ids) {
          nodes[id] = {
            exists: true,
            name: id === "n_tablet" ? "Card" : "Card",
            breakpointName: id === "n_tablet" ? "Tablet" : "Desktop",
            hasLayout: true,
            values: { padding: "0px", gap: "30px 30px", borderRadius: null },
          }
        }
        return `${OUTPUT_MARKER}${JSON.stringify({
          codeFiles: ["CaliperVariables.ts", "CaliperBindings.ts"],
          codeFileErrors: [],
          document: DOCUMENT,
          index: INDEX,
          nodes,
        })}`
      }
      throw new Error(`unexpected script: ${source.slice(0, 60)}`)
    },
  }
  return { deps, recorded }
}

test("sync 试运行:逐副本算出目标值,一个字节都不写", async () => {
  const { deps, recorded } = fakeDeps()
  const result = await execute(["sync", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as {
    mode: string
    sync: { items: { nodeId: string; from: string | null; to: string | null; status: string }[]; notes: string[] }
  }
  assert.equal(body.mode, "dry-run")
  assert.deepEqual(
    body.sync.items.map(item => [item.nodeId, item.from, item.to, item.status]),
    [
      ["n_desktop", "30px 30px", "24px 30px", "write"],
      ["n_tablet", "30px 30px", "16px 30px", "write"],
    ]
  )
  assert.match(body.sync.notes[0] ?? "", /not visible to the CLI/)
  assert.equal(recorded.canvasItems.length, 0, "试运行不跑画布写脚本")
})

test("sync --apply:留底 + 一个批次写画布", async () => {
  const { deps, recorded } = fakeDeps()
  const result = await execute(["sync", "--apply", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as { mode: string; batchId: string | null; bindings: { canvasFailures: unknown[] } }
  assert.equal(body.mode, "applied")
  assert.ok(body.batchId)
  assert.deepEqual(
    recorded.canvasItems.map(item => [item.nodeId, item.expected, item.next]),
    [
      ["n_desktop", "30px 30px", "24px 30px"],
      ["n_tablet", "30px 30px", "16px 30px"],
    ]
  )
  assert.deepEqual(body.bindings.canvasFailures, [])
})

test("variables set --sync 试运行:库改动和画布计划在同一份输出里", async () => {
  const { deps, recorded } = fakeDeps()
  const result = await execute(
    [
      "variables",
      "set",
      "v_space",
      "--bp",
      "Desktop=28",
      "--bp",
      "Tablet=20",
      "--sync",
      "--project",
      "p1",
    ],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as {
    mode: string
    changes: unknown[]
    sync: { canvas: { nodeId: string; expected: string | null; next: string }[] }
  }
  assert.equal(body.mode, "dry-run")
  assert.equal(body.changes.length > 0, true)
  assert.deepEqual(
    body.sync.canvas.map(item => [item.nodeId, item.expected, item.next]),
    [
      ["n_desktop", "30px 30px", "28px 30px"],
      ["n_tablet", "30px 30px", "20px 30px"],
    ]
  )
  assert.equal(recorded.canvasItems.length, 0)
})

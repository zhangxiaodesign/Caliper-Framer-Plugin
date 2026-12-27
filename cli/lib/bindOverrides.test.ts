/**
 * 第 4a 期 E.3:同一批里同一属性的两个分量(gap.vertical + gap.horizontal)。
 *
 * 第二笔的 expected 必须是第一笔写后的画布值,不能再用批前值 ——
 * 否则画布脚本会报 conflict 不写,第一笔也会被第二笔覆盖。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { CANVAS_MARKER, PAIRING_MARKER } from "./bindScripts.ts"
import { prepareBind } from "./bindFlow.ts"
import type { CliDeps } from "./framer.ts"
import { OUTPUT_MARKER } from "./scripts.ts"

const BATCH = "20261115T101530-ab12"
const T = "2026-11-15T10:15:30.000Z"

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v_gap", name: "space.compact", category: "spacing", values: { desktop: 40 } },
    { id: "v_gap_h", name: "space.row", category: "spacing", values: { desktop: 50 } },
  ],
  presets: [],
})} as const
`

function fakeDeps(): CliDeps {
  return {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId: string, source: string) => {
      if (source.includes(PAIRING_MARKER)) {
        return `${PAIRING_MARKER}${JSON.stringify({
          nodes: [{ id: "n1", originalId: null, isReplica: false, isBreakpoint: false }],
          errors: [],
        })}`
      }
      if (source.includes(OUTPUT_MARKER)) {
        const match = /const nodeIds = (\[[^\]]*\])/.exec(source)
        const ids: string[] = match ? (JSON.parse(match[1]!) as string[]) : []
        const nodes: Record<string, unknown> = {}
        for (const id of ids) {
          nodes[id] = {
            exists: true,
            name: "Card",
            breakpointName: "Desktop",
            hasLayout: true,
            values: { padding: "0px", gap: "30px 30px", borderRadius: null },
          }
        }
        return `${OUTPUT_MARKER}${JSON.stringify({
          codeFiles: ["CaliperVariables.ts"],
          codeFileErrors: [],
          document: DOCUMENT,
          index: null,
          nodes,
        })}`
      }
      if (source.includes(CANVAS_MARKER)) {
        return `${CANVAS_MARKER}${JSON.stringify({ items: [] })}`
      }
      throw new Error(`unexpected script: ${source.slice(0, 60)}`)
    },
  }
}

async function bind(overrides: Map<string, string>, slot: "vertical" | "horizontal") {
  return prepareBind({
    deps: fakeDeps(),
    session: { id: "s1", projectId: "p1" },
    projectId: "p1",
    batchId: BATCH,
    at: T,
    withHistory: false,
    canvasOverrides: overrides,
    request: {
      action: "bind",
      nodeId: "n1",
      target: `gap.${slot}`,
      variableId: slot === "vertical" ? "v_gap" : "v_gap_h",
    },
  })
}

test("E.3 第二笔以第一笔写后的值为基准,并保留第一笔的分量", async () => {
  const overrides = new Map<string, string>()
  const first = await bind(overrides, "vertical")
  assert.deepEqual(
    first.plan.canvas.map(item => [item.current, item.next]),
    [["30px 30px", "40px 30px"]]
  )
  for (const item of first.plan.canvas) {
    if (item.next !== null) overrides.set(`${item.nodeId}\u0000${item.property}`, item.next)
  }

  const second = await bind(overrides, "horizontal")
  assert.deepEqual(
    second.plan.canvas.map(item => [item.current, item.next]),
    [["40px 30px", "40px 50px"]],
    "expected 是批内前一笔写后的值,next 保留 vertical"
  )
})

test("E.3 不给 overrides 时仍是批前值(旧行为,供对照)", async () => {
  const second = await bind(new Map(), "horizontal")
  assert.deepEqual(
    second.plan.canvas.map(item => [item.current, item.next]),
    [["30px 30px", "30px 50px"]]
  )
})

/**
 * BRIEF 1:真调 applyNodeBindings —— 面板 / 同步共用这一条写入路径。
 * 锚点必须有 resolver(不能落成 variable-missing),sticky 写 position 时也不能被 anchor 抢走 top。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import type { FrameNode } from "@framer/plugin"

import { applyNodeBindings, type ApplyAdapter } from "./syncEngine.ts"
import { emptyDocument, type Binding, type CaliperDocument } from "../core/types.ts"

const doc: CaliperDocument = {
  ...emptyDocument(),
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v_anchor", name: "anchor.top.24", category: "position", values: { desktop: 24 } },
    { id: "v_sticky", name: "sticky.top.40", category: "sticky", values: { "*": 40 } },
  ],
}

function fakeFrame(): FrameNode {
  return {
    id: "n1",
    name: "Card",
    position: "absolute",
    top: null,
    right: null,
    bottom: null,
    left: null,
    padding: null,
    gap: null,
    borderRadius: null,
    layout: null,
    gridColumnCount: null,
    gridColumnWidthType: null,
    gridColumnWidth: null,
    gridColumnMinWidth: null,
    gridRowHeightType: null,
    gridRowHeight: null,
  } as unknown as FrameNode
}

function harness(bindings: Binding[]) {
  const writes: { nodeId: string; update: Record<string, unknown> }[] = []
  const adapter = {
    readBindings: async () => bindings,
    findBreakpointAncestor: async () => ({ id: "bp-desktop", name: "Desktop" }),
    nodeName: (node: unknown) => (node as { name?: string }).name ?? "Desktop",
    readSizeContext: async () => {
      throw new Error("size context should not be read for anchor-only batches")
    },
    readAnchorCanvas: () => ({ top: null, right: null, bottom: null, left: null }),
    writeNode: async (nodeId: string, update: Record<string, unknown>) => {
      writes.push({ nodeId, update })
    },
  } as unknown as ApplyAdapter
  return { writes, adapter }
}

test("BRIEF 1:applyNodeBindings 给 absolute 图层写 anchor.top,不留 unresolved", async () => {
  const { writes, adapter } = harness([{ property: "anchor", slot: "top", variable: "v_anchor" }])
  const result = await applyNodeBindings(doc, fakeFrame(), undefined, undefined, adapter)

  assert.equal(result.updated, true)
  assert.deepEqual(result.unresolved, [])
  assert.deepEqual(result.anchorSkipped, [])
  assert.deepEqual(writes, [{ nodeId: "n1", update: { top: "24px" } }])
})

test("BRIEF 3:同一 pass 里 sticky 写 position 时,anchor 不抢 top(四条边都跳过)", async () => {
  const { writes, adapter } = harness([
    { property: "sticky", slot: "top", variable: "v_sticky" },
    { property: "anchor", slot: "top", variable: "v_anchor" },
    { property: "anchor", slot: "right", variable: "v_anchor" },
  ])
  const result = await applyNodeBindings(doc, fakeFrame(), undefined, undefined, adapter)

  assert.deepEqual(
    result.anchorSkipped.map(skip => skip.code),
    ["anchor.notPositioned", "anchor.notPositioned"]
  )
  assert.deepEqual(writes, [{ nodeId: "n1", update: { position: "sticky", top: "40px" } }])
})

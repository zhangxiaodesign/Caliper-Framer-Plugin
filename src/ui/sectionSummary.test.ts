import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

import type { NodeSnapshot } from "../adapters/framerAdapter.ts"
import {
  mergePartRows,
  multiAnchorSummary,
  multiGridSummary,
  multiSizeSummary,
  multiStickySummary,
  shouldHideSaveAsVariable,
} from "./sectionSummary.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))

function makeSnapshot(overrides: Partial<NodeSnapshot> = {}): NodeSnapshot {
  return {
    id: "n1",
    name: "Frame",
    hasLayout: true,
    layoutType: "stack",
    breakpointName: "Desktop",
    position: "relative",
    stickyTrapped: false,
    stickyParent: null,
    gridState: {
      layout: "stack",
      columnCount: null,
      columnWidthType: null,
      columnWidth: null,
      columnMinWidth: null,
      rowHeightType: null,
      rowHeight: null,
    },
    sizeState: {
      width: null,
      height: null,
      minWidth: null,
      maxWidth: null,
      minHeight: null,
      maxHeight: null,
      parentIsStack: false,
    },
    sizeIsCopy: false,
    sizePrimary: null,
    anchorState: { top: null, right: null, bottom: null, left: null },
    values: { padding: null, gap: null, borderRadius: null, sticky: null },
    ...overrides,
  }
}

test("shouldHideSaveAsVariable: off 格子在非算式态隐藏存为变量", () => {
  assert.equal(
    shouldHideSaveAsVariable({ exprActive: false, sizeCell: true, sizeToken: "off", rawText: "off" }),
    true
  )
  assert.equal(
    shouldHideSaveAsVariable({ exprActive: false, sizeCell: true, sizeToken: "800px", rawText: "800" }),
    false
  )
  assert.equal(
    shouldHideSaveAsVariable({ exprActive: false, sizeCell: false, sizeToken: "", rawText: "off" }),
    true
  )
  assert.equal(
    shouldHideSaveAsVariable({ exprActive: true, sizeCell: true, sizeToken: "off", rawText: "= 16" }),
    false
  )
})

test("mergePartRows: 单选、多选一致、多选部分一致、多选全不一致（含 % 单位）", () => {
  assert.deepEqual(mergePartRows([["16", "16", "16", "16"]]), ["16", "16", "16", "16"])
  assert.deepEqual(
    mergePartRows([
      ["50%", "50%", "50%", "50%"],
      ["50%", "50%", "50%", "50%"],
    ]),
    ["50%", "50%", "50%", "50%"]
  )
  assert.deepEqual(
    mergePartRows([
      ["16", "24", "16", "24"],
      ["16", "32", "16", "24"],
    ]),
    ["16", "—", "16", "24"]
  )
  assert.deepEqual(
    mergePartRows([
      ["16", "16", "16", "16"],
      ["24", "24", "24", "24"],
    ]),
    ["—", "—", "—", "—"]
  )
  assert.deepEqual(mergePartRows([["16", "16"], null]), ["—", "—"])
})

test("multiGridSummary: 一致返回列数，不一致返回 —", () => {
  assert.equal(multiGridSummary([]), "—")
  const a = makeSnapshot({ gridState: { columnCount: 3 } as NodeSnapshot["gridState"] })
  const b = makeSnapshot({ gridState: { columnCount: 3 } as NodeSnapshot["gridState"] })
  const c = makeSnapshot({ gridState: { columnCount: 2 } as NodeSnapshot["gridState"] })
  assert.equal(multiGridSummary([a, b]), "3")
  assert.equal(multiGridSummary([a, c]), "—")
})

test("multiSizeSummary: 宽×高一致保留，部分一致只把不同项标 —，全不同返回 —", () => {
  const s1 = makeSnapshot({
    sizeState: { width: "800px", height: "auto", minWidth: null, maxWidth: null, minHeight: null, maxHeight: null, parentIsStack: false },
  })
  const s2 = makeSnapshot({
    sizeState: { width: "800px", height: "100%", minWidth: null, maxWidth: null, minHeight: null, maxHeight: null, parentIsStack: false },
  })
  const s3 = makeSnapshot({
    sizeState: { width: "600px", height: "100%", minWidth: null, maxWidth: null, minHeight: null, maxHeight: null, parentIsStack: false },
  })
  assert.equal(multiSizeSummary([s1]), "800 × auto")
  assert.equal(multiSizeSummary([s1, s2]), "800 × —")
  assert.equal(multiSizeSummary([s1, s3]), "—")
})

test("multiAnchorSummary: 逐边比较，不同边显示 —", () => {
  const a1 = makeSnapshot({ anchorState: { top: "12px", right: null, bottom: null, left: "16px" } })
  const a2 = makeSnapshot({ anchorState: { top: "12px", right: null, bottom: null, left: "24px" } })
  assert.equal(multiAnchorSummary([a1]), "12 · — · — · 16")
  assert.equal(multiAnchorSummary([a1, a2]), "12 · — · — · —")
})

test("multiStickySummary: 一致显示数值或 off，不一致显示 —", () => {
  const st1 = makeSnapshot({ values: { padding: null, gap: null, borderRadius: null, sticky: "12px" } })
  const st2 = makeSnapshot({ values: { padding: null, gap: null, borderRadius: null, sticky: "off" } })
  assert.equal(multiStickySummary([st1, st1], "Off"), "12")
  assert.equal(multiStickySummary([st2, st2], "Off"), "Off")
  assert.equal(multiStickySummary([st1, st2], "Off"), "—")
})

test("App.css 定义 .grid-cell 与 .grid-cell-label 规则", () => {
  const css = readFileSync(join(__dirname, "../App.css"), "utf8")
  assert.ok(css.includes(".grid-cell {"), "缺少 .grid-cell 样式定义")
  assert.ok(css.includes(".grid-cell-label {"), "缺少 .grid-cell-label 样式定义")
  assert.ok(css.includes(".size-row,\n.grid-row"), "缺少 2 列网格排布规则")
})

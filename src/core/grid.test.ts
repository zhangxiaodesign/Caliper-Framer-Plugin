/**
 * Grid 绑定(A/B/C/D):画布口径、只对 grid 开放、分量显示条件、自动命名与库分组。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { autoVariableName, isAutoVariableName } from "./autoName.ts"
import { PROPERTY_CATEGORY, categoryFitsProperty } from "./propertyCategory.ts"
import { computeSlotView } from "./slotView.ts"
import {
  GRID_NAME_PREFIX,
  gridActiveSlots,
  gridAttributes,
  gridAutoName,
  gridBindableAt,
  gridCanvasValue,
  gridCategoryVariables,
  gridInactiveNote,
  gridMCPCount,
  gridMCPLength,
  gridSectionSlots,
  isGridNumber,
  isPositiveInteger,
  parseGridMCPLength,
  type GridCanvas,
} from "./grid.ts"
import { computeNodeUpdate } from "./sync.ts"
import { emptyDocument, type Binding, type CaliperDocument } from "./types.ts"
import { CATEGORY_ORDER, groupVariables, namespaceOf } from "./variableGrouping.ts"

const gridKeyboard: GridCanvas = {
  layout: "grid",
  columnCount: 3,
  columnWidthType: "minmax",
  columnWidth: 320,
  columnMinWidth: 240,
  rowHeightType: "fixed",
  rowHeight: 48,
}

function gridBinding(slot: string, variable: string): Binding[] {
  return [{ property: "grid", slot: slot as never, variable }]
}

const doc: CaliperDocument = {
  ...emptyDocument(),
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 800, isPrimary: false },
    { id: "phone", name: "Phone", order: 400, isPrimary: false },
  ],
}

test("A:列数 / 列宽 / 最小列宽 / 行高读成规范值,数字不带 px", () => {
  assert.equal(gridCanvasValue(gridKeyboard, "columns"), "3")
  assert.equal(gridCanvasValue(gridKeyboard, "columnWidth"), "320")
  assert.equal(gridCanvasValue(gridKeyboard, "columnMinWidth"), "240")
  assert.equal(gridCanvasValue(gridKeyboard, "rowHeight"), "48")
  assert.equal(gridCanvasValue({ ...gridKeyboard, columnCount: "auto-fill" }, "columns"), "auto-fill")
  assert.equal(gridCanvasValue(null, "columns"), null)
  assert.equal(isGridNumber("3"), true)
  assert.equal(isGridNumber("auto-fill"), false)
  assert.equal(isGridNumber(null), false)
})

test("A:写入只改对应的原生数字字段", () => {
  assert.deepEqual(gridAttributes("columns", "3"), { field: "gridColumnCount", value: 3 })
  assert.deepEqual(gridAttributes("columnWidth", "320"), { field: "gridColumnWidth", value: 320 })
  assert.deepEqual(gridAttributes("columnMinWidth", "240"), { field: "gridColumnMinWidth", value: 240 })
  assert.deepEqual(gridAttributes("rowHeight", "48"), { field: "gridRowHeight", value: 48 })
})

test("A:computeNodeUpdate 只写有变化的分量,不碰类型字段", () => {
  const { update, invalidCount } = computeNodeUpdate(
    gridBinding("columns", "v_cols"),
    { gridState: gridKeyboard },
    () => 2
  )
  assert.deepEqual(update, { gridColumnCount: 2 })
  assert.equal("gridColumnWidthType" in update, false, "不改 gridColumnWidthType")
  assert.equal("gridRowHeightType" in update, false, "不改 gridRowHeightType")
  assert.deepEqual(invalidCount, [])

  // 值已经一样 → 不写
  const same = computeNodeUpdate(gridBinding("columns", "v_cols"), { gridState: gridKeyboard }, () => 3)
  assert.deepEqual(same.update, {})
})

test("A:列数只接受正整数 —— 小数 / 0 / 负数进 invalidCount,不写", () => {
  for (const bad of [1.5, 0, -2]) {
    const result = computeNodeUpdate(
      gridBinding("columns", "v_cols"),
      { gridState: gridKeyboard },
      () => bad
    )
    assert.deepEqual(result.update, {}, `${bad} 不该写画布`)
    assert.equal(result.invalidCount.length, 1)
  }
  assert.equal(isPositiveInteger(3), true)
  assert.equal(isPositiveInteger(0), false)
  assert.equal(isPositiveInteger(1.5), false)
})

test("A:现值是 auto-fill 时读成「不是数字」,不覆盖", () => {
  const result = computeNodeUpdate(
    gridBinding("columns", "v_cols"),
    { gridState: { ...gridKeyboard, columnCount: "auto-fill" } },
    () => 3
  )
  assert.deepEqual(result.update, {})
})

test("B:只有 grid 布局的图层能绑", () => {
  assert.equal(gridBindableAt("grid"), true)
  assert.equal(gridBindableAt("stack"), false)
  assert.equal(gridBindableAt(null), false)
})

test("C:只显示当前生效的分量", () => {
  assert.deepEqual(gridActiveSlots(gridKeyboard), ["columns", "columnMinWidth", "rowHeight"])
  assert.deepEqual(
    gridActiveSlots({ ...gridKeyboard, columnWidthType: "fixed", rowHeightType: "fit" }),
    ["columns", "columnWidth"]
  )
  assert.deepEqual(gridActiveSlots(null), ["columns"])
  assert.deepEqual(
    gridSectionSlots([gridKeyboard, { ...gridKeyboard, columnWidthType: "fixed" }]),
    ["columns", "columnWidth", "columnMinWidth", "rowHeight"]
  )
})

test("C:不生效的分量给出 notes 文案", () => {
  const minmax = { ...gridKeyboard, columnWidthType: "minmax" as const }
  assert.match(gridInactiveNote(minmax, "columnWidth") ?? "", /gridColumnWidthType is minmax/)
  assert.equal(gridInactiveNote(minmax, "columnMinWidth"), null)
  const fit = { ...gridKeyboard, rowHeightType: "fit" as const }
  assert.match(gridInactiveNote(fit, "rowHeight") ?? "", /gridRowHeightType is fit/)
})

test("MCP:宽高类是 \"Npx\" 字符串,列数是数字", () => {
  assert.equal(parseGridMCPLength("200px"), 200)
  assert.equal(parseGridMCPLength(" 12.5px "), 12.5)
  assert.equal(parseGridMCPLength(240), 240)
  assert.equal(parseGridMCPLength("auto-fill"), null)
  assert.equal(parseGridMCPLength("200"), null)
  assert.equal(parseGridMCPLength(null), null)
  assert.equal(gridMCPLength("240"), "240px")
  assert.equal(gridMCPLength("240.5"), "240.5px")
  assert.equal(gridMCPCount("3"), 3)
})

test("MCP:快照缺类型字段按未知处理 —— 只影响 notes,不影响读写", () => {
  const unknown: GridCanvas = { ...gridKeyboard, columnWidthType: null, rowHeightType: null }
  assert.match(gridInactiveNote(unknown, "columnWidth") ?? "", /not in the MCP snapshot/)
  assert.match(gridInactiveNote(unknown, "rowHeight") ?? "", /not in the MCP snapshot/)
  assert.equal(gridInactiveNote(unknown, "columns"), null)
  assert.equal(gridCanvasValue(unknown, "columnWidth"), "320")
  assert.deepEqual(gridActiveSlots(unknown), ["columns"])
})

test("C:格子读回 grid 的规范值", () => {
  const view = computeSlotView([{ values: { gridState: gridKeyboard }, bindings: [] }], "grid", "columns")
  assert.equal(view.value, "3")
  const width = computeSlotView([{ values: { gridState: gridKeyboard }, bindings: [] }], "grid", "columnWidth")
  assert.equal(width.value, "320")
})

test("D:自动命名 grid.cols.3-2-1 这类形式,值变了仍跟着变", () => {
  const values = { desktop: 3, tablet: 2, phone: 1 }
  assert.equal(gridAutoName("columns", values, doc.breakpoints), "grid.cols.3-2-1")
  assert.equal(gridAutoName("columnMinWidth", { desktop: 240, tablet: 200, phone: 120 }, doc.breakpoints), "grid.min-width.240-200-120")
  assert.equal(GRID_NAME_PREFIX.rowHeight, "grid.row-height")

  const auto = { id: "v1", name: "grid.cols.3-2-1", category: "layout" as const, values }
  assert.equal(autoVariableName(auto, doc.breakpoints), "grid.cols.3-2-1")
  assert.equal(isAutoVariableName("grid.cols.3-2-1", auto, doc.breakpoints), true)
  // 值变了 → 自动名跟着变
  assert.equal(
    autoVariableName({ ...auto, values: { ...values, desktop: 4 } }, doc.breakpoints),
    "grid.cols.4-2-1"
  )
  // 普通 layout 名字不受影响
  assert.equal(
    autoVariableName({ category: "layout", values: { "*": 2 } }, doc.breakpoints),
    "layout.2"
  )
})

test("D:库里 layout 分类下按 grid 命名空间分组", () => {
  assert.ok(CATEGORY_ORDER.includes("layout"))
  const list = [
    { id: "v1", name: "grid.cols.3-2-1", category: "layout" as const, values: { "*": 3 } },
    { id: "v2", name: "grid.min-width.240-200-120", category: "layout" as const, values: { "*": 240 } },
  ]
  assert.equal(namespaceOf(list[0].name), "grid")
  const grouped = groupVariables(list, "namespace", "name", new Map(), doc.breakpoints)
  const layout = grouped.groups.find(group => group.category === "layout")
  assert.ok(layout)
  assert.deepEqual(layout.nested?.map(group => group.namespace), ["grid"])
  assert.deepEqual(gridCategoryVariables(list).map(v => v.id), ["v1", "v2"])
})

test("E/分类规则:layout 变量只能绑 grid,spacing 变量不能绑 grid", () => {
  assert.equal(categoryFitsProperty("grid", "layout"), true)
  assert.equal(categoryFitsProperty("grid", "spacing"), false)
  assert.equal(categoryFitsProperty("padding", "layout"), false)
  assert.equal(categoryFitsProperty("gap", "layout"), false)
  assert.equal(categoryFitsProperty("grid", undefined), true)
  assert.equal(PROPERTY_CATEGORY.grid, "layout")
})

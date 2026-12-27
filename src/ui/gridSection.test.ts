/**
 * BRIEF C/D:面板 Layer 页的网格分区(结构层闸门 + 文案)。
 *
 * 面板是 React 组件,行为靠 SlotCell 复用;这里锁住「摆在哪、只对 grid 显示、
 * 只显示生效分量、列数不带单位 / 宽高按像素、只列 layout 类 variable」。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { SLOTS } from "../core/cssValue.ts"
import { DICT } from "./i18nDict.ts"

const panel = readFileSync(new URL("./CaliperPanel.tsx", import.meta.url), "utf8")
const control = readFileSync(new URL("./GridControl.tsx", import.meta.url), "utf8")
const cell = readFileSync(new URL("./SlotCell.tsx", import.meta.url), "utf8")

test("D:grid 有四个分量,顺序 = 显示顺序", () => {
  assert.deepEqual(SLOTS.grid, ["columns", "columnWidth", "columnMinWidth", "rowHeight"])
})

test("D:分区放在 Gap 之后,复用 LayerSection / SlotCell", () => {
  assert.match(panel, /property === "gap" && gridVisible/)
  assert.match(panel, /t\("section\.grid"\)/)
  assert.match(control, /SlotCell/)
  assert.match(control, /gridSectionSlots\(grids\)/)
  // 没有 All / Sides,也没有联动芯片
  assert.ok(!control.includes("ModeSeg"))
  assert.ok(!control.includes("LinkChips"))
})

test("B:只有 grid 布局的图层显示分区,只列 layout 类 variable", () => {
  assert.match(panel, /snapshot\.layoutType === "grid"/)
  assert.match(panel, /gridCategoryVariables\(doc\.variables\)/)
})

test("C:列数不带单位,宽高按像素显示;新建 variable 预填 grid.* 名", () => {
  assert.match(control, /unit=\{cellSlot === "columns" \? undefined : "px"\}/)
  assert.match(cell, /unit === "px" \? `\$\{px\} px`/)
  assert.match(cell, /GRID_NAME_PREFIX\[slot as keyof typeof GRID_NAME_PREFIX\]/)
})

test("C:分区只渲染当前生效的分量", () => {
  assert.match(control, /const slots = gridSectionSlots\(grids\)/)
  assert.match(control, /slots\.map\(/)
})

test("D:五种语言都有六条新文案(照 BRIEF 表)", () => {
  const expected: Record<string, [string, string, string, string, string, string]> = {
    zh: ["网格", "列数", "列宽", "最小列宽", "行高", "列数只能是正整数，这些断点已跳过：{bps}"],
    en: [
      "Grid",
      "Columns",
      "Column width",
      "Min column width",
      "Row height",
      "Columns must be a whole number, so these breakpoints were skipped: {bps}",
    ],
    fr: [
      "Grille",
      "Colonnes",
      "Largeur de colonne",
      "Largeur min. de colonne",
      "Hauteur de ligne",
      "Le nombre de colonnes doit être un entier : points de rupture ignorés : {bps}",
    ],
    ja: [
      "グリッド",
      "列数",
      "列幅",
      "最小列幅",
      "行の高さ",
      "列数は正の整数だけです。次のブレークポイントはスキップしました：{bps}",
    ],
    es: [
      "Cuadrícula",
      "Columnas",
      "Ancho de columna",
      "Ancho mínimo de columna",
      "Alto de fila",
      "Las columnas deben ser un número entero; se omitieron estos puntos de corte: {bps}",
    ],
  }
  const keys = [
    "section.grid",
    "grid.columns",
    "grid.columnWidth",
    "grid.columnMinWidth",
    "grid.rowHeight",
    "grid.countInvalid",
  ]
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    const dict = DICT[lang] as Record<string, string>
    keys.forEach((key, index) => {
      assert.equal(dict[key], expected[lang][index], `${lang} ${key}`)
    })
  }
})

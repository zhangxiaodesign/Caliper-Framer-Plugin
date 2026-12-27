/**
 * B4 BRIEF E:面板 Layer 页的锚点分区(结构层闸门 + 文案)。
 *
 * 行为靠 SlotGrid / SlotCell 复用;这里锁住「四个格子、只列 position 分类、
 * 不在绝对 / 固定定位时置灰并说明、五种语言文案齐全」这几条硬要求。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { ANCHOR_SLOTS } from "../core/anchor.ts"
import { DICT } from "./i18nDict.ts"

const panel = readFileSync(new URL("./CaliperPanel.tsx", import.meta.url), "utf8")
const control = readFileSync(new URL("./AnchorControl.tsx", import.meta.url), "utf8")
const grid = readFileSync(new URL("./SlotGrid.tsx", import.meta.url), "utf8")
const cell = readFileSync(new URL("./SlotCell.tsx", import.meta.url), "utf8")
const useCaliper = readFileSync(new URL("./useCaliper.ts", import.meta.url), "utf8")

test("E:锚点有四个分量,顺序是上、右、下、左", () => {
  assert.deepEqual([...ANCHOR_SLOTS], ["top", "right", "bottom", "left"])
  assert.match(grid, /property === "anchor"/)
})

test("E:分区放在尺寸分区之后,复用 LayerSection / SlotGrid / SlotCell", () => {
  const sizeSection = panel.indexOf(`t("section.size")`)
  const anchorSection = panel.indexOf(`t("section.anchor")`)
  assert.ok(sizeSection >= 0, "尺寸分区没找到")
  assert.ok(anchorSection > sizeSection, "锚点分区必须排在尺寸分区之后")
  assert.match(control, /SlotGrid/)
  assert.match(control, /SlotCell/)
  // 四条边各自独立:没有 All / Sides,也没有联动芯片
  assert.ok(!control.includes("ModeSeg"))
  assert.ok(!control.includes("LinkChips"))
})

test("E:只列 position 分类的 variable", () => {
  assert.match(panel, /anchorCategoryVariables\(doc\.variables\)/)
})

test("E:不在绝对 / 固定定位时置灰并说明原因", () => {
  assert.match(control, /anchorSectionState\(positions\)/)
  assert.match(control, /t\("anchor\.notPositioned"\)/)
})

test("E:格子命名按 anchor.<分量>.<值>", () => {
  assert.match(cell, /ANCHOR_NAME_PREFIX/)
  assert.match(cell, /isAnchorSlot/)
})

test("BRIEF 7:面板像 grid / size / radius 一样报 anchor 跳过", () => {
  assert.match(useCaliper, /applied\.anchorSkipped/)
  assert.match(useCaliper, /skip\.code === "anchor\.notPositioned"/)
  assert.match(useCaliper, /"anchor\.notPositionedSkipped"/)
  assert.match(useCaliper, /"anchor\.invalidValue"/)
})

test("BRIEF 5:撤销保留 pin / 继承的文案五语言齐全,带图层 / 边 / 值占位", () => {
  const languages = ["zh", "en", "fr", "ja", "es"] as const
  const keys = [
    "anchor.keptPinned",
    "anchor.keptPinnedMany",
    "anchor.notPositionedSkipped",
    "anchor.invalidValue",
  ] as const
  for (const lang of languages) {
    const dict = DICT[lang]
    for (const key of keys) assert.ok(dict[key].length > 0, `${lang} ${key}`)
    assert.match(dict["anchor.keptPinned"], /\{name\}/)
    assert.match(dict["anchor.keptPinned"], /\{slot\}/)
    assert.match(dict["anchor.keptPinned"], /\{px\}/)
    assert.match(dict["anchor.notPositionedSkipped"], /\{bps\}/)
    assert.match(dict["anchor.invalidValue"], /\{bps\}/)
  }
})

test("E:五种语言都有六条新文案(照 BRIEF 表)", () => {
  const expected: Record<string, string[]> = {
    zh: ["锚点", "上", "右", "下", "左", "锚点只能用在绝对定位或固定定位的图层上"],
    en: ["Anchor", "Top", "Right", "Bottom", "Left", "Anchors only work on absolute or fixed layers"],
    fr: [
      "Ancrage",
      "Haut",
      "Droite",
      "Bas",
      "Gauche",
      "Les ancrages ne fonctionnent que sur les calques en position absolue ou fixe",
    ],
    ja: [
      "アンカー",
      "上",
      "右",
      "下",
      "左",
      "アンカーは絶対配置か固定配置のレイヤーにだけ使えます",
    ],
    es: [
      "Anclaje",
      "Arriba",
      "Derecha",
      "Abajo",
      "Izquierda",
      "Los anclajes solo funcionan en capas con posición absoluta o fija",
    ],
  }
  for (const [lang, values] of Object.entries(expected)) {
    const dict = DICT[lang as keyof typeof DICT]
    assert.equal(dict["section.anchor"], values[0], `${lang} section.anchor`)
    assert.equal(dict["anchor.top"], values[1], `${lang} anchor.top`)
    assert.equal(dict["anchor.right"], values[2], `${lang} anchor.right`)
    assert.equal(dict["anchor.bottom"], values[3], `${lang} anchor.bottom`)
    assert.equal(dict["anchor.left"], values[4], `${lang} anchor.left`)
    assert.equal(dict["anchor.notPositioned"], values[5], `${lang} anchor.notPositioned`)
  }
})

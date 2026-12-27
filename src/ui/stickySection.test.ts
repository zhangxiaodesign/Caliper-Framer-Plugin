/**
 * 第 3b 期 BRIEF D:面板 Layer 页的粘性分区(结构层闸门 + 文案)。
 *
 * 面板是 React 组件,行为靠 SlotGrid / SlotCell 复用;这里锁住「摆在哪、
 * 只列 sticky 类 variable、提示条件、关闭显示走库界面线」这几条硬要求。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { SLOTS } from "../core/cssValue.ts"
import { DICT } from "./i18nDict.ts"

const panel = readFileSync(new URL("./CaliperPanel.tsx", import.meta.url), "utf8")
const control = readFileSync(new URL("./StickyControl.tsx", import.meta.url), "utf8")
const cell = readFileSync(new URL("./SlotCell.tsx", import.meta.url), "utf8")
const grid = readFileSync(new URL("./SlotGrid.tsx", import.meta.url), "utf8")

test("D:粘性只有一个「顶部」格子", () => {
  assert.deepEqual(SLOTS.sticky, ["top"])
  assert.match(grid, /property === "sticky"/)
})

test("D:分区放在现有属性分区之后,复用 LayerSection / SlotGrid / SlotCell", () => {
  const radiusSection = panel.indexOf(`["borderRadius", t("section.radius")]`)
  const stickySection = panel.indexOf(`t("section.sticky")`)
  assert.ok(radiusSection >= 0, "现有圆角分区没找到")
  assert.ok(stickySection > radiusSection, "粘性分区必须排在现有属性分区之后")
  assert.match(control, /SlotGrid/)
  assert.match(control, /SlotCell/)
  // 没有 All / Sides,也没有联动芯片 —— 单格属性没有这两个概念
  assert.ok(!control.includes("ModeSeg"))
  assert.ok(!control.includes("LinkChips"))
})

test("D:只列 sticky 类 variable", () => {
  assert.match(panel, /stickyCategoryVariables\(doc\.variables\)/)
})

test("D:absolute / fixed 显示 sticky.notInFlow;祖先裁切显示 sticky.trapped", () => {
  assert.match(control, /stickySectionState\(positions, trapped\)/)
  assert.match(control, /t\("sticky\.notInFlow"\)/)
  assert.match(control, /t\("sticky\.trapped"\)/)
})

test("D:关闭显示库界面线的 lib.value.off", () => {
  assert.match(cell, /props\.property === "sticky" && view\.value === "off"/)
  assert.match(cell, /t\("lib\.value\.off"\)/)
})

test("D:五种语言都有三条新文案(照 BRIEF 表)", () => {
  const expected: Record<string, [string, string, string]> = {
    zh: [
      "粘性",
      "粘性只能用在 Stack 或 Grid 里的图层上，绝对定位和固定定位的不行",
      "上层有图层裁切了滚动（overflow 为 hidden 或 auto），粘性不会生效",
    ],
    en: [
      "Sticky",
      "Sticky only works on layers inside a stack or grid, not on absolute or fixed ones",
      "A parent layer clips scrolling (overflow is hidden or auto), so sticky won’t take effect",
    ],
    fr: [
      "Sticky",
      "Sticky ne fonctionne que sur les calques dans une pile ou une grille, pas en position absolue ou fixe",
      "Un calque parent bloque le défilement (overflow en hidden ou auto) : sticky ne s’appliquera pas",
    ],
    ja: [
      "スティッキー",
      "スティッキーはスタックやグリッド内のレイヤーにだけ使えます。絶対配置・固定配置のレイヤーには使えません",
      "親レイヤーがスクロールを切り取っている（overflow が hidden か auto）ため、スティッキーは効きません",
    ],
    es: [
      "Pegajoso",
      "Pegajoso solo funciona en capas dentro de una pila o cuadrícula, no en posición absoluta o fija",
      "Una capa superior recorta el desplazamiento (overflow en hidden o auto), así que Pegajoso no tendrá efecto",
    ],
  }
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    const dict = DICT[lang] as Record<string, string>
    assert.equal(dict["section.sticky"], expected[lang][0], `${lang} section.sticky`)
    assert.equal(dict["sticky.notInFlow"], expected[lang][1], `${lang} sticky.notInFlow`)
    assert.equal(dict["sticky.trapped"], expected[lang][2], `${lang} sticky.trapped`)
  }
})

test("2'':单列提示复用 hint 样式,和 notInFlow 互斥,不加新按钮 / 新行", () => {
  // 同一位置、同一样式的第三条提示
  assert.match(control, /\{showSingleColumn && <p className="hint">\{t\("sticky\.singleColumn"\)\}<\/p>\}/)
  // 互斥规则走 core 的纯函数,不在组件里另写一遍
  assert.match(control, /stickySingleColumnHint\(notInFlow, singleColumn\)/)
  // 只提示:没有新增按钮 / 开关
  assert.ok(!control.includes("<Button"), "不应新增按钮")
  assert.ok(!/onClick=\{\(\) => onSetRaw\(0\)\}/.test(control), "不应自动关")
  // 面板把每个选中图层的父级布局读数喂给判定
  assert.match(panel, /stickySingleColumnRisk\(\{/)
  assert.match(panel, /parent: snapshot\.stickyParent/)
})

test("2'':五种语言都有单列提示文案", () => {
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    const dict = DICT[lang] as Record<string, string>
    assert.ok((dict["sticky.singleColumn"] ?? "").length > 0, `${lang} sticky.singleColumn`)
  }
})

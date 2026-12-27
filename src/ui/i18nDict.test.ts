/**
 * — 列表连接词按语言走,不许直译英文 and。
 *
 * 状态条实测是纯逗号串 `Bound on Desktop, Tablet, Phone, Desktop XL`,
 * 英文习惯末项前 and;五语言各有各的连接习惯。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { DICT, joinNames } from "./i18nDict.ts"

const BPS = ["Desktop", "Tablet", "Phone", "Desktop XL"]

test("英文列表末项前用 and", () => {
  assert.equal(joinNames("en", BPS), "Desktop, Tablet, Phone and Desktop XL")
  assert.equal(joinNames("en", ["Desktop"]), "Desktop")
})

test("法语末项前用 et,西语用 y", () => {
  assert.equal(joinNames("fr", BPS), "Desktop, Tablet, Phone et Desktop XL")
  assert.equal(joinNames("es", BPS), "Desktop, Tablet, Phone y Desktop XL")
})

test("中文 / 日文用顿号,不加连接词", () => {
  assert.equal(joinNames("zh", BPS), "Desktop、Tablet、Phone、Desktop XL")
  assert.equal(joinNames("ja", BPS), "Desktop、Tablet、Phone、Desktop XL")
  assert.equal(joinNames("zh", ["桌面", "平板"]), "桌面、平板")
})

test("单元素与空列表不加工", () => {
  assert.equal(joinNames("en", []), "")
  assert.equal(joinNames("ja", ["Phone"]), "Phone")
})

// S2:法/日/西的「自动切到 Layer」不应再夹英文 Layer —— 用各自本地词(Calque/レイヤー/Capa)。
test("settings.autoFocusLayer 非英文语言不含裸英文 Layer", () => {
  const zh = DICT["zh"]["settings.autoFocusLayer"]
  const en = DICT["en"]["settings.autoFocusLayer"]
  // 中文应已有本地词,不是「图层页」就是含「图层」;至少不得是英文 Layer
  assert.ok(zh && /图层/.test(zh), `中文自动切层文案应为本地词而非英文,拿到: ${zh}`)
  for (const lang of ["fr", "ja", "es"] as const) {
    const v = DICT[lang]["settings.autoFocusLayer"]
    assert.ok(v, `${lang} 缺 settings.autoFocusLayer 文案`)
    assert.ok(
      !/\bLayer\b/.test(v),
      `${lang} 的自动切层文案夹了英文 Layer,应为本地词(Calque/レイヤー/Capa): ${v}`
    )
  }
  assert.ok(en, "英文应有此文案")
})

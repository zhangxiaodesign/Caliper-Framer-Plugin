/**
 * 绑定成功提示的三种情况。
 *
 * 1 个图层全部成功 → 只说图层名 + 所有断点;
 * 多个图层全部成功 → 图层名 + 还有几个;
 * 有断点上没有这个图层 → 只点名这些断点。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { boundStatus } from "./boundStatus.ts"
import { DICT, type Lang } from "./i18nDict.ts"

const LANGS: Lang[] = ["zh", "en", "fr", "ja", "es"]

/** 和 i18n.tsx 的 t() 一样只做占位符替换(新文案没有单数变体) */
function render(lang: Lang, key: ReturnType<typeof boundStatus>["key"], vars: Record<string, string | number>) {
  let text = DICT[lang][key]
  for (const [name, value] of Object.entries(vars)) {
    text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}

test("绑定提示:单个图层全部成功 → 图层名 + 所有断点", () => {
  const en = boundStatus("en", "Card", 1, [])
  assert.equal(render("en", en.key, en.vars), "Bound to “Card” on all breakpoints")

  const zh = boundStatus("zh", "Card", 1, [])
  assert.equal(render("zh", zh.key, zh.vars), "已绑定到「Card」的所有断点")
})

test("绑定提示:多个图层全部成功 → 图层名 + 还有几个", () => {
  const en = boundStatus("en", "Card", 4, [])
  assert.equal(render("en", en.key, en.vars), "Bound to “Card” and 3 more on all breakpoints")

  const zh = boundStatus("zh", "Card", 4, [])
  assert.equal(render("zh", zh.key, zh.vars), "已绑定到「Card」等 4 个图层的所有断点")
})

test("绑定提示:有断点上没有这个图层 → 只点名这些断点", () => {
  const en = boundStatus("en", "Card", 1, ["Tablet", "Phone"])
  assert.equal(render("en", en.key, en.vars), "Bound to “Card” · not on Tablet and Phone")

  const zh = boundStatus("zh", "Card", 1, ["平板", "手机"])
  assert.equal(render("zh", zh.key, zh.vars), "已绑定到「Card」· 平板、手机 上没有这个图层")

  // 多选且有失败时也只点断点,不再报「还有几个」
  const fr = boundStatus("fr", "Carte", 3, ["Tablette"])
  assert.equal(render("fr", fr.key, fr.vars), "Lié à « Carte » · calque absent sur Tablette")
})

test("绑定提示:五语言三种情况都不留占位符", () => {
  for (const lang of LANGS) {
    for (const s of [
      boundStatus(lang, "Card", 1, []),
      boundStatus(lang, "Card", 3, []),
      boundStatus(lang, "Card", 1, ["Tablet"]),
    ]) {
      const text = render(lang, s.key, s.vars)
      assert.ok(!text.includes("{"), `${lang} ${s.key} 还有未替换的占位符: ${text}`)
      assert.ok(text.includes("Card"), `${lang} ${s.key} 没带图层名: ${text}`)
    }
  }
})

test("绑定提示:byline 五语言都是名词短语,英文是定稿句", () => {
  assert.equal(DICT.en["settings.tagline"], "Agent-ready global variables")
  assert.equal(DICT.zh["settings.tagline"], "Agent 友好的全局变量")
  assert.equal(DICT.fr["settings.tagline"], "Variables globales et accès agent")
  assert.equal(DICT.ja["settings.tagline"], "エージェント連携対応のグローバルバリアブル")
  assert.equal(DICT.es["settings.tagline"], "Variables globales listas para agentes")
})

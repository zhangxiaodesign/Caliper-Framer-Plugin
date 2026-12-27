/**
 * 刻度栏「建议基准」结构闸门。
 *
 * 钉住三件事:
 * · 建议只在**还没设规则**(base === null)时算,已设规则时界面一字不变;
 * · 推荐基准只进 placeholder 和那行灰字说明,**不预填 value** ——
 * 输入框失焦就提交,预填等于「点开再点走」就被设了基准;
 * · 建议文案是五语言齐全的 i18n 键,不是写死的中文。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { DICT } from "./i18nDict.ts"

const bar = readFileSync(fileURLToPath(new URL("./ScaleBar.tsx", import.meta.url)), "utf8")

test("建议基准:只在 base === null 时算推荐", () => {
  assert.match(
    bar,
    /const suggestion = base === null \? suggestScaleBase\(variables\)\.recommended : null/,
    "已设规则时必须不算建议"
  )
  assert.match(bar, /suggestionText \?\? t\("lib\.scale\.empty"\)/, "灰字说明换成建议文案")
})

test("建议基准:推荐值只进 placeholder,输入框 value 仍是 draft(不预填)", () => {
  assert.match(
    bar,
    /placeholder=\{suggestion === null \? undefined : String\(suggestion\.base\)\}/,
    "placeholder 显示推荐基准"
  )
  assert.match(bar, /value=\{draft\}/, "输入框 value 必须是草稿,不是推荐值")
  assert.ok(
    !/value=\{[^}]*suggestion\.base/.test(bar),
    "不许把推荐基准预填进输入框 —— 失焦即提交"
  )
  // 草稿仍按「没有规则就空」初始化,不拿建议当初始值
  assert.match(bar, /useState\(base === null \? "" : String\(base\)\)/)
})

test("建议基准:五语言都有 lib.scale.suggest,占位符齐全", () => {
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    const text = DICT[lang]["lib.scale.suggest"]
    assert.ok(text, `${lang} 缺 lib.scale.suggest`)
    for (const token of ["{base}", "{covered}", "{total}", "{percent}"]) {
      assert.ok(text.includes(token), `${lang} 的文案缺 ${token}`)
    }
  }
})

/**
 * — 命名闸门:产品词从 `token` 全面改名成 `variable` 之后,
 * 不许再回流。
 *
 * 判定:
 * 1. 读 ui/i18nDict.ts 里五个语言块的全部字符串**值**(不是 key),
 * 命中 `/token/i` 或 `トークン` → 违规;
 * 2. 豁免清单必须为空 —— 全改之后 i18n 的值里不该再有任何 token;
 * 3. i18n 的 **key 名**里也不许出现 token(tsc 抓不到字符串 key 的错,
 * 改 key 必须同步改所有 t("…") 调用点,这条闸门兜底)。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { DICT, ONE, type Lang } from "./ui/i18nDict.ts"
import { STORAGE_KEYS } from "./core/types.ts"

const LANGS: Lang[] = ["zh", "en", "fr", "ja", "es"]

/** 豁免清单 —— 🔴 必须是空的。改不动的地方不许塞进来,先报出来。 */
const VALUE_EXEMPT: ReadonlyArray<{ lang: Lang; key: string; value: string; reason: string }> = []

/** 命中的违规项 —— 失败信息给「语言 · key · 值」 */
interface Violation {
  lang: Lang
  key: string
  value: string
  scope: "dict" | "one"
}

function collectValueViolations(): Violation[] {
  const out: Violation[] = []
  const check = (lang: Lang, key: string, value: string, scope: "dict" | "one") => {
    if (/token/i.test(value) || value.includes("トークン")) {
      const exempt = VALUE_EXEMPT.find(
        e => e.lang === lang && e.key === key && e.value === value
      )
      if (!exempt) out.push({ lang, key, value, scope })
    }
  }

  for (const lang of LANGS) {
    for (const [key, value] of Object.entries(DICT[lang])) {
      check(lang, key, value, "dict")
    }
    for (const [key, value] of Object.entries(ONE[lang] ?? {})) {
      check(lang, key, value, "one")
    }
  }
  return out
}

test("命名闸门:i18n 的值里不许再出现 token / トークン", () => {
  const violations = collectValueViolations()
  assert.deepEqual(
    violations,
    [],
    "i18n 的值已全面改名(token → variable / 变量 / バリアブル),不许再出现产品词 token。\n" +
      violations.map(v => `  ${v.lang} · ${v.key} · ${v.value} (${v.scope})`).join("\n")
  )
})

test("命名闸门:豁免清单必须为空", () => {
  assert.deepEqual(
    VALUE_EXEMPT,
    [],
    "豁免清单是空的 —— 全改之后 i18n 的值里不该再有任何 token。改不动的地方不要往豁免里塞,先在回报里报出来。"
  )
})

test("命名闸门:i18n 的 key 名里不许出现 token", () => {
  const bad: string[] = []
  for (const [key] of Object.entries(DICT.zh)) {
    if (/token/i.test(key)) bad.push(key)
  }
  assert.deepEqual(
    bad,
    [],
    "i18n 的 key 名已改(library.tokens → library.variables 等),不许再回流。\n" +
      bad.map(k => `  ${k}`).join("\n")
  )
})

test("命名闸门:存储键里不许出现 token", () => {
  for (const [k, v] of Object.entries(STORAGE_KEYS)) {
    assert.ok(!/token/i.test(v), `STORAGE_KEYS.${k} = "${v}" —— 产品词 token 已改名成 variable,存储键同样不许残留`)
  }
})

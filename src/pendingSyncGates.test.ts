/**
 * 路线图 B3 —— 待同步数 / 清单的源码闸门(不需要浏览器)。
 *
 * 测的是「代码长什么样」,不是用户看到什么:
 * - 页面同步只清页面那颗,Sync site 那颗只由全站同步清;
 * - 自动同步当前页也只算页面那颗;
 * - 数字来自纯函数 changedVariables(不是又一份手写状态);
 * - 底栏没有多出新按钮。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { DICT } from "./ui/i18nDict.ts"

const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8")

/** 取一段代码:从 from 到下一个 to(找不到就抛) */
function slice(from: string, to: string): string {
  const start = app.indexOf(from)
  assert.ok(start >= 0, `找不到起点:${from}`)
  const end = app.indexOf(to, start)
  assert.ok(end > start, `找不到终点:${to}`)
  return app.slice(start, end)
}

test("页面同步不清 Sync site 的标记 —— setSiteBaseline 只在全站分支里", () => {
  assert.ok(!/\bsetPending\(/.test(app), "全局 pending 标记已删,不许再用 setPending")
  // 唯一能碰全站基线的入口:sync() 里 scope === "all-pages" 那一行
  const writes = app.match(/setSiteBaseline\(/g) ?? []
  assert.equal(writes.length, 1, "setSiteBaseline 只许在 sync() 的全站分支里写一次")
  assert.match(
    app,
    /if \(scope === "all-pages"\) setSiteBaseline\(doc\)/,
    "全站基线必须在 scope === \"all-pages\" 的守卫里"
  )
})

test("全站同步两颗都清,页面同步只清页面那颗", () => {
  const sync = slice("const sync = useCallback(", "const requestSync = useCallback(")
  assert.match(sync, /setPageBaseline\(doc\)/, "sync() 成功要清页面那颗")
  assert.ok(
    sync.indexOf("setPageBaseline(doc)") < sync.indexOf("if (scope === \"all-pages\")"),
    "先清页面那颗,再按 scope 清全站那颗"
  )
})

test("自动同步当前页只更新页面那颗", () => {
  const auto = slice("const autoSyncing = useRef(false)", "const sync = useCallback(")
  // P3 后多一个定向输入位(经 ref 读最新定向)—— 作用域和基线更新不变
  assert.match(
    auto,
    /await runSync\(doc, "current-page", \(\) => \{\}, undefined, undefined, targetingRef\.current\.page\)[\s\S]*setPageBaseline\(doc\)/
  )
  assert.ok(!auto.includes("setSiteBaseline"), "自动同步当前页不许清全站标记")
})

test("Sync site 的数字来自 changedVariables,0 显示勾、null 显示点", () => {
  assert.match(app, /changedVariables\(siteBaseline, tf\.doc\)/)
  assert.match(app, /const siteCount = siteChanges === null \? null : siteChanges\.length/)
  const site = slice("className=\"framer-button-primary btn-center\"", "</footer>")
  assert.match(site, /<SitePendingMark count=\{siteCount\} \/>/, "状态位必须接上现算的待同步数")

  const mark = slice("function SitePendingMark(", "function Shell()")
  assert.match(mark, /count === null\) return <span className="sync-state pending"/)
  assert.match(mark, /count === 0[\s\S]*?className="sync-state done"[\s\S]*?<IconDone/, "0 个显示勾")
  assert.match(mark, /className="sync-state count"[\s\S]*?\{count\}/, "非 0 显示数字本身")
})

test("Sync site 的 title 在现有提示后面接一行待同步清单", () => {
  assert.match(app, /t\("toolbar\.syncAllHint"\)\}\\n\$\{sitePendingTitle\}/)
  assert.match(app, /pendingChangeNames\(siteChanges\)/)
  assert.match(app, /joinNames\(lang, names\)/, "名字连接词要按语言走 joinNames")
})

test("底栏没有新按钮 —— 仍是覆盖率芯片 + 同步本页 + 同步全站", () => {
  const footer = slice("<footer ref={toolbarRef}", "</footer>")
  assert.equal((footer.match(/<button/g) ?? []).length, 3, "底栏只许有 3 个 button")
})

test("五语言都有待同步两条文案,且带占位符", () => {
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    assert.match(DICT[lang]["toolbar.pending"], /\{names\}/, `${lang} 缺 {names}`)
    assert.match(DICT[lang]["toolbar.pendingMore"], /\{names\}/, `${lang} 缺 {names}`)
    assert.match(DICT[lang]["toolbar.pendingMore"], /\{rest\}/, `${lang} 缺 {rest}`)
  }
})

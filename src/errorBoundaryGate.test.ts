/**
 * — 崩溃兜底的结构闸门。
 *
 * 照 [操作规范 ](../../) 的极性:**扫真实结构 · 默认必须合规**,
 * 不是「记得别删」。锁死两条不变式:
 *
 * 1. `<Shell>` 必须被 `<ErrorBoundary>` 包住 —— 否则渲染期异常又是白屏
 * 2. `<ErrorBoundary>` 必须在 `<I18nProvider>` **里面** —— 崩溃屏要 `t()`,
 * 包反了 fallback 拿不到 context,崩溃屏自己就会崩(在崩溃路径上二次崩溃
 * 是最难查的一类,因为它只在已经出事的时候才出现)
 *
 * 为什么值得上闸门:边界平时是**完全透明**的(正常渲染时 render 直接返回 children),
 * 删掉它测试不会红、界面不会变、开发时也看不出来 —— 只有真出事那一刻才知道没了。
 * 这正是「删了没人发现」的那类东西,必须由闸门守着。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const APP = fileURLToPath(new URL("./App.tsx", import.meta.url))

/** JSX 元素的标签名(`<Foo>` / `<Foo />` 都取 "Foo") */
function tagName(node: ts.Node): string | null {
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText()
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText()
  return null
}

/** 从 root 往下找 tag,返回「从 root 到它」路过的全部标签名(含自己) */
function pathTo(root: ts.Node, tag: string, trail: string[] = []): string[] | null {
  const name = tagName(root)
  const here = name ? [...trail, name] : trail
  if (name === tag) return here
  let found: string[] | null = null
  ts.forEachChild(root, child => {
    if (found) return
    found = pathTo(child, tag, here)
  })
  return found
}

test("Shell 必须被 ErrorBoundary 包住,且 ErrorBoundary 在 I18nProvider 里面", () => {
  const src = readFileSync(APP, "utf8")
  const sf = ts.createSourceFile(APP, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

  let appFn: ts.Node | null = null
  const findApp = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "App") appFn = node
    ts.forEachChild(node, findApp)
  }
  findApp(sf)
  assert.ok(appFn, "App.tsx 里找不到 `function App` —— 闸门失去了扫描对象,先修闸门再改结构")

  const trail = pathTo(appFn!, "Shell")
  assert.ok(
    trail,
    "App() 的 JSX 里找不到 <Shell> —— 结构变了,这条闸门要跟着改(别直接删)"
  )

  assert.ok(
    trail!.includes("ErrorBoundary"),
    `<Shell> 没有被 <ErrorBoundary> 包住(实际路径:${trail!.join(" > ")})\n` +
      "→ 渲染期一抛异常,整个面板就是白的:没有文字、没有按钮、也没有任何上报。\n" +
      "→ 插件没有审核也没有灰度,第一批用户碰到的白屏就是最终印象。"
  )

  const i18n = trail!.indexOf("I18nProvider")
  const boundary = trail!.indexOf("ErrorBoundary")
  assert.ok(
    i18n >= 0 && i18n < boundary,
    `<ErrorBoundary> 必须在 <I18nProvider> 里面(实际路径:${trail!.join(" > ")})\n` +
      "→ 崩溃屏要 t();包反了 fallback 拿不到 i18n context,崩溃屏自己就会崩。\n" +
      "→ 在崩溃路径上二次崩溃是最难查的一类 —— 它只在已经出事的时候才出现。"
  )
})

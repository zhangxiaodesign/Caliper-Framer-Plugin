/**
 * — 控件裸标签自动闸门(不需要浏览器)。
 *
 * framer.css 对 input/button/textarea/select 有两条强制布局规则
 * (width:134px/100% · flex-shrink:0 · height:30px · justify-content:center),
 * 在 300px 插件里必然挤爆,居中 + overflow:hidden 还会把文字裁没。
 * 前六次溢出都是「用户打开插件才发现」,靠记性没用 ——
 * 这条扫描把「忘了想布局」变成测试就过不去,新控件长在哪个子树下都拦得住。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import ts from "typescript"

const SRC = fileURLToPath(new URL(".", import.meta.url))
const TAGS = new Set(["button", "select", "input", "textarea"])

function collectFiles(dir: string, out: string[]): void {
  for (const ent of readdirSync(dir)) {
    const p = join(dir, ent)
    const st = statSync(p)
    if (st.isDirectory()) collectFiles(p, out)
    else if (/\.(tsx|ts)$/.test(p) && !p.endsWith(".test.ts")) out.push(p)
  }
}

test("控件裸标签闸门:src/ 下所有 <button>/<select>/<input>/<textarea> 必须带 className", () => {
  const files: string[] = []
  collectFiles(SRC, files)

  const bare: string[] = []
  for (const file of files) {
    const src = readFileSync(file, "utf8")
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText(sf)
        if (TAGS.has(name)) {
          const hasClassName = node.attributes.properties.some(
            a => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === "className"
          )
          if (!hasClassName) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
            bare.push(`${file.replace(SRC, "src/")}:${line + 1} <${name}>`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(
    bare,
    [],
    "裸控件标签会被 framer.css 的 width:100%/134px + justify-content:center 撑满/裁掉,必须显式声明这个控件是什么形状(className)。\n" +
      bare.map(b => `  ${b}`).join("\n")
  )
})

test("复合内容按钮闸门:.onboard-card 必须显式声明 height", () => {
  const cssUrl = new URL("./App.css", import.meta.url)
  const css = readFileSync(fileURLToPath(cssUrl), "utf8")
  const block = css.match(/\.onboard-card\s*\{([^}]*)\}/s)
  assert.ok(block, ".onboard-card 规则未找到")
  assert.match(
    block[1],
    /height:/,
    ".onboard-card 是复合内容按钮,必须显式写 height:auto,否则基线 height:22px 会把它压扁并裁光内容"
  )
})

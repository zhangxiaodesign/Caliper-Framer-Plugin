/**
 * 0.1 —— Reset 弹窗结构闸门。
 *
 * 用户实测(2026-08-15,V0.29):点 Reset 先「闪一圈全站」再弹窗 ——
 * requestReset 在 setResetDialog 之前 await 了 countBindingsAcrossSite,
 * 计数扫描发生在用户确认之前;而且扫描抛错时走 catch,弹窗根本不出现。
 *
 * 闸门:
 * 1. requestReset 里 setResetDialog(...) 之前不许有任何 await —— 弹窗立刻出现
 * 2. 弹窗正文 key(reset.clearBindingsBody / reset.everythingBody)不含 {n} / {p}
 * 3. 两个按钮都有确认、没有 Don't ask again(无 dontAskAgain 字样、无新增 prefs 键)
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const settings = readFileSync(fileURLToPath(new URL("./SettingsPanel.tsx", import.meta.url)), "utf8")
const i18n = readFileSync(fileURLToPath(new URL("./i18nDict.ts", import.meta.url)), "utf8")
const prefs = readFileSync(fileURLToPath(new URL("./prefs.ts", import.meta.url)), "utf8")

function functionBody(name: string, src: string): string {
  const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let body = ""
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.some(d => ts.isIdentifier(d.name))
    ) {
      const decl = node.declarationList.declarations[0]
      if ((decl.name as ts.Identifier).text === "requestReset") {
        const init = decl.initializer
        if (init && ts.isArrowFunction(init) && ts.isBlock(init.body)) {
          body = init.body.getText(sf)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return body
}

test("0.1:requestReset 里 setResetDialog 之前没有任何 await —— 弹窗立刻出现", () => {
  const body = functionBody("SettingsPanel.tsx", settings)
  assert.ok(body.length > 0, "requestReset 没找到 —— 是不是被改名了?")

  const dialogIdx = body.indexOf("setResetDialog(")
  assert.ok(dialogIdx >= 0, "requestReset 里必须有 setResetDialog(...)")

  const before = body.slice(0, dialogIdx)
  assert.ok(
    !before.includes("await"),
    "setResetDialog(...) 之前不许有任何 await —— 前置扫描(如 countBindingsAcrossSite)会先闪一圈全站,而且抛错时弹窗根本不出现"
  )
  assert.ok(
    !body.includes("countBindingsAcrossSite"),
    "requestReset 不许再调 countBindingsAcrossSite"
  )
})

test("0.1b:弹窗正文 key 不含精确数字占位符 {n} / {p}", () => {
  for (const key of ["reset.clearBindingsBody", "reset.everythingBody"]) {
    const lines = i18n.split("\n")
    const line = lines.find(l => l.includes(`"${key}"`))
    assert.ok(line, `${key} 没找到`)
    assert.ok(
      !line.includes("{n}") && !line.includes("{p}"),
      `${key} 的正文不许带 {n} / {p} 占位符 —— 弹窗要立刻出现,不能等计数`
    )
  }
})

test("0.1c:两个 Reset 按钮都有确认、没有 Don't ask again、没有新增 prefs 键", () => {
  // 两个按钮都走 requestReset(确认弹窗),而不是直接跑
  const resetButtons = settings.match(/className="btn-center danger reset-button"/g) ?? []
  assert.equal(resetButtons.length, 2, "Reset 节应该正好两个破坏性按钮")
  assert.ok(settings.includes("requestReset(\"clearBindings\")"), "清除绑定按钮必须弹确认")
  assert.ok(settings.includes("requestReset(\"everything\")"), "重置一切按钮必须弹确认")

  // 用户明确要求:每次都一定要问,不加 Don't ask again
  assert.ok(
    !/dontAskAgain/i.test(settings),
    "Reset 确认不许加 Don't ask again(用户明确要求每次都要问)"
  )
  // 也不许新增 localStorage 键(Reset 不该进 Confirmations 一节,不该可跳过)
  assert.ok(
    !/caliper\.reset/i.test(prefs),
    "Reset 确认不许新增 prefs 键 —— 加了开关就变成可跳过的确认"
  )
})

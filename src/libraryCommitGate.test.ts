/**
 * 结构闸门:库写入被体积闸门拒绝时,调用方必须知道,并且在改画布之前停下。
 *
 * 1. 体积闸门只有一个实现:`commitWithSizeGate` 只允许在 storage/librarySize.ts 定义、
 * 在 ui/useCaliper.ts 的 `commit` 里调用。
 * 2. 下面这些函数的返回值表示「库里真的建成 / 写成了没有」。正式代码里调用它们时,
 * 返回值不许被丢掉(裸的 `await f(...)` 语句,或者 `void f(...)`)——
 * 丢掉就意味着被拒之后还会接着往下走(写 presetId、绑图层、报「已创建」)。
 * 确实不依赖结果的调用点登记在 DISCARD_OK 里,并写明理由。
 *
 * 用 TypeScript AST 判断「返回值有没有被用」,不靠正则猜。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const SRC = fileURLToPath(new URL(".", import.meta.url))

/** 返回值 = 「库写成了没有」的函数 */
const RESULT_MATTERS = new Set([
  "commit",
  "addVariable",
  "createVariableById",
  "reconnectVariable",
  "createPreset",
  "createPresetById",
  "createVariableFromValue",
  "importDocument",
])

/** 「文件 · 函数名」→ 允许丢弃返回值的理由 */
const DISCARD_OK: Record<string, string> = {
  "ui/CaliperPanel.tsx · createPreset":
    "命名行提交后立即收起(撞名对话要接管界面);被拒时 commit 已 notify + 状态栏提示,且没有画布写入依赖这个结果",
}

function productionFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...productionFiles(full))
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

function calleeName(call: ts.CallExpression): string | null {
  const e = call.expression
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return null
}

/** 往上穿过 await / 括号,落在表达式语句或 void 上 = 返回值被丢掉了 */
function isDiscarded(call: ts.CallExpression): boolean {
  let node: ts.Node = call
  while (ts.isAwaitExpression(node.parent) || ts.isParenthesizedExpression(node.parent)) node = node.parent
  return ts.isExpressionStatement(node.parent) || ts.isVoidExpression(node.parent)
}

interface Finding {
  file: string
  name: string
  line: number
}

function scan(): { discarded: Finding[]; gateCalls: Finding[] } {
  const discarded: Finding[] = []
  const gateCalls: Finding[] = []
  for (const full of productionFiles(SRC)) {
    const file = relative(SRC, full)
    const text = readFileSync(full, "utf8")
    const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, full.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const name = calleeName(node)
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
        if (name === "commitWithSizeGate") gateCalls.push({ file, name, line })
        if (name && RESULT_MATTERS.has(name) && isDiscarded(node)) discarded.push({ file, name, line })
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return { discarded, gateCalls }
}

test("体积闸门只有一个实现,只在 useCaliper 的 commit 里调用", () => {
  const { gateCalls } = scan()
  assert.deepEqual(
    gateCalls.map(c => c.file),
    ["ui/useCaliper.ts"],
    "commitWithSizeGate 只许在 ui/useCaliper.ts 调用一次(别处另写一份闸门就会绕开它)"
  )
})

test("「库写成了没有」的返回值不许被丢掉", () => {
  const { discarded } = scan()
  const offenders = discarded
    .filter(f => !(`${f.file} · ${f.name}` in DISCARD_OK))
    .map(f => `${f.file}:${f.line} · ${f.name}`)
  assert.deepEqual(
    offenders,
    [],
    "这些调用丢掉了返回值 —— 被体积闸门拒绝后还会接着往下走(改画布 / 报成功)。" +
      "要么检查返回值并停下,要么登记进 DISCARD_OK 并写明理由:\n" +
      offenders.join("\n")
  )
})

test("DISCARD_OK 里的每一项都还在用(过时的豁免要删掉)", () => {
  const { discarded } = scan()
  const live = new Set(discarded.map(f => `${f.file} · ${f.name}`))
  for (const key of Object.keys(DISCARD_OK)) assert.ok(live.has(key), `豁免已过时:${key}`)
})

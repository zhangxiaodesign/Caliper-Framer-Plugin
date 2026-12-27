/**
 * 结构与行为闸门(纯静态 + 纯函数断言):
 *
 * 闸门 A:正式代码里,受保护的 code-file / node 操作只允许出现在 framerAdapter.ts;
 * `removeCodeFile` / `renameCodeFile` / CodeFile 上的 `.rename(` / `.remove(` 零命中。
 * 闸门 B:动作表的每一项都断言它需要的权限集合;useCaliper 里每个会写盘的
 * useCallback 必须要么在动作表里(且函数体真的查了权限),要么在豁免名单里
 * (豁免名单必须精确匹配,新增写路径不登记就会红)。
 * 闸门 C:正式 JSX 里不许把 `.id` 当文字渲染(`key=` / `value=` 这类属性除外)——
 * 随机短码不许上界面。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

import {
  ACTIONS,
  WRITE_HANDLER_ACTIONS,
  WRITE_HANDLER_EXEMPTIONS,
  isAllowed,
  isReadOnlyProject,
  permissionReason,
  requiredProtected,
  type ActionId,
  type PermissionChecks,
} from "./core/permissions.ts"

const SRC = fileURLToPath(new URL(".", import.meta.url))
const read = (relative: string) => readFileSync(join(SRC, relative), "utf8")

const ALLOWED: PermissionChecks = {
  createCodeFile: true,
  setFileContent: true,
  setAttributes: true,
  setPluginData: true,
}
const NONE: PermissionChecks = {
  createCodeFile: false,
  setFileContent: false,
  setAttributes: false,
  setPluginData: false,
}

/** 正式代码文件 —— 排除 DEV 专用探针 / fixture / 测试。 */
function productionFiles(dir = SRC): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...productionFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name)) {
      const rel = full.slice(SRC.length)
      if (/\.test\.tsx?$/.test(entry.name)) continue
      if (/(^|\/)(probes\.ts|ProbePanel\.tsx|fixture[A-Za-z]*\.ts)$/.test(rel)) continue
      out.push(full)
    }
  }
  return out
}

// ── 闸门 A ────────────────────────────────────────────────────

test("闸门 A:受保护操作只允许出现在 framerAdapter.ts", () => {
  const forbidden = ["setFileContent(", "createCodeFile(", "setPluginData(", "setAttributes("]
  const offenders: string[] = []
  for (const file of productionFiles()) {
    const rel = file.slice(SRC.length)
    if (rel === "adapters/framerAdapter.ts") continue
    const source = readFileSync(file, "utf8")
    for (const needle of forbidden) {
      if (source.includes(needle)) offenders.push(`${rel}: ${needle}`)
    }
  }
  assert.deepEqual(offenders, [], `受保护操作只能出现在 framerAdapter.ts,实际:\n${offenders.join("\n")}`)
})

test("闸门 A:removeCodeFile / renameCodeFile / CodeFile 上的 .rename( 零命中", () => {
  const needles = ["removeCodeFile", "renameCodeFile", ".rename("]
  const offenders: string[] = []
  for (const file of productionFiles()) {
    const rel = file.slice(SRC.length)
    const source = readFileSync(file, "utf8")
    for (const needle of needles) {
      if (source.includes(needle)) offenders.push(`${rel}: ${needle}`)
    }
  }
  assert.deepEqual(offenders, [])
})

// ── 闸门 B ────────────────────────────────────────────────────

test("闸门 B:动作表的每一项都断言它需要的权限集合", () => {
  // 库文件存在 → 用 setFileContent;不存在 → 用 createCodeFile
  for (const action of Object.keys(ACTIONS) as ActionId[]) {
    const needs = ACTIONS[action]
    const exists = requiredProtected(action, true)
    const missing = requiredProtected(action, false)
    if (needs.library) {
      assert.ok(exists.includes("CodeFile.setFileContent"), `${action} 库写需要 setFileContent`)
      assert.ok(missing.includes("createCodeFile"), `${action} 建库需要 createCodeFile`)
    }
    if (needs.canvas) {
      assert.ok(exists.includes("Node.setPluginData"), `${action} 画布写需要 setPluginData`)
      assert.ok(exists.includes("Node.setAttributes"), `${action} 画布写需要 setAttributes`)
    }
    if (!needs.library) {
      assert.ok(!exists.includes("CodeFile.setFileContent"), `${action} 不该需要库权限`)
    }
  }
})

test("闸门 B:isAllowed / permissionReason / isReadOnlyProject 与权限集合一致", () => {
  for (const action of Object.keys(ACTIONS) as ActionId[]) {
    assert.equal(isAllowed(action, true, ALLOWED), true, `${action} 全权限时应当允许`)
    assert.equal(isAllowed(action, true, NONE), false, `${action} 无权限时应当禁止`)
    assert.equal(permissionReason(action, true, ALLOWED), null)
  }
  // 只有库权限 → 库动作可以,画布动作不行
  const libraryOnly: PermissionChecks = {
    createCodeFile: true,
    setFileContent: true,
    setAttributes: false,
    setPluginData: false,
  }
  assert.equal(isAllowed("library.createVariable", true, libraryOnly), true)
  assert.equal(isAllowed("canvas.setBinding", true, libraryOnly), false)
  assert.equal(permissionReason("canvas.setBinding", true, libraryOnly), "perm.needCanvas")
  assert.equal(isReadOnlyProject(true, NONE), true)
  assert.equal(isReadOnlyProject(true, ALLOWED), false)
  assert.equal(isReadOnlyProject(true, libraryOnly), false)
})

/** 从 useCaliper 源里抽出所有 useCallback 处理函数体 */
function useCaliperHandlers(): Map<string, string> {
  const source = read("ui/useCaliper.ts")
  const matches = [...source.matchAll(/const\s+(\w+)\s*=\s*useCallback\(/g)]
  const out = new Map<string, string>()
  matches.forEach((m, i) => {
    const start = m.index ?? 0
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? source.length) : source.length
    out.set(m[1], source.slice(start, end))
  })
  return out
}

const WRITE_CALL_RE = /commit\(|writeNodeData\(|writeNode\(|writeBindings\(/

test("闸门 B:每个会写盘的 useCallback 都在动作表或豁免名单里", () => {
  const handlers = useCaliperHandlers()
  const writeHandlers = [...handlers.entries()]
    .filter(([, body]) => WRITE_CALL_RE.test(body))
    .map(([name]) => name)
    .sort()

  const registered = new Set([...Object.keys(WRITE_HANDLER_ACTIONS), ...Object.keys(WRITE_HANDLER_EXEMPTIONS)])
  const unregistered = writeHandlers.filter(name => !registered.has(name))
  assert.deepEqual(
    unregistered,
    [],
    `新增写路径必须登记进 WRITE_HANDLER_ACTIONS 或 WRITE_HANDLER_EXEMPTIONS:\n${unregistered.join("\n")}`
  )
})

test("闸门 B:动作表里的每个处理函数都真的调用了 ensureAllowed(执行时再查一次)", () => {
  const handlers = useCaliperHandlers()
  const missing: string[] = []
  for (const [name, action] of Object.entries(WRITE_HANDLER_ACTIONS)) {
    const body = handlers.get(name)
    if (!body) {
      missing.push(`${name}(函数不存在)`)
      continue
    }
    if (!body.includes(`ensureAllowed("${action}")`)) {
      missing.push(`${name} → 缺 ensureAllowed("${action}")`)
    }
  }
  assert.deepEqual(missing, [])
})

test("闸门 B:豁免名单精确匹配 —— 不允许多余的豁免", () => {
  const handlers = useCaliperHandlers()
  const referenced = ["refreshBreakpoints", "createVariableById", "reconnectVariable", "applyExternalCodeFiles"]
  assert.deepEqual(Object.keys(WRITE_HANDLER_EXEMPTIONS).sort(), [...referenced].sort())
  for (const name of referenced) {
    assert.ok(handlers.has(name), `${name} 必须是 useCaliper 里的真实处理函数`)
  }
})

// ── 闸门 B(App / ui 扩大,)────────────────────────────────
//
// 的闸门只扫 useCaliper 的 useCallback,漏掉了 App 经过 service 层的写入口
// (runSync / adoptEntry / writeBindings)。这里把范围扩到 App.tsx 和所有 ui/*.tsx:
// 凡是 hook 体里出现写调用,就必须出现 ensureAllowed( 或 can(,或在豁免名单里。

/** 写调用 —— 经过 service 层的也算 */
const EXTENDED_WRITE_RE = /runSync\(|adoptEntry\(|writeBindings\(|writeNodeData\(|writeNode\(|commit\(|forceWrite\(/

/** 从任意 .tsx / .ts 源里抽出 useCallback / useEffect 的「名字 + 函数体 + 行号」 */
function extractHookBodies(
  source: string,
  fileName: string
): { name: string; body: string; line: number }[] {
  const markers = [...source.matchAll(/useCallback\(|useEffect\(/g)]
  return markers.map((m, i) => {
    const start = m.index ?? 0
    const end = i + 1 < markers.length ? (markers[i + 1].index ?? source.length) : source.length
    const before = source.slice(Math.max(0, start - 240), start)
    const nameMatch = /const\s+(\w+)\s*=\s*$/.exec(before)
    const line = source.slice(0, start).split("\n").length
    const name = nameMatch ? nameMatch[1] : `${fileName}:${m[0] === "useEffect(" ? "useEffect" : "useCallback"}@${line}`
    return { name, body: source.slice(start, end), line }
  })
}

test("闸门 B(App/ui 扩大):写调用所在的 hook 必须查权限或在豁免名单里", () => {
  const targets = productionFiles()
    .filter(f => {
      const rel = f.slice(SRC.length)
      if (rel === "App.tsx") return true
      if (rel === "ui/useCaliper.ts") return true
      return /^ui\/[^/]+\.tsx$/.test(rel)
    })
    .filter(f => !f.endsWith(".test.ts"))

  const offenders: string[] = []
  for (const file of targets) {
    const rel = file.slice(SRC.length)
    const source = readFileSync(file, "utf8")
    for (const hook of extractHookBodies(source, rel)) {
      if (!EXTENDED_WRITE_RE.test(hook.body)) continue
      if (hook.body.includes("ensureAllowed(") || hook.body.includes("can(")) continue
      if (hook.name in WRITE_HANDLER_EXEMPTIONS) continue
      offenders.push(`${rel}:${hook.line} ${hook.name}`)
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `App / ui 里的写路径必须在函数体里查权限(ensureAllowed / can)或登记豁免:\n${offenders.join("\n")}`
  )
})

// ── 闸门 C:.id 不许当文字渲染 ─────────────────────────────────

test("闸门 C:正式 JSX 里不许把 .id 当文字渲染", () => {
  const offenders: string[] = []
  for (const file of productionFiles()) {
    if (!file.endsWith(".tsx")) continue
    const rel = file.slice(SRC.length)
    const source = readFileSync(file, "utf8")
    const ast = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node): void => {
      if (ts.isJsxExpression(node) && node.expression) {
        // 属性里的表达式(`key={x.id}` / `value={x.id}`)允许 —— 只是键/值,不是可见文字
        const parent = node.parent
        if (!parent || !ts.isJsxAttribute(parent)) {
          const expr = node.expression
          if (
            ts.isPropertyAccessExpression(expr) &&
            expr.name.text === "id" &&
            ts.isIdentifier(expr.expression)
          ) {
            const { line } = ast.getLineAndCharacterOfPosition(expr.getStart(ast))
            offenders.push(`${rel}:${line + 1} → <...>{${expr.getText(ast)}}</...>`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  assert.deepEqual(offenders, [], `随机短码 id 不许上界面:\n${offenders.join("\n")}`)
})

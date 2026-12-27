/**
 * 操作规范 —— Markdown 相对链接完整性闸门。
 *
 * 归档必然制造断链(每轮 git mv 进 archive/ 都让 `../` 深一级),上一轮写规格方
 * 扫出 367 条存量、一次性清零;这一道闸门让它不再滚雪球。
 *
 * 判据(照 「扫全部 · 默认必须合规 · 豁免要写理由」):
 * - 扫全仓 `*.md` 的 Markdown 相对链接 `](target)`,跳过 http(s): 和 # 锚点
 * - 目标去掉 #fragment 后按「相对于该 md 文件所在目录」解析,文件不存在即报红
 * - 🔴 扫之前先剥掉行内代码和围栏代码块 —— 文档在「讲怎么写链接」时必然踩到链接语法
 * - 🔴 只判「像路径的目标」:含 `/` 或以 .md / .ts / .tsx / .css / .sh / .json / .png 结尾;
 * 正文里 `]` 后面正好跟括号(`](...)`、`](3×3 格)`)不算路径
 * - ⛔ 没有豁免名单 —— 存量已清零,新增断链一定是刚写错的
 * - `node_modules` / `.git` / `dist` 不扫
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join, resolve } from "node:path"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))

const SKIP_DIRS = new Set(["node_modules", ".git", "dist"])

function collectMd(dir: string, out: string[]): void {
  for (const ent of readdirSync(dir)) {
    if (SKIP_DIRS.has(ent)) continue
    const p = join(dir, ent)
    const st = statSync(p)
    if (st.isDirectory()) collectMd(p, out)
    else if (st.isFile() && p.endsWith(".md")) out.push(p)
  }
}

/** 剥掉围栏代码块(``` 或 ~~~)—— 按行数 fence 开关,不依赖正则闭合 */
function stripFenced(src: string): string {
  const lines = src.split("\n")
  const out: string[] = []
  let inFence = false
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence) out.push(line)
  }
  return out.join("\n")
}

/** 是否「像路径的目标」:含 `/`,或以这几种扩展名结尾 */
function isPathLike(target: string): boolean {
  if (target.includes("/")) return true
  return /\.(md|ts|tsx|css|sh|json|png)$/i.test(target)
}

test("操作规范 全仓 md 的相对链接都指向存在的文件", () => {
  const files: string[] = []
  collectMd(ROOT, files)

  const violations: string[] = []
  const linkRe = /\]\(([^)]+)\)/g

  for (const file of files) {
    const src = readFileSync(file, "utf8")
    // 🔴 先剥代码 —— 讲链接语法本身的地方不算链接
    const body = stripFenced(src).replace(/`[^`\n]*`/g, "")

    let m: RegExpExecArray | null
    linkRe.lastIndex = 0
    while ((m = linkRe.exec(body)) !== null) {
      const target = m[1].trim()
      // 外部链接和锚点不管
      if (/^(https?:|#)/i.test(target)) continue
      if (!isPathLike(target)) continue

      // 去掉 #fragment;query 不处理(仓库内链接不带 ?)
      const path = target.split("#")[0]
      const resolved = resolve(dirname(file), path)
      if (!existsSync(resolved)) {
        violations.push(`${file.replace(ROOT, "")} → ${target}`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    "Markdown 相对链接指向了不存在的文件(操作规范 )—— 归档后 `../` 会深一级," +
      "必须用 archive-round.sh 重写或手工改。完整清单:\n" +
      violations.map(v => `  ${v}`).join("\n")
  )
})

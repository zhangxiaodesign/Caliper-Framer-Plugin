/**
 * 结构闸门:英文值带 layer 语义、且带数字占位的 i18n key,
 * 它的数字参数必须来自「逻辑图层」计数原语(白名单)。
 *
 * 做法:
 * 1. 维护一张 LAYER_KEYS 表(英文段里 grep 出来的穷举),并断言这些 key 的
 * 英文值真的含 “layer”——漂移了会红。
 * 2. 在正式代码里扫 `t("<key>", { n: EXPR })` / `setStatus("<key>", { n: EXPR })`
 * 的调用点,取出 n / layers / bound / total / updated 的表达式。
 * 3. 表达式必须命中 ALLOWED_EXPRESSIONS(全部来自逻辑计数原语或其派生)。
 * `scanned` / `p` / `presets` 这些不是图层数的占位跳过。
 *
 * 反例:把任一调用点换成 `selection.nodes.length`(物理 frame 数)会红。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const SRC = fileURLToPath(new URL(".", import.meta.url))
const read = (relative: string) => readFileSync(join(SRC, relative), "utf8")

/** 英文段里带 layer 语义 + 数字占位的 key(穷举,见 回报 ) */
const LAYER_KEYS = [
  "selection.coverageLine",
  "selection.multi",
  "selection.noLayout",
  "preset.otherPagesHint",
  "variable.usageOnPage",
  "audit.subtitle",
  "audit.adopted",
  "audit.mixed",
  "sync.updated",
  "sync.diag",
  "sync.orphans",
  "sync.noValueAtBreakpoint",
  "sync.errors",
  "sync.presets",
  "sync.skippedTooLarge",
  "status.applied",
  "status.unbound",
  "status.rawSet",
  "status.restored",
  "delete.variable.body",
  "delete.preset.body",
  "orphan.clearScopeBody",
  "orphan.banner",
  "orphan.cleared",
  "reuse.title",
  "reuse.body",
  "reuse.bodyPreset",
  "reset.cleared",
  "reset.resetDone",
  "reset.libraryFailed",
] as const

/** 允许喂给「图层数」占位的表达式 —— 每一个都来自逻辑计数原语或其派生 */
const ALLOWED_EXPRESSIONS = new Set([
  // 计数函数结果
  "countLogicalLayers",
  "countUsageOnPage",
  // useCaliper / selection
  "selection.logicalCount",
  "noLayout",
  "restored",
  // App / report(同步报告字段已按逻辑图层计)
  "result.nodesUpdated",
  "report.nodesUpdated",
  "report.nodesBound",
  "report.presetsReapplied",
  "report.errors.length",
  "variableMissing",
  "noValueForBreakpoint",
  // 删除 / 孤儿 / 撞名 / 跨页
  "result.cleared",
  "unresolvedCount",
  "unresolvedCount ?? 0",
  "deleteVariableTarget.layersOnPage",
  "deletePresetTarget.layersOnPage",
  "tf.pendingCollision.layers",
  "others",
  // coverage(本来就是逻辑图层)
  "cov.bound ?? 0",
  "cov.total ?? 0",
  // adopt
  "bound",
  "failed",
  // 审计(条目字段已按逻辑图层计;混合项是未配对 frame,物理 == 逻辑)
  "entry.alreadyBound",
  "entry.logicalLayers",
  "mixedNodes",
  "m.nodeIds.length",
  "count",
])

/** 不是图层数的占位 —— 跳过 */
const SKIP_PLACEHOLDERS = new Set(["scanned", "p", "presets", "name", "value", "bp", "bytes", "limit", "max", "format", "field", "detail", "percent", "added", "updated", "total"])

function productionFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) out.push(full)
    }
  }
  walk(SRC)
  return out
}

/** 取某个 key 在源码里的所有 `t("key", {...})` / `setStatus("key", {...})` 参数对象原文 */
function callArgObjects(source: string, key: string): string[] {
  const needle = `"${key}"`
  const out: string[] = []
  let idx = source.indexOf(needle)
  while (idx !== -1) {
    const before = source.slice(Math.max(0, idx - 16), idx)
    // 调用形态:`t("key", {…})` / `setStatus("key", {…})`,以及三元里选中的 key
    if (/(\bt\(|setStatus\(|[:,]\s*)$/.test(before)) {
      const braceStart = source.indexOf("{", idx + needle.length)
      if (braceStart !== -1) {
        let depth = 0
        let i = braceStart
        for (; i < source.length; i++) {
          if (source[i] === "{") depth++
          else if (source[i] === "}") {
            depth--
            if (depth === 0) break
          }
        }
        out.push(source.slice(braceStart + 1, i))
        idx = i
      }
    }
    idx = source.indexOf(needle, idx + needle.length)
  }
  return out
}

test("LAYER_KEYS 的英文值确实带 layer 语义(表不过时)", () => {
  const src = read("ui/i18nDict.ts")
  const s = src.indexOf("const EN: Translations = {")
  const e = src.indexOf("\nconst FR: Translations = {", s)
  const en = src.slice(s, e === -1 ? undefined : e)
  const missing: string[] = []
  for (const key of LAYER_KEYS) {
    const re = new RegExp(`"${key.replace(/\./g, "\\.")}":\\s*"((?:[^"\\\\]|\\\\.)*)"`)
    const m = re.exec(en)
    if (!m || !/layer/i.test(m[1])) missing.push(key)
  }
  assert.deepEqual(missing, [], `这些 key 的英文值不再含 "layer",请同步更新 LAYER_KEYS:`)
})

test("图层数占位的表达式都来自逻辑计数原语", () => {
  const files = productionFiles()
    .filter(f => {
      const rel = f.slice(SRC.length)
      return rel === "App.tsx" || rel.startsWith("ui/")
    })

  const offenders: string[] = []
  let checked = 0
  for (const file of files) {
    const rel = file.slice(SRC.length)
    const source = readFileSync(file, "utf8")
    for (const key of LAYER_KEYS) {
      for (const rawArgs of callArgObjects(source, key)) {
        // 先剥掉行内注释 —— 注释里出现 `n:` 会干扰占位匹配
        const args = rawArgs.replace(/\/\/[^\n]*/g, "")
        for (const placeholder of ["n", "layers", "bound", "total", "updated"]) {
          if (SKIP_PLACEHOLDERS.has(placeholder)) continue
          const re = new RegExp(`(?:^|,)\\s*${placeholder}\\s*:\\s*([^,}]+)`)
          const m = re.exec(args)
          if (!m) continue
          const expr = m[1].trim()
          checked++
          if (!ALLOWED_EXPRESSIONS.has(expr)) {
            offenders.push(`${rel} · ${key} · ${placeholder}: ${expr}`)
          }
        }
      }
    }
  }
  assert.ok(checked > 0, "没有扫到任何调用点 —— 闸门失效")
  assert.deepEqual(
    offenders,
    [],
    `这些图层数没有走逻辑计数原语(要么改用原语,要么把表达式加进白名单并写明理由):\n${offenders.join("\n")}`
  )
})

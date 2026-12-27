/**
 * — PresetBar「空态 hug / Modified 动态增高」结构闸门。
 *
 * 2026-09-14 定稿规则(取代 的「恒占位」与中间的「Modified 稳定槽位」):
 * · 无 preset:summary / Modified 都不渲染 —— 只显示 selector + New preset,容器 hug。
 * · 有 preset、无 Modified:只多一行 summary,**不为 Modified 预留任何空白**。
 * · 出现 Modified:此时才条件渲染 Modified 行,Preset 区自然增高。
 * · Modified 消失:整行从布局移除,Preset 区自然缩回。
 * 高度随实际内容动态变化是**预期行为** —— 不许再用 .placeholder / visibility:hidden
 * 预留稳定槽位,也不许写死任何 px。
 *
 * 真机视觉仍待 Framer 验收 —— 这里只钉住不回归的静态事实。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const panel = readFileSync(
  fileURLToPath(new URL("./CaliperPanel.tsx", import.meta.url)),
  "utf8"
)
const css = readFileSync(fileURLToPath(new URL("../App.css", import.meta.url)), "utf8")

/** PresetBar 函数体(从函数头到下一个顶层函数 scopeSlots 为止) */
function presetBar(): string {
  const start = panel.indexOf("function PresetBar")
  const end = panel.indexOf("function scopeSlots")
  assert.ok(start >= 0 && end > start, "PresetBar 函数段没找到")
  return panel.slice(start, end)
}

test("无 preset → summary 与 Modified 都不渲染(占用最小高度)", () => {
  const bar = presetBar()

  // 两行都由条件守卫,preset 缺失时整行不渲染
  assert.match(
    bar,
    /\{current && \(\s*<p className="hint preset-summary">/,
    "summary 只在绑了 preset 时渲染"
  )
  assert.match(
    bar,
    /\{drifted && current && \(\s*<div className="row preset-modified-row">/,
    "Modified 只在真的偏离时渲染"
  )

  // 旧的恒占位写法必须彻底消失
  assert.ok(
    !/preset-summary\$\{current/.test(bar),
    "摘要行不许再用「恒渲染 + placeholder 分支」的旧写法"
  )
  assert.ok(!/\u00A0/.test(bar), "不许再用不可见空格占位撑行高")
})

test("有 preset 无 drift → 有 summary、无 Modified 行", () => {
  const bar = presetBar()

  // summary 由 current 守卫:有 preset 即出现
  assert.match(
    bar,
    /\{current && \(\s*<p className="hint preset-summary">/,
    "有 preset 必须有 summary"
  )
  // Modified 额外由 drifted 守卫:preset 本身不足以渲染它
  assert.ok(
    bar.includes("{drifted && current && ("),
    "Modified 必须额外以 drifted 为条件 —— 未偏离时不得出现"
  )
  assert.ok(
    !/\{current && \(\s*<div[\s\S]{0,80}preset-modified-row/.test(bar),
    "Modified 行不许只以 current 为条件(那会为它预留空白)"
  )
})

test("drift 出现/清除 → Modified 行随条件进出布局,不占位", () => {
  const bar = presetBar()

  // 条件渲染,没有 placeholder 状态 class / 没有读屏占位
  assert.ok(
    !/preset-modified-row\$\{/.test(bar),
    "Modified 行不许再拼 placeholder 状态 class —— 它是有无即布局差异"
  )
  assert.ok(!/aria-hidden=\{!drifted\}/.test(bar), "Modified 行不许再用 aria-hidden 保留占位")

  // CSS 里禁止任何 Modified 占位机制
  assert.ok(
    !/\.preset-modified-row\.placeholder/.test(css),
    "禁止 .preset-modified-row.placeholder 占位规则"
  )
  const modifiedRule = css.match(/\.preset-modified-row\s*\{[^}]*\}/)?.[0] ?? ""
  assert.ok(modifiedRule, ".preset-modified-row 规则必须存在")
  assert.ok(
    !/visibility\s*:/.test(modifiedRule),
    "Modified 行规则里不许出现 visibility —— 不许用 visibility:hidden 占位"
  )
  assert.ok(
    !/min-height\s*:\s*\d+px/.test(modifiedRule),
    "Modified 行规则里不许写死 min-height: Npx"
  )
})

test("Preset 区不靠固定 / min height 撑高度", () => {
  const bar = presetBar()
  assert.ok(!/height\s*:\s*\d+px/.test(bar), "PresetBar 里不许写死 height: Npx")
  assert.ok(!/min-height\s*:\s*\d+px/.test(bar), "PresetBar 里不许写死 min-height: Npx")

  const barRule = css.match(/\.preset-bar\s*\{[^}]*\}/)?.[0] ?? ""
  assert.ok(barRule, ".preset-bar 规则必须存在")
  assert.ok(
    !/\bheight\s*:/.test(barRule) && !/min-height\s*:/.test(barRule),
    ".preset-bar 不许有固定 / 最小高度 —— 靠 padding + 内容自然 hug"
  )
})

test("不回归 placeholder secondary 与 control surface", () => {
  // 上一轮刚把占位字提到 secondary(不再读成 disabled)—— 这次不许回退
  const selectPlaceholder = css.match(/\.preset-bar select\.placeholder\s*\{[^}]*\}/)?.[0] ?? ""
  assert.match(selectPlaceholder, /color:\s*var\(--framer-color-text-secondary\)/)
  assert.ok(!/tertiary/.test(selectPlaceholder), "占位字不许退回 tertiary")

  // 控件面(bg + divider 描边)也不许被这轮改动碰掉
  const select = css.match(/\.preset-bar select\s*\{[^}]*\}/)?.[0] ?? ""
  assert.match(select, /background:\s*var\(--framer-color-bg\)/)
  assert.match(select, /border:\s*1px solid var\(--framer-color-divider\)/)
})

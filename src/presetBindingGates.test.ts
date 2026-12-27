/**
 * / 冻结修复的接线闸门。
 *
 * 纯函数行为在 core/ui 专项测试中覆盖;这里锁住容易被回退的 React 接线、资源
 * 引用和终态路由。每条断言都对应冻结任务书的一组交付项,便于独立 QA 复查。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { DICT } from "./ui/i18nDict.ts"

const SRC = fileURLToPath(new URL(".", import.meta.url))
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8")
const panel = read("./ui/CaliperPanel.tsx")
const presetEditor = read("./ui/PresetEditor.tsx")
const useCaliper = read("./ui/useCaliper.ts")
const app = read("./App.tsx")
const icons = read("./ui/Icons.tsx")
const css = read("./App.css")
const slotCell = read("./ui/SlotCell.tsx")

test("A:Preset 纯数值只走全局 binding,不保留旧断点选择/写入路径", () => {
  const presetRegion = panel.slice(
    panel.indexOf("function PresetList"),
    panel.indexOf("function SelectionZone")
  )
  assert.ok(!presetRegion.includes("PresetBreakpointChip"), "Preset 不得重新接入断点选择器")
  assert.ok(!presetRegion.includes("manualBp"), "Preset 不得保留手动断点状态")
  assert.ok(!presetEditor.includes("onSetVariableValue"), "Preset 不得编辑 variable 的断点值")
  assert.ok(!presetEditor.includes("writeKeyForBreakpoint"), "Preset 不得写 variable 断点键")
  assert.ok(presetRegion.includes("unbindSlotsPreservingValues"), "解绑必须转换为保留数值的字面量槽")
  assert.ok(presetEditor.includes("driftedSlots"), "Preset property 必须接收逐槽漂移目标")
})

test("B:Variable 清除图标使用内联 remove.svg 路径,颜色继承正文且 0 可清除", () => {
  const iconRemove = icons.slice(
    icons.indexOf("export function IconRemove"),
    icons.indexOf("export function IconStar")
  )
  assert.ok(iconRemove.length > 0, "Icons.tsx 里找不到 IconRemove/IconStar,切片失效")
  assert.match(iconRemove, /<svg/, "IconRemove 必须是内联 <svg>,不许 CSS mask")
  assert.match(iconRemove, /d="M18 13H6C5\.45 13/, "IconRemove 必须用 remove.svg 的路径数据")
  assert.match(iconRemove, /fill="currentColor"/, "IconRemove 的 fill 必须是 currentColor")

  const variableRow = panel.slice(panel.indexOf("function VariableRow"))
  assert.match(variableRow, /className="variable-clear-value"/)
  assert.match(variableRow, /isPrimary \|\| ownRaw === undefined/)
  assert.match(variableRow, /onClick=\{\(\) => setClearTarget\(bp\)\}/)
  assert.match(variableRow, /onSetValue\(clearTarget\.id, null\)/)
  assert.match(variableRow, /<ClearValueConfirmDialog/)
  assert.match(read("./ui/ConfirmDialog.tsx").split("export function ClearValueConfirmDialog")[1], /cancelDefault/)
  assert.match(variableRow, /title=\{clearMessage\}/)
  assert.match(variableRow, /aria-label=\{clearMessage\}/)
  assert.match(css, /\.value input[\s\S]*?color: inherit/)
  const clearRuleStart = css.indexOf(".variable-clear-value {")
  const clearRule = css.slice(clearRuleStart, css.indexOf("}", clearRuleStart) + 1)
  assert.match(clearRule, /color: inherit/)
})

test("C:Import 只有成功持久化后才 success,失败不与旧 warning 叠加", () => {
  const start = useCaliper.indexOf("const importDocument")
  const end = useCaliper.indexOf("// ── 预设", start)
  const importRegion = useCaliper.slice(start, end)
  const parseEnd = importRegion.indexOf("const merged")
  const parseRegion = importRegion.slice(0, parseEnd)

  assert.ok(importRegion.includes("setStatus(null)"), "导入开始要清理上一操作终态")
  assert.ok(parseRegion.includes("setWarnings([])"), "解析失败前要清理旧 warning")
  assert.equal(
    (parseRegion.match(/setWarnings\(\[[^\]]+\]/g) ?? []).length,
    0,
    "解析失败不得同时渲染 warning 与 status error"
  )
  assert.ok(importRegion.includes("clearTimeout(persistTimer.current)"), "导入即时 flush 不得留下重复防抖写")
  assert.ok(importRegion.includes("setPersistState(controller.state)"), "导入终态要同步持久化状态")
  assert.ok(importRegion.includes("importFlushOutcome(result)"))
  assert.ok(importRegion.includes('outcome === "success"'))
  assert.ok(importRegion.includes('setStatus("status.imported"'))
  const successIndex = importRegion.indexOf('outcome === "success"')
  const importedIndex = importRegion.indexOf('setStatus("status.imported"')
  assert.ok(successIndex < importedIndex)
})

test("D:Preset 漂移只标逐值目标,保留 Modified 动作与 destructive remove", () => {
  assert.ok(panel.includes("presetDriftSlots("), "PresetBar 必须计算当前画布的逐槽漂移")
  assert.ok(presetEditor.includes('"drifted"'), "Preset 数值格必须挂现有 amber drift class")
  assert.match(css, /\.cell-face\.drifted\s*\{[\s\S]*?border-color: var\(--caliper-warning\)/)
  assert.match(css, /\.preset-modified-row[\s\S]*?gap: var\(--caliper-space-12\)/)
  assert.match(css, /\.preset-remove-property\s*\{[\s\S]*?color: var\(--caliper-danger\)/)
  assert.match(css, /\.preset-row-body\s*\{[\s\S]*?min-width: 0/)
})

test("E:自动切 Layer 保留 selection guards,空 selection 只更新 key", () => {
  assert.ok(app.includes("shouldAutoFocusLayerSelection(key, lastSelectionKey.current)"))
  assert.ok(app.includes("lastSelectionKey.current = key"))
  assert.ok(app.includes("if (tab === \"layer\") return"))
  assert.ok(app.includes("if (audit || progress) return"))
  assert.ok(app.includes(".dialog-overlay, .slot-picker, .view-popover"))
  assert.ok(app.includes("tagName === \"INPUT\""))
})

test("F:本轮新增文案五语言齐全", () => {
  assert.ok(SRC.endsWith("/src/"), "gates must run from caliper/src")
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    assert.ok(DICT[lang]["variable.clearValue"], `${lang} 缺 variable.clearValue`)
    assert.ok(DICT[lang]["variable.clearValueHint"], `${lang} 缺 variable.clearValueHint`)
    assert.ok(DICT[lang]["err.importFailed"], `${lang} 缺 err.importFailed`)
  }
})

test("/ ui-full-audit P1-B:警示符号只用 IconWarning,字典与渲染处都不许带文字 ⚠", () => {
  // 字典里不许再带 ⚠ —— 渲染点用 IconWarning,字典里再带就是双份
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    assert.ok(!DICT[lang]["modified.title"].includes("⚠"), `${lang} modified.title 不许带前导 ⚠`)
    // 注:brief 原验收写的是全仓 grep "says {variableValue}" 零命中,但 cell.modified(
    // 明确不许碰的那条)英文原文本身就含这个子串 —— 全仓口径和"不许动 cell.modified"互相矛盾,
    // 这里按 B4 的真实意图收窄成只查 modified.title,并在回报里 flag 这处 brief 矛盾。
    assert.ok(!DICT[lang]["modified.title"].includes("says {variableValue}"))
  }
  // ui-full-audit P1-B 图标铁律:渲染处的文字 "⚠ " 已换成 <IconWarning>。
  // 只看 JSX 属性区(注释里提 ⚠ 不算);
  const jsxPart = slotCell.replace(/\/\*[\s\S]*?\*\//g, m => " ".repeat(m.length))
    .replace(/^\s*\/\/.*$/gm, m => " ".repeat(m.length))
  assert.ok(!jsxPart.includes("⚠ "), "SlotCell JSX 里不许再出现文字警告符号 \"⚠ \"")
  const titleAssignment = jsxPart.slice(
    jsxPart.indexOf("t(\"modified.title\""),
    jsxPart.indexOf("t(\"modified.title\"") + 120
  )
  assert.ok(titleAssignment.includes('t("modified.title"'), "渲染处必须仍然拼 IconWarning + modified.title")
  assert.ok(
    /title=\{<><IconWarning width=\{12\} height=\{12\} \/> \{t\("modified\.title"/.test(slotCell),
    "modified 标题行必须用 IconWarning(12×12)拼,不许退回文字 ⚠"
  )
})

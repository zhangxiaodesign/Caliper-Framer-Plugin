/**
 * 算式输入的接线闸门。
 *
 * 规则本身在 core/exprInput.test.ts 里真跑;这里只钉**接线**:菜单那一栏、
 * 实时结果复用的断点格子、提交走存为变量、两段退格的选区落到 DOM。
 * 面板里没有 jsdom,这类「组件必须这么说」的断言只能看源码 —— 本仓库既有闸门同款。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import {
  expressionValues,
  parseState,
  replaceText,
  startExpression,
} from "../core/exprInput.ts"
import type { DesignVariable, LogicalBreakpoint, VariableCategory } from "../core/types.ts"
import { breakpointValues } from "./variableValueSummary.ts"

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")

const slotCell = read("./SlotCell.tsx")
const detailValues = read("./breakpointValues.tsx")
const list = read("./VariablePickerList.tsx")
const css = read("../App.css")
const dict = read("./i18nDict.ts")
const core = read("../core/exprInput.ts")
const tf = read("./useCaliper.ts")
const panel = read("./CaliperPanel.tsx")

test("算式入口:菜单新增一栏「Σ 写算式…」,右侧浅色 = 是快捷键提示", () => {
  assert.match(
    slotCell,
    /className="picker-item expr-entry"[\s\S]{0,200}?picker-item-hint[\s\S]{0,120}?>=\{?"?"?\s*<\/span>/,
    "菜单那一栏必须带右侧的 = 提示"
  )
  assert.ok(slotCell.includes(`t("picker.writeExpression")`), "那一栏的文案走 i18n")
  assert.ok(slotCell.includes(`aria-hidden="true">=`), "= 只是提示,不进无障碍名字")
  // 快捷键提示用次要文字色(不是正文色,也不是新造的 token)
  const hint = css.match(/\.picker-item-hint\s*\{([\s\S]*?)\}/)
  assert.ok(hint, "找不到 .picker-item-hint 规则")
  assert.match(hint![1], /--framer-color-text-tertiary/)
})

test("算式入口:不新增搜索框 / 搜索按钮,还是同一个输入框", () => {
  assert.ok(!slotCell.includes('type="search"'), "不许加搜索类型输入框")
  assert.ok(!/placeholder=\{[^}]*search/i.test(slotCell), "不许加搜索占位文案")
  assert.ok(!list.includes("<input"), "列表组件里不许再出现第二个输入框")
  // 算式框就是 picker-raw 那个输入框:同一个 value 三元,不另起一个 <input
  assert.match(slotCell, /value=\{expr !== null \? expr\.text : raw\}/)
  assert.equal((slotCell.match(/className=\{`picker-raw-input/g) ?? []).length, 1, "数值框只有一个")
})

test("打字即搜索:列表实时只显示匹配项,键盘高亮来自纯函数", () => {
  assert.ok(slotCell.includes("visibleMatches(expr, variables)"), "匹配必须走 core/exprInput")
  assert.ok(slotCell.includes("variables={listVariables}"), "列表必须吃过滤后的候选")
  assert.ok(slotCell.includes("keyboardId={exprTarget?.id ?? null}"), "键盘高亮必须传给共享列表")
  assert.ok(list.includes("keyboardId"), "共享列表要接受键盘高亮")
  assert.ok(list.includes(`" kb-active"`), "键盘高亮用独立 class,不改 hover card 的 activeId")
  assert.ok(css.includes(".picker-item.kb-active"), "键盘高亮要有可见样式")
})

test("实时结果:复用 picker-detail 的断点格子,不另造一套显示", () => {
  assert.ok(detailValues.includes("export function ExpressionPreviewBar"), "预览件必须放在共享断点渲染文件里")
  assert.ok(detailValues.includes(`className="picker-detail picker-expr-result"`), "预览必须复用 picker-detail")
  assert.ok(detailValues.includes("picker-detail-bp-name"), "每一档复用断点格子")
  assert.ok(detailValues.includes("breakpointValues(preview"), "解析值必须走共享的断点数据源")
  assert.ok(detailValues.includes("expressionErrorText(t, error)"), "解析失败复用 parse 的错误码文案")
  assert.ok(slotCell.includes("<ExpressionPreviewBar"), "格子弹层要挂上预览")
  assert.ok(!slotCell.includes("<BreakpointDetailBar"), "不许把旧的底部共享详情条挂回来")
  // 预览不是 .slot-picker 的直接子元素 —— 旧的常驻详情条样式仍不该出现
  assert.ok(!css.includes(".slot-picker > .picker-detail"))
})

test("提交:图层格子走「存为变量」那一栏,不直接写画布、不加新按钮", () => {
  assert.match(
    slotCell,
    /const submitExpression = \(\) => \{[\s\S]*?setNaming\(true\)/,
    "回车提交 = 打开现有起名那一栏"
  )
  assert.ok(slotCell.includes("autoVariableName("), "默认名用现有自动命名规则")
  assert.ok(slotCell.includes("onCreateExpressionVariable?.(scope, name, exprParsed.value)"), "建的是算式 variable")
  assert.ok(slotCell.includes("createNamed(newName.trim())") || slotCell.includes("createNamed("), "起名那一栏统一走 createNamed")
  // 存的入口没变:还是同一个「把 {value} 存为变量」行(IconAdd + picker.saveAs)
  assert.ok(slotCell.includes("picker.saveAs"), "入口文案没换")
  assert.ok(slotCell.includes("<IconAdd"), "入口还是那个 + 号,不新增按钮")

  assert.ok(tf.includes("const createExpressionVariable = useCallback("), "状态层要有对应的建库路径")
  assert.match(tf, /addVariable\(name, PROPERTY_CATEGORY\[property\], expressionValues\(value\)\)/)
  assert.match(tf, /await setBindingScoped\(property, slots, variable\.id\)/, "建完要绑到这一格")
})

test("防误删:按键判断走纯函数,选区真的落到 DOM", () => {
  assert.ok(slotCell.includes("keyAction(expr, e.key, variables)"), "按键必须走同一份状态机")
  assert.ok(
    slotCell.includes("input.setSelectionRange(expr.caret, expr.selectionEnd)"),
    "整块选中 / 标签选中必须写回输入框选区"
  )
  assert.ok(
    detailValues.includes("input.setSelectionRange(expr.caret, expr.selectionEnd)"),
    "断点输入框同样要把选区写回去"
  )
  // 「= 后面还有内容 → 先整体选中」的正本在核心模块里
  assert.ok(core.includes("export function backspace("), "两段退格是纯函数")
  assert.match(core, /if \(state\.caret === state\.text\.length && state\.text\.length > contentStart\)/)
})

test("断点输入框:已是算式就点进算式框,提交走现有写库路径", () => {
  assert.ok(
    detailValues.includes("expressionInputFromValue(ownRaw, layoutVariables)"),
    "已有算式值要点进去就是算式框、标签已还原(用这一档的原始值,不是解析后的数字)"
  )
  assert.ok(detailValues.includes("const commitExpression = (state: ExprInputState): boolean"), "算式提交单独收口")
  assert.ok(detailValues.includes("onSetValue(key, parsed.value)"), "写的是这一档,走同一个 onSetValue")
  assert.ok(detailValues.includes("writeKeyForBreakpoint(true, editingBp, variable.values)"), "写键规则不另写一份")
  assert.ok(detailValues.includes("keyAction(expr, e.key, exprCandidates)"), "匹配 / 回车 / Esc 同一份状态机")
  assert.ok(detailValues.includes("visibleMatches(expr, exprCandidates)"), "匹配列表来自纯函数")
  assert.ok(detailValues.includes("startExpressionFrom(draft)"), "普通数值框里打 = 也进算式框")
  assert.ok(css.includes(".picker-detail-bp-input.expr"), "算式框要比数字框宽")
  assert.ok(css.includes(".picker-detail-bp-input.invalid"), "解析失败复用输入错误样式")
})

test("没有第二套解析:两处算式框都只调 parseState(内部是 parseExpression)", () => {
  assert.ok(slotCell.includes("parseState(expr, variables)"), "格子弹层用 parseState")
  assert.ok(!slotCell.includes("parseExpression("), "UI 不许自己再解析一遍")
  assert.ok(detailValues.includes("parseState(state, exprCandidates)"), "断点输入框用 parseState")
  assert.ok(!detailValues.includes("parseExpression("), "断点输入框也不许自己解析")
  assert.ok(core.includes("parseExpression(toParseText(state), variables)"), "解析只留一个入口")
})

test("i18n:新键五语言齐全", () => {
  for (const key of ["picker.writeExpression", "picker.exprPreview", "variable.exprEmpty", "variable.exprDivideByZero"]) {
    const count = (dict.match(new RegExp(`"${key}":`, "g")) ?? []).length
    assert.equal(count, 5, `${key} 应该有五语言各一条,实际 ${count}`)
  }
})

test("接线:算式建库入口从格子一路带到状态层", () => {
  assert.ok(panel.includes("onCreateExpressionVariable"), "面板要透传算式的建库回调")
  assert.ok(panel.includes("tf.createExpressionVariable("), "面板调用状态层的算式建库")
  for (const control of [
    "BoxControl",
    "GridControl",
    "AnchorControl",
    "StickyControl",
  ]) {
    const source = read(`./${control}.tsx`)
    assert.ok(source.includes("onCreateExpressionVariable"), `${control} 要透传算式建库`)
  }
})

test("实时结果的数据通路:算式按每个断点解析,引用本身就是响应式的", () => {
  const breakpoints: LogicalBreakpoint[] = [
    { id: "desktop", name: "Desktop", order: 3, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 2, isPrimary: false },
  ]
  const md: DesignVariable = {
    id: "v_md",
    name: "spacing.md",
    category: "spacing" as VariableCategory,
    values: { desktop: 24, tablet: 16 },
  }
  const text = "= spacing.md × 2"
  const parsed = parseState(replaceText(startExpression(), text, text.length), [md])
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  // 预览用的临时 variable 和真实 variable 走同一条解析路径(见 ExpressionPreviewBar)
  const preview: DesignVariable = {
    id: "__expr_preview__",
    name: "",
    category: "spacing" as VariableCategory,
    values: expressionValues(parsed.value),
  }
  const parts = breakpointValues(preview, breakpoints, {
    variables: [md, preview],
    breakpoints,
  })
  assert.deepEqual(parts.map(part => part.value), [48, 32])
})

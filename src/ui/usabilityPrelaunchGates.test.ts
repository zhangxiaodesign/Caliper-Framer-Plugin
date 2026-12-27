/**
 * 发布前三处可用性打磨的确定性闸门(纯静态断言,无需真机):
 * 1. Layer → variable picker 二级详情标题:长名最多两行,仍过长才省略,
 * 完整名保留 tooltip,且标题不许挤坏下方断点/数值网格。
 * 2. Layer → Preset selector / New preset:与 bg-secondary 的预设条拉开
 * control / panel 层级,保持 secondary 动作,不靠阴影、不套主色。
 * 3. Coverage 底栏展开箭头:本体尺寸抬到 14–16px,且不再被同名的
 * 10×6 规则压扁;hit area 与底栏布局不变。
 *
 * 真机视觉/交互仍待 Framer 验收 —— 这里只钉住不回归的静态事实。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const css = readFileSync(new URL("../App.css", import.meta.url), "utf8")
const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
const breakpointValues = readFileSync(new URL("./breakpointValues.tsx", import.meta.url), "utf8")

/** 取单个选择器对应的第一条规则体(选择器列表需要用逗号分开写) */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? ""
}

test("variable 详情标题最多两行,仍过长才省略,完整名留 tooltip", () => {
  const name = rule(".picker-detail-name")
  assert.ok(name, "找不到 .picker-detail-name 规则")

  assert.match(name, /-webkit-line-clamp:\s*2\b/, "标题必须限制为两行")
  assert.match(name, /-webkit-box-orient:\s*vertical/)
  assert.match(name, /display:\s*-webkit-box/)
  assert.match(name, /overflow:\s*hidden/)
  assert.match(name, /overflow-wrap:\s*anywhere/, "长且无分隔的名字也要能断行")
  assert.match(name, /white-space:\s*normal/, "不许再用 nowrap 把标题硬塞成一行")
  assert.ok(!/white-space:\s*nowrap/.test(name), "nowrap 会让两行限制失效")

  // 标题不许参与纵向收缩,否则会去挤下方的断点/数值网格
  assert.match(name, /flex:\s*0\s+0\s+auto/)

  // 完整名字仍在 title/tooltip 里 —— 视觉省略,数据不丢
  assert.ok(
    breakpointValues.includes('className="picker-detail-name" title={variable?.name}'),
    "截断后的标题必须保留完整 variable 名的 tooltip"
  )
})

test("Preset 选择器与 New preset 拉开 control/panel 层级且保持 secondary", () => {
  const select = rule(".preset-bar select")
  assert.match(select, /background:\s*var\(--framer-color-bg\)/)
  assert.match(select, /border:\s*1px solid var\(--framer-color-divider\)/)
  assert.match(select, /box-sizing:\s*border-box/, "描边必须计入冻结高度,不许撑高布局")

  const button = rule(".preset-bar .row button:not(.link)")
  assert.ok(button, "找不到 New preset 的控件面规则")
  assert.match(button, /background:\s*var\(--framer-color-bg\)/)
  assert.match(button, /border:\s*1px solid var\(--framer-color-divider\)/)
  assert.match(button, /box-sizing:\s*border-box/)

  // New preset 保持 secondary:不许 tint 主色、不许重阴影
  assert.ok(!/framer-color-tint/.test(button), "New preset 不许改成主色动作")
  assert.ok(!/box-shadow/.test(button), "不靠阴影表达层级")
  assert.ok(!/box-shadow/.test(select), "选择器也不靠阴影")

  // 预设条的 surface 本身不动
  assert.match(rule(".preset-bar"), /background:\s*var\(--framer-color-bg-secondary\)/)
})

test("No preset 占位用 secondary(不读成 disabled),且禁用态独立", () => {
  const placeholder = rule(".preset-bar select.placeholder")
  // control surface 已与背景区分后,tertiary 仍被读成 disabled;占位提升到 secondary
  assert.match(placeholder, /color:\s*var\(--framer-color-text-secondary\)/)
  assert.ok(!/tertiary/.test(placeholder), "占位字不许再退回 tertiary(会读成 disabled)")
  assert.ok(!/opacity/.test(placeholder), "占位态只能用颜色表达,不许用 opacity")

  // 占位不是禁用:真实 disabled 仍由独立规则给出可辨识反馈(没有为了对比而删掉)
  assert.match(css, /button:disabled[\s\S]*?cursor:\s*not-allowed/, "禁用游标规则必须保留")
  const disabled = rule(".preset-remove-property:disabled")
  assert.ok(disabled, "找不到预设域内的真实禁用态规则")
  assert.match(disabled, /color:\s*var\(--framer-color-text-tertiary\)/, "真实禁用仍用 tertiary 表达")
  assert.match(disabled, /cursor:\s*default/, "真实禁用仍不可点")
})

test("Coverage 底栏展开箭头 14–16px,不再被压扁,hit area 不变", () => {
  const caret = rule(".coverage-chip .caret")
  assert.ok(caret, "找不到 .coverage-chip .caret 规则")

  const width = caret.match(/width:\s*(\d+)px/)?.[1]
  const height = caret.match(/height:\s*(\d+)px/)?.[1]
  assert.ok(width && height, "箭头必须有显式宽高")
  assert.equal(width, height, "箭头必须是正方形,不许被压扁")
  assert.ok(Number(width) >= 14 && Number(width) <= 16, `箭头本体应约 14–16px,实际 ${width}px`)
  assert.match(caret, /flex:\s*0\s+0\s+auto/, "箭头不许被 flex 压缩")

  // 旧的两套尺寸正是 bug:同名 .toolbar .caret 的 10×6 会覆盖这里
  assert.ok(!/\.toolbar \.caret\s*\{/.test(css), "必须删除压扁箭头的 .toolbar .caret 规则")

  // hit area 与底栏布局保持原样
  const chip = rule(".coverage-chip")
  assert.match(chip, /height:\s*22px/)
  assert.match(chip, /padding:\s*0;/)
  assert.match(rule(".toolbar"), /height:\s*44px/)

  // JSX 侧的尺寸与 CSS 意图一致
  assert.ok(
    app.includes('className={`caret ${audit ? "open" : ""}`} width={16} height={16}'),
    "App 里的展开箭头实例应与 CSS 的 16px 意图一致"
  )
})

/**
 * — DEV 溢出徽标闸门(C1/C2)+ brief D/G/F 修复防回归闸门(C3)。
 *
 * C1:徽标点击不许再跳 diagnostics 页(读写路径抢同一份 store,写路径永远赢,
 * 详见 brief 根因分析);改成复制明细到剪贴板。顺带把误用 setTab
 * (不走 switchTab,不维护 tabRef/滚动位置记忆)的 bug 一起收掉。
 * C2:scan() 补可见性/裁剪/滚动容器过滤,命中打标签而不是丢弃。
 * C3:D/G/F 三份 brief 的修复已经人工验过是对的,这里只是补静态闸门防回归 ——
 * 断言的是代码长什么样,不是用户看到什么。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const src = readFileSync(new URL("./App.tsx", import.meta.url), "utf8")

test("徽标不许再接 onOpenDiagnostics", () => {
  assert.ok(
    !/DevOverflowMonitor\s+onOpenDiagnostics=/.test(src),
    "徽标不许再接 onOpenDiagnostics"
  )
})

test("setTab 只许在 switchTab 内部调用", () => {
  assert.equal(src.match(/setTab\(/g)?.length, 1, "setTab 只许在 switchTab 内部调用")
})

test("徽标必须复制明细", () => {
  assert.ok(src.includes("navigator.clipboard.writeText"), "徽标必须复制明细")
})

test("分组不许收起", () => {
  assert.ok(!src.includes("console.groupCollapsed"), "分组不许收起")
})

test("scan 必须过滤 visibility/无布局盒/SVG class/中文", () => {
  const scan = src.slice(
    src.indexOf("const scan = useCallback"),
    src.indexOf("}, [])", src.indexOf("const scan = useCallback"))
  )
  assert.ok(scan.includes("checkVisibility"), "scan 必须跳过 visibility:hidden")
  assert.ok(scan.includes("r.width === 0 && r.height === 0"), "scan 必须跳过无布局盒元素")
  assert.ok(scan.includes('getAttribute("class")'), "SVG 的 class 不能用 el.className")
  assert.ok(!scan.includes("视口"), "DEV 输出统一英文")
})

// D1:导入失败必须能表达成红色 —— 状态行有 error 变体,且渲染端按 err. 前缀分支
test("状态行有 error 变体,且用 err. 前缀分支 + IconWarning", () => {
  const css = readFileSync(new URL("./App.css", import.meta.url), "utf8")
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8")
  assert.match(css, /\.status-line\.error[\s\S]*?color: var\(--caliper-danger\)/)
  assert.ok(app.includes('startsWith("err.")'), "状态行必须按 err. 前缀判定错误态")
  assert.ok(app.includes("IconWarning"), "错误态必须有非颜色信号(图标)")
})

// D2:写入失败不许静默 —— setStatus 不能只在 status-error 分支里调
test("controller-error 也要报,setStatus 不许锁在 status-error 分支里", () => {
  const src = readFileSync(new URL("./ui/useCaliper.ts", import.meta.url), "utf8")
  assert.ok(
    !/if \(outcome === "status-error"\) \{\s*setStatus\(/.test(src),
    "setStatus 不许只在 outcome === status-error 时调用(no-permission / 写失败会静默)"
  )
  assert.ok(src.includes("persist.noPermission"), "no-permission 要有自己的说明")
})

// D3:导入失败不许清空用户粘贴的内容
test("导入失败不清空粘贴框", () => {
  const src = readFileSync(new URL("./ui/SettingsPanel.tsx", import.meta.url), "utf8")
  const doImport = src.slice(src.indexOf("const doImport"), src.indexOf("const doImport") + 400)
  assert.ok(/if \(result\) setText\(""\)/.test(doImport), "只有成功才清空;失败要留住内容供重试")
})

// D4:textarea 必须能滚 —— framer.css 给控件设了 overflow:hidden,基线要恢复
test("控件基线恢复了 textarea 的 overflow", () => {
  const css = readFileSync(new URL("./App.css", import.meta.url), "utf8")
  assert.match(
    css,
    /:where\(\.panel, \.popover, \.dialog\) textarea \{[^}]*overflow: auto/,
    "framer.css:86-90 给控件写死 overflow:hidden,基线不恢复就滚不动"
  )
})

// G1:详情条必须标出它讲的是哪个 variable(它跟着鼠标走,和上方绑定芯片可能不是同一个)
test("断点详情条带 variable 名字", () => {
  const tsx = readFileSync(new URL("./ui/breakpointValues.tsx", import.meta.url), "utf8")
  const css = readFileSync(new URL("./App.css", import.meta.url), "utf8")
  assert.ok(tsx.includes("picker-detail-name"), "详情条必须渲染 variable 名字")
  assert.match(css, /\.picker-detail-name\s*\{/)
})

// G2:Revert = primary。里两处说法自相矛盾且一处写反,
// 这条闸门是防止有人照那份旧文档改回去。
test("primary 必须在 Revert 上,不在 Update 上", () => {
  const src = readFileSync(new URL("./ui/SlotCell.tsx", import.meta.url), "utf8")
  const hits = src.match(/picker-item primary/g) ?? []
  assert.equal(hits.length, 1, "只许一个按钮是 primary")
  const i = src.indexOf("picker-item primary")
  const block = src.slice(i, i + 400)
  assert.ok(block.includes("onRestore()"), "primary 必须是 Revert(onRestore)")
  assert.ok(!block.includes("onAdoptValue"), "primary 不许落在 Update(onAdoptValue)上")
})

// F3:清除按钮的禁用光标必须真的压得过全局的 not-allowed !important
test(".variable-clear-value:disabled 的 cursor 必须带 !important", () => {
  const css = readFileSync(new URL("./App.css", import.meta.url), "utf8")
  const i = css.indexOf(".variable-clear-value:disabled")
  assert.ok(i > 0, "找不到 .variable-clear-value:disabled")
  const rule = css.slice(i, css.indexOf("}", i))
  assert.match(
    rule,
    /cursor: default !important/,
    "不带 !important 压不过 的 button:disabled{cursor:not-allowed!important}"
  )
  assert.ok(
    css.slice(i, i + 120).includes(".variable-clear-value:disabled *"),
    "子元素(图标)也要覆盖,否则图标本身仍吃全局规则"
  )
})

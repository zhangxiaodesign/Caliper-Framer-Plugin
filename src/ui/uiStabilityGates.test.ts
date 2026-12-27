import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const panel = readFileSync(new URL("./CaliperPanel.tsx", import.meta.url), "utf8")
const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
const slotCell = readFileSync(new URL("./SlotCell.tsx", import.meta.url), "utf8")
const presetEditor = readFileSync(new URL("./PresetEditor.tsx", import.meta.url), "utf8")
const breakpointValues = readFileSync(new URL("./breakpointValues.tsx", import.meta.url), "utf8")
const collapsibleHeader = readFileSync(new URL("./CollapsibleHeader.tsx", import.meta.url), "utf8")
const variablePickerList = readFileSync(new URL("./VariablePickerList.tsx", import.meta.url), "utf8")
const settings = readFileSync(new URL("./SettingsPanel.tsx", import.meta.url), "utf8")
const useCaliper = readFileSync(new URL("./useCaliper.ts", import.meta.url), "utf8")
const css = readFileSync(new URL("../App.css", import.meta.url), "utf8")

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? ""
}

/** 判定样式意图时忽略注释里的说明文字 */
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, "")
}

test("圆角:统一 → 分别 遇到整体百分比在写绑定 / modes 之前拒绝", () => {
  const start = useCaliper.indexOf("const setUnifiedMode = useCallback(")
  assert.ok(start > 0, "setUnifiedMode 仍在")
  const body = useCaliper.slice(start, useCaliper.indexOf("/** 直接改数值", start))
  const guard = body.indexOf('setStatus("radius.percentNeedsAllCorners"')
  const write = body.indexOf("await framerAdapter.writeNodeData(")
  assert.ok(body.includes("radiusIndividualBlocked("), "判定走 core/radius.ts 的同一份纯函数")
  assert.ok(guard > 0, "整体百分比要拒绝切「分别」")
  assert.ok(write > guard, "拒绝必须发生在写绑定 / modes 之前")
})

test("只有单选 Layer 标题取得 sticky class", () => {
  assert.ok(
    panel.includes(
      'className={`selection-title${!empty && !multi ? " selection-title-sticky" : ""}`}'
    ),
    "sticky class 必须同时排除空选和多选"
  )

  const sticky = rule(".selection-title-sticky")
  assert.match(sticky, /position:\s*sticky/)
  assert.match(sticky, /top:\s*0/)
  assert.match(sticky, /z-index:\s*[1-9]/)
  assert.match(sticky, /background:\s*var\(--framer-color-bg\)/)
  assert.match(sticky, /border-bottom:/)

  for (const selector of [".tf h3.selection-name", ".selection-context"]) {
    const titlePart = rule(selector)
    assert.match(titlePart, /min-width:\s*0/)
    assert.match(titlePart, /overflow:\s*hidden/)
    assert.match(titlePart, /text-overflow:\s*ellipsis/)
  }
})

test("Layer 与 Preset picker 复用同一固定宽度外壳与同一 hover 预览接线", () => {
  for (const [name, source] of [
    ["Layer SlotCell", slotCell],
    ["PresetEditor", presetEditor],
  ] as const) {
    assert.ok(source.includes('className="slot-picker"'), `${name} 必须复用 slot-picker`)
    assert.ok(source.includes("<VariablePickerList"), `${name} 必须复用共享 hover-card 列表`)
  }
  assert.ok(panel.includes('className="slot-picker"'), "Preset + Add property 也必须复用 slot-picker")
  assert.ok(panel.includes("<VariablePickerList"), "+ Add property 必须复用共享 hover-card 列表")

  // hover / 键盘预览不再各写一份,统一接线在共享列表里
  assert.ok(variablePickerList.includes("onMouseEnter={handleRowEnter("), "共享列表保留 hover 预览")
  assert.ok(variablePickerList.includes("onFocus={handleRowFocus("), "共享列表保留键盘预览")

  const picker = rule(".slot-picker")
  assert.match(picker, /width:\s*(?!auto)[^;]+;/, "picker 必须显式冻结宽度")
  assert.match(picker, /max-width:\s*calc\(100vw\s*-/, "picker 必须受窄窗口约束")
  assert.match(picker, /box-sizing:\s*border-box/, "边框和 padding 必须计入冻结宽度")

  assert.ok(!css.includes(".picker-item > span"), "不得裁切所有菜单文本")
  assert.ok(variablePickerList.includes('className="picker-variable-name" title='), "截断的变量名仍能查看全名")

  const variableName = rule(".picker-variable-name")
  assert.match(variableName, /min-width:\s*0/)
  assert.match(variableName, /overflow:\s*hidden/)
  assert.match(variableName, /text-overflow:\s*ellipsis/)
})

test("窄窗口断点名可省略但主断点星标保持完整", () => {
  assert.ok(
    breakpointValues.includes('className="bp-label-name"'),
    "BreakpointLabel 必须把可省略的名称与固定星标拆开"
  )

  const label = rule(".bp-label")
  assert.match(label, /display:\s*inline-flex/)
  assert.match(label, /min-width:\s*0/)
  assert.match(label, /max-width:\s*100%/)

  const name = rule(".bp-label-name")
  assert.match(name, /flex:\s*1\s+1\s+auto/)
  assert.match(name, /min-width:\s*0/)
  assert.match(name, /overflow:\s*hidden/)
  assert.match(name, /text-overflow:\s*ellipsis/)

  const star = rule(".bp-label-star")
  assert.match(star, /flex:\s*0\s+0\s+auto/, "主断点星标不许被 flex 压缩")
})

test("窄窗口作者链接保持按钮宽度并整项换行", () => {
  const links = rule(".about-links")
  assert.match(links, /flex-wrap:\s*wrap/)

  const link = rule(".about-links .about-link")
  assert.match(link, /flex:\s*0\s+0\s+auto/, "作者链接按钮不许被压扁")
  assert.match(link, /max-width:\s*100%/)
})

test("窄窗网站长按钮独占第一行,小按钮整组折到下一行;宽窗不强制拆行", () => {
  // 结构:IG / 小红书必须在同一个 wrapper 里 → flex-wrap 时作为整体换行
  assert.match(
    settings,
    /className="about-links"[\s\S]*?zhangxiaodesign\.com[\s\S]*?className="about-links-social"/,
    "网站长按钮必须先于小按钮组渲染"
  )
  assert.match(
    settings,
    /className="about-links-social"[\s\S]*?Instagram[\s\S]*?about-rednote/,
    "Instagram / 小红书必须被同一组包住,窄窗整组折行"
  )

  const social = rule(".about-links-social")
  assert.ok(social, "找不到 .about-links-social 规则")
  assert.match(social, /display:\s*inline-flex/)
  assert.match(social, /flex:\s*0\s+0\s+auto/, "小按钮组不许被压缩")
  assert.ok(
    !/flex-wrap:\s*wrap/.test(stripComments(social)),
    "小按钮组内部不许再拆行 —— 要整组换行"
  )

  // 宽窗不强制拆行:两组都保持自然宽度,换行只由可用宽度 + flex-wrap 决定
  const link = rule(".about-links .about-link")
  assert.ok(
    !/flex:[^;]*100%/.test(stripComments(link)),
    "网站按钮不得占满整行 —— 宽窗必须保持同排"
  )
  assert.ok(!/flex-basis:\s*100%/.test(css), "不得用 flex-basis:100% 强制拆行")
  assert.ok(
    !/(?:^|[;{\s])width:\s*100%/.test(stripComments(social)),
    "小按钮组不得强制整行"
  )
})

test("Coverage 上沿保留 top-edge elevation,下沿与 footer 无缝", () => {
  // author 2026-09-14 修正:上沿保留轻微 elevation 区分层级;下沿与 footer 之间零投影。
  const pane = stripComments(rule(".split-pane"))
  assert.ok(pane, "找不到 .split-pane 规则")
  // box-shadow 的模糊会越过面板下沿 —— 一律禁用,改画在面板上沿之上
  assert.ok(!/box-shadow/.test(pane), "Coverage 面板禁用 box-shadow(模糊会越过下沿)")
  assert.ok(!/filter:\s*drop-shadow/.test(pane), "禁止用 drop-shadow 滤镜")
  assert.match(pane, /background:\s*var\(--framer-color-bg\)/, "分层靠背景")
  assert.match(pane, /border-top:\s*1px solid var\(--framer-color-divider\)/, "分层靠顶边 divider")

  // top-edge elevation:伪元素贴在面板上沿之外,物理上够不到下沿
  const elevation = stripComments(rule(".split-pane::before"))
  assert.ok(elevation, "缺少 Coverage 上沿 elevation 规则")
  assert.match(elevation, /top:\s*-\d+px/, "elevation 必须画在上沿之上(top 负值)")
  assert.match(elevation, /height:\s*\d+px/)
  assert.match(elevation, /linear-gradient\(/, "top-only elevation 用渐变,不用 box-shadow")
  assert.match(elevation, /var\(--framer-color-text\)/, "颜色走主题 token")
  assert.ok(!/box-shadow/.test(elevation), "elevation 不许用 box-shadow")
  assert.ok(!/#/.test(elevation), "elevation 颜色不许硬编码(深浅主题走 token)")

  // footer / status bar 自身也不许有投影,保证接缝连续
  const toolbar = stripComments(rule(".toolbar"))
  assert.ok(!/box-shadow/.test(toolbar), "footer/status bar 不得有投影")
  assert.ok(!/drop-shadow/.test(css), "全项目不得用 drop-shadow 滤镜替代投影")
})

test("作者卡按钮复用共享 Button / .btn-ghost,不自定义 hover 描边", () => {
  // 组件层统一:Settings 走共享 primitive(支持链接语义),不再造一套 <a class>
  assert.ok(settings.includes('from "./Button.tsx"'), "Settings 必须使用共享 Button primitive")
  const about = settings.slice(settings.indexOf("function AboutCard"))
  assert.ok(
    !/<a[^>]*className="about-link/.test(about),
    "作者卡不得再用裸 <a className=\"about-link\">;必须经 Button 渲染"
  )
  const buttonCount = (about.match(/<Button\b/g) ?? []).length
  assert.ok(buttonCount >= 5, `作者卡五颗按钮都要走 Button,实际 ${buttonCount}`)
  // 链接语义保留(咖啡链接用具名常量 COFFEE_URL)
  for (const href of ["zhangxiaodesign.com", "instagram.com", "xhslink.cn", "buymeacoffee", "github.com"]) {
    assert.ok(settings.includes(href), `作者卡缺少 ${href}`)
  }
  assert.ok(about.includes("href={COFFEE_URL}"), "咖啡按钮必须保留链接语义")

  // 共享 Button 必须支持 <a>
  const buttonSrc = readFileSync(new URL("./Button.tsx", import.meta.url), "utf8")
  assert.match(buttonSrc, /href !== undefined/, "Button 必须按 href 走链接语义")
  assert.match(buttonSrc, /<a\b/, "Button 必须能渲染 <a>")
  assert.match(buttonSrc, /btn-\$\{variant\}|btn-ghost/, "Button 必须产出共享变体 class")

  // 共享变体是唯一实现,颜色走主题 token(排除 :hover/:active 等状态规则)
  const ghost = css.match(/\.btn-ghost[^:{}]*\{[^}]*\}/)?.[0] ?? ""
  assert.ok(ghost, "找不到共享 .btn-ghost 变体")
  assert.match(ghost, /background:\s*var\(--framer-color-bg\)/)
  assert.match(ghost, /border:\s*1px solid var\(--framer-color-divider\)/)
  assert.match(ghost, /color:\s*var\(--framer-color-text\)/)
  assert.ok(!/#/.test(ghost), "共享变体不得硬编码颜色(深浅主题走 token)")

  // hover / active 继承共享规则,作者卡不得再有独立覆盖
  assert.match(css, /\.btn-ghost:not\(:disabled\):hover\s*\{/, "共享变体的 hover 必须入统一规则")
  assert.match(css, /\.btn-ghost:not\(:disabled\):active\s*\{/, "共享变体的 active 必须入统一规则")
  const aboutLink = stripComments(rule(".about-link"))
  assert.ok(!/box-shadow/.test(aboutLink), "作者卡按钮不得再自绘阴影/描边")
  assert.ok(!/background:/.test(aboutLink), "作者卡按钮不得自绘底色(继承 .btn-ghost)")
  assert.ok(
    !/\.about-link:hover/.test(css),
    "作者卡按钮不得再有独立 :hover 覆盖(描边那套已删)"
  )
})

test("矮窗口多断点详情在卡片内自身滚动,弹层不再为最坏高度预留空间", () => {
  // 详情卡是弹层里的固定浮层,不在 .popover 的定高 flex 列里 —— 8/16 档折行后
  // 不会撑破弹层被裁掉,而是由 placeCard 给出视口内上界并在卡片内滚动到达。
  const detail = rule(".variable-detail-card")
  assert.ok(detail, "找不到 .variable-detail-card 规则")
  assert.match(detail, /overflow-y:\s*auto/, "超出可用高度的断点详情必须能在卡片内滚动到达")
  assert.match(detail, /box-sizing:\s*border-box/, "卡片宽度上界必须计入描边")

  assert.ok(
    variablePickerList.includes("maxHeight: box.maxHeight"),
    "卡片高度必须由 placeCard 的视口上界驱动"
  )
  assert.ok(
    !css.includes(".slot-picker > .picker-detail"),
    "底部共享详情条必须已从弹层中移除,不再常驻占用高度"
  )
})

test("Coverage 窄窗 count 保持完整,长 signature 优先收缩", () => {
  const count = rule(".audit-count")
  assert.match(count, /flex:\s*0\s+0\s+auto/, "count 不许被 flex 收缩,保证 `(6)` 这类数量完整可读")
  assert.match(count, /max-width:\s*100%/, "极端窄窗才允许 count 自己省略,避免溢出压住定位按钮")
  assert.match(count, /text-overflow:\s*ellipsis/)

  assert.match(rule(".audit-signature"), /flex:\s*0\s+1\s+auto/, "signature 容器仍可收缩")

  assert.match(
    panel,
    /<AuditSignature[\s\S]*?className="audit-count"/,
    "entry 行内 signature 必须先于 count 渲染,顺序决定谁先被压缩"
  )
})

test("长签名文字有独立 ellipsis 盒,主断点 ★ 不收缩", () => {
  // inline-flex 容器上的 text-overflow 对匿名 flex item 不生效 —— 真机硬裁切。
  // 文字必须落进自己的 block 盒,ellipsis 才真正渲染。
  const text = rule(".audit-signature-text")
  assert.match(text, /flex:\s*0\s+1\s+auto/, "签名文字盒必须可收缩")
  assert.match(text, /min-width:\s*0/, "收缩前解除 min-width:auto 内容下限")
  assert.match(text, /overflow:\s*hidden/)
  assert.match(text, /text-overflow:\s*ellipsis/, "文字盒必须真 ellipsis,不能硬裁切")
  assert.match(text, /white-space:\s*nowrap/)

  const star = rule(".audit-sig-star")
  assert.match(star, /flex:\s*0\s+0\s+auto/, "主断点 ★ 必须不收缩、固定保留")
})

test("Coverage ★ 在文字盒之外,不随文字一起被裁切", () => {
  const start = panel.indexOf("const primaryIndex")
  assert.ok(start > 0, "找不到主断点分段逻辑")
  const block = panel.slice(start, panel.indexOf("function AuditEntryRow"))

  assert.ok(block.includes('className="audit-signature-text"'), "主断点分段必须渲染独立文字盒")
  assert.ok(block.includes('className="audit-sig-star"'), "签名必须渲染主断点 ★")

  const firstTextClose = block.indexOf("</span>")
  const starAt = block.indexOf('className="audit-sig-star"')
  assert.ok(
    starAt > firstTextClose,
    "★ 必须在文字盒闭合之后(兄弟节点),否则会被文字盒的 overflow 裁掉"
  )
})

test("Coverage 分组复用 CollapsibleHeader 但保留独立视觉层级", () => {
  assert.ok(collapsibleHeader.includes('| "audit-group"'), "共享折叠头必须提供 Coverage variant")
  assert.ok(
    panel.includes('variant="audit-group"'),
    "Coverage 属性与 Mixed 分组必须复用 audit-group variant"
  )

  const head = rule(".audit-group > .audit-group-summary")
  assert.match(head, /height:\s*18px/)
  assert.match(head, /font-weight:\s*var\(--caliper-weight-semibold\)/)
  assert.match(head, /color:\s*var\(--framer-color-text-secondary/)
})

test("Coverage 重复样式已收敛成单一规则", () => {
  assert.equal(css.match(/\.audit-group\s*\{/g)?.length ?? 0, 1)
  assert.equal(css.match(/\.audit-actions\s*\{/g)?.length ?? 0, 1)
  assert.equal(css.match(/\.audit-signature\s*\{/g)?.length ?? 0, 1)
})

test("已应用 Preset 的真实差异才进入 drift 警示路径", () => {
  assert.ok(panel.includes("presetDriftSlots(preset, canvasValues"), "Preset 行必须从真实 canvas values 计算 drift")
  assert.ok(
    presetEditor.includes('active && slots.some(slot => driftedSlots.has(`${property}:${slot}`))'),
    "只有当前生效 slot 的真实差异才能取得 drifted 状态"
  )
  assert.ok(presetEditor.includes('t("preset.slotDifferenceHint")'), "差异 slot 必须保留解释性 tooltip")

  const drifted = rule(".cell-face.drifted")
  assert.match(drifted, /border-color:\s*var\(--caliper-warning\)/)
  assert.match(drifted, /border-style:\s*dashed/)
})

test("覆盖率在 unsupported / error 下不渲染 0/0", () => {
  // 芯片、抽屉 scope、Layer 空态副行都必须经过 coverageDisplay —— unsupported/error
  // 投影出的 bound/total 为 null,调用方因此无法再 `?? 0` 伪造成合法数字。
  assert.ok(app.includes("coverageDisplay(coverage)"), "App 覆盖率芯片必须经过 coverageDisplay")
  assert.ok(panel.includes("coverageDisplay(coverage)"), "CaliperPanel 必须经过 coverageDisplay")
  assert.ok(!/coverage\?\.(bound|total)\s*\?\?\s*0/.test(app + panel), "不得再把 coverage 直接 ?? 0 渲染")
  assert.ok(!/coverage\s*&&\s*coverage\.total/.test(app + panel), "不得再直接读 coverage.total")
  assert.ok(app.includes('cov.percent === null ? "—"'), "未就绪/unsupported 芯片不许显示 0%")
  assert.ok(panel.includes("cov.unavailable"), "unsupported / error 必须落到明确说明")
})

test("spec-check:展开时用已有推荐 variable 预选,不自动绑定、不新增按钮/选项", () => {
  const start = panel.indexOf("const openEntry = (entry: AuditEntry)")
  const end = panel.indexOf("const doCreate", start)
  assert.ok(start > 0 && end > start, "找不到 openEntry")
  const openBody = panel.slice(start, end)
  assert.ok(
    openBody.includes("recommendVariable(next, variables, breakpoints, doc)?.variable.id"),
    "展开时必须用 core/specCheck.ts 的推荐值"
  )
  assert.ok(openBody.includes("setBindValue(next ?"), "预选走已有下拉的 bindValue")
  assert.ok(!openBody.includes("onAdoptExisting"), "展开不能自动绑定,用户必须点 Bind")

  const rowStart = panel.indexOf("function AuditEntryRow")
  const rowEnd = panel.indexOf("function LayerSection", rowStart)
  assert.ok(rowStart > 0 && rowEnd > rowStart, "找不到 AuditEntryRow")
  const row = panel.slice(rowStart, rowEnd)
  assert.equal(row.match(/<option\b/g)?.length ?? 0, 2, "下拉仍是占位项 + 候选列表,不新增选项")
  assert.equal(row.match(/<button\b/g)?.length ?? 0, 4, "不新增按钮(展开 / 定位 / Bind / Create)")
  assert.ok(row.includes("candidates.map"), "候选仍是原来那一份分类过滤")
  assert.ok(row.includes("title={bindTitle}"), "近似说明挂在下拉已有的 title 上")
})

test("spec-check:近似推荐在下拉 title 说清差值,完全相等说一致", () => {
  assert.ok(
    panel.includes('t("audit.bindNearHint", { px: recommended.maxDelta })'),
    "近似推荐必须给出最大差值"
  )
  assert.ok(panel.includes('t("audit.bindExactHint")'), "完全相等给一致的说明")
})

test("spec-check:窄断点与主断点相同只在签名文字上提示,不加行", () => {
  const start = panel.indexOf("function AuditSignature")
  const end = panel.indexOf("function AuditEntryRow", start)
  assert.ok(start > 0 && end > start, "找不到 AuditSignature")
  const block = panel.slice(start, end)
  assert.ok(block.includes("missedChange({ property, signature }, breakpoints)"))
  assert.ok(block.includes('"audit-signature audit-warn"'), "复用现有警告色,不新造颜色")
  assert.ok(block.includes("title={missedTitle ?? tip}"), "title 点名漏改的断点")
  assert.ok(block.includes('t("audit.sameAsPrimaryHint"'))
  assert.ok(panel.includes("property={entry.property}"), "签名拿到属性才能只对 padding / gap 提示")
  assert.ok(!block.includes("<p"), "不新增提示行")
})

test("spec-check:propertySummary 保留 % 单位", () => {
  const start = panel.indexOf("function propertySummary")
  assert.ok(start > 0, "找不到 propertySummary")
  const block = panel.slice(start, start + 700)
  assert.ok(block.includes(".map(summaryValuePart)"), "带 % 的值保留单位(圆角 50%)")
  assert.ok(!block.includes("String(Math.round(n))"), "旧的无单位取整逻辑已移除")
})

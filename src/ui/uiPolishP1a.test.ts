/**
 * ui-full-audit 工单 P1-A —— 高优交互缺陷与多语言 / 只读漏洞修补的结构闸门。
 *
 * 形制照 anchorSection.test.ts / presetBarGate.test.ts:读源码钉住不回归的静态事实,
 * 五语言文案齐备交给 i18nDict 的类型约束(其它语言少一条就编译不过)。
 * 真机视觉与 Framer 宿主行为仍待验收,这里只保证以后谁改回去会红。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { CATEGORY_ORDER } from "../core/variableGrouping.ts"
import { DICT, type Lang } from "./i18nDict.ts"

const panel = readFileSync(fileURLToPath(new URL("./CaliperPanel.tsx", import.meta.url)), "utf8")
const presetEditor = readFileSync(fileURLToPath(new URL("./PresetEditor.tsx", import.meta.url)), "utf8")
const slotCell = readFileSync(fileURLToPath(new URL("./SlotCell.tsx", import.meta.url)), "utf8")
const app = readFileSync(fileURLToPath(new URL("../App.tsx", import.meta.url)), "utf8")
const css = readFileSync(fileURLToPath(new URL("../App.css", import.meta.url)), "utf8")

const LANGS: readonly Lang[] = ["zh", "en", "fr", "ja", "es"]

/** 从函数头切到下一个顶层函数,避免正则跨到别的组件里 */
function sliceBetween(source: string, startMarker: string, endMarker?: string): string {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `没找到起点 ${startMarker}`)
  if (endMarker === undefined) return source.slice(start)
  const end = source.indexOf(endMarker, start + 1)
  assert.ok(end > start, `没找到终点 ${endMarker}`)
  return source.slice(start, end)
}

test("P1-A #1:NewVariableRow 的分类走 CATEGORY_ORDER,不再写死两种", () => {
  const row = sliceBetween(panel, "function NewVariableRow", "function VariableRow")

  // 遍历全部已知分类,选项文案走 categoryKey(cat)
  assert.match(row, /CATEGORY_ORDER\.map\(\s*cat\s*=>/)
  assert.match(row, /value=\{cat\}/)
  assert.match(row, /\{t\(categoryKey\(cat\)\)\}/)

  // 旧写法必须彻底消失,否则新分类又建不出来
  assert.ok(!/value="spacing"\}>/.test(row), "select 里还留着写死的 spacing option")
  assert.ok(!/value="radius"\}>/.test(row), "select 里还留着写死的 radius option")

  // 六个分类在基准语言里都有文案,不然 select 会渲染出空选项
  for (const cat of CATEGORY_ORDER) {
    const key = `category.${cat}` as keyof (typeof DICT)["zh"]
    for (const lang of LANGS) {
      const text = DICT[lang][key]
      assert.ok(text, `${lang} 缺 ${key},新建分类下拉会是空项`)
    }
  }
})

test("P1-A #2:只读态透传到 Preset 格子,孤儿格对齐 deletedVariableName", () => {
  const section = sliceBetween(presetEditor, "export function PresetPropertySection", "/** 统一格")
  const grid = sliceBetween(presetEditor, "function PresetSlotGrid", "function PresetSlotCell")
  const cell = sliceBetween(presetEditor, "function PresetSlotCell")

  // 两跳都要带下去:section → grid → cell
  assert.match(section, /<PresetSlotGrid[\s\S]*?disabled=\{disabled\}/)
  assert.match(section, /<PresetSlotGrid[\s\S]*?readOnlyTitle=\{readOnlyTitle\}/)
  assert.match(section, /<PresetSlotGrid[\s\S]*?deletedVariableName=\{deletedVariableName\}/)
  assert.match(grid, /<PresetSlotCell[\s\S]*?disabled=\{disabled\}/)
  assert.match(grid, /<PresetSlotCell[\s\S]*?readOnlyTitle=\{readOnlyTitle\}/)
  assert.match(grid, /<PresetSlotCell[\s\S]*?deletedVariableName=\{deletedVariableName\}/)

  // 格子本身:禁用判据合了 read-only,tooltip 优先只读原因
  assert.match(cell, /const cellDisabled = disabled \|\| !active/)
  assert.match(cell, /disabled=\{cellDisabled\}/)
  assert.match(cell, /const disabledHint = readOnlyTitle \?\? inactiveHint/)
  // 禁用按钮不派发 mouseover,载体必须是外层 span
  assert.match(cell, /className="cell-disabled-wrap"[\s\S]{0,120}title=\{disabledHint/)

  // 孤儿态:查退休名单原名字 + 和 Layer 页同一个 .cell-deleted-name
  assert.match(cell, /deletedLabel = unresolved/)
  assert.match(cell, /deletedVariableName\?\.\(variable as string\)/)
  assert.match(cell, /<span className="cell-deleted-name">\{deletedLabel\}<\/span>/)

  // 调用方接上退休名单(和 Layer 页 SlotCell 同一份 findRetiredById)
  assert.match(panel, /deletedVariableName=\{id => findRetiredById\(doc, id\)\?\.name \?\? null\}/)
})

test("P1-A #3:VariableRow 数值框只在 Enter / blur 提交,Escape 放弃草稿", () => {
  const row = sliceBetween(panel, "function VariableRow", "export type AuditFilter")

  // 提交入口只有两个:commitCell(Enter)与 commitCellIfChanged(blur)
  assert.match(row, /const commitCell = \(text: string\): boolean =>/)
  assert.match(row, /const commitCellIfChanged = \(text: string\) =>/)
  assert.match(row, /onKeyDown=\{e => \{[\s\S]*?if \(e\.key === "Enter"\)[\s\S]*?commitCell\(/)
  assert.match(row, /if \(e\.key === "Escape"\)[\s\S]*?setValueDraft\(null\)/)
  assert.match(row, /onBlur=\{\(\) => \{[\s\S]*?commitCellIfChanged\(/)

  // 🔴 数值框的 onChange 里不许再有 onSetValue / setClearTarget ——
  // 每打一个字就写库、删空就弹确认,是这一单的根因。
  assert.ok(row.includes("const raw = e.target.value"), "没找到数值框的 onChange")
  const onChange = row.slice(row.indexOf("const raw = e.target.value")).slice(0, 900)
  assert.ok(!onChange.includes("onSetValue("), "onChange 里还在直接写库")
  assert.ok(!onChange.includes("setClearTarget("), "onChange 里还在弹清空确认")
})

test("P1-A #3:改名框支持 Enter 提交,和按钮同一判据", () => {
  const row = sliceBetween(panel, "function VariableRow", "export type AuditFilter")
  assert.match(row, /const submitRename = \(\) => \{[\s\S]*?renameDisabled \|\| isNameTooLong\(draft\)[\s\S]*?onRename\(trimmed\)/)
  // 输入框和按钮共用同一个函数,不许两套规则
  assert.equal((row.match(/onClick=\{submitRename\}/g) ?? []).length, 1)
  assert.match(row, /className="rename"[\s\S]{0,400}onKeyDown=\{e => \{[\s\S]*?submitRename\(\)/)
})

test("P1-A #4:Escape 一律取消,不再把未确认的 raw 提交出去", () => {
  // PresetEditor:Escape 只关弹层,不调 commitRaw
  const cell = sliceBetween(presetEditor, "function PresetSlotCell")
  assert.match(cell, /if \(e\.key === "Escape"\)[\s\S]*?pickedRef\.current = true[\s\S]*?setOpen\(false\)/)

  // SlotCell:两条取消路径都要先置位,卸载时才不会补提交
  const cancelAt = slotCell.indexOf('if (action.kind === "cancel")')
  assert.ok(cancelAt >= 0, "没找到算式取消分支")
  const cancelBranch = slotCell.slice(cancelAt, cancelAt + 400)
  assert.ok(
    cancelBranch.indexOf("pickedRef.current = true") < cancelBranch.indexOf("onClose()"),
    "算式取消时没置位 pickedRef,卸载会把未确认的算式提交出去"
  )
  const escapeAt = slotCell.lastIndexOf('if (e.key === "Escape") {')
  assert.ok(escapeAt >= 0, "没找到普通数值框的 Escape 分支")
  const escapeBranch = slotCell.slice(escapeAt, escapeAt + 400)
  assert.ok(
    escapeBranch.indexOf("pickedRef.current = true") < escapeBranch.indexOf("onClose()"),
    "Escape 关弹层前没置位 pickedRef,卸载会补提交未确认的值"
  )
  // 卸载补提交那道闸还在
  assert.match(slotCell, /if \(pickedRef\.current\) return/)
})

test("P1-A #5:审计组头走字典,失败页名走 joinNames,不再有中文顿号", () => {
  // 死常量删干净,组头改用 PROPERTY_KEY
  assert.ok(!panel.includes("PROPERTY_LABEL"), "PROPERTY_LABEL 死常量还在")
  const audit = sliceBetween(panel, "export function AuditView", "function suggestedName")
  assert.match(audit, /title=\{t\(PROPERTY_KEY\[property\]\)\}/)

  // App.tsx 页名 / 图层名拼接都走 joinNames(P3/P4 加了一处:定向同步跳过的页)
  assert.ok(!app.includes('.join("、")'), "App.tsx 还有写死的中文顿号拼接")
  assert.equal((app.match(/joinNames\(lang, /g) ?? []).length, 5)
})

test("P1-A #6:progress 带 kind,两颗同步按钮只对得上自己", () => {
  assert.match(app, /export type ProgressKind = "sync-page" \| "sync-site" \| "audit" \| "reset" \| "clear-orphans"/)
  assert.match(app, /type AppProgress = SyncProgress & \{ kind: ProgressKind \}/)

  // 非同步入口都贴了自己的 kind;sync 按 scope 二选一(下面单独钉)
  for (const kind of ["clear-orphans", "audit", "reset"]) {
    assert.ok(app.includes(`kind: "${kind}"`), `App.tsx 没给 ${kind} 入口贴 kind`)
  }
  assert.match(app, /scope === "all-pages" \? "sync-site" : "sync-page"/)

  // 按钮文案按 kind 判,不再看 progress 是否非 null
  assert.match(app, /\{progress\?\.kind === "sync-page"[\s\S]{0,120}t\("toolbar\.syncing"\)/)
  assert.match(app, /\{progress\?\.kind === "sync-site"[\s\S]{0,120}t\("toolbar\.syncing"\)/)
  const footer = sliceBetween(app, "<footer", "{/* Sync site 首次确认弹窗")
  assert.ok(!footer.includes("{progress\n                ?"), "底栏还有只看 progress 非 null 就写 Syncing… 的残留")
})

test("P1-A #7:搜索 0 命中与未绑定 0 命中都有空态和出口", () => {
  assert.match(panel, /q !== "" && filtered\.length === 0[\s\S]{0,120}t\("lib\.searchEmpty"\)/)
  // 有输入才给清空按钮,复用现有 IconClose
  assert.match(panel, /className="lib-search-clear"[\s\S]{0,200}title=\{t\("lib\.searchClear"\)\}[\s\S]{0,120}<IconClose/)
  assert.match(panel, /const unboundEmpty = filter === "unbound" && result\.entries\.length > 0 && visibleCount === 0/)
  assert.match(panel, /unboundEmpty && \([\s\S]{0,400}t\("audit\.unboundEmpty"\)[\s\S]{0,200}t\("audit\.showAll"\)/)

  // 新样式只用令牌,不许现造灰阶
  const added = css.slice(css.indexOf("ui-full-audit P1-A #7"))
  assert.ok(added.length > 0, "App.css 里没找到新空态样式")
  for (const line of added.split("\n")) {
    if (/^\s*(color|background|background-color|border-color|border-radius|gap|padding)\s*:/.test(line)) {
      // `0` / `none` / `inherit` 不算裸字面量(和 cssTokens.test.ts 同口径)
      const value = line.split(":").slice(1).join(":").trim().replace(/;$/, "")
      assert.ok(
        value === "0" || value === "none" || value === "inherit" || /var\(--(caliper|framer)-/.test(value),
        `新样式里出现裸字面量: ${line}`
      )
    }
  }
})

test("P1-A 新增文案五语言齐备", () => {
  for (const key of ["lib.searchEmpty", "lib.searchClear", "audit.unboundEmpty", "audit.showAll"] as const) {
    for (const lang of LANGS) {
      const text = DICT[lang][key]
      assert.ok(text && text.trim() !== "", `${lang} 缺 ${key}`)
    }
  }
})
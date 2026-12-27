/**
 * 2026-12-22 author 真机反馈两条浮层交互的回归测试：
 * ① 浮层打开时来源格常驻高亮 + 浮层箭头指示归属；
 * ② 断点详情层进入编辑态后钉住，不随 hover / 移开切换或关闭，直到提交 / 取消 / 保存。
 * 仓库 UI 测试惯例：源码断言 + 纯函数；渲染级真机复验由负责人在 做。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

function ui(file: string): string {
  return readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
}

function css(): string {
  return readFileSync(new URL("../App.css", import.meta.url), "utf8")
}

test("来源格选中态:浮层打开时格子带 cell-open 高亮类", () => {
  const slotCell = ui("SlotCell.tsx")
  assert.match(slotCell, /const \[open, setOpen\] = useState\(false\)/, "格子自有 open 状态")
  assert.ok(
    slotCell.includes('open ? "cell-open" : ""'),
    "open 时给格子加 cell-open 类"
  )
  const styles = css()
  assert.match(
    styles,
    /\.cell-face\.cell-open\s*\{[^}]*box-shadow[^}]*var\(--framer-color-tint\)/,
    "cell-open 用叠加圆环,已绑格实心填充不被替换"
  )
  assert.match(
    styles,
    /\.cell-face\.cell-open:not\(\.bound\):not\(\.mixed\)\s*\{[^}]*background/,
    "轻底色只给未绑格"
  )
})

test("浮层箭头:Popover 渲染指向触发元素的箭头", () => {
  const popover = ui("Popover.tsx")
  assert.ok(popover.includes('className="popover-arrow"'), "渲染箭头节点")
  assert.ok(popover.includes('flipUp ? "rotate(225deg)" : "rotate(45deg)"'), "上翻时箭头反向(旋转方块描边角朝外)")
  const styles = css()
  assert.match(styles, /\.popover-arrow\s*\{[^}]*z-index:\s*101/, "箭头层级在浮层(100)之上")
  assert.match(styles, /\.popover-arrow\s*\{[^}]*pointer-events:\s*none/, "箭头不吃指针事件")
  assert.match(
    styles,
    /\.popover-arrow\s*\{[^}]*background:\s*var\(--framer-color-bg\)[^}]*border-top:\s*1px solid var\(--framer-color-divider\)/,
    "箭头是浮层本体:面板底色 + divider 描边(2026-12-22 owner:不该用强调色)"
  )
  assert.ok(
    ui("Popover.tsx").includes('transform: flipUp ? "rotate(225deg)" : "rotate(45deg)"'),
    "旋转方块:45° 朝上 / 225° 朝下,描边角朝外"
  )
})

test("断点详情层钉住:编辑中不关闭、不随 hover 切换", () => {
  const list = ui("VariablePickerList.tsx")
  assert.match(list, /const \[isEditing, setIsEditing\] = useState\(false\)/, "编辑态状态")
  assert.match(
    list,
    /const scheduleClose = useCallback\(\(\) => \{\s*\/\/ 编辑中钉住卡片,不关闭\s*if \(isEditing\) return/,
    "scheduleClose 在编辑中直接返回(不关闭)"
  )
  assert.match(
    list,
    /const handleRowEnter = [^=]*=> \(e: React\.MouseEvent\) => \{\s*\/\/ 编辑中钉住卡片,不切换变量\s*if \(isEditing\) return/,
    "hover 换行在编辑中不切换详情卡"
  )
  assert.ok(list.includes("onEditingChange={setIsEditing}"), "编辑态从详情条上报")
})

test("断点详情层释放:提交 / 取消 / 保存都会清 editingBp", () => {
  const bar = ui("breakpointValues.tsx")
  assert.ok(bar.includes("onEditingChange?.(editingBp !== null)"), "编辑态变化上报父组件")
  const clears = (bar.match(/setEditingBp\(null\)/g) ?? []).length
  assert.ok(clears >= 5, `提交/取消/保存/失焦等路径都清编辑态(实际 ${clears} 处)`)
  // TDZ 回归:b0fe58d 的声明顺序不得回退
  assert.ok(
    bar.indexOf("const textOf =") < bar.indexOf("const valueCharacters ="),
    "textOf 仍先于 valueCharacters 声明"
  )
})
test("浮层打开锁外部滚轮:来源格不被划走(2026-12-22 owner 反馈)", () => {
  const popover = ui("Popover.tsx")
  assert.match(
    popover,
    /document\.addEventListener\("wheel", onWheel, \{ capture: true, passive: false \}\)/,
    "capture + 非 passive 才能 preventDefault 外部滚轮"
  )
  assert.match(
    popover,
    /if \(panel\.current\?\.contains\(e\.target as Node\)\) return/,
    "浮层自己的列表滚动不拦"
  )
  assert.match(
    popover,
    /return \(\) => document\.removeEventListener\("wheel", onWheel, \{ capture: true \}\)/,
    "卸载即解锁,不留全局锁"
  )
})

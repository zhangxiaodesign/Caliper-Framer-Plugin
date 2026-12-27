/**
 * / 、B2:抽屉拖拽手柄第一帧跳位 + Outdated 文字不可点。
 *
 * B1 的纯逻辑(`nextSplitHeight`)拆在同目录的 splitPaneHeight.ts 里,原因见
 * 那份文件头部注释(Node --test 不认 .tsx 里的 JSX;项目 ESLint 也不许 .tsx
 * 既导出组件又导出别的东西)。这里直接 import 真实实现来测,不是另抄一份。
 *
 * B2 是纯 JSX 结构问题(Outdated 的 <span> 是不是 button 的兄弟节点),没有
 * 纯函数可提,所以像 Gates.test.ts 里其它 .tsx 结构闸门一样读源码文本判断。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { nextSplitHeight, MIN_HEIGHT, TOP_RESERVE } from "./splitPaneHeight.ts"

test("起点不动 → 高度不变(旧的绝对高度算法会返回 800-500=300,这就是那个 bug)", () => {
  assert.equal(nextSplitHeight(200, 500, 500, 800), 200)
})

test("向上拖 30px → 高度增加 30", () => {
  assert.equal(nextSplitHeight(200, 500, 470, 800), 230)
})

test("下夹限 → MIN_HEIGHT", () => {
  assert.equal(nextSplitHeight(200, 500, 900, 800), MIN_HEIGHT)
})

test("上夹限 → viewportHeight - TOP_RESERVE", () => {
  assert.equal(nextSplitHeight(200, 500, 0, 800), 800 - TOP_RESERVE)
})

const splitPaneSrc = readFileSync(fileURLToPath(new URL("./SplitPane.tsx", import.meta.url)), "utf8")

test("Outdated 文字必须在 button 内部,不再是兄弟节点", () => {
  const buttonCloseIndex = splitPaneSrc.indexOf("</button>")
  const outdatedTextIndex = splitPaneSrc.indexOf("audit.outdated")
  const headerCloseIndex = splitPaneSrc.indexOf("</header>")
  assert.ok(buttonCloseIndex > -1, "split-refresh button 必须存在")
  assert.ok(outdatedTextIndex > -1, "audit.outdated 必须仍然渲染")
  assert.ok(
    outdatedTextIndex < buttonCloseIndex,
    "audit.outdated 必须出现在 </button> 之前(移进按钮内部)"
  )

  // split-outdated 这个 span 不再作为 button 的兄弟出现:</button> 到 </header>
  // 之间(header 里 button 之外的区域)不应该再出现它。
  const betweenButtonAndHeader = splitPaneSrc.slice(buttonCloseIndex, headerCloseIndex)
  assert.ok(
    !betweenButtonAndHeader.includes("split-outdated"),
    "split-outdated 不得再作为 button 的兄弟节点出现"
  )
})

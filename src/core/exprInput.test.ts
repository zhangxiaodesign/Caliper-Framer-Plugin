/**
 * 算式输入框状态机(core/exprInput.ts)的规则测试。
 *
 * 面板里没有 jsdom,交互规则全靠这一层纯函数落地 —— 这里的每条断言
 * 对应 BRIEF 的一条交互,组件只负责把 state 画出来。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  backspace,
  deleteForward,
  EXPR_PREFIX,
  expressionInputFromValue,
  insertReference,
  insertScaleStep,
  isEmptyExpression,
  isExpressionText,
  keyAction,
  matchScaleSteps,
  matchVariables,
  matchVariablesUnified,
  moveCaret,
  parseState,
  pendingQuery,
  pendingScaleQuery,
  startExpressionFrom,
  replaceText,
  startExpression,
  toParseText,
  visibleMatches,
  type ExprInputState,
} from "./exprInput.ts"
import { formatExpression, sameExprValue } from "./expression.ts"
import type { DesignVariable } from "./types.ts"

function variable(id: string, name: string, category: DesignVariable["category"] = "spacing"): DesignVariable {
  return { id, name, category, values: { "*": 24 } }
}

const SPACING_MD = variable("v_md", "spacing.md")
const SPACING_SM = variable("v_sm", "spacing.sm")
const SPACING_NUM = variable("v_num", "spacing.16-12")
const HEADER_HEIGHT = variable("v_hh", "header.height")
const ALL = [SPACING_MD, SPACING_SM, SPACING_NUM, HEADER_HEIGHT]

function typed(text: string, caret = text.length): ExprInputState {
  return replaceText(startExpression(), text, caret)
}

// ── 进入 / 退出 ────────────────────────────────────────────────

test("算式框:进去就是框首一个 =,光标在等号后", () => {
  const state = startExpression()
  assert.equal(state.text, "= ")
  assert.equal(state.caret, 2)
  assert.equal(isExpressionText(state.text), true)
  assert.equal(isExpressionText("24"), false)
  // 提交前什么都没写 —— 按空算式算,不当语法错骂人
  assert.equal(isEmptyExpression(state), true)
})

test("算式框:从数字进去不丢值,从别的写法进去给空的 = ", () => {
  const seeded = startExpressionFrom("24")
  assert.equal(seeded.text, "= 24 ")
  const parsed = parseState(seeded, ALL)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.value, { expr: [{ coef: 24 }] })
  assert.equal(startExpressionFrom("—").text, "= ")
  assert.equal(startExpressionFrom("").text, "= ")
})

// ── 待匹配词 ──────────────────────────────────────────────────

test("待匹配词:字母 / 点 / 横线,以及两段之间的空格", () => {
  assert.deepEqual(pendingQuery("= sp", 4), { start: 2, end: 4, text: "sp" })
  assert.deepEqual(pendingQuery("= sp md", 7), { start: 2, end: 7, text: "sp md" })
  assert.deepEqual(pendingQuery("= spacing.16-12", 15), { start: 2, end: 15, text: "spacing.16-12" })
  // 引用之后接着打:只认最后一个词,不把整条算式当搜索词
  assert.deepEqual(pendingQuery("= spacing.md + sp", 17), { start: 15, end: 17, text: "sp" })
})

test("待匹配词:数字 / 运算符 / 空格之后不弹匹配", () => {
  assert.equal(pendingQuery("= 2", 3), null)
  assert.equal(pendingQuery("= spacing.md + 2", 17), null)
  assert.equal(pendingQuery("= spacing.md × ", 17), null)
  assert.equal(pendingQuery("= ", 2), null)
  // 16-12 以数字开头 = 常量,不是搜索词
  assert.equal(pendingQuery("= 16-12", 7), null)
  // 光标紧跟在空格后 = 上一个词已确认(选入引用之后),不弹匹配
  assert.equal(pendingQuery("= spacing.md ", 13), null)
})

// ── 匹配与排序 ────────────────────────────────────────────────

test("匹配:前缀优先,短的排前面", () => {
  const names = matchVariables("sp", ALL).map(v => v.name)
  assert.deepEqual(names.slice(0, 2), ["spacing.md", "spacing.sm"])
  assert.ok(names.includes("spacing.16-12"))
  assert.ok(!names.includes("header.height"), "前缀没命中的不该混进来")
})

test("匹配:分段模糊 spmd / sp md 都能找到 spacing.md", () => {
  assert.deepEqual(matchVariables("spmd", ALL).map(v => v.name), ["spacing.md"])
  assert.deepEqual(matchVariables("sp md", ALL).map(v => v.name), ["spacing.md"])
  // 顺序有意义:md 在前匹配不到,不许倒着拼
  assert.deepEqual(matchVariables("md sp", ALL), [])
})

test("匹配:首字母缩写也能命中(header.height ← hd)", () => {
  assert.deepEqual(matchVariables("hd", ALL).map(v => v.name), ["header.height"])
})

test("匹配:Esc 关掉列表后不再弹,继续打字又回来", () => {
  const state = typed("= sp")
  assert.equal(visibleMatches(state, ALL).length > 0, true)
  const closed = keyAction(state, "Escape", ALL)
  assert.equal(closed.kind, "update")
  if (closed.kind !== "update") return
  assert.deepEqual(visibleMatches(closed.state, ALL), [])
  const retyped = replaceText(closed.state, "= spa", 5)
  assert.equal(visibleMatches(retyped, ALL).length > 0, true)
})

// ── 选入引用 ──────────────────────────────────────────────────

test("选入引用:整段替换成一个标签,后面留一个空格", () => {
  const state = insertReference(typed("= sp"), SPACING_MD)
  assert.equal(state.text, "= spacing.md ")
  assert.equal(state.caret, state.text.length)
  assert.deepEqual(
    state.refs.map(ref => ({ start: ref.start, end: ref.end, id: ref.id })),
    [{ start: 2, end: 12, id: "v_md" }]
  )
  // 引用之后接着打 + 再引用下一个
  const plus = replaceText(state, "= spacing.md + h", 17)
  assert.deepEqual(pendingQuery(plus.text, plus.caret), { start: 15, end: 16, text: "h" })
  const second = insertReference(plus, HEADER_HEIGHT)
  assert.equal(second.text, "= spacing.md + header.height ")
  assert.deepEqual(second.refs.map(ref => ref.id), ["v_md", "v_hh"])
})

test("提交:标签按 id 解析,名字不好写也不会存错", () => {
  const awkward = variable("v_space", "spacing 16")
  const state = insertReference(typed("= sp"), awkward)
  assert.equal(state.text, "= spacing 16 ")
  // 文本解析不回来(名字带空格),但 span 记着 id → 换成 var:<id> 再解析
  assert.equal(toParseText(state), "= var:v_space ")
  const parsed = parseState(state, [awkward])
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.value, { expr: [{ coef: 1, ref: { ref: "variable", id: "v_space" } }] })
})

test("提交:数字与运算符照常走 parseExpression", () => {
  const state = replaceText(typed("= sp"), "= spacing.md × 2", "= spacing.md × 2".length)
  // 手动补上 span(用户没走选入路径,直接打名字也可以)
  const parsed = parseState({ ...state, refs: [] }, ALL)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.value, { expr: [{ coef: 2, ref: { ref: "variable", id: "v_md" } }] })
})

test("提交:解析失败给的是 expression.ts 的错误码,不另造一套", () => {
  const unknown = parseState(replaceText(typed("= nope"), "= nope", 6), ALL)
  assert.equal(unknown.ok, false)
  if (unknown.ok) return
  assert.equal(unknown.code, "unknown-variable")
  assert.equal(unknown.detail, "nope")

  const dangling = parseState(replaceText(typed("= spacing.md +"), "= spacing.md +", 15), ALL)
  assert.equal(dangling.ok, false)
  if (dangling.ok) return
  assert.equal(dangling.code, "syntax")

  const empty = parseState(startExpression(), ALL)
  assert.equal(empty.ok, false)
  if (empty.ok) return
  assert.equal(empty.code, "empty")
})

// ── 退格:两段删 + 整体选中 ────────────────────────────────────

test("退格:还有内容时先整体选中,再退格才清空,再退格删 =", () => {
  const state = typed("= spacing.md × 2")
  const first = backspace(state)
  assert.equal(first.kind, "select")
  if (first.kind !== "select") return
  assert.equal(first.state.caret, 2)
  assert.equal(first.state.selectionEnd, state.text.length)

  // 有选区时第二次退格走原生删除(清空内容,留下 `= `)
  assert.equal(backspace(first.state).kind, "native")
  const cleared = replaceText(first.state, "= ", 2)
  // 第三次:只剩等号 → 退出算式框
  assert.equal(backspace(cleared).kind, "exit")
})

test("退格:标签整块选中,第二段才删", () => {
  const inserted = insertReference(typed("= sp"), SPACING_MD)
  const atSpanEnd = moveCaret(inserted, inserted.refs[0].end)
  const first = backspace(atSpanEnd)
  assert.equal(first.kind, "select")
  if (first.kind !== "select") return
  assert.equal(first.state.caret, 2)
  assert.equal(first.state.selectionEnd, 12)

  // 选中标签后按退格 = 原生删选区,标签连同它的 id 一起走
  const afterDelete = replaceText(first.state, "= ", 2)
  assert.deepEqual(afterDelete.refs, [])
})

test("Delete:标签起点处同样整块选中", () => {
  const inserted = insertReference(typed("= sp"), SPACING_MD)
  const atSpanStart = moveCaret(inserted, inserted.refs[0].start)
  const result = deleteForward(atSpanStart)
  assert.equal(result.kind, "select")
  if (result.kind !== "select") return
  assert.equal(result.state.caret, 2)
  assert.equal(result.state.selectionEnd, 12)
})

test("退格:在中间改字不受防误删影响", () => {
  const state = moveCaret(typed("= spacing.md"), 6)
  assert.equal(backspace(state).kind, "native")
})

// ── 回车 / Tab / Esc / ↑↓ ─────────────────────────────────────

test("回车:有高亮项时选入引用,不算提交", () => {
  const action = keyAction(typed("= sp"), "Enter", ALL)
  assert.equal(action.kind, "update")
  if (action.kind !== "update") return
  assert.equal(action.state.text, "= spacing.md ")
})

test("回车:没有待匹配词时提交", () => {
  const action = keyAction(typed("= spacing.md + 2"), "Enter", ALL)
  assert.equal(action.kind, "submit")
})

test("Tab:有高亮项时同样选入;没有匹配就不抢焦点", () => {
  const withMatch = keyAction(typed("= sp"), "Tab", ALL)
  assert.equal(withMatch.kind, "update")
  const withoutMatch = keyAction(typed("= spacing.md + 2"), "Tab", ALL)
  assert.equal(withoutMatch.kind, "pending")
})

test("Esc:先关匹配,再取消编辑", () => {
  const first = keyAction(typed("= sp"), "Escape", ALL)
  assert.equal(first.kind, "update")
  if (first.kind !== "update") return
  assert.equal(keyAction(first.state, "Escape", ALL).kind, "cancel")
})

test("↑↓:夹在列表两端,不循环;高亮项决定回车选谁", () => {
  const state = typed("= sp")
  const matches = visibleMatches(state, ALL)
  assert.ok(matches.length >= 2)

  const first = keyAction(state, "ArrowDown", ALL)
  assert.equal(first.kind, "update")
  if (first.kind !== "update") return
  assert.equal(first.state.highlight, 1)

  const up = keyAction(first.state, "ArrowUp", ALL)
  assert.equal(up.kind, "update")
  if (up.kind !== "update") return
  assert.equal(up.state.highlight, 0)

  const clamped = keyAction(up.state, "ArrowUp", ALL)
  assert.equal(clamped.kind, "update")
  if (clamped.kind !== "update") return
  assert.equal(clamped.state.highlight, 0)

  // 第二次下移后回车 = 选第二项
  const second = keyAction(first.state, "Enter", ALL)
  assert.equal(second.kind, "update")
  if (second.kind !== "update") return
  assert.equal(second.state.refs[0]?.id, matches[1].id)
})

test("退格删掉 =:键位动作直接是退出算式框", () => {
  assert.equal(keyAction(typed("= "), "Backspace", ALL).kind, "exit")
  assert.equal(EXPR_PREFIX, "=")
})

// ── 已有算式值还原 ────────────────────────────────────────────

test("已有算式值:点进去就是算式框,文本和 formatExpression 一致", () => {
  const value = {
    expr: [
      { coef: 1, ref: { ref: "variable" as const, id: "v_md" } },
      { coef: -2, ref: { ref: "variable" as const, id: "v_hh" } },
    ],
  }
  const state = expressionInputFromValue(value, ALL)
  assert.equal(state.text, formatExpression(value, ALL))
  assert.equal(state.text, "= spacing.md - header.height × 2")
  assert.deepEqual(state.refs.map(ref => ref.id), ["v_md", "v_hh"])

  const parsed = parseState(state, ALL)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(sameExprValue(parsed.value, value), true)
})

test("已有算式值:刻度项也跟着还原", () => {
  const value = { expr: [{ coef: 1, ref: { ref: "scale" as const, step: 6 } }] }
  const state = expressionInputFromValue(value, ALL)
  assert.equal(state.text, "= scale:6")
  const parsed = parseState(state, ALL)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(sameExprValue(parsed.value, value), true)
})

test("已有算式值:名字带空格也能还原并解析回同一个 id", () => {
  const awkward = variable("v_space", "spacing 16")
  const value = { expr: [{ coef: 1, ref: { ref: "variable" as const, id: "v_space" } }] }
  const state = expressionInputFromValue(value, [awkward])
  assert.equal(state.text, "= spacing 16")
  const parsed = parseState(state, [awkward])
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(sameExprValue(parsed.value, value), true)
})

test("算式 2.0:TreeExprValue 还原标签并无损往返", () => {
  const parsed = parseState(typed("= (spacing.md + header.height) / 2"), ALL)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const restored = expressionInputFromValue(parsed.value, ALL)
  assert.equal(restored.text, "= (spacing.md + header.height) / 2")
  assert.deepEqual(restored.refs.map(ref => ref.id), ["v_md", "v_hh"])
  const again = parseState(restored, ALL)
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(sameExprValue(again.value, parsed.value), true)
})

test("算式 2.0:# 标尺像素查询、候选排序与按档位索引插入", () => {
  const scale = { base: 4 }
  assert.deepEqual(pendingScaleQuery("= #", 3), { start: 2, end: 3, text: "" })
  assert.deepEqual(pendingScaleQuery("= #15", 5), { start: 2, end: 5, text: "15" })

  const exactList = matchScaleSteps("16", scale)
  assert.equal(exactList[0]?.step, 4)
  assert.equal(exactList[0]?.exact, true)

  const nearList = matchScaleSteps("15", scale)
  assert.equal(nearList[0]?.step, 4)
  assert.equal(nearList[0]?.nearest, true)

  const inserted = insertScaleStep(typed("= #15"), 4, scale)
  assert.equal(inserted.text, "= #16 ")
  assert.equal(toParseText(inserted), "= scale:4 ")
  const parsed = parseState(inserted, ALL, { scale })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.value, { expr: [{ coef: 1, ref: { ref: "scale", step: 4 } }] })
})

test("算式 2.0:统一搜索框数字兼搜变量名与解析值,全角 ＝ 识别为算式", () => {
  assert.equal(isExpressionText("＝ spacing.md"), true)
  const hits = matchVariablesUnified("16", ALL, v => (v.id === "v_md" ? "16px" : "24px"))
  // spacing.16-12 命中名字,spacing.md 命中值 16px
  assert.deepEqual(hits.map(v => v.id), ["v_num", "v_md"])
})

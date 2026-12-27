/**
 * 算式输入框的状态机 —— 纯函数,不碰 React / framer。
 *
 * 的交互:不加第二个搜索框,就在数值输入框里打字,
 * 打字即搜索 variable,回车 / Tab 选入引用,回车在没有匹配时 = 提交。
 * 组件只负责把 state 画出来、把按键转过来(见 ui/SlotCell.tsx 与
 * ui/breakpointValues.tsx),判断全在这里 —— 组件测试环境没有 DOM,规则必须纯。
 *
 * 三个不变量:
 * 1. **引用存 id**:插入标签时记下 span + id,提交时把 span 换成 `var:<id>`
 * 再交给 core/expression.ts 解析。名字里有空格 / 以数字开头也照样能存对。
 * 2. **退格永远先选中**:`=` 后面还有内容时,第一次退格只整体选中;
 * 标签同样两段删。一次退格丢不掉整条算式。
 * 3. **不造第二套解析**:解析一律 parseExpression,这里只做文本整形。
 */

import {
  nearestScaleStep,
  numberText,
  parseExpression,
  type ExpressionParse,
  type ParseExpressionOptions,
} from "./expression.ts"
import {
  ANY_BREAKPOINT,
  isExprValue,
  isScaleRef,
  isTreeExprValue,
  type DesignVariable,
  type ExprBinaryOp,
  type ExprNode,
  type ExprTerm,
  type ExprValue,
  type ScaleRule,
  type VariableValue,
} from "./types.ts"

/** 算式框的标记 —— 框首一个 `=`(显示时后面跟一个空格) */
export const EXPR_PREFIX = "="

/** 输入框里「第一个字符是 = 或全角 ＝」就算算式框 —— 和 CLI 的 `=...` 口径一致 */
export function isExpressionText(text: string): boolean {
  const trimmed = text.trimStart()
  return trimmed.startsWith(EXPR_PREFIX) || trimmed.startsWith("＝")
}

/** 一段整块标签:输入框文本里 [start, end) 对应哪个 variable 或标尺档位 */
export interface ExprRefSpan {
  start: number
  end: number
  id: string
  name: string
  /** 若为标尺 `#<px>` 标签,记下绑定档位索引,提交时还原为 `scale:<step>` */
  scaleStep?: number
}

/** 标尺 `#<px>` 候选档位 */
export interface ScaleCandidate {
  step: number
  px: number
  exact: boolean
  nearest: boolean
}

/** 光标处正在打的「待匹配词」;[start, end) 就是插入引用时要替换的范围 */
export interface ExprQuery {
  start: number
  end: number
  text: string
}

export interface ExprInputState {
  text: string
  caret: number
  selectionEnd: number
  refs: readonly ExprRefSpan[]
  /** Esc 关掉过匹配列表 —— 文本 / 光标再动才恢复 */
  matchesClosed: boolean
  /** 匹配列表里的高亮项下标(越界按最后一项算) */
  highlight: number
}

/** 进入算式框:空的 `= `,光标在等号后面 */
export function startExpression(): ExprInputState {
  const text = `${EXPR_PREFIX} `
  return {
    text,
    caret: text.length,
    selectionEnd: text.length,
    refs: [],
    matchesClosed: false,
    highlight: 0,
  }
}

/**
 * 从普通数值框进算式框(打 `=` 时)。
 *
 * 框里本来就是一个数字 → 变成 `= 24`,不丢值(数字本来就是合法的算式一项);
 * 其余情况(空 / 混值 / 已全选)给一个空的 `= `。
 */
export function startExpressionFrom(text: string): ExprInputState {
  const trimmed = text.trim()
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const seeded = `${EXPR_PREFIX} ${trimmed} `
    return {
      text: seeded,
      caret: seeded.length,
      selectionEnd: seeded.length,
      refs: [],
      matchesClosed: false,
      highlight: 0,
    }
  }
  return startExpression()
}

/** `=` / `＝` 之后到第一个非空格的位置 —— 防误删的「整体选中」从这里开始 */
function prefixEnd(text: string): number {
  const lead = text.length - text.trimStart().length
  const first = text[lead]
  if (first !== EXPR_PREFIX && first !== "＝") return 0
  let pos = lead + 1
  while (pos < text.length && text[pos] === " ") pos++
  return pos
}

function expressionBody(text: string): string {
  const trimmed = text.trimStart()
  if (trimmed.startsWith(EXPR_PREFIX) || trimmed.startsWith("＝")) {
    return trimmed.slice(1)
  }
  return trimmed
}

/** 丢掉已经对不上原文的 span(用户改字 / 删字之后) */
export function pruneRefs(refs: readonly ExprRefSpan[], text: string): ExprRefSpan[] {
  return refs.filter(
    span => span.end <= text.length && text.slice(span.start, span.end) === span.name
  )
}

/**
 * 文本 / 光标变了之后的统一入口。
 *
 * 高亮回到第一项、Esc 关掉的列表重新打开 —— 用户又开始打字了,就该继续给候选。
 */
export function replaceText(
  state: ExprInputState,
  text: string,
  selectionStart: number | null,
  selectionEnd?: number | null
): ExprInputState {
  const caret = Math.max(0, Math.min(selectionStart ?? text.length, text.length))
  const end = Math.max(caret, Math.min(selectionEnd ?? caret, text.length))
  return {
    text,
    caret,
    selectionEnd: end,
    refs: pruneRefs(state.refs, text),
    matchesClosed: false,
    highlight: 0,
  }
}

/** 只移动光标(点一下、按方向键)—— 不改文本,但要重新算待匹配词 */
export function moveCaret(
  state: ExprInputState,
  caret: number,
  selectionEnd?: number | null
): ExprInputState {
  return replaceText(state, state.text, caret, selectionEnd)
}

const WORD = /[\p{L}\p{N}._-]/u
const LETTER = /\p{L}/u

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char)
}

/**
 * 光标处的待匹配词。
 *
 * 组成:字母 / 数字 / 点 / 横线 / 下划线,以及**两段之间**的空格(`sp md`)。
 * 不含字母(纯数字、`-`、`+ …`)时返回 null —— 打数字或运算符不该弹匹配。
 */
export function pendingQuery(text: string, caret: number): ExprQuery | null {
  const at = Math.max(0, Math.min(caret, text.length))
  // 光标紧跟在空格后 = 上一个词已经确认(选入引用之后就是这种状态),
  // 这时不该弹匹配,列表恢复全部,方便接着打 + 或再引用一个
  if (at > 0 && text[at - 1] === " ") return null
  let start = at
  while (start > 0) {
    const previous = text[start - 1]
    if (isWord(previous)) {
      start--
      continue
    }
    // 词与词之间允许一个空格:`sp md`,但不能跨过运算符 / 行首
    if (previous === " " && start - 2 >= 0 && isWord(text[start - 2])) {
      start--
      continue
    }
    break
  }
  const raw = text.slice(start, at)
  const trimmed = raw.trimEnd()
  if (trimmed.length === 0) return null
  // 必须以字母开头(数字开头是常量,`-` 开头是负号)—— 否则不弹匹配
  if (!LETTER.test(trimmed[0])) return null
  if (!LETTER.test(trimmed)) return null
  return { start, end: start + trimmed.length, text: trimmed }
}

/** 去掉分隔符 + 小写 —— 分段模糊匹配的比较基准 */
function compact(text: string): string {
  return text.replace(/[\s._-]+/g, "").toLowerCase()
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(part => part.length > 0)
}

function isSubsequence(haystack: string, needle: string): boolean {
  let pos = 0
  for (const char of needle) {
    const found = haystack.indexOf(char, pos)
    if (found < 0) return false
    pos = found + 1
  }
  return true
}

/**
 * 一段待匹配词对某个名字的得分,越小越靠前;null = 不匹配。
 *
 * 0 名字的某一段以它开头(`sp` → `spacing.md`)
 * 1 名字整体以它开头
 * 2 名字的某一段包含它(`ace` → `spacing`)
 * 3 分段模糊(`spmd` → `spacing.md`,s-p-m-d 依次出现)
 */
function segmentScore(segment: string, parts: readonly string[], whole: string): number | null {
  const needle = segment.toLowerCase()
  if (needle.length === 0) return null
  if (parts.some(part => part.startsWith(needle))) return 0
  if (whole.toLowerCase().startsWith(needle)) return 1
  if (parts.some(part => part.includes(needle))) return 2
  if (isSubsequence(compact(whole), compact(needle))) return 3
  return null
}

/**
 * 名字对整段待匹配词的得分。
 *
 * 空格分开的每段都要**按顺序**落在名字的某一段上 —— `sp md` 命中 `spacing.md`,
 * 但 `md sp` 不命中(顺序就是人打字的顺序)。
 */
export function queryScore(query: string, name: string): number | null {
  const parts = words(name)
  if (parts.length === 0) return null
  const segments = query
    .trim()
    .split(/\s+/)
    .filter(segment => segment.length > 0)
  if (segments.length === 0) return null
  if (segments.length === 1) return segmentScore(segments[0], parts, name)

  let total = 0
  let from = 0
  for (const segment of segments) {
    let best: { index: number; score: number } | null = null
    const needle = segment.toLowerCase()
    for (let index = from; index < parts.length; index++) {
      const part = parts[index]
      const score = part.startsWith(needle) ? 0 : part.includes(needle) ? 2 : null
      if (score !== null) {
        best = { index, score }
        break
      }
    }
    if (best === null) return null
    total += best.score
    from = best.index + 1
  }
  return total
}

/**
 * 候选排序:得分 → 名字短 → 字典序(稳定,同分保持原顺序)。
 * 只做匹配,不做分类过滤 —— 分类由调用方把候选列表先筛好(面板本来就这么传)。
 */
export function matchVariables(
  query: string,
  variables: readonly DesignVariable[]
): DesignVariable[] {
  const scored = variables
    .map((variable, index) => ({ variable, index, score: queryScore(query, variable.name) }))
    .filter(
      (entry): entry is { variable: DesignVariable; index: number; score: number } =>
        entry.score !== null
    )
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score
    if (a.variable.name.length !== b.variable.name.length) {
      return a.variable.name.length - b.variable.name.length
    }
    const byName = a.variable.name.localeCompare(b.variable.name)
    if (byName !== 0) return byName
    return a.index - b.index
  })
  return scored.map(entry => entry.variable)
}

/**
 * 光标处正在打的 `#` / `#<px>` 标尺像素查询。
 * 例如 `= #` → `{ start: 2, end: 3, text: "" }`；`= #16` → `{ start: 2, end: 5, text: "16" }`。
 */
export function pendingScaleQuery(text: string, caret: number): ExprQuery | null {
  const at = Math.max(0, Math.min(caret, text.length))
  let start = at
  while (start > 0 && /[0-9.]/.test(text[start - 1])) {
    start--
  }
  if (start === 0 || text[start - 1] !== "#") return null
  const hashPos = start - 1
  // `#` 之前不能紧贴字母/数字/点/下划线(避免误把某词中间的 `#` 当标尺)
  if (hashPos > 0 && /[\p{L}\p{N}._-]/u.test(text[hashPos - 1])) return null
  const query = text.slice(start, at)
  if (query.length > 0 && !/^\d+(?:\.\d*)?$/.test(query)) return null
  return { start: hashPos, end: at, text: query }
}

/**
 * 按 `#<px>` 查询生成标尺档位候选(所见即所得按像素值匹配,底层按档位索引绑定)。
 *
 * - 空查询(`#`):返回 1..maxSteps 档常用阶梯;
 * - 数字查询(`#16` / `#15`):最接近的档位排第一(精确标 `exact: true`,近似标 `nearest: true`),
 * 后面附相邻档位方便微调。
 */
export function matchScaleSteps(
  query: string,
  scale: ScaleRule | null | undefined,
  maxSteps = 12
): ScaleCandidate[] {
  if (!scale || !Number.isFinite(scale.base) || scale.base <= 0) return []
  const trimmed = query.trim()
  if (trimmed.length === 0) {
    return Array.from({ length: maxSteps }, (_, i) => {
      const step = i + 1
      const px = Math.round(step * scale.base * 100) / 100
      return { step, px, exact: false, nearest: false }
    })
  }
  const targetPx = Number(trimmed)
  if (!Number.isFinite(targetPx) || targetPx < 0) return []
  const best = nearestScaleStep(targetPx, scale)
  const steps = new Set<number>()
  steps.add(best.step)
  for (let delta = 1; delta <= 4; delta++) {
    if (best.step - delta >= 1) steps.add(best.step - delta)
    steps.add(best.step + delta)
  }
  const list = [...steps]
    .filter(step => step >= 0)
    .map(step => {
      const px = Math.round(step * scale.base * 100) / 100
      const exact = Math.abs(px - targetPx) < 1e-6
      const nearest = step === best.step && !exact
      return { step, px, exact, nearest, dist: Math.abs(px - targetPx) }
    })
    .sort((a, b) => {
      if (a.step === best.step) return -1
      if (b.step === best.step) return 1
      if (a.dist !== b.dist) return a.dist - b.dist
      return a.step - b.step
    })
  return list.slice(0, 6).map(({ step, px, exact, nearest }) => ({ step, px, exact, nearest }))
}

/**
 * 统一搜索框(普通模式)变量匹配:
 * 同时支持字母模糊搜索 + 数字匹配变量名(如 `16-12`)与解析值(如 `16px`),
 * 名字匹配排在纯数值命中之前。
 */
export function matchVariablesUnified(
  query: string,
  variables: readonly DesignVariable[],
  resolveValueText?: (variable: DesignVariable) => string | null
): DesignVariable[] {
  const trimmed = query.trim()
  if (trimmed.length === 0) return [...variables]
  const lower = trimmed.toLowerCase()
  const scored: { variable: DesignVariable; index: number; score: number }[] = []

  variables.forEach((variable, index) => {
    const nameScore = queryScore(trimmed, variable.name)
    if (nameScore !== null) {
      scored.push({ variable, index, score: nameScore })
      return
    }
    if (resolveValueText) {
      const valText = resolveValueText(variable)
      if (valText !== null) {
        const valLower = valText.toLowerCase()
        if (valLower === lower || valLower === `${lower}px`) {
          scored.push({ variable, index, score: 4 })
          return
        }
        if (valLower.includes(lower)) {
          scored.push({ variable, index, score: 5 })
        }
      }
    }
  })

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score
    if (a.variable.name.length !== b.variable.name.length) {
      return a.variable.name.length - b.variable.name.length
    }
    const byName = a.variable.name.localeCompare(b.variable.name)
    if (byName !== 0) return byName
    return a.index - b.index
  })
  return scored.map(entry => entry.variable)
}

function shiftRefs(
  refs: readonly ExprRefSpan[],
  replaceStart: number,
  replaceEnd: number,
  insertedLength: number,
  text: string
): ExprRefSpan[] {
  const delta = insertedLength - (replaceEnd - replaceStart)
  const shifted: ExprRefSpan[] = []
  for (const ref of refs) {
    if (ref.end <= replaceStart) {
      shifted.push(ref)
    } else if (ref.start >= replaceEnd) {
      shifted.push({ ...ref, start: ref.start + delta, end: ref.end + delta })
    }
  }
  return pruneRefs(shifted, text)
}

/** 选入标尺档位 `#<px>`,记录 `scaleStep` span(提交时还原 `scale:<step>`) */
export function insertScaleStep(
  state: ExprInputState,
  step: number,
  scale: ScaleRule
): ExprInputState {
  const query = pendingScaleQuery(state.text, state.caret)
  const start = query?.start ?? state.caret
  const end = query?.end ?? state.caret
  const before = state.text.slice(0, start)
  const after = state.text.slice(end)
  const leadSpacer = before.length > 0 && !/[\s=(]$/.test(before) ? " " : ""
  const px = Math.round(step * scale.base * 100) / 100
  const label = `#${numberText(px)}`
  const spacer = after.startsWith(" ") ? "" : " "
  const inserted = `${leadSpacer}${label}${spacer}`
  const text = `${before}${inserted}${after}`
  const spanStart = start + leadSpacer.length
  const span: ExprRefSpan = {
    start: spanStart,
    end: spanStart + label.length,
    id: `scale:${step}`,
    name: label,
    scaleStep: step,
  }
  const refs = shiftRefs(state.refs, start, end, inserted.length, text).filter(
    other => other.end <= span.start || other.start >= span.end
  )
  const caret = span.end + spacer.length
  return {
    text,
    caret,
    selectionEnd: caret,
    refs: [...refs, span].sort((a, b) => a.start - b.start),
    matchesClosed: false,
    highlight: 0,
  }
}

/** 当前该显示的匹配项(空数组 = 不弹匹配,列表恢复全部) */
export function visibleMatches(
  state: ExprInputState,
  variables: readonly DesignVariable[]
): DesignVariable[] {
  if (state.matchesClosed) return []
  const query = pendingQuery(state.text, state.caret)
  if (query === null) return []
  return matchVariables(query.text, variables)
}

/** 高亮项;没有匹配时 null */
export function highlightedMatch(
  state: ExprInputState,
  variables: readonly DesignVariable[]
): DesignVariable | null {
  const matches = visibleMatches(state, variables)
  if (matches.length === 0) return null
  const index = Math.min(Math.max(state.highlight, 0), matches.length - 1)
  return matches[index] ?? null
}

/** ↑↓ 换高亮(到头 / 到尾都夹住,不循环 —— Mac 菜单手感) */
export function moveHighlight(
  state: ExprInputState,
  variables: readonly DesignVariable[],
  delta: number
): ExprInputState {
  const matches = visibleMatches(state, variables)
  if (matches.length === 0) return state
  const next = Math.min(Math.max(state.highlight + delta, 0), matches.length - 1)
  if (next === state.highlight) return state
  return { ...state, highlight: next }
}

/**
 * 把选中的 variable 插成整块标签。
 *
 * 待匹配词整段替换成名字,后面补一个空格,继续打 `+ 2` 不用自己补空格;
 * span 记下 id —— 名字不好写(带空格 / 数字开头)也只影响显示,不影响存。
 */
export function insertReference(state: ExprInputState, variable: DesignVariable): ExprInputState {
  const query = pendingQuery(state.text, state.caret)
  const start = query?.start ?? state.caret
  const end = query?.end ?? state.caret
  const before = state.text.slice(0, start)
  const after = state.text.slice(end)
  const leadSpacer = before.length > 0 && !/[\s=(]$/.test(before) ? " " : ""
  const spacer = after.startsWith(" ") ? "" : " "
  const inserted = `${leadSpacer}${variable.name}${spacer}`
  const text = `${before}${inserted}${after}`
  const spanStart = start + leadSpacer.length
  const span: ExprRefSpan = {
    start: spanStart,
    end: spanStart + variable.name.length,
    id: variable.id,
    name: variable.name,
  }
  const refs = shiftRefs(state.refs, start, end, inserted.length, text).filter(
    other => other.end <= span.start || other.start >= span.end
  )
  const caret = span.end + spacer.length
  return {
    text,
    caret,
    selectionEnd: caret,
    refs: [...refs, span].sort((a, b) => a.start - b.start),
    matchesClosed: false,
    highlight: 0,
  }
}

/** Esc 第一次:只关匹配列表,算式框保留 */
export function closeMatches(state: ExprInputState): ExprInputState {
  return { ...state, matchesClosed: true, highlight: 0 }
}

/**
 * 退格的结果。
 *
 * native 交给浏览器(改中间的字、删普通字符)
 * select 只选中一段(防误删的第一段),不删内容
 * exit 删的是一整个 `=`,退出算式框
 */
export type ExprBackspace =
  | { kind: "native" }
  | { kind: "select"; state: ExprInputState }
  | { kind: "exit" }

/**
 * 退格规则:
 *
 * 1. 有选区 → 正常删选区;
 * 2. 框里只剩 `=` → 退出算式框(回到普通数值框);
 * 3. 光标正好在一个标签末尾 → 整块选中它(第二段才删掉);
 * 4. 光标在末尾、`=` 后面还有内容 → **整条**先选中,再退格才清空;
 * 5. 其余正常删。
 */
export function backspace(state: ExprInputState): ExprBackspace {
  if (state.caret !== state.selectionEnd) return { kind: "native" }
  if (state.caret <= 0) return { kind: "native" }
  if (expressionBody(state.text).trim() === "") return { kind: "exit" }

  const span = state.refs.find(ref => ref.end === state.caret && ref.start < ref.end)
  if (span !== undefined) {
    return {
      kind: "select",
      state: { ...state, caret: span.start, selectionEnd: span.end },
    }
  }

  const contentStart = prefixEnd(state.text)
  if (state.caret === state.text.length && state.text.length > contentStart) {
    return {
      kind: "select",
      state: { ...state, caret: contentStart, selectionEnd: state.text.length },
    }
  }
  return { kind: "native" }
}

/** Delete 键:标签起点处的整块删除,同样两段 */
export function deleteForward(state: ExprInputState): ExprBackspace {
  if (state.caret !== state.selectionEnd) return { kind: "native" }
  const span = state.refs.find(ref => ref.start === state.caret && ref.start < ref.end)
  if (span !== undefined) {
    return {
      kind: "select",
      state: { ...state, caret: span.start, selectionEnd: span.end },
    }
  }
  return { kind: "native" }
}

/** 一个按键的处理结果 —— 组件据此决定 preventDefault / 提交 / 取消 */
export type ExprKeyAction =
  | { kind: "pending" }
  | { kind: "update"; state: ExprInputState }
  | { kind: "submit" }
  | { kind: "cancel" }
  | { kind: "exit" }

/**
 * 按键 → 动作。
 *
 * 回车 / Tab:有高亮项 = 选入引用;没有 = 回车提交(Tab 维持焦点移动,不偷偷提交)。
 * Esc:先关匹配,再取消编辑。
 * 退格 / Delete:见 backspace / deleteForward。
 */
export function keyAction(
  state: ExprInputState,
  key: string,
  variables: readonly DesignVariable[]
): ExprKeyAction {
  const matches = visibleMatches(state, variables)
  switch (key) {
    case "ArrowDown":
      return matches.length === 0
        ? { kind: "pending" }
        : { kind: "update", state: moveHighlight(state, variables, 1) }
    case "ArrowUp":
      return matches.length === 0
        ? { kind: "pending" }
        : { kind: "update", state: moveHighlight(state, variables, -1) }
    case "Enter": {
      const target = highlightedMatch(state, variables)
      if (target !== null) return { kind: "update", state: insertReference(state, target) }
      return { kind: "submit" }
    }
    case "Tab": {
      const target = highlightedMatch(state, variables)
      if (target !== null) return { kind: "update", state: insertReference(state, target) }
      return { kind: "pending" }
    }
    case "Escape":
      return matches.length > 0
        ? { kind: "update", state: closeMatches(state) }
        : { kind: "cancel" }
    case "Backspace": {
      const result = backspace(state)
      if (result.kind === "select") return { kind: "update", state: result.state }
      if (result.kind === "exit") return { kind: "exit" }
      return { kind: "pending" }
    }
    case "Delete": {
      const result = deleteForward(state)
      if (result.kind === "select") return { kind: "update", state: result.state }
      return { kind: "pending" }
    }
    default:
      return { kind: "pending" }
  }
}

/**
 * 提交用的文本:每个标签换成 `var:<id>`。
 *
 * 名字只用于显示 —— 带空格 / 以数字开头的名字直接写进算式解析不回来,
 * 换成 id 就一定对得上。span 已按当前文本剪过,不会错位。
 */
export function toParseText(state: ExprInputState): string {
  let text = state.text
  for (const span of [...state.refs].sort((a, b) => b.start - a.start)) {
    const token =
      span.scaleStep !== undefined ? `scale:${numberText(span.scaleStep)}` : `var:${span.id}`
    text = `${text.slice(0, span.start)}${token}${text.slice(span.end)}`
  }
  return text
}

/** 提交:和 CLI 同一个解析器,错误码也同一套 */
export function parseState(
  state: ExprInputState,
  variables: readonly DesignVariable[],
  options?: ParseExpressionOptions
): ExpressionParse {
  return options
    ? parseExpression(toParseText(state), variables, options)
    : parseExpression(toParseText(state), variables)
}

/** 只是「= 」→ 还没写东西,不算语法错,面板按空算式处理 */
export function isEmptyExpression(state: ExprInputState): boolean {
  return expressionBody(state.text).trim() === ""
}

function refText(
  term: ExprTerm,
  variables: readonly DesignVariable[]
): { text: string; span?: { id: string; name: string } } {
  const ref = term.ref
  if (ref === undefined) return { text: numberText(Math.abs(term.coef)) }
  if (isScaleRef(ref)) return { text: `scale:${numberText(ref.step)}` }
  const variable = variables.find(candidate => candidate.id === ref.id)
  if (variable === undefined) return { text: `var:${ref.id}` }
  const suffix = Math.abs(term.coef) === 1 ? "" : ` × ${numberText(Math.abs(term.coef))}`
  return { text: `${variable.name}${suffix}`, span: { id: variable.id, name: variable.name } }
}

function astInputPrecedence(op: ExprBinaryOp): number {
  return op === "+" || op === "-" ? 1 : 2
}

function appendAstToInput(
  node: ExprNode,
  variables: readonly DesignVariable[],
  buf: { text: string; refs: ExprRefSpan[] },
  parentPrec = 0,
  isRightChild = false
): void {
  switch (node.kind) {
    case "num":
      buf.text += numberText(node.value)
      return
    case "ref": {
      const ref = node.ref
      if (isScaleRef(ref)) {
        buf.text += `scale:${numberText(ref.step)}`
        return
      }
      const variable = variables.find(candidate => candidate.id === ref.id)
      if (variable === undefined) {
        buf.text += `var:${ref.id}`
        return
      }
      const start = buf.text.length
      buf.text += variable.name
      buf.refs.push({
        start,
        end: start + variable.name.length,
        id: variable.id,
        name: variable.name,
      })
      return
    }
    case "neg": {
      const needsParen = node.operand.kind === "bin" && astInputPrecedence(node.operand.op) < 2
      buf.text += needsParen ? "-(" : "-"
      appendAstToInput(node.operand, variables, buf, needsParen ? 0 : 3, false)
      if (needsParen) buf.text += ")"
      return
    }
    case "bin": {
      const prec = astInputPrecedence(node.op)
      const needWrap = prec < parentPrec || (isRightChild && prec === parentPrec)
      if (needWrap) buf.text += "("
      appendAstToInput(node.left, variables, buf, prec, false)
      const sym = node.op === "*" ? "×" : node.op
      buf.text += ` ${sym} `
      appendAstToInput(node.right, variables, buf, prec, true)
      if (needWrap) buf.text += ")"
      return
    }
  }
}

/**
 * 已有的算式值 → 输入框状态(点进去就是算式框,标签已还原)。
 *
 * 文本按 formatExpression 的写法拼(共用 numberText,显示不会两套);
 * 区别只有一处:名字能查到就写名字(哪怕解析器不认),因为 id 记在 span 里。
 */
export function expressionInputFromValue(
  value: ExprValue,
  variables: readonly DesignVariable[]
): ExprInputState {
  if (isTreeExprValue(value)) {
    const buf = { text: `${EXPR_PREFIX} `, refs: [] as ExprRefSpan[] }
    appendAstToInput(value.ast, variables, buf)
    return {
      text: buf.text,
      caret: buf.text.length,
      selectionEnd: buf.text.length,
      refs: buf.refs,
      matchesClosed: false,
      highlight: 0,
    }
  }

  let text = `${EXPR_PREFIX} `
  const refs: ExprRefSpan[] = []
  value.expr.forEach((term, index) => {
    const head = refText(term, variables)
    // 首项把符号贴在名字前;其余项用 ` + ` / ` - ` 连接
    const sign = index === 0 ? (term.coef < 0 ? "-" : "") : term.coef < 0 ? " - " : " + "
    const start = text.length + sign.length
    text += `${sign}${head.text}`
    if (head.span) {
      refs.push({
        start,
        end: start + head.span.name.length,
        id: head.span.id,
        name: head.span.name,
      })
    }
  })
  return {
    text,
    caret: text.length,
    selectionEnd: text.length,
    refs,
    matchesClosed: false,
    highlight: 0,
  }
}

/** 值是不是算式(断点输入框据此决定「点进去直接是算式框」) */
export function valueIsExpression(value: VariableValue | null | undefined): value is ExprValue {
  return value !== null && value !== undefined && isExprValue(value)
}

/** 算式值写进哪一档 —— 和「把当前值存为变量」同一条:所有断点 */
export function expressionValues(value: ExprValue): Record<string, VariableValue> {
  return { [ANY_BREAKPOINT]: value }
}

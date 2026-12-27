/**
 * 算式的文字形式(算式 2.0) —— 纯函数,不碰 framer / React。
 *
 * 数据里存的是结构化的 `ExprValue`(见 core/types.ts),字符串只出现在
 * **输入 / 显示**这一层。这样读盘、同步、drift 都不需要再解析文本。
 *
 * 支持的写法:
 * `= spacing.md × 2` (纯线性 → `{ expr: [...] }`,schema 8)
 * `= header.height + spacing.md`
 * `= scale:6 + 2` / `= #24 + 2` (`#<px>` 按最接近标尺档位索引绑定)
 * `= (width - padding * 2) / 3` (含括号或多变量乘除 → `{ ast: ... }`,schema 9)
 * `= spacing.md * spacing.sm`
 *
 * 容错与自动纠错(结果中返回 `autofixes` 供 UI 预览条提示):
 * - 中文全角符号自动转半角:`＝ ＋ － ＊ ／ （ ） ÷` 与全角空格
 * - 省略乘号自动补全:`2(a+b)` → `2 * (a+b)`、`(a+b)(c+d)`、`2spacing.md`
 * - 变量名大小写容错:精确匹配失败时,全库唯一忽略大小写命中则自动匹配
 * - 漏写右括号自动补齐:行尾缺 `)` 自动补齐(多余 `)` 或空 `()` 仍报错)
 * - `#<px>` 非精确倍数的标尺像素按最接近档位索引绑定并记录近似提示
 */

import {
  MAX_EXPR_DEPTH,
  MAX_EXPR_TERMS,
  isExprNode,
  isExprValue,
  isScaleRef,
  isTreeExprValue,
  isVariableRef,
  valueReferencesVariable,
  type DesignVariable,
  type ExprBinaryOp,
  type ExprNode,
  type ExprTerm,
  type ExprValue,
  type ScaleRef,
  type ScaleRule,
  type VariableRef,
} from "./types.ts"

export type ExpressionErrorCode =
  | "empty"
  | "syntax"
  | "divide-by-zero"
  | "unknown-variable"
  | "ambiguous-variable"
  | "no-scale"

export interface ExpressionError {
  ok: false
  code: ExpressionErrorCode
  /** 出错位置上的原文 / 名字 —— UI 用它填文案,CLI 的 message 已拼好 */
  detail: string
  /** 面向 CLI 的英文句子;面板按 code + detail 走 i18n */
  message: string
}

export type ExpressionAutofixKind =
  | "fullwidth"
  | "implicit-mul"
  | "case-match"
  | "close-paren"
  | "nearest-scale"

export interface ExpressionAutofix {
  kind: ExpressionAutofixKind
  from: string
  to: string
}

export interface ParseExpressionOptions {
  /** 配置了标尺时允许 `#<px>` 按最接近档位索引解析为 `ScaleRef` */
  scale?: ScaleRule
}

export type ExpressionParse =
  | { ok: true; value: ExprValue; autofixes?: ExpressionAutofix[] }
  | ExpressionError

/**
 * 名字能直接写进算式的前提:不含空白、括号、运算符与 `#`。
 *
 * 减号 `-` **允许**出现在名字里(自动名就是 `spacing.16-12` 这种)——
 * 按「最长名字优先」匹配,`a-b` 在存在同名 variable 时就当名字,否则就是 a 减 b。
 * 含空格的仍然必须写 `var:<id>`。
 */
const NAME_SAFE = /^[^\s+−×*/()#＝＋－＊／（）÷]+$/

/**
 * 显示层写名字的额外条件 —— 保证 `parse(format(x)) ≡ x`。
 *
 * - 数字开头的名字会被先读成常量(`24`、`16-12` 都是自动名),必须写 `var:<id>`
 * - `-` 开头的名字会被读成「负号 + 后面的东西」
 * - `var:` / `scale:` 开头会被当成引用前缀
 * - 重名时解析器判 ambiguous-variable
 */
const NAME_UNSAFE_START = /^[0-9-]/
const RESERVED_NAME_PREFIX = /^(?:var:|scale:)/

const IDENT_RE = /[A-Za-z0-9_-]+/y
const NUMBER_RE = /^\d+(?:\.\d+)?/
const BOUNDARY_RE = /[\s+\-−×*/()]/

const FULLWIDTH_MAP: Record<string, string> = {
  "＝": "=",
  "＋": "+",
  "－": "-",
  "＊": "*",
  "／": "/",
  "（": "(",
  "）": ")",
  "÷": "/",
  "\u3000": " ",
}

/** 按目标像素值找最接近的标尺档位索引(至少 1 档,0px 归 0 档) */
export function nearestScaleStep(
  px: number,
  scale: ScaleRule
): { step: number; exact: boolean; resolvedPx: number } {
  const base = scale.base
  const rawStep = px <= 0 ? 0 : Math.max(1, Math.round(px / base))
  const resolvedPx = Math.round(rawStep * base * 100) / 100
  const exact = Math.abs(resolvedPx - px) < 1e-6
  return { step: rawStep, exact, resolvedPx }
}

function normalizeFullwidth(text: string): { text: string; changed: boolean } {
  let out = ""
  let changed = false
  for (const ch of text) {
    const mapped = FULLWIDTH_MAP[ch]
    if (mapped !== undefined) {
      out += mapped
      changed = true
    } else {
      out += ch
    }
  }
  return { text: out, changed }
}

interface Cursor {
  text: string
  pos: number
}

function skipSpaces(c: Cursor): void {
  while (c.pos < c.text.length && /\s/.test(c.text[c.pos])) c.pos++
}

function readNumber(c: Cursor): number | null {
  const match = NUMBER_RE.exec(c.text.slice(c.pos))
  if (match === null) return null
  const n = Number(match[0])
  if (!Number.isFinite(n)) return null
  c.pos += match[0].length
  return n
}

function syntaxError(detail: string, message: string): ExpressionError {
  return { ok: false, code: "syntax", detail, message }
}

/** 从当前位置找最长的 variable 名(必须整词命中,末尾是边界) */
function matchName(
  c: Cursor,
  variables: readonly DesignVariable[],
  caseInsensitive: boolean
): { matched: DesignVariable[]; raw: string } | null {
  let bestLen = 0
  let bestCanonical: string | null = null
  const sliceLower = caseInsensitive ? c.text.slice(c.pos).toLowerCase() : ""

  for (const variable of variables) {
    const name = variable.name
    if (name.length === 0 || !NAME_SAFE.test(name)) continue
    if (name.length < bestLen) continue
    const hit = caseInsensitive
      ? sliceLower.startsWith(name.toLowerCase())
      : c.text.startsWith(name, c.pos)
    if (!hit) continue
    const after = c.text[c.pos + name.length]
    if (after !== undefined && !BOUNDARY_RE.test(after)) continue
    if (name.length > bestLen) {
      bestLen = name.length
      bestCanonical = caseInsensitive ? name.toLowerCase() : name
    }
  }

  if (bestCanonical === null) return null
  const raw = c.text.slice(c.pos, c.pos + bestLen)
  const matched = variables.filter(variable =>
    caseInsensitive
      ? variable.name.toLowerCase() === bestCanonical
      : variable.name === bestCanonical
  )
  return { matched, raw }
}

interface ParsedNode {
  node: ExprNode
  /** 是否显式写过括号 —— 显式括号保留树结构,让 `formatExpression` 忠实还原本意 */
  parenthesized?: boolean
}

type ParseNodeResult = { ok: true; parsed: ParsedNode } | ExpressionError

function canStartImplicitFactorAfterNumber(
  c: Cursor,
  variables: readonly DesignVariable[]
): boolean {
  if (c.pos >= c.text.length) return false
  const ch = c.text[c.pos]
  if (ch === "(" || ch === "#") return true
  if (c.text.startsWith("var:", c.pos) || c.text.startsWith("scale:", c.pos)) return true
  if (matchName(c, variables, false) !== null) return true
  if (matchName(c, variables, true) !== null) return true
  return false
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n
}

function tryFlattenLinearTerm(node: ExprNode): ExprTerm | null {
  if (node.kind === "num") {
    return Number.isFinite(node.value) ? { coef: normalizeZero(node.value) } : null
  }
  if (node.kind === "ref") {
    return { coef: 1, ref: node.ref }
  }
  if (node.kind === "neg") {
    const inner = tryFlattenLinearTerm(node.operand)
    if (inner === null) return null
    const coef = normalizeZero(-inner.coef)
    return Number.isFinite(coef) ? { ...inner, coef } : null
  }
  if (node.kind === "bin" && (node.op === "*" || node.op === "/")) {
    const left = tryFlattenLinearTerm(node.left)
    const right = tryFlattenLinearTerm(node.right)
    if (left === null || right === null) return null
    if (node.op === "/") {
      // 线性项只允许除以非零常数
      if (right.ref !== undefined || right.coef === 0) return null
      const coef = normalizeZero(left.coef / right.coef)
      return Number.isFinite(coef) ? { ...(left.ref ? { ref: left.ref } : {}), coef } : null
    }
    // 乘法:最多一侧带 ref
    if (left.ref !== undefined && right.ref !== undefined) return null
    const coef = normalizeZero(left.coef * right.coef)
    if (!Number.isFinite(coef)) return null
    const ref = left.ref ?? right.ref
    return ref !== undefined ? { coef, ref } : { coef }
  }
  return null
}

function tryFlattenLinear(node: ExprNode, out: ExprTerm[]): boolean {
  if (node.kind === "bin" && (node.op === "+" || node.op === "-")) {
    if (!tryFlattenLinear(node.left, out)) return false
    if (node.op === "+") {
      return tryFlattenLinear(node.right, out)
    }
    const rightTerms: ExprTerm[] = []
    if (!tryFlattenLinear(node.right, rightTerms)) return false
    // 只有单一项(非括号展开)才归并进线性数组,保证 `a - (b + c)` 保持树形
    if (rightTerms.length !== 1) return false
    const negated = { ...rightTerms[0], coef: -rightTerms[0].coef }
    if (!Number.isFinite(negated.coef)) return false
    out.push(negated)
    return out.length <= MAX_EXPR_TERMS
  }
  const term = tryFlattenLinearTerm(node)
  if (term === null) return false
  out.push(term)
  return out.length <= MAX_EXPR_TERMS
}

/**
 * `= ...` → `ExprValue`。
 *
 * 找不到 / 重名 / 语法错误都返回带 code 的错误,不抛异常 —— 面板与 CLI 都要
 * 能把错误显示成一个正常的输入提示。
 */
export function parseExpression(
  text: string,
  variables: readonly DesignVariable[],
  options?: ParseExpressionOptions
): ExpressionParse {
  const normalized = normalizeFullwidth(text)
  const autofixes: ExpressionAutofix[] = []
  if (normalized.changed) {
    autofixes.push({ kind: "fullwidth", from: text.trim(), to: normalized.text.trim() })
  }

  const trimmed = normalized.text.trim()
  if (!trimmed.startsWith("=")) {
    return syntaxError(trimmed, "An expression must start with =")
  }

  const body = trimmed.slice(1)
  if (body.trim().length === 0) {
    return { ok: false, code: "empty", detail: trimmed, message: "The expression is empty" }
  }

  const c: Cursor = { text: body, pos: 0 }
  let parseDepth = 0

  function parseAdd(): ParseNodeResult {
    parseDepth++
    if (parseDepth > MAX_EXPR_DEPTH + 4) {
      return syntaxError(trimmed, "The expression is too deep")
    }
    try {
      const first = parseMul()
      if (!first.ok) return first
      let left = first.parsed

      for (;;) {
        skipSpaces(c)
        const ch = c.text[c.pos]
        if (ch !== "+" && ch !== "-" && ch !== "−") break
        const op: ExprBinaryOp = ch === "+" ? "+" : "-"
        c.pos++
        skipSpaces(c)
        if (c.pos >= c.text.length) {
          return syntaxError(ch, "The expression ends with an operator")
        }
        const right = parseMul()
        if (!right.ok) return right
        left = {
          node: { kind: "bin", op, left: left.node, right: right.parsed.node },
        }
      }

      return { ok: true, parsed: left }
    } finally {
      parseDepth--
    }
  }

  function parseMul(): ParseNodeResult {
    const first = parseUnary()
    if (!first.ok) return first
    let left = first.parsed

    for (;;) {
      const beforeSpaces = c.pos
      skipSpaces(c)
      const hadSpace = c.pos > beforeSpaces
      const ch = c.text[c.pos]

      if (ch === "*" || ch === "×" || ch === "/") {
        const op: ExprBinaryOp = ch === "/" ? "/" : "*"
        c.pos++
        skipSpaces(c)
        if (c.pos >= c.text.length) {
          return syntaxError(ch, `${ch} needs an operand after it`)
        }
        const right = parseUnary()
        if (!right.ok) return right
        if (op === "/" && right.parsed.node.kind === "num" && right.parsed.node.value === 0) {
          return { ok: false, code: "divide-by-zero", detail: "0", message: "Can't divide by 0" }
        }
        left = {
          node: { kind: "bin", op, left: left.node, right: right.parsed.node },
        }
        continue
      }

      // 省略乘号自动补全:
      // 1. `2(a+b)` / `(a+b)(c+d)` / `2(a+b)(c+d)`
      // 2. `2spacing.md` / `2#16`(数字紧贴标识符,中间无空格)
      const implicitParen =
        ch === "(" &&
        (left.node.kind === "num" || left.parenthesized === true || left.node.kind === "bin")
      const implicitAdjacent =
        !hadSpace &&
        left.node.kind === "num" &&
        canStartImplicitFactorAfterNumber(c, variables)

      if (implicitParen || implicitAdjacent) {
        const nextPreview = c.text[c.pos] ?? ""
        autofixes.push({
          kind: "implicit-mul",
          from: nextPreview,
          to: `* ${nextPreview}`,
        })
        const right = parseUnary()
        if (!right.ok) return right
        left = {
          node: { kind: "bin", op: "*", left: left.node, right: right.parsed.node },
        }
        continue
      }

      break
    }

    return { ok: true, parsed: left }
  }

  function parseUnary(): ParseNodeResult {
    skipSpaces(c)
    if (c.pos >= c.text.length) {
      return syntaxError(c.text.slice(-1), "The expression ends with an operator")
    }
    const ch = c.text[c.pos]
    if (ch === "+") {
      c.pos++
      return parseUnary()
    }
    if (ch === "-" || ch === "−") {
      c.pos++
      const inner = parseUnary()
      if (!inner.ok) return inner
      // `-4` 直接并进 num 节点,减少一层 neg(保持线性常量一致,且规范 -0 → 0)
      if (inner.parsed.node.kind === "num" && !inner.parsed.parenthesized) {
        return {
          ok: true,
          parsed: { node: { kind: "num", value: normalizeZero(-inner.parsed.node.value) } },
        }
      }
      return {
        ok: true,
        parsed: { node: { kind: "neg", operand: inner.parsed.node } },
      }
    }
    return parsePrimary()
  }

  function parsePrimary(): ParseNodeResult {
    skipSpaces(c)
    if (c.pos >= c.text.length) {
      return syntaxError(c.text.slice(-1), "Unexpected end of expression")
    }

    const ch = c.text[c.pos]

    // ── 括号 ──
    if (ch === "(") {
      c.pos++
      skipSpaces(c)
      if (c.pos < c.text.length && c.text[c.pos] === ")") {
        return syntaxError("()", "Empty parentheses are not allowed")
      }
      const inner = parseAdd()
      if (!inner.ok) return inner
      skipSpaces(c)
      if (c.pos < c.text.length && c.text[c.pos] === ")") {
        c.pos++
      } else if (c.pos >= c.text.length) {
        // 行尾漏写右括号自动补齐
        autofixes.push({ kind: "close-paren", from: "", to: ")" })
      } else {
        return syntaxError(c.text[c.pos], `Expected ")" before "${c.text[c.pos]}"`)
      }
      return { ok: true, parsed: { node: inner.parsed.node, parenthesized: true } }
    }

    if (ch === ")") {
      return syntaxError(")", 'Unexpected ")"')
    }

    // ── var:<id> ──
    if (c.text.startsWith("var:", c.pos)) {
      c.pos += "var:".length
      IDENT_RE.lastIndex = c.pos
      const match = IDENT_RE.exec(c.text)
      const id = match?.[0] ?? ""
      if (id.length === 0) {
        return syntaxError("var:", "var: needs a variable id, for example var:v_abc123")
      }
      c.pos += id.length
      return { ok: true, parsed: { node: { kind: "ref", ref: { ref: "variable", id } } } }
    }

    // ── scale:<n> ──
    if (c.text.startsWith("scale:", c.pos)) {
      c.pos += "scale:".length
      const step = readNumber(c)
      if (step === null) {
        return syntaxError("scale:", "scale: needs a number, for example scale:6")
      }
      return { ok: true, parsed: { node: { kind: "ref", ref: { ref: "scale", step } } } }
    }

    // ── #<px> 标尺像素直写(按最接近档位索引绑定) ──
    if (ch === "#") {
      c.pos++
      const px = readNumber(c)
      if (px === null) {
        return syntaxError("#", "# needs a pixel value, for example #16")
      }
      if (!options?.scale || !Number.isFinite(options.scale.base) || options.scale.base <= 0) {
        return {
          ok: false,
          code: "no-scale",
          detail: `#${numberText(px)}`,
          message: "Set a scale rule before using # scale shorthand",
        }
      }
      const nearest = nearestScaleStep(px, options.scale)
      if (!nearest.exact) {
        autofixes.push({
          kind: "nearest-scale",
          from: `#${numberText(px)}`,
          to: `#${numberText(nearest.resolvedPx)} (scale:${nearest.step})`,
        })
      }
      return {
        ok: true,
        parsed: { node: { kind: "ref", ref: { ref: "scale", step: nearest.step } } },
      }
    }

    // ── 数字常量 ──
    const n = readNumber(c)
    if (n !== null) {
      return { ok: true, parsed: { node: { kind: "num", value: n } } }
    }

    // ── 变量名(先精确最长匹配,失败再尝试唯一忽略大小写匹配) ──
    const exact = matchName(c, variables, false)
    if (exact !== null) {
      if (exact.matched.length > 1) {
        return {
          ok: false,
          code: "ambiguous-variable",
          detail: exact.matched[0].name,
          message: `More than one variable is named ${exact.matched[0].name}; use var:<id>`,
        }
      }
      c.pos += exact.raw.length
      return {
        ok: true,
        parsed: { node: { kind: "ref", ref: { ref: "variable", id: exact.matched[0].id } } },
      }
    }

    const ci = matchName(c, variables, true)
    if (ci !== null) {
      if (ci.matched.length > 1) {
        return {
          ok: false,
          code: "ambiguous-variable",
          detail: ci.raw,
          message: `More than one variable matches ${ci.raw}; use var:<id>`,
        }
      }
      c.pos += ci.raw.length
      autofixes.push({ kind: "case-match", from: ci.raw, to: ci.matched[0].name })
      return {
        ok: true,
        parsed: { node: { kind: "ref", ref: { ref: "variable", id: ci.matched[0].id } } },
      }
    }

    const rest = c.text.slice(c.pos).split(/[\s+\-−×*/()]/)[0] ?? ""
    if (rest.length === 0) {
      return syntaxError(c.text[c.pos], `Unexpected "${c.text[c.pos]}"`)
    }
    return {
      ok: false,
      code: "unknown-variable",
      detail: rest,
      message: `Unknown variable: ${rest}`,
    }
  }

  const parsed = parseAdd()
  if (!parsed.ok) return parsed

  skipSpaces(c)
  if (c.pos < c.text.length) {
    const next = c.text[c.pos]
    return syntaxError(next, `Unexpected "${next}"`)
  }

  const ast = parsed.parsed.node

  // 能无损扁平为线性项的表达式统一写回 LinearExprValue(保持 schema 8 且保证 format→parse 100% 往返一致)
  const terms: ExprTerm[] = []
  if (tryFlattenLinear(ast, terms) && terms.length > 0 && terms.length <= MAX_EXPR_TERMS) {
    return autofixes.length > 0
      ? { ok: true, value: { expr: terms }, autofixes }
      : { ok: true, value: { expr: terms } }
  }

  // 非线性或含显式括号 → TreeExprValue(schema 9),验证节点数与深度上限
  if (!isExprNode(ast)) {
    return syntaxError(trimmed, "The expression is too deep or has too many terms")
  }

  return autofixes.length > 0
    ? { ok: true, value: { ast }, autofixes }
    : { ok: true, value: { ast } }
}

/**
 * 普通小数写法 —— 不出现指数记法(`1e-7` / `1e+21` 这类）。
 *
 * 指数记法能存进结构,但 `parseExpression` 的数字规则只认十进制,
 * 于是「显示 → 再解析」会变成语法错。这里把指数按位展开。
 */
export function numberText(n: number): string {
  const text = String(n)
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(text)
  if (match === null) return text
  const sign = match[1]
  const digits = match[2] + (match[3] ?? "")
  const point = match[2].length + Number(match[4])
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

/**
 * 这个名字能不能直接写进算式 —— 只有「写出来再解析回来是同一个 variable」才写名字。
 *
 * 名字含空白 / 运算符 / 括号 / `#`、以数字或 `-` 开头、是保留前缀、或者重名,一律退回 `var:<id>`。
 */
function nameIsWritable(name: string, variables: readonly DesignVariable[]): boolean {
  if (name.length === 0) return false
  if (!NAME_SAFE.test(name)) return false
  if (NAME_UNSAFE_START.test(name)) return false
  if (RESERVED_NAME_PREFIX.test(name)) return false
  let count = 0
  for (const variable of variables) {
    if (variable.name === name) count++
  }
  return count === 1
}

function refText(ref: VariableRef | ScaleRef, variables: readonly DesignVariable[]): string {
  if (isScaleRef(ref)) return `scale:${numberText(ref.step)}`
  const target = variables.find(variable => variable.id === ref.id)
  // 引用已删除的 variable:名字没了,退回 `var:<id>`,和 `→ —` 的显示口径一致
  if (target === undefined) return `var:${ref.id}`
  return nameIsWritable(target.name, variables) ? target.name : `var:${ref.id}`
}

function termText(term: ExprTerm, variables: readonly DesignVariable[]): string {
  const abs = Math.abs(term.coef)
  if (term.ref === undefined) return numberText(abs)
  const head = refText(term.ref, variables)
  return abs === 1 ? head : `${head} × ${numberText(abs)}`
}

function opPrecedence(op: ExprBinaryOp): number {
  return op === "+" || op === "-" ? 1 : 2
}

function formatAstNode(
  node: ExprNode,
  variables: readonly DesignVariable[],
  parentPrec = 0,
  isRightChild = false
): string {
  switch (node.kind) {
    case "num":
      return numberText(node.value)
    case "ref":
      return refText(node.ref, variables)
    case "neg": {
      const needsParen = node.operand.kind === "bin" && opPrecedence(node.operand.op) < 2
      const inner = formatAstNode(node.operand, variables, needsParen ? 0 : 3, false)
      return needsParen ? `-(${inner})` : `-${inner}`
    }
    case "bin": {
      const prec = opPrecedence(node.op)
      const left = formatAstNode(node.left, variables, prec, false)
      const right = formatAstNode(node.right, variables, prec, true)
      const sym = node.op === "*" ? "×" : node.op
      const expr = `${left} ${sym} ${right}`
      // 右子树同优先级一律加括号(包含 +/*),保证 AST 结合方向在 format → parse 往返中逐节点不变
      const needWrap = prec < parentPrec || (isRightChild && prec === parentPrec)
      return needWrap ? `(${expr})` : expr
    }
  }
}

/**
 * `ExprValue` → `= spacing.md × 2 - 4` 或 `= (width - padding × 2) / 3`。
 * 乘号统一显示 `×`;引用已删除的 variable 显示 `var:<id>`。
 */
export function formatExpression(value: ExprValue, variables: readonly DesignVariable[]): string {
  if (isTreeExprValue(value)) {
    return `= ${formatAstNode(value.ast, variables)}`
  }
  const parts = value.expr.map((term, index) => {
    const body = termText(term, variables)
    if (index === 0) return term.coef < 0 ? `-${body}` : body
    return term.coef < 0 ? ` - ${body}` : ` + ${body}`
  })
  return `= ${parts.join("")}`
}

/** 结构化相等 —— 历史留底 / 批量「值没变」判断共用,不看字段顺序 */
export function sameExprValue(a: ExprValue, b: ExprValue): boolean {
  return exprKey(a) === exprKey(b)
}

function astKey(node: ExprNode): string {
  switch (node.kind) {
    case "num":
      return `n:${node.value}`
    case "ref":
      return isScaleRef(node.ref) ? `s:${node.ref.step}` : `v:${node.ref.id}`
    case "neg":
      return `-(${astKey(node.operand)})`
    case "bin":
      return `(${node.op} ${astKey(node.left)} ${astKey(node.right)})`
  }
}

/** 稳定的字符串键 —— 只由语义决定,输入顺序影响项顺序(顺序本来就有意义) */
export function exprKey(value: ExprValue): string {
  if (isTreeExprValue(value)) {
    return `t:${astKey(value.ast)}`
  }
  return value.expr
    .map(term => {
      const ref = term.ref
      if (ref === undefined) return `${term.coef}:c`
      if (isScaleRef(ref)) return `${term.coef}:s${ref.step}`
      return `${term.coef}:v${ref.id}`
    })
    .join(",")
}

/**
 * 哪些 variable 引用了它 —— `var:<id>` 和算式里的项都算。
 *
 * 删除保护的正本判定:CLI `DELETE_IN_USE`、面板删除确认、usage 索引共用这一份。
 */
export function variablesReferencing(
  variables: readonly DesignVariable[],
  id: string
): DesignVariable[] {
  return variables.filter(
    candidate =>
      candidate.id !== id &&
      Object.values(candidate.values).some(value => valueReferencesVariable(value, id))
  )
}

function collectAstRefs(node: ExprNode, vars: VariableRef[], scales: number[]): void {
  switch (node.kind) {
    case "num":
      return
    case "ref":
      if (isScaleRef(node.ref)) scales.push(node.ref.step)
      else vars.push(node.ref)
      return
    case "neg":
      collectAstRefs(node.operand, vars, scales)
      return
    case "bin":
      collectAstRefs(node.left, vars, scales)
      collectAstRefs(node.right, vars, scales)
      return
  }
}

/** 算式里引用了哪些 variable(删除保护 / 引用计数用) */
export function exprVariableRefs(value: ExprValue): VariableRef[] {
  if (isTreeExprValue(value)) {
    const vars: VariableRef[] = []
    collectAstRefs(value.ast, vars, [])
    return vars
  }
  return value.expr
    .map(term => term.ref)
    .filter((ref): ref is VariableRef => ref !== undefined && isVariableRef(ref))
}

/** 算式里引用了哪些刻度倍数(刻度栏 / 改基准影响统计用) */
export function exprScaleSteps(value: ExprValue): number[] {
  if (isTreeExprValue(value)) {
    const scales: number[] = []
    collectAstRefs(value.ast, [], scales)
    return scales
  }
  return value.expr
    .map(term => term.ref)
    .filter((ref): ref is ScaleRef => ref !== undefined && isScaleRef(ref))
    .map(ref => ref.step)
}

/**
 * 用了刻度的 variable:顶层 `scale:n` 与算式里的 `scale:n` 项都算 —— 改基准两个都要跟着变。
 * 放 core:面板刻度栏、待同步计数、CLI 共用,不经过 ui/。
 */
export function variablesUsingScale(variables: readonly DesignVariable[]): DesignVariable[] {
  return variables.filter(variable =>
    Object.values(variable.values).some(
      value => isScaleRef(value) || (isExprValue(value) && exprScaleSteps(value).length > 0)
    )
  )
}

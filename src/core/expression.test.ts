/**
 * B1:variable 的值可以写线性算式 —— 解析 / 显示 / 解析成 px。
 *
 * 数据形状是结构化的(不存字符串);这里同时锁住 4 个规格例子、循环、失败原因、
 * 2 位小数和 parse / format 往返。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { formatExpression, parseExpression, sameExprValue, variablesReferencing } from "./expression.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "./valueModel.ts"
import { isLinearExprValue, isTreeExprValue, type DesignVariable, type ExprValue, type LogicalBreakpoint } from "./types.ts"

const BREAKPOINTS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

const VARIABLES: DesignVariable[] = [
  { id: "v_space1", name: "spacing.md", category: "spacing", values: { "*": 16 } },
  { id: "v_header", name: "header.height", category: "layout", values: { desktop: 64, phone: 48 } },
  { id: "v_gutter", name: "gutter", category: "spacing", values: { "*": 24 } },
  { id: "v_pct001", name: "width.percent", category: "size", values: { "*": { unit: "%", value: 50 } } },
  { id: "v_fit001", name: "width.fit", category: "size", values: { "*": "fit" } },
  { id: "v_off001", name: "sticky.off", category: "sticky", values: { "*": "off" } },
]

function context(base?: number): ResolveContext {
  return {
    variables: VARIABLES,
    breakpoints: BREAKPOINTS,
    ...(base === undefined ? {} : { scale: { base } }),
  }
}

function variable(values: DesignVariable["values"], category: DesignVariable["category"] = "spacing"): DesignVariable {
  return { id: "v_target", name: "target", category, values }
}

function px(value: DesignVariable, breakpointId: string | null, base?: number): number | null {
  return resolvedNumber(resolveVariable(context(base), value, breakpointId))
}

function parse(input: string, variables: readonly DesignVariable[] = VARIABLES) {
  const result = parseExpression(input, variables)
  if (!result.ok) assert.fail(`expected ${input} to parse, got ${result.code}: ${result.message}`)
  return result.value
}

// ── 规格里的四个例子 ─────────────────────────────────────────

test("spacing.md × 2 —— 结构是 [{coef:2, ref}],解析成 32", () => {
  assert.deepEqual(parse("= spacing.md × 2"), {
    expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }],
  })
  assert.equal(px(variable({ desktop: parse("= spacing.md × 2") }), "desktop"), 32)
})

test("header.height + spacing.md —— 逐档解析成 80 / 64", () => {
  const parsed = parse("= header.height + spacing.md")
  assert.ok(isLinearExprValue(parsed))
  assert.equal(parsed.expr.length, 2)
  assert.equal(px(variable({ desktop: parsed }), "desktop"), 80)
  assert.equal(px(variable({ desktop: parsed }), "phone"), 64)
})

test("scale:6 + 2 —— 刻度项跟着基准:4 × 6 + 2 = 26,5 × 6 + 2 = 32", () => {
  const values = { "*": parse("= scale:6 + 2") }
  assert.equal(px(variable(values), "desktop", 4), 26)
  assert.equal(px(variable(values), "desktop", 5), 32)
})

test("gutter / 2 —— 存 0.5,解析成 12", () => {
  assert.deepEqual(parse("= gutter / 2"), {
    expr: [{ coef: 0.5, ref: { ref: "variable", id: "v_gutter" } }],
  })
  assert.equal(px(variable({ desktop: parse("= gutter / 2") }), "desktop"), 12)
})

test("减号和常数项 —— A - B 存 -1,B 不存在时的常数项照常相加", () => {
  assert.deepEqual(parse("= spacing.md - gutter"), {
    expr: [
      { coef: 1, ref: { ref: "variable", id: "v_space1" } },
      { coef: -1, ref: { ref: "variable", id: "v_gutter" } },
    ],
  })
  assert.deepEqual(parse("= gutter / 2 + 4"), {
    expr: [
      { coef: 0.5, ref: { ref: "variable", id: "v_gutter" } },
      { coef: 4 },
    ],
  })
  assert.equal(px(variable({ desktop: parse("= gutter / 2 + 4") }), "desktop"), 16)
})

test("var:<id> 写法与名字等价(含空格的引用只能这么写)", () => {
  assert.deepEqual(parse("= var:v_space1 * 2"), parse("= spacing.md * 2"))
})

// ── 失效原因 ─────────────────────────────────────────────────

test("循环(A = B × 2,B = A + 1)→ cycle,不死循环", () => {
  // 建引用时用 var:<id>:那个 variable 还没进库,按名字匹配不到
  const a: DesignVariable = { id: "v_a", name: "a", category: "spacing", values: { "*": parse("= var:v_b × 2", []) } }
  const b: DesignVariable = { id: "v_b", name: "b", category: "spacing", values: { "*": parse("= a + 1", [a]) } }
  const context: ResolveContext = { variables: [a, b], breakpoints: BREAKPOINTS }
  assert.deepEqual(resolveVariable(context, a, "desktop"), {
    kind: "invalid",
    reason: "cycle",
    breakpointId: "desktop",
  })
})

test("引用 % 值 → type-not-allowed(算式只接受像素)", () => {
  assert.deepEqual(resolveVariable(context(), variable({ "*": parse("= width.percent + 4") }), "desktop"), {
    kind: "invalid",
    reason: "type-not-allowed",
    breakpointId: "desktop",
  })
  assert.equal(px(variable({ "*": parse("= width.fit + 4") }), "desktop"), null)
  assert.equal(px(variable({ "*": parse("= sticky.off + 4") }), "desktop"), null)
})

test("被引用的 variable 没有值 → no-value;不存在 → missing-variable", () => {
  const empty: DesignVariable = { id: "v_empty", name: "empty", category: "spacing", values: {} }
  const ctx: ResolveContext = { variables: [...VARIABLES, empty], breakpoints: BREAKPOINTS }
  const missing = resolveVariable({ variables: [], breakpoints: BREAKPOINTS }, variable({ "*": parse("= spacing.md + 1") }), "desktop")
  assert.equal(missing.kind === "invalid" ? missing.reason : null, "missing-variable")
  const noValue = resolveVariable(ctx, variable({ "*": parse("= empty + 1", [...VARIABLES, empty]) }), "desktop")
  assert.equal(noValue.kind === "invalid" ? noValue.reason : null, "no-value")
})

test("算式结果和同分类纯数字同判 —— 负数合法,-0 规范成 0", () => {
  // 纯数字 -22 一直能写;算式不再单独拦负数(负 margin / 负偏移要能用算式)
  const negative = resolveVariable(context(), variable({ "*": parse("= 2 - gutter") }), "desktop")
  assert.deepEqual(negative, { kind: "value", value: -22, breakpointId: "desktop" })

  const zero = resolveVariable(context(), variable({ "*": parse("= 0 - 0.001") }), "desktop")
  assert.equal(zero.kind, "value")
  if (zero.kind === "value") {
    assert.equal(zero.value, 0)
    assert.ok(Object.is(zero.value, 0), "negative zero must be normalised to 0")
  }
})

test("没有刻度却写了 scale: → no-scale", () => {
  const result = resolveVariable(context(), variable({ "*": parse("= scale:6 + 2") }), "desktop")
  assert.deepEqual(result, { kind: "invalid", reason: "no-scale", breakpointId: "desktop" })
})

// ── 精度与往返 ───────────────────────────────────────────────

test("结果保留 2 位小数(25 / 3 → 8.33)", () => {
  const variables: DesignVariable[] = [
    { id: "v_g", name: "g", category: "spacing", values: { "*": 25 } },
  ]
  const ctx: ResolveContext = { variables, breakpoints: BREAKPOINTS }
  const value = parse("= g / 3", variables)
  assert.equal(resolvedNumber(resolveVariable(ctx, { id: "v_t", name: "t", category: "spacing", values: { "*": value } }, "desktop")), 8.33)
})

test("parse / format 往返:四个规格例子和负项", () => {
  const inputs = [
    "= spacing.md × 2",
    "= header.height + spacing.md",
    "= scale:6 + 2",
    "= gutter / 2",
    "= gutter / 2 + 4",
    "= spacing.md - gutter",
    "= 4",
  ]
  for (const input of inputs) {
    const value = parse(input)
    const text = formatExpression(value, VARIABLES)
    assert.deepEqual(parse(text), value, `${input} → ${text}`)
  }
})

test("显示一定能再解析 —— 刁钻名字退回 var:<id>,安全名字照旧写名字", () => {
  const variables: DesignVariable[] = [
    { id: "v_num", name: "24", category: "spacing", values: { "*": 200 } },
    { id: "v_dash", name: "16-12", category: "spacing", values: { "*": 4 } },
    { id: "v_space", name: "with space", category: "spacing", values: { "*": 8 } },
    { id: "v_star", name: "a*b", category: "spacing", values: { "*": 8 } },
    { id: "v_short", name: "space", category: "spacing", values: { "*": 8 } },
    { id: "v_long", name: "space.lg", category: "spacing", values: { "*": 16 } },
    { id: "v_dup1", name: "dup", category: "spacing", values: { "*": 1 } },
    { id: "v_dup2", name: "dup", category: "spacing", values: { "*": 2 } },
    { id: "v_var", name: "var:fake", category: "spacing", values: { "*": 3 } },
    { id: "v_scale", name: "scale:6", category: "spacing", values: { "*": 6 } },
  ]
  for (const item of variables) {
    const value = parse(`= var:${item.id} × 2`, variables)
    const text = formatExpression(value, variables)
    assert.deepEqual(parse(text, variables), value, `${JSON.stringify(item.name)} → ${text}`)
  }
  // 安全名字仍然写名字(不是一律退化)
  assert.equal(formatExpression(parse("= space.lg × 2", variables), variables), "= space.lg × 2")
  assert.equal(formatExpression(parse("= var:v_short × 2", variables), variables), "= space × 2")
})

test("系数用普通小数写法 —— 不出现指数记法,且能再解析", () => {
  const variables: DesignVariable[] = [
    { id: "v_a", name: "a", category: "spacing", values: { "*": 1 } },
  ]
  for (const coef of [1e-7, 1.5e-7, 1e21, 0.3333333333333333, -0.0000002]) {
    const value: ExprValue = { expr: [{ coef, ref: { ref: "variable", id: "v_a" } }] }
    const text = formatExpression(value, variables)
    assert.ok(!/e/i.test(text), `${text} must not use exponent notation`)
    assert.deepEqual(parse(text, variables), value)
  }
  const constant: ExprValue = { expr: [{ coef: 1e-7 }] }
  assert.equal(formatExpression(constant, variables), "= 0.0000001")
  assert.deepEqual(parse("= 0.0000001", variables), constant)
})

test("删除保护的引用清单 —— var:<id> 和算式都算同一条判定", () => {
  const variables: DesignVariable[] = [
    { id: "v_base", name: "base", category: "spacing", values: { "*": 8 } },
    { id: "v_alias", name: "alias", category: "spacing", values: { "*": { ref: "variable", id: "v_base" } } },
    { id: "v_expr", name: "double", category: "spacing", values: { "*": parse("= var:v_base × 2", []) } },
    { id: "v_other", name: "other", category: "spacing", values: { "*": 4 } },
  ]
  assert.deepEqual(
    variablesReferencing(variables, "v_base").map(item => item.id),
    ["v_alias", "v_expr"]
  )
  assert.deepEqual(variablesReferencing(variables, "v_other"), [])
})

test("format 用当前名字显示;引用已删除时退回 var:<id>", () => {
  const value = parse("= spacing.md × 2")
  assert.equal(formatExpression(value, VARIABLES), "= spacing.md × 2")
  const renamed = VARIABLES.map(item => (item.id === "v_space1" ? { ...item, name: "space.base" } : item))
  assert.equal(formatExpression(value, renamed), "= space.base × 2")
  assert.equal(formatExpression(value, []), "= var:v_space1 × 2")
})

// ── 错误文案 ─────────────────────────────────────────────────

test("名字找不到 / 重名 / 语法错都给清楚的 code 和说明", () => {
  const unknown = parseExpression("= nope × 2", VARIABLES)
  assert.equal(unknown.ok, false)
  assert.equal(!unknown.ok && unknown.code, "unknown-variable")
  assert.match(!unknown.ok ? unknown.message : "", /Unknown variable: nope/)

  const ambiguous = parseExpression("= dup + 1", [
    { id: "v_d1", name: "dup", category: "spacing", values: { "*": 1 } },
    { id: "v_d2", name: "dup", category: "spacing", values: { "*": 2 } },
  ])
  assert.equal(!ambiguous.ok && ambiguous.code, "ambiguous-variable")
  assert.match(!ambiguous.ok ? ambiguous.message : "", /use var:<id>/)

  for (const bad of ["spacing.md + 1", "=", "= spacing.md +", "= spacing.md 2", "= ()", "= spacing.md / 0"]) {
    const result = parseExpression(bad, VARIABLES)
    assert.equal(result.ok, false, `${bad} should fail`)
  }
})

test("名字在算式里按整词匹配 —— 前缀相同的名字不会错配", () => {
  const variables: DesignVariable[] = [
    { id: "v_a", name: "space", category: "spacing", values: { "*": 8 } },
    { id: "v_b", name: "space.lg", category: "spacing", values: { "*": 16 } },
  ]
  assert.deepEqual(parse("= space.lg + 1", variables), {
    expr: [
      { coef: 1, ref: { ref: "variable", id: "v_b" } },
      { coef: 1 },
    ],
  })
})

test("自动名里的连字符按名字处理(最长匹配),不是减号", () => {
  const variables: DesignVariable[] = [
    { id: "v_auto1", name: "spacing.16-12", category: "spacing", values: { "*": 16 } },
    { id: "v_a", name: "a", category: "spacing", values: { "*": 10 } },
    { id: "v_b", name: "b", category: "spacing", values: { "*": 4 } },
  ]
  const auto = parse("= spacing.16-12 + 1", variables)
  assert.ok(isLinearExprValue(auto))
  assert.deepEqual(auto.expr[0], {
    coef: 1,
    ref: { ref: "variable", id: "v_auto1" },
  })
  // 没有同名 variable 时仍是减法
  const sub1 = parse("= a-1", variables)
  assert.ok(isLinearExprValue(sub1))
  assert.deepEqual(sub1.expr, [
    { coef: 1, ref: { ref: "variable", id: "v_a" } },
    { coef: -1 },
  ])
  const sub2 = parse("= a - b", variables)
  assert.ok(isLinearExprValue(sub2))
  assert.deepEqual(sub2.expr, [
    { coef: 1, ref: { ref: "variable", id: "v_a" } },
    { coef: -1, ref: { ref: "variable", id: "v_b" } },
  ])
})

// ── 算式 2.0:括号、多变量乘除、# 标尺像素、自动纠错 ───────────

test("算式 2.0:括号与多变量乘除 → TreeExprValue + 求值 + format 往返", () => {
  const expr1 = parse("= (header.height - spacing.md * 2) / 2")
  assert.ok(isTreeExprValue(expr1))
  // desktop: (64 - 32) / 2 = 16; phone: (48 - 32) / 2 = 8
  assert.equal(px(variable({ "*": expr1 }), "desktop"), 16)
  assert.equal(px(variable({ "*": expr1 }), "phone"), 8)
  const formatted1 = formatExpression(expr1, VARIABLES)
  assert.equal(formatted1, "= (header.height - spacing.md × 2) / 2")
  assert.equal(sameExprValue(parse(formatted1), expr1), true)

  const expr2 = parse("= spacing.md * gutter")
  assert.ok(isTreeExprValue(expr2))
  assert.equal(px(variable({ "*": expr2 }), "desktop"), 384)
  const formatted2 = formatExpression(expr2, VARIABLES)
  assert.equal(formatted2, "= spacing.md × gutter")
  assert.equal(sameExprValue(parse(formatted2), expr2), true)

  // 运行时除以 0(变量值为 0)→ invalid-value,不抛异常
  const zeroVar: DesignVariable = { id: "v_zero", name: "zero", category: "spacing", values: { "*": 0 } }
  const divZero = parse("= spacing.md / zero", [...VARIABLES, zeroVar])
  const res = resolveVariable(
    { variables: [...VARIABLES, zeroVar], breakpoints: BREAKPOINTS },
    variable({ "*": divZero }),
    "desktop"
  )
  assert.deepEqual(res, { kind: "invalid", reason: "invalid-value", breakpointId: "desktop" })
})

test("算式 2.0:#<px> 标尺像素直写按最接近档位索引绑定", () => {
  const exact = parseExpression("= #16 + 4", VARIABLES, { scale: { base: 4 } })
  assert.equal(exact.ok, true)
  if (!exact.ok) return
  assert.equal(exact.autofixes, undefined)
  // #16 on base 4 → step 4; 改基准到 8 后解析为 8*4 + 4 = 36
  assert.equal(px(variable({ "*": exact.value }), "desktop", 4), 20)
  assert.equal(px(variable({ "*": exact.value }), "desktop", 8), 36)

  const approx = parseExpression("= #15", VARIABLES, { scale: { base: 4 } })
  assert.equal(approx.ok, true)
  if (!approx.ok) return
  assert.equal(approx.autofixes?.some(f => f.kind === "nearest-scale"), true)
  assert.equal(px(variable({ "*": approx.value }), "desktop", 4), 16)

  const noScale = parseExpression("= #16", VARIABLES)
  assert.equal(noScale.ok, false)
  if (!noScale.ok) assert.equal(noScale.code, "no-scale")
})

test("算式 2.0:全角符号、省略乘号、大小写容错、漏右括号自动纠错", () => {
  const fw = parseExpression("＝（header.height－spacing.md＊2）÷2", VARIABLES)
  assert.equal(fw.ok, true)
  if (!fw.ok) return
  assert.equal(fw.autofixes?.some(f => f.kind === "fullwidth"), true)
  assert.equal(px(variable({ "*": fw.value }), "desktop"), 16)

  const impl = parseExpression("= 2(spacing.md + 4)", VARIABLES)
  assert.equal(impl.ok, true)
  if (!impl.ok) return
  assert.equal(impl.autofixes?.some(f => f.kind === "implicit-mul"), true)
  assert.equal(px(variable({ "*": impl.value }), "desktop"), 40)

  const ci = parseExpression("= SPACING.MD *2+8", VARIABLES)
  assert.equal(ci.ok, true)
  if (!ci.ok) return
  assert.equal(ci.autofixes?.some(f => f.kind === "case-match"), true)
  assert.equal(px(variable({ "*": ci.value }), "desktop"), 40)

  const unclosed = parseExpression("= (spacing.md + 4", VARIABLES)
  assert.equal(unclosed.ok, true)
  if (!unclosed.ok) return
  assert.equal(unclosed.autofixes?.some(f => f.kind === "close-paren"), true)
  assert.equal(px(variable({ "*": unclosed.value }), "desktop"), 20)
})

test("算式 2.0:审查回归 —— 右结合括号往返、冗余括号保 schema 8、全角变量名安全、深嵌套不炸栈、单层负括号", () => {
  // 1. 右结合 * 往返保 AST 一致
  const rightAssoc = parse("= spacing.md * (gutter * 2)")
  assert.ok(isTreeExprValue(rightAssoc))
  const fmtRight = formatExpression(rightAssoc, VARIABLES)
  assert.equal(fmtRight, "= spacing.md × (gutter × 2)")
  assert.equal(sameExprValue(parse(fmtRight), rightAssoc), true)

  // 2. 冗余括号扁平回 LinearExprValue(不无故升 schema 9,往返一致)
  const redundant = parse("= (spacing.md * 2) + 4")
  assert.ok(isLinearExprValue(redundant))
  assert.equal(sameExprValue(parse(formatExpression(redundant, VARIABLES)), redundant), true)

  // 3. 含全角/÷ 的变量名退回 var:<id>,保证 format → parse 往返
  const specialVar: DesignVariable = { id: "v_div1", name: "a÷b", category: "spacing", values: { "*": 8 } }
  const specialExpr = parse("= var:v_div1 * 2", [specialVar])
  const specialFmt = formatExpression(specialExpr, [specialVar])
  assert.equal(specialFmt, "= var:v_div1 × 2")
  assert.equal(sameExprValue(parse(specialFmt, [specialVar]), specialExpr), true)

  // 4. -(a + b) 单层括号不双包
  const negGroup = parse("= -(spacing.md + gutter)")
  assert.equal(formatExpression(negGroup, VARIABLES), "= -(spacing.md + gutter)")
  assert.equal(sameExprValue(parse(formatExpression(negGroup, VARIABLES)), negGroup), true)

  // 5. 极深嵌套括号返回 syntax 错误,绝不抛 RangeError
  const deepInput = `= ${"(".repeat(200)}1${")".repeat(200)}`
  const deepRes = parseExpression(deepInput, VARIABLES)
  assert.equal(deepRes.ok, false)
})

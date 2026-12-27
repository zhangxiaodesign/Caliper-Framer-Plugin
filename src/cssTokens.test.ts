/**
 * — 令牌层闸门:App.css 在受控属性里不许出现裸字面量。
 *
 * 受控属性 = 操作规范 / 任务书 划定的令牌化范围:
 * color · background · background-color · border-color · stroke · fill
 * font-size · font-weight · border-radius · gap / row-gap / column-gap · padding*
 *
 * 判定:剥掉注释后逐条声明解析「属性: 值」,若属性在受控清单内且值里含有
 * 十六进制色 · \d+px · font-weight 裸数字,则该条违规,除非命中豁免清单。
 *
 * 豁免清单只许有 那 8 条单例(按「属性 + 值」精确匹配)。
 * 以后有人往受控属性里写回裸字面量(比如 gap: 6px),这条测试就会红。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const CSS = readFileSync(fileURLToPath(new URL("./App.css", import.meta.url)), "utf8")

/** 受控属性 —— 这些属性里的裸字面量必须全部 token 化 */
const CONTROLLED = new Set([
  "color",
  "background",
  "background-color",
  "border-color",
  "stroke",
  "fill",
  "font-size",
  "font-weight",
  "border-radius",
  "gap",
  "row-gap",
  "column-gap",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  // ui-full-audit P1-B:错误红令牌曾以 var(--framer-color-danger, #e03e3e) 的
  // 兜底字面量形式写在 outline / border-bottom-color 上 —— 把这三个属性
  // 也纳入受控清单,裸十六进制色(包括兜底色)再也进不来。
  "outline",
  "outline-color",
  "border-bottom-color",
])

/**
 * 单例豁免 —— 只有这 8 条,每条写明理由。
 * 按「属性 + 值」精确匹配:只对「这个属性上的这个值」放行,
 * 换个属性写同一个值(比如 gap: 14px)照样拦。
 */
const SINGLETON_EXEMPT: ReadonlyArray<readonly [string, string, string]> = [
  // ui-full-audit P1-B:outline 宽度是控件基线(2px focus ring / 1px 内描边),
  // 不是间距尺成员;纳入受控清单后把既有宽度豁免,裸色值照样拦。
  ["outline", "2px", "单例类:全站 focus ring / 错误描边统一 2px 宽,宽度不是间距尺"],
  ["outline", "1px", "单例类:.picker-detail-bp-input.invalid 的内描边统一 1px 宽"],
  ["font-size", "13px", "单例:全表只有一处 13px,R27 归并时再定"],
  ["font-size", "14px", "单例:全表只有一处 14px,R27 归并时再定"],
  ["font-size", "16px", "单例:全表只有一处 16px,R27 归并时再定"],
  ["border-radius", "2px", "单例:全表只有一处 2px,R27 归并时再定"],
  ["border-radius", "10px", "单例:全表只有一处 10px,R27 归并时再定"],
  ["gap", "14px", "单例:全表只有一处 14px,R27 归并时再定"],
  ["padding", "18px", "单例:全表只有一处 18px(padding 单侧),R27 归并时再定"],
  ["padding", "140px", "单例:clamp(…,12vh,140px) 上界,不是间距尺成员"],
]

const EXEMPT = new Map<string, string>()
for (const [prop, value, reason] of SINGLETON_EXEMPT) {
  EXEMPT.set(`${prop}\u0000${value}`, reason)
}

/**
 * 剥掉注释(注释里的色值是设计依据,合法)。
 * 用等长空格替换而不是删除,保住字符位置 —— 行号才能按原始文件算。
 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, m => " ".repeat(m.length))
}

interface Decl {
  line: number
  prop: string
  value: string
  /** 该条声明所在规则的 selector(用于 :root 判定) */
  selector: string
}

/** 逐条声明解析出 属性: 值(带行号,行号按原始文件计) */
function parseDecls(css: string): Decl[] {
  const stripped = stripComments(css)
  // 行号映射:剥注释后字符位置 → 原文件行号(注释可能跨行,用原文件数换行)
  const lineOf = (pos: number): number => CSS.slice(0, pos).split("\n").length

  const decls: Decl[] = []
  // 找所有规则体 { … }(剥注释后花括号只剩结构)
  const ruleStarts: number[] = []
  let depth = 0
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]
    if (ch === "{") {
      if (depth === 0) ruleStarts.push(i)
      depth++
    } else if (ch === "}") {
      depth--
    }
  }
  // selector:每个规则体起点往前找最近的分号/右花括号之后
  for (const braceIdx of ruleStarts) {
    const bodyEnd = stripped.indexOf("}", braceIdx)
    const selStart = Math.max(stripped.lastIndexOf(";", braceIdx - 1), stripped.lastIndexOf("}", braceIdx - 1)) + 1
    const selector = stripped.slice(selStart, braceIdx).trim()
    const body = stripped.slice(braceIdx + 1, bodyEnd)
    let pos = braceIdx + 1
    for (const part of body.split(";")) {
      const idx = part.indexOf(":")
      if (idx > 0) {
        const prop = part.slice(0, idx).trim().toLowerCase()
        const value = part.slice(idx + 1).trim()
        const declPos = braceIdx + 1 + pos + idx + 1
        decls.push({ line: lineOf(declPos), prop, value, selector })
      }
      pos += part.length + 1
    }
  }
  return decls
}

test("令牌层闸门:App.css 在受控属性里不许出现裸字面量", () => {
  const decls = parseDecls(CSS)
  const violations: string[] = []

  for (const d of decls) {
    // :root 块内的 --caliper-* 定义本身就是 token 值,豁免
    if (d.selector === ":root" && d.prop.startsWith("--caliper-")) continue

    if (!CONTROLLED.has(d.prop)) continue

    // 十六进制色
    for (const m of d.value.matchAll(/#[0-9a-fA-F]{3,8}/g)) {
      violations.push(`App.css:${d.line} ${d.prop}: ${d.value}  (裸十六进制 ${m[0]})`)
    }

    // \d+px 字面量
    for (const m of d.value.matchAll(/\d+px/g)) {
      if (EXEMPT.has(`${d.prop}\u0000${m[0]}`)) continue
      violations.push(`App.css:${d.line} ${d.prop}: ${d.value}  (裸 px ${m[0]})`)
    }

    // font-weight 裸数字
    if (d.prop === "font-weight") {
      for (const m of d.value.matchAll(/\b\d{3}\b/g)) {
        violations.push(`App.css:${d.line} font-weight: ${d.value}  (裸数字 ${m[0]})`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    "受控属性里不允许出现裸字面量 —— 新样式必须用 --caliper-* 令牌。\n" +
      violations.map(v => `  ${v}`).join("\n")
  )
})

test("令牌层闸门:豁免清单只有 那 8 条单例 + P1-B 的 2 条 outline 宽度", () => {
  assert.equal(
    SINGLETON_EXEMPT.length,
    10,
    "豁免清单 = 的 8 条单例 + ui-full-audit P1-B 的 2 条 outline 宽度;多一条少一条都红"
  )
})

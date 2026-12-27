/**
 * + — Tooltip 结构闸门(照 cssTokens.test.ts / variableNaming.test.ts 的形制)。
 *
 * 四条规矩(判据:tooltip 只说标签说不出来的那部分,说得出来就别挂):
 * 1. tooltip 文案不许和它的标签同义 —— `title={t("X")}` 且同元素可见文字也是 `t("X")`
 * 2. 同一元素上 title 和 aria-label 不许同时存在且内容不同 —— aria-label 会覆盖 title,
 * 写得比 title 短会让读屏用户拿到更少的信息;豁免只许专有名词那三条
 * 3. disabled 的交互元素必须有可达的 tooltip 载体 —— disabled 的 button 不派发
 * mouseover,title 不显示;button 自己或直接父级必须有 title=
 * 4. `aria-label={t("KEY")}` 的 key 必须在同一批 tsx 里还有一处
 * 「非 aria」用法(说明它是用户看得见的文案);不满足的进豁免名单,每条写清
 * 为什么它天生没有可见名称(纯图标按钮 / 地标 / 组名)。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import ts from "typescript"

const SRC = fileURLToPath(new URL(".", import.meta.url))

function collectFiles(dir: string, out: string[]): void {
  for (const ent of readdirSync(dir)) {
    const p = join(dir, ent)
    const st = statSync(p)
    if (st.isDirectory()) collectFiles(p, out)
    else if (/\.tsx$/.test(p) && !p.endsWith(".test.tsx")) out.push(p)
  }
}

interface JsxAttrInfo {
  name: string
  /** title/aria-label 的内容:要么是 t("KEY"),要么是字符串字面量 */
  kind: "key" | "literal" | "other"
  value?: string
}

function attrNameText(a: ts.JsxAttribute): string {
  return ts.isIdentifier(a.name) ? a.name.text : a.name.namespace.text + ":" + a.name.name.text
}

/** 在表达式里找 t("KEY") 调用(允许包在 ?? / 三元里,如 readOnlyTitle ?? t("X")) */
function extractTKey(expr: ts.Expression): string | null {
  if (ts.isCallExpression(expr)) {
    const callee = expr.expression
    const arg0 = expr.arguments[0]
    if (
      ts.isIdentifier(callee) &&
      callee.text === "t" &&
      arg0 &&
      ts.isStringLiteral(arg0)
    ) {
      return arg0.text
    }
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    return extractTKey(expr.right)
  }
  if (ts.isConditionalExpression(expr)) {
    return extractTKey(expr.whenTrue) ?? extractTKey(expr.whenFalse)
  }
  return null
}

function attrInfo(attr: ts.JsxAttribute): JsxAttrInfo | null {
  const name = attrNameText(attr)
  const init = attr.initializer
  if (!init) return null
  if (ts.isStringLiteral(init)) {
    return { name, kind: "literal", value: init.text }
  }
  if (ts.isJsxExpression(init) && init.expression) {
    const key = extractTKey(init.expression)
    if (key !== null) return { name, kind: "key", value: key }
  }
  return {
    name,
    kind: "other",
    value: ts.isJsxExpression(init) && init.expression
      ? init.expression.getText()
      : undefined,
  }
}

/** 元素**子内容**里有没有 `{t("KEY")}` 这个表达式(和 title 同 key;只看 children,不看属性) */
function hasSameKeyText(children: readonly ts.JsxChild[], key: string): boolean {
  let found = false
  const visit = (n: ts.Node) => {
    if (ts.isJsxExpression(n) && n.expression && ts.isCallExpression(n.expression)) {
      const callee = n.expression.expression
      const arg0 = n.expression.arguments[0]
      if (
        ts.isIdentifier(callee) &&
        callee.text === "t" &&
        arg0 &&
        ts.isStringLiteral(arg0) &&
        arg0.text === key
      ) {
        found = true
      }
    }
    if (!found) ts.forEachChild(n, visit)
  }
  for (const child of children) visit(child)
  return found
}

/** 直接父级是不是 JSX 元素、有没有 title */
function parentHasTitle(parent: ts.Node | null): boolean {
  if (!parent) return false
  const open = parent as ts.JsxOpeningElement
  if (!ts.isJsxOpeningElement(open)) return false
  return open.attributes.properties.some(
    a => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === "title"
  )
}

function findTitleKey(attrs: readonly ts.JsxAttributeLike[]): string | null {
  for (const a of attrs) {
    if (ts.isJsxAttribute(a) && attrNameText(a) === "title") {
      const info = attrInfo(a)
      if (info?.kind === "key") return info.value ?? null
    }
  }
  return null
}

/** 专有名词豁免 —— 只许这三条,每条写理由 */
const PROPER_NOUN_EXEMPT = new Set([
  "Instagram", // 社交平台专有名词,不译
  "GitHub", // 平台专有名词,不译
  "Elliot", // 创作者字标专有名词,不译
])

/**
 * 测试 3 的豁免 —— DEV 专属诊断页。
 * ProbePanel 整个被 import.meta.env.DEV 摇掉,生产构建里不存在;
 * 它的 disabled 只表示「正在跑 / 权限不足」,按钮自带文字标签,不进入用户 UI。
 */
const DEV_ONLY_EXEMPT = new Set([
  "ProbePanel.tsx", // DEV 诊断页,生产零命中;disabled 只是运行中/权限门控
])

test("tooltip 闸门 #1:title 文案不许和同元素标签同义", () => {
  const files: string[] = []
  collectFiles(SRC, files)
  const violations: string[] = []

  for (const file of files) {
    const src = readFileSync(file, "utf8")
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node)) {
        const titleKey = findTitleKey(node.openingElement.attributes.properties)
        if (titleKey && hasSameKeyText(node.children, titleKey)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
          violations.push(`${file.replace(SRC, "src/")}:${line + 1} title={t("${titleKey}")} 和同元素文字同义`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(
    violations,
    [],
    "tooltip 只说标签说不出来的那部分 —— title 和标签同义 = 噪音。\n" +
      violations.map(v => `  ${v}`).join("\n")
  )
})

test("tooltip 闸门 #2:title 和 aria-label 不许同时存在且内容不同", () => {
  const files: string[] = []
  collectFiles(SRC, files)
  const violations: string[] = []

  for (const file of files) {
    const src = readFileSync(file, "utf8")
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const attrs = node.attributes.properties
        const title = attrs.find(a => ts.isJsxAttribute(a) && attrNameText(a) === "title")
        const aria = attrs.find(a => ts.isJsxAttribute(a) && attrNameText(a) === "aria-label")
        if (title && aria) {
          const ti = attrInfo(title as ts.JsxAttribute)
          const ai = attrInfo(aria as ts.JsxAttribute)
          const same =
            ti && ai &&
            ((ti.kind === "key" && ai.kind === "key" && ti.value === ai.value) ||
              (ti.kind === "literal" && ai.kind === "literal" && ti.value === ai.value) ||
              (ti.kind === "other" && ai.kind === "other" && ti.value === ai.value))
          const exempt = ai?.kind === "literal" && ai.value && PROPER_NOUN_EXEMPT.has(ai.value)
          if (!same && !exempt) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
            violations.push(
              `${file.replace(SRC, "src/")}:${line + 1} title=${ti?.kind ?? "?"}(${ti?.value ?? ""}) ` +
                `aria-label=${ai?.kind ?? "?"}(${ai?.value ?? ""}) 内容不同`
            )
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(
    violations,
    [],
    "有 title 时 aria-label 会覆盖它 —— 两者内容必须一致或只留其一(豁免仅专有名词)。\n" +
      violations.map(v => `  ${v}`).join("\n")
  )
})

test("tooltip 闸门 #3:disabled 的交互元素必须有可达的 tooltip 载体", () => {
  const files: string[] = []
  collectFiles(SRC, files)
  const violations: string[] = []

  for (const file of files) {
    const src = readFileSync(file, "utf8")
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node, parent: ts.Node | null) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText(sf)
        const attrs = node.attributes.properties
        const hasDisabled = attrs.some(
          a => ts.isJsxAttribute(a) && attrNameText(a) === "disabled"
        )
        if (name === "button" && hasDisabled) {
          const selfTitle = attrs.some(
            a => ts.isJsxAttribute(a) && attrNameText(a) === "title"
          )
          if (!selfTitle && !parentHasTitle(parent)) {
            const rel = file.replace(SRC, "src/")
            if (!DEV_ONLY_EXEMPT.has(rel.split("/").pop() ?? "")) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
              violations.push(
                `${rel}:${line + 1} disabled 的 <button> 自己或直接父级没有 title=`
              )
            }
          }
        }
      }
      ts.forEachChild(node, child => visit(child, node))
    }
    visit(sf, null)
  }

  assert.deepEqual(
    violations,
    [],
    "disabled 的 button 不派发 mouseover,title 不显示 —— 必须外包一层 span 承载。\n" +
      violations.map(v => `  ${v}`).join("\n")
  )
})

/**
 * — 闸门 #4:aria-label 和可见名称必须同源(操作规范 第 7 条)。
 *
 * 扫出全部 `aria-label={t("KEY")}` 的用法 → 该 key 必须还在同一批 tsx 里有至少一处
 * **非 aria** 的 `t("KEY")` 调用(说明它是用户看得见的文案)。
 * 不满足的必须进豁免名单,每条写明为什么它天生没有可见名称。
 */
const ARIA_ONLY_EXEMPT: ReadonlyArray<{ key: string; reason: string }> = [
  {
    key: "nav.sections",
    reason: "地标名(<nav> 的 aria-label)—— 无可见标签,读屏用来报「XX 导航」",
  },
  {
    key: "bp.editValue",
    reason: "断点详情条的数字输入框,没有可见标签,aria-label 是唯一名称",
  },
  {
    key: "audit.filter",
    reason: "筛选分段控件组名(Unbound/All 的容器)—— 组本身没有可见标题,aria-label 是唯一名称",
  },
  {
    key: "box.modeGroup",
    reason: "All/Each 分段控件组名 —— 组本身没有可见标题,aria-label 是唯一名称",
  },
  {
    key: "preset.includeGroup",
    reason: "新建预设的属性勾选组名 —— 组本身没有可见标题,aria-label 是唯一名称",
  },
]

test("tooltip 闸门 #4:aria-label={t(key)} 的 key 必须有非 aria 用法(或进豁免)", () => {
  const files: string[] = []
  collectFiles(SRC, files)

  /** key → 全项目 t("key") 调用总数(含 aria-label 里的那一次) */
  const total = new Map<string, number>()
  /** key → 出现在 aria-label 里的次数 */
  const aria = new Map<string, number>()

  const countT = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const arg0 = node.arguments[0]
      if (
        ts.isIdentifier(callee) &&
        callee.text === "t" &&
        arg0 &&
        ts.isStringLiteral(arg0)
      ) {
        total.set(arg0.text, (total.get(arg0.text) ?? 0) + 1)
      }
    }
    ts.forEachChild(node, countT)
  }

  for (const file of files) {
    const src = readFileSync(file, "utf8")
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    countT(sf)
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        for (const a of node.attributes.properties) {
          if (ts.isJsxAttribute(a) && attrNameText(a) === "aria-label") {
            const info = attrInfo(a)
            if (info?.kind === "key" && info.value) {
              aria.set(info.value, (aria.get(info.value) ?? 0) + 1)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  const exempt = new Map(ARIA_ONLY_EXEMPT.map(e => [e.key, e.reason]))
  const violations: string[] = []
  for (const key of [...aria.keys()].sort()) {
    const totalCount = total.get(key) ?? 0
    const ariaCount = aria.get(key) ?? 0
    // 全部 t("key") 调用都发生在 aria-label 里 = 只有读屏用户听得到
    if (totalCount > ariaCount) continue
    if (exempt.has(key)) continue
    violations.push(`aria-label={t("${key}")} 的 key 没有任何「看得见」的用法(共 ${totalCount} 处,全在 aria-label)`)
  }

  // 豁免名单不许空转 —— 名单里的 key 真的还在用才算有效豁免(极性)
  for (const { key } of ARIA_ONLY_EXEMPT) {
    assert.ok(
      (aria.get(key) ?? 0) > 0,
      `豁免名单里的 ${key} 已经不在任何 aria-label 里了 —— 名单过时,删掉这一条`
    )
  }

  assert.deepEqual(
    violations,
    [],
    "aria-label 必须和用户看得见的名称同源(操作规范 )。\n" +
      "key 只在 aria-label 里出现、又没有豁免理由 = 只有读屏用户听得到的死文案。\n" +
      violations.map(v => `  ${v}`).join("\n")
  )
})

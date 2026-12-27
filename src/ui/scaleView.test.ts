/**
 * 库界面刻度栏的纯逻辑测试 —— 见 scaleView.ts
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import type { DesignVariable, LogicalBreakpoint } from "../core/types.ts"
import { DICT, ONE } from "./i18nDict.ts"
import {
  hasRefValues,
  refValueColumn,
  refValueText,
  scaleConfirmBody,
  scaleImpact,
  scaleTableRows,
  variablesUsingScale,
} from "./scaleView.ts"

const BPS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 800, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 600, isPrimary: false },
  { id: "phone", name: "Phone", order: 375, isPrimary: false },
]

function variable(
  id: string,
  values: DesignVariable["values"],
  category: DesignVariable["category"] = "spacing"
): DesignVariable {
  return { id, name: id, category, values }
}

const VARS: DesignVariable[] = [
  variable("a", { "*": { ref: "scale", step: 6 } }),
  variable("b", { desktop: { ref: "scale", step: 2 }, phone: { ref: "scale", step: 2 } }),
  variable("c", { "*": 24 }),
  variable("d", { "*": { ref: "scale", step: 6 } }),
]

// ── 文案五语言齐全 ───────────────────────────────────────────

test("本轮新增文案五种语言都有,且占位符没丢", () => {
  const keys = [
    "lib.scale.title",
    "lib.scale.none",
    "lib.scale.base",
    "lib.scale.colStep",
    "lib.scale.colPx",
    "lib.scale.colUsedBy",
    "lib.scale.empty",
    "lib.scale.confirmBody",
    "lib.scale.confirmAction",
    "lib.scale.convertHint",
    "lib.value.off",
  ] as const
  for (const lang of ["zh", "en", "fr", "ja", "es"] as const) {
    for (const key of keys) {
      assert.ok(DICT[lang][key], `${lang} 缺 ${key}`)
    }
    assert.match(DICT[lang]["lib.scale.title"], /\{base\}/, `${lang} lib.scale.title 少了 {base}`)
    assert.match(DICT[lang]["lib.scale.confirmBody"], /\{n\}/, `${lang} confirmBody 少了 {n}`)
    assert.match(DICT[lang]["lib.scale.confirmBody"], /\{m\}/, `${lang} confirmBody 少了 {m}`)
  }
  // en / fr / es 的单数句在 ONE 表里(照现有做法),zh / ja 不需要
  for (const lang of ["en", "fr", "es"] as const) {
    assert.ok(ONE[lang]?.["lib.scale.confirmBody"], `${lang} 缺 confirmBody 单数体`)
  }
})

// ── 表格数据 ─────────────────────────────────────────────────

test("刻度表格:只列被引用的倍数、按倍数升序、像素 = 基准 × 倍数", () => {
  const rows = scaleTableRows(VARS, { base: 4 })
  assert.deepEqual(rows.map(r => r.step), [2, 6])
  assert.deepEqual(rows.map(r => r.px), [8, 24])
  assert.deepEqual(rows.map(r => r.count), [1, 2])
  assert.deepEqual(rows.map(r => r.firstVariable.id), ["b", "a"])
})

test("刻度表格:同一个 variable 在多个断点写同一个倍数只算一次引用", () => {
  const rows = scaleTableRows(VARS, { base: 4 })
  // b 的 desktop / phone 都是 ×2 —— 仍然只算 1 个 variable
  assert.equal(rows.find(r => r.step === 2)!.count, 1)
})

test("刻度表格:没有规则时像素为 null,但不影响倍数与引用数", () => {
  const rows = scaleTableRows(VARS, null)
  assert.deepEqual(rows.map(r => r.px), [null, null])
})

test("刻度表格:没有任何引用时为空", () => {
  assert.deepEqual(scaleTableRows([variable("x", { "*": 16 })], { base: 4 }), [])
})

// ── 改基准的影响 ─────────────────────────────────────────────

test("影响计数:变量数 = 用了刻度引用的 variable 数,图层数取现有 uses 预估", () => {
  assert.equal(variablesUsingScale(VARS).length, 3)
  const counts = new Map([
    ["a", 2],
    ["b", 1],
    ["c", 9],
  ])
  assert.deepEqual(scaleImpact(VARS, counts), { variables: 3, layers: 3 })
})

test("影响计数:counts 还没算出来(None)时图层数是 0,不造假数字", () => {
  assert.deepEqual(scaleImpact(VARS, null), { variables: 3, layers: 0 })
})

// ── 确认框正文 ───────────────────────────────────────────────

test("确认框正文:两个数都是 1 时用单数", () => {
  assert.equal(
    scaleConfirmBody("en", 1, 1),
    "Changing the base updates 1 variable and 1 layer"
  )
  assert.equal(
    scaleConfirmBody("fr", 1, 1),
    "Modifier la base met à jour 1 variable et 1 calque"
  )
  assert.equal(
    scaleConfirmBody("es", 1, 1),
    "Cambiar la base actualiza 1 variable y 1 capa"
  )
})

test("确认框正文:复数时数字照实填,中文不说单复数", () => {
  assert.equal(
    scaleConfirmBody("en", 3, 5),
    "Changing the base updates 3 variables and 5 layers"
  )
  assert.equal(scaleConfirmBody("zh", 1, 1), "改基准会更新 1 个 variable、1 个图层")
  assert.equal(scaleConfirmBody("zh", 3, 5), "改基准会更新 3 个 variable、5 个图层")
})

// ── 引用值显示 ───────────────────────────────────────────────

test("引用值显示:刻度 = 倍数 + 当前像素;variable = 名字 + 像素;关闭用文案", () => {
  assert.equal(refValueText({ ref: "scale", step: 6 }, 24, VARS, "关闭"), "×6 · 24")
  assert.equal(refValueText({ ref: "scale", step: 6 }, null, VARS, "关闭"), "×6")
  assert.equal(refValueText({ ref: "variable", id: "c" }, 24, VARS, "关闭"), "→ c · 24")
  assert.equal(refValueText({ ref: "variable", id: "missing" }, null, VARS, "关闭"), "→ —")
  assert.equal(refValueText("off", null, VARS, "关闭"), "关闭")
  assert.equal(refValueText(24, 24, VARS, "关闭"), "24")
})

test("值列:只列真正定义了的断点,引用不摊平成裸数字", () => {
  const v = variable("v", {
    desktop: { ref: "scale", step: 6 },
    tablet: { ref: "variable", id: "c" },
    "*": 12,
  })
  const column = refValueColumn(v, BPS, { variables: [...VARS, v], breakpoints: BPS, scale: { base: 4 } }, "关闭")
  assert.equal(column.text, "×6 · 24 · → c · 24")
  assert.equal(column.tip, "Desktop ×6 · 24 · Tablet → c · 24")
})

test("值列:只写了 * 时是单个值,不制造断点假精度", () => {
  const v = variable("v", { "*": { ref: "scale", step: 3 } })
  const column = refValueColumn(v, BPS, { variables: [v], breakpoints: BPS, scale: { base: 4 } }, "关闭")
  assert.equal(column.text, "×3 · 12")
  assert.equal(column.tip, undefined)
})

test("纯数字的行走原来的值列(这里只断言「要不要换」的判据)", () => {
  assert.equal(hasRefValues(variable("x", { "*": 16 })), false)
  assert.equal(hasRefValues(variable("y", { "*": { ref: "scale", step: 4 } })), true)
  assert.equal(hasRefValues(variable("z", { "*": "off" }, "sticky")), true)
})

// ── B1:算式与刻度 / 值列 ─────────────────────────────────────

test("算式里的 scale 项也算用了刻度 —— 刻度栏、引用数、改基准影响都算上", () => {
  const exprUser = variable("e", {
    desktop: { expr: [{ coef: 2, ref: { ref: "scale", step: 6 } }] },
  })
  const plain = variable("p", { "*": { ref: "scale", step: 2 } })
  const list = [exprUser, plain, variable("n", { "*": 24 })]

  assert.deepEqual(variablesUsingScale(list).map(item => item.id), ["e", "p"])
  const rows = scaleTableRows(list, { base: 4 })
  assert.deepEqual(rows.map(row => [row.step, row.px, row.count]), [
    [2, 8, 1],
    [6, 24, 1],
  ])
  assert.deepEqual(scaleImpact(list, null), { variables: 2, layers: 0 })
})

test("值列显示 Σ + 文字形式 + 解析出的像素;引用已删时退回 var:<id>", () => {
  const target = variable("v_space1", { "*": 16 })
  const expr = { expr: [{ coef: 2, ref: { ref: "variable" as const, id: "v_space1" } }] }
  const owner = { ...variable("v_double", { desktop: expr }), name: "spacing.double" }

  assert.equal(hasRefValues(owner), true)
  assert.equal(refValueText(expr, 32, [target], "关闭"), "Σ = v_space1 × 2 · 32")
  assert.equal(refValueText(expr, null, [target], "关闭"), "Σ = v_space1 × 2")
  const column = refValueColumn(owner, BPS, { variables: [target], breakpoints: BPS }, "关闭")
  assert.match(column.text, /Σ = v_space1 × 2 · 32/)
})

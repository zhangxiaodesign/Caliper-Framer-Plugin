/**
 * 第 7 行 —— 尺寸绑 variable(宽高 / 最大最小宽高,值可带单位)。
 *
 * 纯函数测试:A 值模型与存储、B 属性合法值与副本关闭、C 读回与自动命名、
 * D 输入解析与选值过滤、F 刻度不碰带单位的值。
 * CLI 那半(E)在 cli/lib 里另有断言。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  SCHEMA_VERSION,
  SCHEMA_VERSION_MAX,
  SCHEMA_VERSION_UNIT_VALUES,
  SCHEMA_VERSION_VALUE_MODEL,
  documentSchema,
  isUnitValue,
  isValueAllowedForCategory,
  isVariableValue,
  type CaliperDocument,
  type DesignVariable,
} from "./types.ts"
import { parse, serialize } from "../storage/serialize.ts"
import { importFromJson, exportToJson } from "../storage/portable.ts"
import { resolveVariable, resolvedLength, numbersToScaleRefs } from "./valueModel.ts"
import { autoVariableName } from "./autoName.ts"
import { computeNodeUpdate } from "./sync.ts"
import {
  SIZE_NAME_PREFIX,
  isSizeSlot,
  normalizeSizeCanvasValue,
  parseCanvasSizeValue,
  parseSizeInput,
  sizeAllows,
  sizeAllowsOff,
  sizeAutoName,
  sizeCanvasMatches,
  sizeCanvasText,
  sizeCanvasValue,
  sizeCategoryVariables,
  sizeRawWrite,
  sizeTargetToCanvasValue,
  sizeTargetToVariableValue,
  sizeWriteValue,
  type SizeCanvas,
} from "./size.ts"

const BPS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

function sizeVar(values: DesignVariable["values"], category: DesignVariable["category"] = "size"): DesignVariable {
  return { id: "v_size01", name: "size", category, values }
}

function docOf(variables: DesignVariable[]): CaliperDocument {
  return { schema: SCHEMA_VERSION, breakpoints: BPS, variables, presets: [] }
}

function sizeCanvas(overrides: Partial<SizeCanvas> = {}): SizeCanvas {
  return {
    parentIsStack: false,
    width: null,
    height: null,
    maxWidth: null,
    minWidth: null,
    maxHeight: null,
    minHeight: null,
    ...overrides,
  }
}

// ── A. 值模型 ────────────────────────────────────────────────

test("A:带单位的值只认 % / fr / vh,值必须是有限数字", () => {
  assert.equal(isUnitValue({ unit: "%", value: 50 }), true)
  assert.equal(isUnitValue({ unit: "fr", value: 2 }), true)
  assert.equal(isUnitValue({ unit: "vh", value: 100 }), true)
  assert.equal(isUnitValue({ unit: "px", value: 2 }), false)
  assert.equal(isUnitValue({ unit: "%", value: Number.NaN }), false)
  assert.equal(isVariableValue({ unit: "%", value: 50 }), true)
  assert.equal(isVariableValue("fit"), true)
  assert.equal(isVariableValue("fill"), true)
})

test("A:带单位的值 / fit / fill 只有 size 分类能存;off 是 sticky 与 size", () => {
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, "size"), true)
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, "spacing"), false)
  assert.equal(isValueAllowedForCategory("fit", "size"), true)
  assert.equal(isValueAllowedForCategory("fill", "spacing"), false)
  assert.equal(isValueAllowedForCategory("off", "size"), true)
  assert.equal(isValueAllowedForCategory("off", "sticky"), true)
  assert.equal(isValueAllowedForCategory("off", "spacing"), false)
  // 未知分类照旧放行(forward-compatible)—— 缺失和未知字符串同一条规则
  assert.equal(isValueAllowedForCategory("fit", undefined), true)
  assert.equal(isValueAllowedForCategory("fit", "brand-new"), true)
  assert.equal(isValueAllowedForCategory("off", "brand-new"), true)
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, "brand-new"), true)
})

test("A:有单位值才写 schema 6;只有引用 / off 仍是 5;纯数字仍是 4", () => {
  // 纯数字 + 非 size 分类 → 4;size 分类本身就升 6(见下一条)
  const numeric = docOf([sizeVar({ desktop: 800 }, "spacing")])
  assert.equal(documentSchema(numeric), SCHEMA_VERSION)
  const refDoc = docOf([sizeVar({ desktop: { ref: "scale", step: 2 } }, "spacing")])
  assert.equal(documentSchema(refDoc), SCHEMA_VERSION_VALUE_MODEL)
  const offDoc = docOf([sizeVar({ phone: "off" }, "sticky")])
  assert.equal(documentSchema(offDoc), SCHEMA_VERSION_VALUE_MODEL, "off 本身不升 6")
  const unitDoc = docOf([sizeVar({ tablet: { unit: "%", value: 50 } })])
  assert.equal(documentSchema(unitDoc), SCHEMA_VERSION_UNIT_VALUES)
  const fitDoc = docOf([sizeVar({ desktop: "fit" })])
  assert.equal(documentSchema(fitDoc), SCHEMA_VERSION_UNIT_VALUES)
  // % 圆角又加了一档 7;size 的这几条仍然只升到 6
  assert.ok(SCHEMA_VERSION_MAX >= SCHEMA_VERSION_UNIT_VALUES)
})

test("A:size 分类本身就升 6(值全是 px 也一样);retired 里的 size 条目同样", () => {
  // 旧版认不出 size 分类、保存时还会丢 retired 里的 size 条目 —— 必须走只读保护
  const pxOnly = docOf([sizeVar({ desktop: 800 })])
  assert.equal(documentSchema(pxOnly), SCHEMA_VERSION_UNIT_VALUES)

  const retired = {
    ...docOf([]),
    retired: [{ id: "v_size01", name: "old size", category: "size" as const }],
  }
  assert.equal(documentSchema(retired), SCHEMA_VERSION_UNIT_VALUES)

  // 没有 size 数据的库照旧
  const withRetiredSpacing = {
    ...docOf([]),
    retired: [{ id: "v_page01", name: "old page", category: "spacing" as const }],
  }
  assert.equal(documentSchema(withRetiredSpacing), SCHEMA_VERSION)

  // 写出来的文件确实带 6,px 值往返不变
  const text = serialize(pxOnly)
  assert.match(text, /"schema":6,/)
  assert.deepEqual(parse(text).doc.variables[0].values, { desktop: 800 })
})

test("A:旧 schema 4 / 5 往返逐字节不变;新形状才升 6", () => {
  const numeric: CaliperDocument = {
    schema: 4,
    breakpoints: BPS,
    variables: [{ id: "v_page01", name: "Page", category: "spacing", values: { "*": 24 } }],
    presets: [],
  }
  const bytes4 = serialize(numeric)
  assert.equal(serialize(parse(bytes4).doc), bytes4)
  assert.match(bytes4, /"schema":4,/)

  const schema5: CaliperDocument = {
    ...numeric,
    variables: [{ id: "v_stk001", name: "Sticky", category: "sticky", values: { "*": "off" } }],
  }
  const bytes5 = serialize(schema5)
  assert.match(bytes5, /"schema":5,/)
  assert.equal(serialize(parse(bytes5).doc), bytes5, "schema 5 逐字节不变,不因为加了 size 就升版")

  const schema6 = serialize({
    ...schema5,
    variables: [
      ...schema5.variables,
      { id: "v_size01", name: "Width", category: "size", values: { "*": { unit: "%", value: 50 } } },
    ],
  })
  assert.match(schema6, /"schema":6,/)
  assert.deepEqual(parse(schema6).doc.variables.find(v => v.id === "v_size01")?.values, {
    "*": { unit: "%", value: 50 },
  })
})

test("A:读到比自己新的 schema 走只读;SCHEMA_VERSION_MAX 是当前最高可读", () => {
  const future = parse(
    `export const caliper = {"schema":${SCHEMA_VERSION_MAX + 1},"variables":[]} as const`
  )
  assert.equal(future.status, "newer-schema")
  const current = parse(
    `export const caliper = {"schema":${SCHEMA_VERSION_MAX},"variables":[]} as const`
  )
  assert.equal(current.status, "ok")
})

test("A:引用 variable 时单位跟着被引用的值走", () => {
  const target = sizeVar({ desktop: { unit: "fr", value: 2 } })
  const alias: DesignVariable = {
    id: "v_size02",
    name: "alias",
    category: "size",
    values: { desktop: { ref: "variable", id: target.id } },
  }
  const doc = docOf([target, alias])
  const resolution = resolveVariable(doc, alias, "desktop")
  assert.equal(resolution.kind, "length")
  assert.deepEqual(resolvedLength(resolution), { kind: "unit", value: 2, unit: "fr" })
})

test("A:坏分类的 off 仍是失效(不静默放过)", () => {
  const doc = docOf([sizeVar({ desktop: "off" }, "spacing")])
  const resolution = resolveVariable(doc, doc.variables[0], "desktop")
  assert.equal(resolution.kind, "invalid")
})

// ── B. 属性与合法值 ──────────────────────────────────────────

test("B:每个分量能取的值(接口类型表)", () => {
  assert.equal(sizeAllows("width", { kind: "fit" }), true)
  assert.equal(sizeAllows("height", { kind: "fill" }), true)
  assert.equal(sizeAllows("maxWidth", { kind: "fit" }), false)
  assert.equal(sizeAllows("maxWidth", { kind: "unit", value: 2, unit: "fr" }), false)
  assert.equal(sizeAllows("width", { kind: "unit", value: 2, unit: "vh" }), false)
  assert.equal(sizeAllows("height", { kind: "unit", value: 100, unit: "vh" }), true)
  assert.equal(sizeAllows("maxHeight", { kind: "unit", value: 100, unit: "vh" }), true)
  assert.equal(sizeAllows("minWidth", { kind: "unit", value: 100, unit: "vh" }), false)
  assert.equal(sizeAllowsOff("width"), false)
  assert.equal(sizeAllowsOff("maxWidth"), true)
  assert.equal(sizeAllowsOff("minHeight"), true)
})

test("B:Fit 写 fit-content;Fill 在 Stack 写 1fr,否则 100%;单位原样", () => {
  assert.equal(sizeWriteValue("width", { kind: "fit" }, false), "fit-content")
  assert.equal(sizeWriteValue("width", { kind: "fill" }, true), "1fr")
  assert.equal(sizeWriteValue("width", { kind: "fill" }, false), "100%")
  assert.equal(sizeWriteValue("maxWidth", { kind: "unit", value: 50, unit: "%" }, false), "50%")
  assert.equal(sizeWriteValue("minHeight", { kind: "unit", value: 100, unit: "vh" }, false), "100vh")
  assert.equal(sizeWriteValue("width", { kind: "px", value: 800 }, false), "800px")
})

test("B:主图层 off 写 null;副本主图层有值 → cannotTurnOffOnCopy", () => {
  const bindings = [{ property: "size" as const, slot: "maxWidth" as const, variable: "v_size01" }]
  const resolution = { kind: "off" as const, breakpointId: null }

  const main = computeNodeUpdate(
    bindings,
    { sizeState: sizeCanvas({ maxWidth: "800px" }), sizeIsCopy: false },
    () => null,
    undefined,
    () => resolution
  )
  assert.equal(main.update.maxWidth, null)
  assert.equal(main.sizeSkipped.length, 0)

  const copy = computeNodeUpdate(
    bindings,
    {
      sizeState: sizeCanvas({ maxWidth: "800px" }),
      sizeIsCopy: true,
      sizePrimary: sizeCanvas({ maxWidth: "800px" }),
    },
    () => null,
    undefined,
    () => resolution
  )
  assert.equal(copy.update.maxWidth, undefined, "副本上不能写 null")
  assert.deepEqual(copy.sizeSkipped.map(item => item.code), ["size.cannotTurnOffOnCopy"])
})

test("B:width 取 off / maxWidth 取 2fr → invalidForProperty,这个断点跳过", () => {
  const offOnWidth = computeNodeUpdate(
    [{ property: "size", slot: "width", variable: "v_size01" }],
    { sizeState: sizeCanvas() },
    () => null,
    undefined,
    () => ({ kind: "off", breakpointId: null })
  )
  assert.deepEqual(offOnWidth.sizeSkipped.map(item => item.code), ["size.invalidForProperty"])

  const frOnMax = computeNodeUpdate(
    [{ property: "size", slot: "maxWidth", variable: "v_size01" }],
    { sizeState: sizeCanvas() },
    () => null,
    undefined,
    () => ({ kind: "length", value: 2, unit: "fr", breakpointId: null })
  )
  assert.deepEqual(frOnMax.sizeSkipped.map(item => item.code), ["size.invalidForProperty"])
  assert.equal(frOnMax.update.maxWidth, undefined)
})

test("B:已经等于目标 → 不写;Fill 按父级 Stack 写", () => {
  const same = computeNodeUpdate(
    [{ property: "size", slot: "width", variable: "v_size01" }],
    { sizeState: sizeCanvas({ width: "100%" }) },
    () => null,
    undefined,
    () => ({ kind: "length", value: 100, unit: "%", breakpointId: null })
  )
  assert.equal(same.update.width, undefined, "现值已经是 100% → 不写")

  const fill = computeNodeUpdate(
    [{ property: "size", slot: "width", variable: "v_size01" }],
    { sizeState: sizeCanvas({ parentIsStack: true }) },
    () => null,
    undefined,
    () => ({ kind: "fill", breakpointId: null })
  )
  assert.equal(fill.update.width, "1fr")
})

// ── C. 读回与自动命名 ────────────────────────────────────────

test("C:画布读回认识单位 / fit(MCP 的 auto);px 归一", () => {
  assert.equal(normalizeSizeCanvasValue("auto"), "fit-content")
  assert.equal(normalizeSizeCanvasValue("fit-content"), "fit-content")
  assert.equal(normalizeSizeCanvasValue("50%"), "50%")
  assert.equal(normalizeSizeCanvasValue(800), "800px")
  assert.equal(normalizeSizeCanvasValue(null), null)
  assert.equal(sizeCanvasValue(sizeCanvas({ width: "auto" }), "width"), "fit-content")
  assert.equal(sizeCanvasMatches(null, null), true)
  assert.equal(sizeCanvasMatches("800px", "800px"), true)
  assert.equal(sizeCanvasText("fit-content"), "fit")
  assert.equal(sizeCanvasText("800px"), "800")
  assert.equal(sizeCanvasText("2fr"), "2fr")
  // 100% 一律按百分比显示 / 读回,不再走不到的死代码把它猜成 Fill
  assert.deepEqual(parseCanvasSizeValue("100%"), { kind: "unit", value: 100, unit: "%" })
  assert.equal(sizeCanvasText("100%"), "100%")
})

test("C:自动命名保留单位、按分量前缀(BRIEF 示例)", () => {
  const values = { desktop: 800, tablet: 640, phone: { unit: "%", value: 100 } as const }
  assert.equal(sizeAutoName("maxWidth", values, BPS), "size.max-width.800-640-100%")
  assert.equal(sizeAutoName("minHeight", { desktop: { unit: "vh", value: 100 } }, BPS), "size.min-height.100vh")
  assert.equal(
    autoVariableName({ category: "size", name: `${SIZE_NAME_PREFIX.width}.800`, values: { desktop: 800 } }, BPS),
    "size.width.800"
  )
  const renamed = autoVariableName(
    { category: "size", name: "answer width", values: { desktop: 800 } },
    BPS
  )
  assert.equal(renamed, "size.800", "改过名的不会被 size.* 前缀接管")
})

// ── D. 输入解析与选值过滤 ────────────────────────────────────

test("D:输入框接受 px / 单位 / fit / fill / off,解析失败返回 null", () => {
  assert.deepEqual(parseSizeInput("800"), { kind: "px", value: 800 })
  assert.deepEqual(parseSizeInput("800px"), { kind: "px", value: 800 })
  assert.deepEqual(parseSizeInput("50%"), { kind: "unit", value: 50, unit: "%" })
  assert.deepEqual(parseSizeInput("2fr"), { kind: "unit", value: 2, unit: "fr" })
  assert.deepEqual(parseSizeInput("100vh"), { kind: "unit", value: 100, unit: "vh" })
  assert.deepEqual(parseSizeInput("fit"), { kind: "fit" })
  assert.deepEqual(parseSizeInput("fit-content"), { kind: "fit" })
  assert.deepEqual(parseSizeInput("fill"), { kind: "fill" })
  assert.deepEqual(parseSizeInput("off"), { kind: "off" })
  assert.equal(parseSizeInput("nope"), null)
  assert.equal(parseSizeInput("50px%"), null)
  assert.equal(parseSizeInput(""), null)
})

test("D:输入 → variable 值(px 存数字)与画布值(off 存 null)", () => {
  assert.equal(sizeTargetToVariableValue({ kind: "px", value: 800 }), 800)
  assert.deepEqual(sizeTargetToVariableValue({ kind: "unit", value: 50, unit: "%" }), { unit: "%", value: 50 })
  assert.equal(sizeTargetToVariableValue({ kind: "fit" }), "fit")
  assert.equal(sizeTargetToVariableValue({ kind: "off" }), "off")
  assert.equal(sizeTargetToCanvasValue({ kind: "off" }, false), null)
  assert.equal(sizeTargetToCanvasValue({ kind: "fill" }, true), "1fr")
})

test("D:选值列表只列 size 分类", () => {
  const variables = [
    { id: "a", category: "size" },
    { id: "b", category: "spacing" },
    { id: "c", category: "size" },
  ]
  assert.deepEqual(sizeCategoryVariables(variables).map(v => v.id), ["a", "c"])
  assert.equal(isSizeSlot("maxWidth"), true)
  assert.equal(isSizeSlot("maxwidth"), false)
})

test("D:面板写字面值——副本「关闭」且主图层有值 → 不写(和 sync 同一条判定)", () => {
  const primary = sizeCanvas({ maxWidth: "800px" })
  // 副本 + 主图层该分量有值 → 跳过,调用方点名断点
  assert.deepEqual(
    sizeRawWrite({ kind: "off" }, "maxWidth", { isCopy: true, primary, parentIsStack: false }),
    { write: null, skipped: true }
  )
  // 主图层自己可以关闭
  assert.deepEqual(
    sizeRawWrite({ kind: "off" }, "maxWidth", { isCopy: false, primary: null, parentIsStack: false }),
    { write: null, skipped: false }
  )
  // 副本 + 主图层本来就不限制 → 写 null 语义相同,可以写
  assert.deepEqual(
    sizeRawWrite({ kind: "off" }, "maxWidth", {
      isCopy: true,
      primary: sizeCanvas({ maxWidth: null }),
      parentIsStack: false,
    }),
    { write: null, skipped: false }
  )
  // 普通值不受副本限制
  assert.deepEqual(
    sizeRawWrite({ kind: "px", value: 800 }, "maxWidth", {
      isCopy: true,
      primary,
      parentIsStack: false,
    }),
    { write: "800px", skipped: false }
  )
})

// ── F. 不进刻度 ──────────────────────────────────────────────

test("F:刻度转换只碰 px,带单位 / fit 原样保留并列出", () => {
  const doc: CaliperDocument = {
    schema: 6,
    breakpoints: BPS,
    variables: [
      sizeVar({ desktop: 800, tablet: { unit: "%", value: 50 }, phone: "fit" }),
    ],
    presets: [],
    scale: { base: 8 },
  }
  const result = numbersToScaleRefs(doc)
  assert.deepEqual(result.changes.map(change => [change.breakpointId, change.to]), [["desktop", { ref: "scale", step: 100 }]])
  assert.deepEqual(
    result.skipped.map(item => [item.breakpointId, item.reason]),
    [
      ["tablet", "not-px"],
      ["phone", "not-px"],
    ]
  )
  // 原地不动
  assert.deepEqual(result.doc.variables[0].values.tablet, { unit: "%", value: 50 })
  assert.equal(result.doc.variables[0].values.phone, "fit")
})

// ── E. 导出 / 导入往返(纯函数那一半)─────────────────────────

test("E:带单位的值 export / import 往返不丢", () => {
  const doc = docOf([
    { id: "v_size01", name: "Width", category: "size", values: { desktop: { unit: "fr", value: 2 }, phone: "fill" } },
    { id: "v_size02", name: "Max", category: "size", values: { "*": "off" } },
  ])
  const text = exportToJson(doc, "2026-11-16T00:00:00.000Z")
  const read = importFromJson(text)
  assert.equal(read.error, null)
  assert.deepEqual(read.doc?.variables[0].values, { desktop: { unit: "fr", value: 2 }, phone: "fill" })
  assert.equal(read.doc?.variables[1].values["*"], "off")
  assert.equal(read.doc?.schema, 6)
})

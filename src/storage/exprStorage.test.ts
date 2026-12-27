/**
 * B1:算式值的存储契约 —— schema 8、结构校验、导出导入往返。
 *
 * 目的:上一版(MAX = 7)读到含算式的库必须走 newer-schema 只读,不能判 corrupt
 * (corrupt 时 Reset 会真的清库)。没有算式的库必须逐字节不变。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  SCHEMA_VERSION_EXPR,
  SCHEMA_VERSION_EXPR_TREE,
  SCHEMA_VERSION_MAX,
  documentHasExprTreeValues,
  documentHasExprValues,
  documentSchema,
  isExprNode,
  isExprValue,
  isValueAllowedForCategory,
  type CaliperDocument,
} from "../core/types.ts"
import { isDesignVariable } from "./validate.ts"
import { exportToJson, importFromJson } from "./portable.ts"
import { parse, serialize } from "./serialize.ts"

const BPS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

function exprDoc(): CaliperDocument {
  return {
    schema: SCHEMA_VERSION_EXPR,
    breakpoints: BPS,
    variables: [
      { id: "v_space1", name: "spacing.md", category: "spacing", values: { "*": 16 } },
      {
        id: "v_double",
        name: "spacing.double",
        category: "spacing",
        values: { desktop: { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] } },
      },
    ],
    presets: [],
  }
}

function numericDoc(): CaliperDocument {
  return {
    schema: 4,
    breakpoints: BPS,
    variables: [{ id: "v_page01", name: "Page", category: "spacing", values: { desktop: 24, phone: 16 } }],
    presets: [],
  }
}

test("schema —— 有线性算式写 8,parse 读回 ok,内容原样", () => {
  const doc = exprDoc()
  assert.equal(documentHasExprValues(doc), true)
  assert.equal(documentHasExprTreeValues(doc), false)
  assert.equal(documentSchema(doc), SCHEMA_VERSION_EXPR)
  assert.equal(SCHEMA_VERSION_MAX, SCHEMA_VERSION_EXPR_TREE)

  const text = serialize(doc)
  assert.match(text, /"schema":8,/)

  const back = parse(text)
  assert.equal(back.status, "ok")
  assert.deepEqual(back.warnings, [])
  assert.deepEqual(back.doc.variables, doc.variables)
})

test("schema 8 高于上一版的 MAX 7 —— 旧版读到的是 newer-schema 而不是 corrupt", () => {
  // 本版把 8 当合法;旧版上限是 7,同样的内容在旧版里就是 newer-schema(硬只读)。
  // 这里用「比最高版本更高」验证同一条比较逻辑,旧版实测另做(见 REPORT)。
  assert.equal(parse(`export const caliper = {"schema":${SCHEMA_VERSION_MAX + 1},"variables":[]} as const`).status, "newer-schema")
  assert.equal(parse(serialize(exprDoc())).status, "ok")
})

test("没有算式的库逐字节不变(memory 里写 8 也按内容写回 4)", () => {
  const numeric = numericDoc()
  assert.equal(serialize({ ...numeric, schema: SCHEMA_VERSION_EXPR }), serialize(numeric))
  assert.match(serialize(numeric), /"schema":4,/)
  assert.doesNotMatch(serialize(numeric), /"schema":8,/)

  // 引用 / scale 文档仍是 5,不会被算式这一档顺带抬上去
  const refDoc: CaliperDocument = {
    ...numeric,
    variables: [{ id: "v_ref001", name: "alias", category: "spacing", values: { "*": { ref: "scale", step: 6 } } }],
    scale: { base: 4 },
  }
  assert.equal(documentSchema(refDoc), 5)
})

test("删掉最后一个算式 → schema 回落到 4 / 5", () => {
  const doc = exprDoc()
  assert.equal(documentSchema(doc), 8)
  const collapsed: CaliperDocument = {
    ...doc,
    variables: doc.variables.map(variable =>
      variable.id === "v_double"
        ? { ...variable, values: { desktop: { ref: "variable", id: "v_space1" } } }
        : variable
    ),
  }
  assert.equal(documentSchema(collapsed), 5)
  const numbers: CaliperDocument = {
    ...collapsed,
    variables: collapsed.variables.map(variable => ({ ...variable, values: { desktop: 32 } })),
  }
  assert.equal(documentSchema(numbers), 4)
})

test("算式形状校验 —— coef / ref / 项数", () => {
  assert.equal(isExprValue({ expr: [{ coef: 2 }] }), true)
  assert.equal(isExprValue({ expr: [{ coef: 0.5, ref: { ref: "variable", id: "v_a" } }] }), true)
  assert.equal(isExprValue({ expr: [{ coef: 1, ref: { ref: "scale", step: 6 } }] }), true)

  assert.equal(isExprValue({ expr: [] }), false)
  assert.equal(isExprValue({ expr: [{ coef: "2" }] }), false)
  assert.equal(isExprValue({ expr: [{ coef: 1, ref: { ref: "bogus" } }] }), false)
  assert.equal(isExprValue({ expr: [{ coef: 1, ref: { ref: "variable", id: "" } }] }), false)
  assert.equal(isExprValue({ expr: Array.from({ length: 17 }, () => ({ coef: 1 })) }), false)
  assert.equal(isExprValue({ expr: Array.from({ length: 16 }, () => ({ coef: 1 })) }), true)
})

test("手改坏的算式按现有坏数据规则整份 corrupt + 空库", () => {
  const bad = JSON.stringify({
    schema: 8,
    breakpoints: [],
    variables: [{ id: "v_a", name: "A", category: "spacing", values: { "*": { expr: [{ coef: "x" }] } } }],
    presets: [],
  })
  const result = parse(`export const caliper = ${bad} as const`)
  assert.equal(result.status, "corrupt")
  assert.deepEqual(result.doc.variables, [])
})

test("分类校验 —— 数字能出现的分类都能存算式;未知 / 缺失分类放行", () => {
  const expr = { expr: [{ coef: 2 }] }
  for (const category of ["spacing", "radius", "layout", "position", "size", "sticky"]) {
    assert.equal(isValueAllowedForCategory(expr, category), true, category)
  }
  assert.equal(isValueAllowedForCategory(expr, "future-category"), true)
  assert.equal(isValueAllowedForCategory(expr, undefined), true)
  // 结构校验走 isVariableValue,算式在任何一个分类都过
  assert.equal(
    isDesignVariable({ id: "v_a", name: "A", category: "radius", values: { "*": expr } }),
    true
  )
})

test("Export / Import 往返保留算式结构,schema 跟着内容走 8", () => {
  const text = exportToJson(exprDoc(), "2026-11-16T00:00:00.000Z")
  assert.match(text, /"schema": 8/)
  const result = importFromJson(text)
  assert.equal(result.error, null)
  assert.deepEqual(result.doc?.variables, exprDoc().variables)
  assert.equal(result.doc?.schema, 8)
})

test("导入含非法算式的文件整份拒绝,不把半个库并进现有库", () => {
  const text = JSON.stringify({
    format: "caliper",
    schema: 8,
    exportedAt: "2026-11-16T00:00:00.000Z",
    document: {
      schema: 8,
      breakpoints: [],
      variables: [
        { id: "v_a", name: "A", category: "spacing", values: { "*": { expr: [] } } },
      ],
      presets: [],
    },
  })
  assert.equal(importFromJson(text).doc, null)
})

test("算式 2.0:schema 9 —— 树形算式写 9,删除后回落 8 / 4,损坏 AST 判 corrupt", () => {
  const treeDoc: CaliperDocument = {
    schema: SCHEMA_VERSION_EXPR_TREE,
    breakpoints: BPS,
    variables: [
      { id: "v_space1", name: "spacing.md", category: "spacing", values: { "*": 16 } },
      {
        id: "v_tree01",
        name: "col.width",
        category: "spacing",
        values: {
          desktop: {
            ast: {
              kind: "bin",
              op: "/",
              left: {
                kind: "bin",
                op: "+",
                left: { kind: "ref", ref: { ref: "variable", id: "v_space1" } },
                right: { kind: "num", value: 8 },
              },
              right: { kind: "num", value: 2 },
            },
          },
        },
      },
    ],
    presets: [],
  }
  assert.equal(documentHasExprTreeValues(treeDoc), true)
  assert.equal(documentSchema(treeDoc), 9)
  const serialized = serialize(treeDoc)
  assert.match(serialized, /"schema":9,/)
  const parsed = parse(serialized)
  assert.equal(parsed.status, "ok")
  assert.deepEqual(parsed.doc.variables, treeDoc.variables)

  // Export / Import 往返保留树形算式和 schema 9
  const exported = exportToJson(treeDoc, "2026-12-06T00:00:00.000Z")
  assert.match(exported, /"schema": 9/)
  const imported = importFromJson(exported)
  assert.equal(imported.error, null)
  assert.equal(imported.doc?.schema, 9)
  assert.deepEqual(imported.doc?.variables, treeDoc.variables)

  // 删掉最后一个树形算式 → schema 回落到 8 / 4
  const backToLinear: CaliperDocument = {
    ...treeDoc,
    variables: treeDoc.variables.map(v =>
      v.id === "v_tree01"
        ? { ...v, values: { desktop: { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] } } }
        : v
    ),
  }
  assert.equal(documentSchema(backToLinear), 8)
  const backToNum: CaliperDocument = {
    ...treeDoc,
    variables: treeDoc.variables.map(v => ({ ...v, values: { desktop: 16 } })),
  }
  assert.equal(documentSchema(backToNum), 4)

  // 超深度 AST 拒绝
  let deep: unknown = { kind: "num", value: 1 }
  for (let i = 0; i < 20; i++) deep = { kind: "neg", operand: deep }
  assert.equal(isExprNode(deep), false)
  assert.equal(isExprValue({ ast: deep }), false)
  // 混合 expr + ast 的畸形对象拒绝
  assert.equal(isExprValue({ expr: [{ coef: 1 }], ast: { kind: "num", value: 1 } }), false)

  // 文件中手改坏的 AST → parse 整份判 corrupt + 空库
  const badAstFile = JSON.stringify({
    schema: 9,
    breakpoints: [],
    variables: [
      { id: "v_bad001", name: "Bad", category: "spacing", values: { "*": { ast: { kind: "bin", op: "^", left: { kind: "num", value: 1 }, right: { kind: "num", value: 2 } } } } },
    ],
    presets: [],
  })
  const corruptRes = parse(`export const caliper = ${badAstFile} as const`)
  assert.equal(corruptRes.status, "corrupt")
  assert.deepEqual(corruptRes.doc.variables, [])
})

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  SCHEMA_VERSION_MAX,
  SCHEMA_VERSION_VALUE_MODEL,
  documentSchema,
  type CaliperDocument,
} from "../core/types.ts"
import { mergeDocuments } from "../core/mergeDocuments.ts"
import { HEADER, serialize, parse } from "./serialize.ts"
import { exportToJson, importFromJson, mergeDocument } from "./portable.ts"

const BPS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

/** 第 3a 期之前的纯数字样本 —— 序列化输出必须逐字节相同 */
const numeric: CaliperDocument = {
  schema: 4,
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "phone", name: "Phone", order: 390, isPrimary: false },
  ],
  variables: [
    { id: "v_page01", name: "Page", category: "spacing", values: { "*": 24 } },
    { id: "v_card01", name: "Card", category: "radius", values: { desktop: 12, phone: 8 } },
  ],
  presets: [
    { id: "p_card01", name: "Card", bindings: [{ property: "padding", slot: "top", variable: "v_page01" }] },
  ],
  retired: [{ id: "v_gone01", name: "Gone", category: "spacing" }],
  revision: 7,
}

function valueDoc(): CaliperDocument {
  return {
    schema: SCHEMA_VERSION_VALUE_MODEL,
    breakpoints: BPS,
    variables: [
      { id: "v_num001", name: "num", category: "spacing", values: { desktop: 24 } },
      { id: "v_scl001", name: "scale", category: "spacing", values: { desktop: { ref: "scale", step: 6 } } },
      { id: "v_ref001", name: "alias", category: "layout", values: { phone: { ref: "variable", id: "v_num001" } } },
      { id: "v_stk001", name: "sticky", category: "sticky", values: { desktop: "off", phone: 8 } },
    ],
    presets: [],
    scale: { base: 4 },
  }
}

// ── 版本 ─────────────────────────────────────────────────────

test("纯数字文档:序列化输出和改动前逐字节相同(含 schema 4)", () => {
  const golden =
    HEADER +
    "\n" +
    'export const caliper = {"schema":4,"breakpoints":[{"id":"desktop","name":"Desktop","order":1200,"isPrimary":true},{"id":"phone","name":"Phone","order":390,"isPrimary":false}],"variables":[{"id":"v_page01","name":"Page","category":"spacing","values":{"*":24}},{"id":"v_card01","name":"Card","category":"radius","values":{"desktop":12,"phone":8}}],"presets":[{"id":"p_card01","name":"Card","bindings":[{"property":"padding","slot":"top","variable":"v_page01"}]}],"retired":[{"id":"v_gone01","name":"Gone","category":"spacing"}],"revision":7} as const\n'
  assert.equal(serialize(numeric), golden)
})

test("内存里 schema 写成 5 但内容全是数字 → 仍写出 4", () => {
  const text = serialize({ ...numeric, schema: SCHEMA_VERSION_VALUE_MODEL })
  assert.match(text, /"schema":4,/)
  assert.doesNotMatch(text, /"schema":5,/)
})

test("出现引用 / \"off\" / scale → 写 5", () => {
  assert.equal(documentSchema(valueDoc()), 5)
  assert.equal(documentSchema(numeric), 4)
  assert.equal(documentSchema({ ...numeric, scale: { base: 4 } }), 5)
  assert.match(serialize(valueDoc()), /"schema":5,/)
})

test("schema 4 和 5 都能读,都不算 older / newer", () => {
  for (const doc of [numeric, valueDoc()]) {
    const back = parse(serialize(doc))
    assert.equal(back.status, "ok")
    assert.deepEqual(back.warnings, [])
  }
})

test("读到比最高版本新的库会走 newer-schema(最高可读版本 = SCHEMA_VERSION_MAX)", () => {
  // 本版把 4 / 5 / 6 / 7 当合法;旧版的上限更低,同样的内容在旧版里就是 newer-schema。
  // 这里用「比最高版本更高」验证同一条比较逻辑,保证保护路径仍然有效。
  const { status } = parse(`export const caliper = {"schema":${SCHEMA_VERSION_MAX + 1},"variables":[]} as const`)
  assert.equal(status, "newer-schema")
})

// ── 往返 ─────────────────────────────────────────────────────

test("每种值都能往返:数字 / 刻度引用 / variable 引用 / off / scale", () => {
  const doc = valueDoc()
  const back = parse(serialize(doc))
  assert.equal(back.status, "ok")
  assert.deepEqual(back.doc, doc)
})

test("纯数字文档往返不丢、不升版本", () => {
  const back = parse(serialize(numeric))
  assert.deepEqual(back.doc, numeric)
  assert.equal(back.doc.schema, 4)
})

// ── 非法值 ───────────────────────────────────────────────────

test("非法值形状按现有坏数据规则处理:整份 corrupt + 空库", () => {
  const bad = JSON.stringify({
    schema: 5,
    breakpoints: [],
    variables: [
      { id: "v_a", name: "A", category: "spacing", values: { "*": { ref: "bogus" } } },
    ],
    presets: [],
  })
  const { doc, status } = parse(`export const caliper = ${bad} as const`)
  assert.equal(status, "corrupt")
  assert.deepEqual(doc.variables, [])
})

test("\"off\" 出现在非 sticky 分类 → 非法", () => {
  const offInSpacing = JSON.stringify({
    schema: 5,
    breakpoints: [],
    variables: [{ id: "v_a", name: "A", category: "spacing", values: { "*": "off" } }],
    presets: [],
  })
  assert.equal(parse(`export const caliper = ${offInSpacing} as const`).status, "corrupt")

  // sticky 里的 off 合法
  const offInSticky = JSON.stringify({
    schema: 5,
    breakpoints: [],
    variables: [{ id: "v_a", name: "A", category: "sticky", values: { "*": "off" } }],
    presets: [],
  })
  assert.equal(parse(`export const caliper = ${offInSticky} as const`).status, "ok")
})

test("导入非法值整份拒绝,不把半个库并进现有库", () => {
  const text = JSON.stringify({
    format: "caliper",
    schema: 5,
    exportedAt: "2026-11-09T00:00:00.000Z",
    document: {
      schema: 5,
      breakpoints: [],
      variables: [{ id: "v_a", name: "A", category: "spacing", values: { "*": "off" } }],
      presets: [],
    },
  })
  const result = importFromJson(text)
  assert.equal(result.doc, null)
  assert.equal(result.error?.code, "err.malformedVariables")
})

// ── Export / Import ──────────────────────────────────────────

test("Export / Import 不丢引用、off 和 scale,schema 跟着内容走", () => {
  const text = exportToJson(valueDoc(), "2026-11-09T00:00:00.000Z")
  assert.match(text, /"schema": 5/)
  const result = importFromJson(text)
  assert.equal(result.error, null)
  assert.deepEqual(result.doc?.variables, valueDoc().variables)
  assert.deepEqual(result.doc?.scale, { base: 4 })
  assert.equal(result.doc?.schema, 5)
})

test("纯数字导出仍是 schema 4", () => {
  const text = exportToJson(numeric, "2026-11-09T00:00:00.000Z")
  const parsed = JSON.parse(text) as { schema: number; document: { schema: number } }
  assert.equal(parsed.schema, 4)
  assert.equal(parsed.document.schema, 4)
})

// ── 合并 ─────────────────────────────────────────────────────

test("三方合并:引用和 off 不丢,scale 按普通字段合并,schema 按内容定", () => {
  const base: CaliperDocument = {
    schema: 4,
    breakpoints: BPS,
    variables: [
      { id: "v_num001", name: "num", category: "spacing", values: { desktop: 8 } },
      { id: "v_stk001", name: "sticky", category: "sticky", values: { desktop: 1 } },
    ],
    presets: [],
  }
  const local: CaliperDocument = {
    ...base,
    variables: [
      { id: "v_num001", name: "num", category: "spacing", values: { desktop: 8 } },
      { id: "v_stk001", name: "sticky", category: "sticky", values: { desktop: "off" } },
      { id: "v_alias1", name: "alias", category: "layout", values: { phone: { ref: "variable", id: "v_num001" } } },
    ],
    scale: { base: 4 },
  }
  const remote: CaliperDocument = {
    ...base,
    variables: [
      { id: "v_num001", name: "num", category: "spacing", values: { desktop: { ref: "scale", step: 2 } } },
      { id: "v_stk001", name: "sticky", category: "sticky", values: { desktop: 1 } },
    ],
  }

  const merged = mergeDocuments(base, local, remote).merged
  const byId = new Map(merged.variables.map(variable => [variable.id, variable]))
  assert.deepEqual(byId.get("v_num001")?.values.desktop, { ref: "scale", step: 2 })
  assert.equal(byId.get("v_stk001")?.values.desktop, "off")
  assert.deepEqual(byId.get("v_alias1")?.values.phone, { ref: "variable", id: "v_num001" })
  assert.deepEqual(merged.scale, { base: 4 })
  assert.equal(merged.schema, 5)
})

test("三方合并全是数字 → schema 仍是 4", () => {
  const doc: CaliperDocument = { ...numeric, schema: 4 }
  const merged = mergeDocuments(doc, doc, doc).merged
  assert.equal(merged.schema, 4)
})

test("导入合并(replace / merge)都保留新形状", () => {
  const current: CaliperDocument = { schema: 4, breakpoints: BPS, variables: [], presets: [] }
  const incoming = valueDoc()

  const replaced = mergeDocument(current, incoming, "replace").doc
  assert.equal(replaced.schema, 5)
  assert.deepEqual(replaced.variables, incoming.variables)
  assert.deepEqual(replaced.scale, { base: 4 })

  const merged = mergeDocument(current, incoming, "merge").doc
  assert.equal(merged.schema, 5)
  assert.deepEqual(merged.variables, incoming.variables)
  assert.deepEqual(merged.scale, { base: 4 })
})

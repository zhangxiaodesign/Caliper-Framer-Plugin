import { test } from "node:test"
import assert from "node:assert/strict"

import { exportToJson, importFromJson, mergeDocument } from "./portable.ts"
import { SCHEMA_VERSION, SCHEMA_VERSION_MAX, documentRevision, type CaliperDocument } from "../core/types.ts"

const doc: CaliperDocument = {
  schema: SCHEMA_VERSION,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v_page01", name: "Page", category: "spacing", values: { desktop: 80 } },
    { id: "v_card01", name: "Card", category: "radius", values: { "*": 12 } },
  ],
  presets: [
    { id: "p_card01", name: "Card", bindings: [{ property: "padding", slot: "top", variable: "v_page01" }] },
  ],
  retired: [],
}

const NOW = "2026-08-02T00:00:00.000Z"

test("导出 → 导入 往返不丢数据", () => {
  const { doc: back, error, warnings } = importFromJson(exportToJson(doc, NOW))
  assert.equal(error, null)
  assert.deepEqual(warnings, [])
  assert.deepEqual(back, doc)
})

test("导出文件带 format 和时间戳,便于排查来源", () => {
  const parsed = JSON.parse(exportToJson(doc, NOW))
  assert.equal(parsed.format, "caliper")
  assert.equal(parsed.exportedAt, NOW)
})

test("导入垃圾内容:明确报错,绝不返回半个文档", () => {
  for (const junk of ["", "不是 JSON", "[]", '{"foo":1}']) {
    const result = importFromJson(junk)
    assert.equal(result.doc, null, `"${junk}" 不该产出文档`)
    assert.ok(result.error, `"${junk}" 应该有错误说明`)
  }
})

test("导入别的工具的文件:认出 format 不对就拒绝", () => {
  const result = importFromJson('{"format":"figma-tokens","document":{}}')
  assert.equal(result.doc, null)
  assert.equal(result.error?.code, "err.notCaliperFile")
})

test("改名前导出的 TokenFlow 文件仍然能导入", () => {
  const legacy = JSON.stringify({
    format: "TokenFlow",
    schema: SCHEMA_VERSION,
    exportedAt: NOW,
    document: doc,
  })
  const result = importFromJson(legacy)
  assert.equal(result.error, null, "旧文件不该被拒绝")
  assert.equal(result.doc?.variables.length, 2)
})

test("也接受直接丢进来的裸文档", () => {
  const result = importFromJson(JSON.stringify(doc))
  assert.equal(result.error, null)
  assert.equal(result.doc?.variables.length, 2)
})

test("文件 schema 比插件新时照读但警告", () => {
  const future = JSON.stringify({
    format: "caliper",
    schema: SCHEMA_VERSION_MAX + 1,
    exportedAt: NOW,
    document: doc,
  })
  const result = importFromJson(future)
  assert.equal(result.doc?.variables.length, 2)
  assert.ok(result.warnings.some(w => w.code === "err.newerSchema"))
})

// ── 合并 ──────────────────────────────────────────────────────

const existing: CaliperDocument = {
  schema: SCHEMA_VERSION,
  breakpoints: [{ id: "phone", name: "Phone", order: 390, isPrimary: true }],
  variables: [
    { id: "v_page01", name: "旧的 Page", category: "spacing", values: { phone: 20 } },
    { id: "v_own001", name: "本项目独有", category: "spacing", values: { phone: 4 } },
  ],
  presets: [],
}

test("merge: 同 id 覆盖,新 id 追加", () => {
  const result = mergeDocument(existing, doc, "merge")
  assert.equal(result.updated, 1)
  assert.equal(result.added, 1)
  assert.equal(result.doc.variables.find(t => t.id === "v_page01")?.name, "Page")
})

test("merge: 现有库里有而文件里没有的必须保留 —— 导入不该删东西", () => {
  const result = mergeDocument(existing, doc, "merge")
  assert.ok(
    result.doc.variables.some(t => t.id === "v_own001"),
    "本项目独有的 variable 不能被导入弄丢"
  )
})

test("merge: 断点不被外来文件覆盖 —— 否则绑定会大面积解析不出值", () => {
  const result = mergeDocument(existing, doc, "merge")
  assert.deepEqual(result.doc.breakpoints, existing.breakpoints)
  assert.equal(result.skipped, 1)
})

test("merge: 当前没有断点时才采用文件里的", () => {
  const blank: CaliperDocument = { ...existing, breakpoints: [] }
  const result = mergeDocument(blank, doc, "merge")
  assert.deepEqual(result.doc.breakpoints, doc.breakpoints)
})

test("replace: 整个换掉", () => {
  const result = mergeDocument(existing, doc, "replace")
  assert.deepEqual(result.doc.variables, doc.variables)
  assert.ok(!result.doc.variables.some(t => t.id === "v_own001"))
})

test("merge: 预设同样按 id 对齐", () => {
  const withPreset: CaliperDocument = {
    ...existing,
    presets: [{ id: "p_card01", name: "旧卡片", bindings: [] }],
  }
  const result = mergeDocument(withPreset, doc, "merge")
  assert.equal(result.doc.presets.length, 1)
  assert.equal(result.doc.presets[0].name, "Card")
})

// ── H1:malformed imported variables 必须 fail closed ──────────────
// 已确认路径:importFromJson 只查 `Array.isArray(variables)`,不逐项验证 →
// [null] / 缺 values 的壳能进 doc,mergeDocument 读 `t.id` 抛 TypeError,
// Replace 还能把坏数据存盘。这里锁住「整份拒绝 + 原库不动」。

const fileWithVariables = (variables: unknown[]): string =>
  JSON.stringify({
    format: "caliper",
    schema: SCHEMA_VERSION,
    exportedAt: NOW,
    document: { schema: SCHEMA_VERSION, breakpoints: [], variables, presets: [] },
  })

const malformedVariableLists: Record<string, unknown[]> = {
  "null entry": [null],
  "empty object": [{}],
  "only id (no name / values)": [{ id: "spacing.a" }],
  "values 缺失": [{ id: "spacing.a", name: "A" }],
  "values 是 null": [{ id: "spacing.a", name: "A", values: null }],
  "id 是 number": [{ id: 1, name: "A", values: {} }],
  "id 是空串": [{ id: "", name: "A", values: {} }],
  "name 不是 string": [{ id: "spacing.a", name: 7, values: {} }],
  "duplicate id + malformed shell": [
    { id: "spacing.a", name: "A", category: "spacing", values: {} },
    { id: "spacing.a" },
  ],
  "malformed 混在合法 entry 里": [
    { id: "spacing.page", name: "Page", category: "spacing", values: { "*": 8 } },
    null,
  ],
}

test("malformed variables 一律整份拒绝,并给出明确错误码", () => {
  for (const [label, variables] of Object.entries(malformedVariableLists)) {
    const parsed = importFromJson(fileWithVariables(variables))
    assert.equal(parsed.doc, null, `${label}:不许产出半点文档`)
    assert.equal(parsed.error?.code, "err.malformedVariables", `${label}:错误码`)
  }
})

test("malformed Replace 被拒绝,原文档逐字段不变(不 partial write)", () => {
  const before = structuredClone(existing)
  for (const variables of Object.values(malformedVariableLists)) {
    const parsed = importFromJson(fileWithVariables(variables))
    // 复刻 useCaliper.importDocument 的编排:parsed.doc 为空就绝不 merge / commit
    const applied = parsed.doc ? mergeDocument(existing, parsed.doc, "replace").doc : existing
    assert.deepEqual(applied, before, "malformed Replace 后原文档必须一模一样")
  }
})

test("malformed Merge 被拒绝,原文档逐字段不变(不 partial merge)", () => {
  const before = structuredClone(existing)
  for (const variables of Object.values(malformedVariableLists)) {
    const parsed = importFromJson(fileWithVariables(variables))
    const applied = parsed.doc ? mergeDocument(existing, parsed.doc, "merge").doc : existing
    assert.deepEqual(applied, before, "malformed Merge 后原文档必须一模一样")
  }
})

test("合法当前导出仍能导入并合并(修复没有误伤好数据)", () => {
  const parsed = importFromJson(exportToJson(doc, NOW))
  assert.equal(parsed.error, null)
  assert.ok(parsed.doc)
  const merged = mergeDocument(existing, parsed.doc, "merge")
  assert.equal(merged.updated, 1)
  assert.equal(merged.added, 1)
})

test("未知额外字段不破坏 forward compatibility", () => {
  const future = fileWithVariables([
    {
      id: "v_page01",
      name: "Page",
      category: "spacing",
      values: { desktop: 80 },
      futureField: { hint: "ignore me" },
    },
  ])
  const parsed = importFromJson(future)
  assert.equal(parsed.error, null, "额外字段不该被拒绝")
  assert.ok(parsed.doc)
  assert.deepEqual(
    (parsed.doc.variables[0] as unknown as Record<string, unknown>).futureField,
    { hint: "ignore me" },
    "未知字段应原样带过,不能被吞掉"
  )
})

// ── / 导入校验短码 id 与名字上限 ─────────────────────

test("旧版名字推出来的 id 整份拒绝(err.badIdFormat)", () => {
  const parsed = importFromJson(
    fileWithVariables([{ id: "spacing.page", name: "Page", category: "spacing", values: {} }])
  )
  assert.equal(parsed.doc, null)
  assert.equal(parsed.error?.code, "err.badIdFormat")
})

test("preset id 格式不对也整份拒绝", () => {
  const text = JSON.stringify({
    format: "caliper",
    schema: SCHEMA_VERSION,
    exportedAt: NOW,
    document: {
      schema: SCHEMA_VERSION,
      breakpoints: [],
      variables: [{ id: "v_page01", name: "Page", category: "spacing", values: {} }],
      presets: [{ id: "preset.card", name: "Card", bindings: [] }],
    },
  })
  const parsed = importFromJson(text)
  assert.equal(parsed.doc, null)
  assert.equal(parsed.error?.code, "err.badIdFormat")
})

test("名字超过 64 字符整份拒绝(err.nameTooLong)", () => {
  const longName = "名".repeat(65)
  const parsed = importFromJson(
    fileWithVariables([{ id: "v_page01", name: longName, category: "spacing", values: {} }])
  )
  assert.equal(parsed.doc, null)
  assert.equal(parsed.error?.code, "err.nameTooLong")
})

test("名字正好 64 字符可以导入", () => {
  const name = "名".repeat(64)
  const parsed = importFromJson(
    fileWithVariables([{ id: "v_page01", name, category: "spacing", values: {} }])
  )
  assert.equal(parsed.error, null)
  assert.equal(parsed.doc?.variables[0].name.length, 64)
})

// ── 第 2 期:revision 不进 Export / Import JSON ──────────────────

test("第 2 期:export 不带 revision(它只对项目的这个文件有意义)", () => {
  const withRevision = { ...doc, revision: 9 }
  const text = exportToJson(withRevision, "2026-11-09T00:00:00.000Z")
  assert.equal(text.includes("revision"), false)
  assert.equal(JSON.parse(text).document.revision, undefined)
})

test("第 2 期:import 不读 revision —— 导入后从 0 开始,由写前比对重新编号", () => {
  const withRevision = { ...doc, revision: 42 }
  const text = exportToJson(withRevision, "2026-11-09T00:00:00.000Z")
  const imported = importFromJson(text)
  assert.ok(imported.doc)
  assert.equal(imported.doc.revision, undefined)
  assert.equal(documentRevision(imported.doc), 0)

  // 直接丢一份带 revision 的裸文档进来也一样
  const bare = importFromJson(JSON.stringify(withRevision))
  assert.ok(bare.doc)
  assert.equal(bare.doc.revision, undefined)
})

// ── 第 5 期:绑定分区 ────────────────────────────────────────

import { bindingsFromIndex, planBindingImport, type ImportedBindings, type PortableBindingEntry } from "./portable.ts"
import type { BindingIndex } from "../core/bindingIndex.ts"

function indexOf(nodes: BindingIndex["nodes"], fullScanAt: string | null = "2026-11-16T00:00:00.000Z"): BindingIndex {
  return {
    schemaVersion: 1,
    updatedAt: fullScanAt,
    fullScanAt,
    pluginVersion: "test",
    nodes,
    pending: [],
  }
}

test("第 5 期:导出带 projectId 和绑定分区,带回后原样解开", () => {
  const index = indexOf({ n1: { padding: ["v_page01", null, null, "v_card01"] } })
  const text = exportToJson(doc, NOW, { projectId: "proj-1", bindings: bindingsFromIndex(index) })
  const parsed = importFromJson(text)

  assert.equal(parsed.error, null)
  assert.deepEqual(parsed.doc, doc)
  assert.equal(parsed.bindings?.projectId, "proj-1")
  assert.equal(parsed.bindings?.indexComplete, true)
  assert.deepEqual(parsed.bindings?.entries, [
    { nodeId: "n1", property: "padding", slot: "top", variableId: "v_page01" },
    { nodeId: "n1", property: "padding", slot: "left", variableId: "v_card01" },
  ])
})

test("第 5 期:旧文件(没有新字段)照常导入,绑定为 null", () => {
  const parsed = importFromJson(exportToJson(doc, NOW))
  assert.equal(parsed.error, null)
  assert.deepEqual(parsed.doc, doc)
  assert.equal(parsed.bindings, null)
})

test("第 5 期:旧版本读新文件 —— 只用 format/schema/document,未知字段被忽略", () => {
  const index = indexOf({ n1: { padding: ["v_page01"] } })
  const text = exportToJson(doc, NOW, { projectId: "proj-1", bindings: bindingsFromIndex(index) })
  const raw = JSON.parse(text)
  raw.somethingNew = { hello: 1 }
  const parsed = importFromJson(JSON.stringify(raw))
  // 旧版本的 importFromJson 只取 format/schema/document;这里断言的是同一入口的行为
  assert.equal(parsed.error, null)
  assert.deepEqual(parsed.doc, doc)
})

test("第 5 期:绑定分区只为节点条目导出 —— 不含待合流条目,数值字面量跳过,节点按 id 排序", () => {
  const index: BindingIndex = {
    ...indexOf({
      n_b: { gap: [null, "v_card01"] },
      n_a: { padding: ["v_page01", 12] },
    }),
    pending: [{ nodeId: "n_pending", property: "gap", slot: "vertical", variable: "v_page01", batchId: "b", at: NOW }],
  }
  const bindings = bindingsFromIndex(index)
  assert.deepEqual(bindings.entries.map(entry => `${entry.nodeId} ${entry.property}.${entry.slot}`), [
    "n_a padding.top",
    "n_b gap.horizontal",
  ])
  assert.equal(bindings.indexComplete, true)
  assert.equal(bindingsFromIndex(indexOf({}, null)).indexComplete, false)
})

test("第 5 期:坏绑定条目跳过并计数,不让整份文件失败", () => {
  const entries: unknown[] = [
    { nodeId: "n1", property: "padding", slot: "top", variableId: "v_page01" },
    { nodeId: "", property: "padding", slot: "top", variableId: "v_page01" },
    { nodeId: "n1", property: "margin", slot: "top", variableId: "v_page01" },
    { nodeId: "n1", property: "padding", slot: "middle", variableId: "v_page01" },
    { nodeId: "n1", property: "gap", slot: "vertical", variableId: "short" },
    null,
  ]
  const text = JSON.stringify({
    format: "caliper",
    schema: 4,
    exportedAt: NOW,
    document: doc,
    projectId: "proj-1",
    bindings: { indexComplete: true, entries },
  })
  const parsed = importFromJson(text)
  assert.equal(parsed.error, null)
  assert.equal(parsed.bindings?.entries.length, 1)
  assert.equal(parsed.bindings?.malformed, 5)
})

test("第 5 期:项目不同 / 缺失时绑定全部跳过,库照常(计划层)", () => {
  const index = indexOf({ n1: { padding: ["v_page01"] } })
  const imported: ImportedBindings = {
    projectId: "proj-other",
    indexComplete: true,
    entries: [{ nodeId: "n1", property: "padding", slot: "top", variableId: "v_card01" }],
    malformed: 0,
  }
  const other = planBindingImport({ imported, projectId: "proj-1", doc, index, batchId: "b", at: NOW })
  assert.equal(other.otherProject, true)
  assert.equal(other.entries.length, 0)
  assert.deepEqual(other.skipped.map(item => item.reason), ["other-project"])

  const missing = planBindingImport({
    imported: { ...imported, projectId: null },
    projectId: "proj-1",
    doc,
    index,
    batchId: "b",
    at: NOW,
  })
  assert.equal(missing.otherProject, true)
  assert.equal(missing.entries.length, 0)
})

test("第 5 期:同项目 —— 新增 / 改变带 baseline / 相同不写 / 库里没有的 variable 跳过", () => {
  const index = indexOf({ n1: { padding: ["v_page01", "v_page01", null, null] } })
  const entries: PortableBindingEntry[] = [
    // 和当前相同 → 不写
    { nodeId: "n1", property: "padding", slot: "top", variableId: "v_page01" },
    // 换成另一个 variable → 改变,baseline = 原来的
    { nodeId: "n1", property: "padding", slot: "right", variableId: "v_card01" },
    // 索引里没有这个节点 → 新增,baseline = null
    { nodeId: "n2", property: "gap", slot: "vertical", variableId: "v_card01" },
    // 库里没有这个 variable → 跳过
    { nodeId: "n2", property: "gap", slot: "horizontal", variableId: "v_zzzzzz" },
  ]
  const plan = planBindingImport({
    imported: { projectId: "proj-1", indexComplete: true, entries, malformed: 0 },
    projectId: "proj-1",
    doc,
    index,
    batchId: "batch-1",
    at: NOW,
  })

  assert.equal(plan.otherProject, false)
  assert.deepEqual(plan.added.map(item => `${item.nodeId} ${item.property}.${item.slot}`), ["n2 gap.vertical"])
  assert.deepEqual(plan.changed.map(item => `${item.nodeId} ${item.property}.${item.slot}`), ["n1 padding.right"])
  assert.equal(plan.unchanged, 1)
  assert.deepEqual(plan.skipped.map(item => item.reason), ["variable-not-in-library"])
  assert.deepEqual(
    plan.entries.map(entry => [entry.nodeId, entry.property, entry.slot, entry.variable, entry.baseline, entry.batchId, entry.at]),
    [
      ["n1", "padding", "right", "v_card01", "v_page01", "batch-1", NOW],
      ["n2", "gap", "vertical", "v_card01", null, "batch-1", NOW],
    ]
  )
})

test("第 5 期:待合流条目比节点条目优先 —— 已经一样的绑定不重复写", () => {
  const index: BindingIndex = {
    ...indexOf({ n1: { padding: ["v_page01", null, null, null] } }),
    pending: [
      { nodeId: "n1", property: "padding", slot: "right", variable: "v_card01", batchId: "earlier", at: NOW },
    ],
  }
  const plan = planBindingImport({
    imported: {
      projectId: "proj-1",
      indexComplete: true,
      entries: [{ nodeId: "n1", property: "padding", slot: "right", variableId: "v_card01" }],
      malformed: 0,
    },
    projectId: "proj-1",
    doc,
    index,
    batchId: "batch-1",
    at: NOW,
  })
  assert.equal(plan.unchanged, 1)
  assert.equal(plan.entries.length, 0)
})

// ── 第 5b 期:项目 id 两边对齐 ────────────────────────────────

const HASH = "5479f968e5ca4994f918b025c8a42d4fdf36e67738a5a0a1c81b202afc3f7a7e"
const URL_ID = "projExample123456789"

test("第 5b 期:信封分别写 projectId(项目信息 id)和 projectUrlId(网址 id)", () => {
  const both = JSON.parse(exportToJson(doc, NOW, { projectId: HASH, projectUrlId: URL_ID }))
  assert.equal(both.projectId, HASH)
  assert.equal(both.projectUrlId, URL_ID)

  // 面板没有网址 id:不写这个字段,而不是写空串
  const panel = JSON.parse(exportToJson(doc, NOW, { projectId: HASH }))
  assert.equal(panel.projectId, HASH)
  assert.equal("projectUrlId" in panel, false)

  // 项目 id 取不到:两个字段都不写
  const bare = JSON.parse(exportToJson(doc, NOW, { projectId: null, projectUrlId: null }))
  assert.equal("projectId" in bare, false)
  assert.equal("projectUrlId" in bare, false)
})

test("第 5b 期:同项目判定 —— 哈希相等、旧 CLI 网址 id、面板里的旧文件、缺失、不同", () => {
  const index = indexOf({})
  const entries: PortableBindingEntry[] = [
    { nodeId: "n1", property: "padding", slot: "top", variableId: "v_page01" },
  ]
  const plan = (fileProjectId: string | null, projectId: string | null, projectUrlId: string | null = null) =>
    planBindingImport({
      imported: { projectId: fileProjectId, indexComplete: true, entries, malformed: 0 },
      projectId,
      projectUrlId,
      doc,
      index,
      batchId: "b",
      at: NOW,
    })

  // 面板 / CLI 新文件:两边都是项目信息 id
  const same = plan(HASH, HASH, URL_ID)
  assert.equal(same.otherProject, false)
  assert.equal(same.entries.length, 1)

  // 第 5 期 CLI 旧文件(网址 id):CLI 拿得到网址 id,算同一个项目
  const legacyInCli = plan(URL_ID, HASH, URL_ID)
  assert.equal(legacyInCli.otherProject, false)
  assert.equal(legacyInCli.entries.length, 1)

  // 同一份旧文件在面板里(面板拿不到网址 id)→ 按别的项目处理
  assert.equal(plan(URL_ID, HASH).otherProject, true)

  // 缺失 / 不同 / 当前项目 id 一个都没有 → 别的项目
  assert.equal(plan(null, HASH, URL_ID).otherProject, true)
  assert.equal(plan("proj-other", HASH, URL_ID).otherProject, true)
  assert.equal(plan(HASH, null, null).otherProject, true)
})

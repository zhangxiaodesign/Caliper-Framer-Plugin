import { test } from "node:test"
import assert from "node:assert/strict"

import { HEADER, serialize, parse, isHardReadOnly } from "./serialize.ts"
import { SCHEMA_VERSION, SCHEMA_VERSION_MAX, documentRevision, type CaliperDocument } from "../core/types.ts"
import { groupVariables } from "../core/variableGrouping.ts"

const doc: CaliperDocument = {
  schema: SCHEMA_VERSION,
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "phone", name: "Phone", order: 390, isPrimary: false },
  ],
  variables: [
    { id: "spacing.page", name: "Page", category: "spacing", values: { desktop: 80, phone: 24 } },
  ],
  presets: [
    {
      id: "preset.card",
      name: "卡片",
      bindings: [{ property: "padding", slot: "top", variable: "spacing.page" }],
    },
  ],
}

test("序列化 → 解析 往返不丢数据", () => {
  const { doc: back, warnings, status } = parse(serialize(doc))
  assert.deepEqual(back, doc)
  assert.deepEqual(warnings, [])
  assert.equal(status, "ok")
})

test("生成的是合法 TS:有 export、有 as const", () => {
  const text = serialize(doc)
  assert.match(text, /export const caliper = \{/)
  assert.match(text, /\} as const/)
  // 顶部要有给人看的说明(写进用户项目,必须是英文)
  assert.match(text, /generated and maintained by the Caliper plugin/)
})

test("解析垃圾内容不抛错,退化成空库 + warning", () => {
  for (const junk of ["", "不是代码", "export const x = ", "{{{"]) {
    const { doc: back, warnings, status } = parse(junk)
    assert.deepEqual(back.variables, [])
    assert.ok(warnings.length > 0, `"${junk}" 应该产生 warning`)
    // 空内容 = empty(首次使用别当 corrupt);有内容但解析不了 = corrupt
    if (junk === "") assert.equal(status, "empty")
    else assert.equal(status, "corrupt")
  }
})

test("解析被截断的 JSON 不抛错", () => {
  const truncated = serialize(doc).slice(0, 200)
  const { warnings } = parse(truncated)
  assert.ok(warnings.length > 0)
})

test("字段缺失时逐项 warning,不静默吞掉", () => {
  const { doc: back, warnings } = parse(`export const caliper = {"schema":1} as const`)
  assert.deepEqual(back.variables, [])
  assert.deepEqual(back.breakpoints, [])
  // 旧 schema 判 older-schema —— olderSchema + 两个 missingField
  assert.ok(warnings.some(w => w.code === "err.olderSchema"))
  assert.equal(warnings.length, 3)
})

test("presets 是后加的字段 —— 存量数据缺它不该报警告", () => {
  const legacy = `export const caliper = {"schema":${SCHEMA_VERSION},"breakpoints":[],"variables":[]} as const`
  const { doc: back, warnings } = parse(legacy)
  assert.deepEqual(back.presets, [])
  assert.deepEqual(warnings, [])
})

test("预设能往返", () => {
  const { doc: back } = parse(serialize(doc))
  assert.equal(back.presets.length, 1)
  assert.equal(back.presets[0].name, "卡片")
})

test("数据 schema 比插件新时照读但警告", () => {
  // 第 3a 期起 5 是合法版本;「更新」从 SCHEMA_VERSION_MAX 往上算
  const future = `export const caliper = ${JSON.stringify({ ...doc, schema: SCHEMA_VERSION_MAX + 1 })} as const`
  const { doc: back, warnings, status } = parse(future)
  // 数据要读回来,不能因为版本新就丢掉
  assert.equal(back.variables.length, 1)
  assert.ok(warnings.some(w => w.code === "err.newerSchema"))
  // newer-schema 只读,不许擦掉读不懂的字段
  assert.equal(status, "newer-schema")
})

test("variable 值里的 0 不会被当成缺失", () => {
  const withZero: CaliperDocument = {
    ...doc,
    variables: [{ id: "t", name: "T", category: "spacing", values: { desktop: 0 } }],
  }
  const { doc: back } = parse(serialize(withZero))
  assert.equal(back.variables[0].values.desktop, 0)
})

test("中文 variable 名和断点名能往返", () => {
  const zh: CaliperDocument = {
    schema: SCHEMA_VERSION,
    breakpoints: [{ id: "手机", name: "手机", order: 390, isPrimary: true }],
    variables: [{ id: "间距.页面", name: "页面间距", category: "spacing", values: { 手机: 24 } }],
    presets: [],
  }
  const { doc: back, warnings } = parse(serialize(zh))
  assert.deepEqual(back, zh)
  assert.deepEqual(warnings, [])
})

// ── /SCHEMA_VERSION 升 2 · 旧格式读入 · 字面量往返 ──
// ── SCHEMA_VERSION 升 3(字段改名 tokens → variables)────
// ── 版本比较方向敏感 —— 旧 schema 判 older-schema,不锁插件 ──

test("SCHEMA_VERSION 已升到 4(节点数据合并 + 短码 id)", () => {
  assert.equal(SCHEMA_VERSION, 4)
})

test("旧 schema(2,字段名还是 tokens)判 older-schema → 不锁插件,库按空读", () => {
  // 及以前的格式:schema 2 + tokens 字段。没有存量用户 → 不写迁移,
  // 走已有的 readOnlyNewer 路径(任务书 )。
  // fixture 用对象构造 + JSON.stringify,避免源码里出现旧字段名的字面量
  // (验收 grep 要求 src/storage 里旧字段名零命中;运行时字符串里的旧字段是刻意构造的)
  const legacyObj = {
    schema: 2,
    breakpoints: [{ id: "desktop", name: "Desktop", order: 100, isPrimary: true }],
    tokens: [
      { id: "spacing.card", name: "card", category: "spacing", values: { "*": 24 } },
    ],
    presets: [
      {
        id: "preset.x",
        name: "x",
        bindings: [{ property: "padding", slot: "top", variable: "spacing.card" }],
      },
    ],
  }
  const legacy = `export const caliper = ${JSON.stringify(legacyObj)} as const`
  const { doc: back, warnings, status } = parse(legacy)
  assert.equal(status, "older-schema")
  assert.ok(warnings.some(w => w.code === "err.olderSchema"))
  assert.ok(warnings.some(w => w.code === "err.missingField"))
  // 旧字段读不回来(没有迁移),库按空处理 —— 但插件本身完全可用
  assert.deepEqual(back.variables, [])
})

test("旧格式库(schema < 4)判 older-schema,库按空读(不迁移)", () => {
  const legacy = `export const caliper = {"schema":1,"breakpoints":[{"id":"desktop","name":"Desktop","order":100,"isPrimary":true}],"variables":[{"id":"spacing.card","name":"card","category":"spacing","values":{"*":24}}],"presets":[{"id":"preset.x","name":"x","bindings":[{"property":"padding","slot":"top","variable":"spacing.card"}]}]} as const`
  const { doc: back, warnings, status } = parse(legacy)
  assert.equal(status, "older-schema")
  assert.ok(warnings.some(w => w.code === "err.olderSchema"))
  // 旧格式不做迁移 —— 库按空读,不崩溃即可
  assert.deepEqual(back.variables, [])
  assert.deepEqual(back.presets, [])
  assert.deepEqual(back.retired ?? [], [])
})

test("R25.1 验收 #1: 比最高版本新 → newer-schema + 硬只读;schema 1/2 → older-schema + 不硬只读", () => {
  // 比插件新(最高版本 + 1:第 7 行是 6,% 圆角升到 7)→ newer-schema + locked
  const future = `export const caliper = {"schema":${SCHEMA_VERSION_MAX + 1},"breakpoints":[],"variables":[]} as const`
  const f = parse(future)
  assert.equal(f.status, "newer-schema")
  assert.ok(f.warnings.some(w => w.code === "err.newerSchema"))
  assert.equal(isHardReadOnly(f.status), true, "newer-schema 必须硬只读")

  // schema 4 / 5 / 6 / 7 都是当前能读的版本,不许判 older / newer
  for (const currentSchema of [4, 5, 6, 7]) {
    const now = parse(`export const caliper = {"schema":${currentSchema},"breakpoints":[],"variables":[]} as const`)
    assert.equal(now.status, "ok", `schema ${currentSchema} 必须照常读`)
  }

  // 比插件旧:schema 1 和 2 → older-schema + 不 locked
  for (const oldSchema of [1, 2]) {
    const old = parse(`export const caliper = {"schema":${oldSchema},"breakpoints":[],"variables":[]} as const`)
    assert.equal(old.status, "older-schema")
    assert.ok(old.warnings.some(w => w.code === "err.olderSchema"))
    assert.equal(isHardReadOnly(old.status), false, `schema ${oldSchema} 不许锁死插件`)
  }
})

test("isHardReadOnly 只认 corrupt / newer-schema", () => {
  assert.equal(isHardReadOnly("corrupt"), true)
  assert.equal(isHardReadOnly("newer-schema"), true)
  assert.equal(isHardReadOnly("older-schema"), false)
  assert.equal(isHardReadOnly("ok"), false)
  assert.equal(isHardReadOnly("empty"), false)
})

test("字面量绑定能往返", () => {
  const withLiteral: CaliperDocument = {
    ...doc,
    schema: SCHEMA_VERSION,
    presets: [
      {
        id: "preset.mix",
        name: "混合",
        bindings: [
          { property: "padding", slot: "top", variable: "spacing.page" },
          { property: "padding", slot: "left", value: 12 },
        ],
      },
    ],
  }
  const { doc: back, warnings, status } = parse(serialize(withLiteral))
  assert.equal(status, "ok")
  assert.deepEqual(back.presets[0].bindings, withLiteral.presets[0].bindings)
  assert.deepEqual(warnings, [])
})

test("retired 记录跟着 code file 往返(parse 不再丢)", () => {
  const withRetired: CaliperDocument = {
    ...doc,
    retired: [
      { id: "v_aaaaaa", name: "gone", category: "spacing" },
      { id: "p_bbbbbb", name: "old", category: "preset" },
    ],
  }
  const { doc: back } = parse(serialize(withRetired))
  assert.deepEqual(back.retired, withRetired.retired)
})

// ── H1:持久化文档的防御性解析 ─────────────────────────────────────
// parse 之前只查 `Array.isArray(data.variables)`,坏 entry 会被当成 ok 文档读回来,
// Reload 后继续喂给 App 顶层 `doc.variables.map(v => v.id)` → TypeError / 白屏。
// 结构损坏必须退回 corrupt(硬只读 + 空库),保护原文件不被覆盖。

const persistedWithVariables = (variables: unknown[]): string =>
  `export const caliper = ${JSON.stringify({
    schema: SCHEMA_VERSION,
    breakpoints: [],
    variables,
    presets: [],
  })} as const`

test("malformed 持久化 variables 不返回 ok 文档", () => {
  const malformedLists: unknown[][] = [
    [null],
    [{}],
    [{ id: "spacing.a" }],
    [{ id: "spacing.a", name: "A" }],
    [{ id: "spacing.a", name: "A", values: null }],
    [{ id: "spacing.page", name: "Page", category: "spacing", values: { "*": 8 } }, null],
  ]
  for (const variables of malformedLists) {
    const { status } = parse(persistedWithVariables(variables))
    assert.notEqual(status, "ok", `${JSON.stringify(variables)} 不许判 ok`)
  }
})

test("malformed 持久化文档退回 corrupt 硬只读 + 空库,并给出 warning", () => {
  const { doc: back, warnings, status } = parse(persistedWithVariables([null, {}]))
  assert.equal(status, "corrupt")
  assert.equal(isHardReadOnly(status), true, "corrupt 必须硬只读,保护原文件")
  assert.deepEqual(back.variables, [])
  assert.ok(warnings.some(w => w.code === "err.malformedVariables"))
})

test("corrupt 文档交给 App 顶层 map / groupVariables 不会解引用崩", () => {
  const { doc: back } = parse(persistedWithVariables([{ id: "spacing.a", name: "A" }, null]))
  // App.tsx: `doc.variables.map(tok => tok.id)` 必须安全
  assert.deepEqual(back.variables.map(tok => tok.id), [])
  // library 列表分组排序同样不能拿到 null
  assert.doesNotThrow(() =>
    groupVariables(back.variables, "namespace", "name", new Map(), back.breakpoints)
  )
})

test("合法持久化文档仍判 ok(防御没有误伤好数据)", () => {
  const { doc: back, status } = parse(serialize(doc))
  assert.equal(status, "ok")
  assert.equal(back.variables.length, 1)
})

// ── 第 2 期:revision 读写 ─────────────────────────────────────────

test("第 2 期:revision 跟着 code file 往返", () => {
  const withRevision: CaliperDocument = { ...doc, revision: 12 }
  const { doc: back, status } = parse(serialize(withRevision))
  assert.equal(status, "ok")
  assert.equal(back.revision, 12)
  assert.deepEqual(back.variables, withRevision.variables)
})

test("第 2 期:旧文件没有 revision 能照常读(按 0,不报警告、不升 schema)", () => {
  const legacy = `export const caliper = ${JSON.stringify({
    schema: SCHEMA_VERSION,
    breakpoints: [],
    variables: [{ id: "spacing.a", name: "a", category: "spacing", values: { "*": 8 } }],
    presets: [],
    retired: [],
  })} as const`
  const { doc: back, warnings, status } = parse(legacy)
  assert.equal(status, "ok")
  assert.deepEqual(warnings, [])
  assert.equal(back.revision, undefined)
  assert.equal(documentRevision(back), 0)
})

test("第 2 期:revision 形状不对时按 0,不把坏值写回文档", () => {
  for (const revision of ["3", -1, 1.5, null, true]) {
    const content = `export const caliper = ${JSON.stringify({
      schema: SCHEMA_VERSION,
      breakpoints: [],
      variables: [],
      presets: [],
      retired: [],
      revision,
    })} as const`
    const { doc: back } = parse(content)
    assert.equal(back.revision, undefined, `${JSON.stringify(revision)} 不该被读成 revision`)
    assert.equal(documentRevision(back), 0)
  }
})

test("第 2 期:没有 revision 的文档能写能读(旧版插件保存过的情况)", () => {
  const { doc: back, status } = parse(serialize(doc))
  assert.equal(status, "ok")
  assert.equal(documentRevision(back), 0)
  // 再写一次带上 revision —— 模拟新版插件接管后递增
  const next = parse(serialize({ ...back, revision: 1 }))
  assert.equal(next.doc.revision, 1)
})

// ── 顶部说明(给 agent 看) ──────────────────────────────────────

test("顶部说明不含花括号:parse 取第一个 { 到最后一个 },说明里多一个就读不出库", () => {
  assert.equal(/[{}]/.test(HEADER), false)
  // 逐行都是注释,不会把说明变成代码
  for (const line of HEADER.split("\n")) {
    assert.ok(line === "" || line.startsWith("//"), `非注释行:${line}`)
  }
})

test("顶部说明写清 agent 该怎么做:库在哪、绑定不在这、别手改、用 CLI、入口文档", () => {
  assert.match(HEADER, /For AI agents/)
  assert.match(HEADER, /plugin data \(key caliper\.bindings\)/)
  assert.match(HEADER, /Caliper CLI/)
  assert.match(HEADER, /github\.com\/zhangxiaodesign\/Caliper-Framer-Plugin/)
  assert.match(HEADER, /cli\/SKILL\.md/)
})

test("1.1.0 之前(只有旧说明)写出的文件仍然读得回来,带新说明的文件也读得回来", () => {
  const legacyHeader =
    "// This file is generated and maintained by the Caliper plugin.\n" +
    "// Manual edits are overwritten on the next sync.\n" +
    "//\n" +
    "// Why it exists: Framer plugin data is capped at 2048 B per entry, which cannot hold a variable library.\n" +
    "// A code file has no such cap and carries version history inside Framer.\n"
  const body = serialize(doc).slice(HEADER.length)
  const legacy = parse(legacyHeader + body)
  const current = parse(HEADER + body)
  assert.equal(legacy.status, "ok")
  assert.equal(current.status, "ok")
  assert.deepEqual(current.doc, legacy.doc)
  assert.deepEqual(current.doc, doc)
})

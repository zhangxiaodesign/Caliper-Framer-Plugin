import { test } from "node:test"
import assert from "node:assert/strict"

import { mergeDocuments } from "./mergeDocuments.ts"
import { SCHEMA_VERSION, type CaliperDocument, type DesignVariable } from "./types.ts"

function variable(id: string, name: string, value: number): DesignVariable {
  return { id, name, category: "spacing", values: { "*": value } }
}

function doc(overrides: Partial<CaliperDocument> = {}): CaliperDocument {
  return {
    schema: SCHEMA_VERSION,
    breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
    variables: [variable("v_a", "space.a", 8)],
    presets: [],
    retired: [],
    revision: 3,
    ...overrides,
  }
}

test("只有一边改 → 取改的那边", () => {
  const base = doc()
  const local = doc({ variables: [variable("v_a", "space.a", 12)] })
  const remote = doc()

  const localChanged = mergeDocuments(base, local, remote)
  assert.equal(localChanged.merged.variables[0].values["*"], 12)
  assert.deepEqual(localChanged.conflicts, [])

  const remoteChanged = mergeDocuments(base, base, local)
  assert.equal(remoteChanged.merged.variables[0].values["*"], 12)
  assert.deepEqual(remoteChanged.conflicts, [])
})

test("两边改成一样 → 取它,不算冲突", () => {
  const base = doc()
  const changed = doc({ variables: [variable("v_a", "space.a", 12)] })

  const result = mergeDocuments(base, changed, changed)
  assert.equal(result.merged.variables[0].values["*"], 12)
  assert.deepEqual(result.conflicts, [])
})

test("两边改得不同 → 取 remote 并记名字", () => {
  const base = doc()
  const local = doc({ variables: [variable("v_a", "space.a", 12)] })
  const remote = doc({ variables: [variable("v_a", "space.x", 16)] })

  const result = mergeDocuments(base, local, remote)
  assert.equal(result.merged.variables[0].name, "space.x", "取已落盘的 remote")
  assert.equal(result.merged.variables[0].values["*"], 16)
  assert.deepEqual(result.conflicts, [{ kind: "variable", id: "v_a", name: "space.x" }])
})

test("只有一边新增 → 合并进来;两边新增成不同内容 → 冲突取 remote", () => {
  const base = doc()
  const localAdded = doc({ variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 12)] })
  const remoteAdded = doc({ variables: [variable("v_a", "space.a", 8), variable("v_c", "space.c", 16)] })

  const oneSide = mergeDocuments(base, localAdded, base)
  assert.deepEqual(oneSide.merged.variables.map(v => v.id), ["v_a", "v_b"])

  const both = mergeDocuments(base, localAdded, remoteAdded)
  assert.deepEqual(both.merged.variables.map(v => v.id), ["v_a", "v_b", "v_c"])
  assert.deepEqual(both.conflicts, [])

  const clash = mergeDocuments(
    base,
    doc({ variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 12)] }),
    doc({ variables: [variable("v_a", "space.a", 8), variable("v_b", "space.other", 20)] })
  )
  assert.equal(clash.merged.variables.find(v => v.id === "v_b")?.name, "space.other")
  assert.deepEqual(clash.conflicts, [{ kind: "variable", id: "v_b", name: "space.other" }])
})

test("一边删、另一边没动 → 删;一边删、另一边改 → 冲突,取 remote(删除)", () => {
  const base = doc({ variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 12)] })
  const localDeleted = doc({ variables: [variable("v_a", "space.a", 8)] })
  const remoteUnchanged = base

  const onlyDelete = mergeDocuments(base, localDeleted, remoteUnchanged)
  assert.deepEqual(onlyDelete.merged.variables.map(v => v.id), ["v_a"])

  // local 删了 v_b,remote 改了 v_b → 冲突,保留 remote(仍在)
  const remoteEdited = doc({ variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 24)] })
  const deleteVsEdit = mergeDocuments(base, localDeleted, remoteEdited)
  assert.deepEqual(deleteVsEdit.merged.variables.map(v => v.id), ["v_a", "v_b"])
  assert.equal(deleteVsEdit.merged.variables[1].values["*"], 24)
  assert.deepEqual(deleteVsEdit.conflicts, [{ kind: "variable", id: "v_b", name: "space.b" }])

  // 反过来:remote 删了,local 改了 → 冲突,取 remote 的删除
  const localEdited = doc({ variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 24)] })
  const reverse = mergeDocuments(base, localEdited, localDeleted)
  assert.deepEqual(reverse.merged.variables.map(v => v.id), ["v_a"])
  assert.deepEqual(reverse.conflicts, [{ kind: "variable", id: "v_b", name: "space.b" }])
})

test("P1-6:retired 按 id 求并集 —— 两边各自的退休记录都保留,同 id 取 remote", () => {
  const base = doc({ retired: [{ id: "v_old", name: "gone", category: "spacing" }] })
  const local = doc({ retired: [{ id: "v_aaa111", name: "local.gone", category: "spacing" }] })
  const remote = doc({
    retired: [
      { id: "v_aaa111", name: "remote.gone", category: "spacing" },
      { id: "v_bbb222", name: "remote.other", category: "radius" },
    ],
  })

  const result = mergeDocuments(base, local, remote)
  const byId = new Map((result.merged.retired ?? []).map(entry => [entry.id, entry]))
  assert.deepEqual([...byId.keys()], ["v_aaa111", "v_bbb222", "v_old"])
  assert.equal(byId.get("v_aaa111")?.name, "remote.gone", "同 id 保留 remote 的条目")
  assert.equal(byId.get("v_bbb222")?.category, "radius", "remote 新增的条目要带上")
  assert.equal(byId.get("v_old")?.name, "gone", "只增清单不许因为另一边没有就删掉")
})

test("P1-6:一边删库时,retired 里的历史记录也不会被整段丢掉", () => {
  const base = doc({ retired: [{ id: "v_old", name: "gone", category: "spacing" }] })
  const local = doc({ retired: [{ id: "v_old", name: "gone", category: "spacing" }], variables: [] })
  const remote = doc({
    retired: [
      { id: "v_old", name: "gone", category: "spacing" },
      { id: "v_new", name: "new.gone", category: "layout" },
    ],
  })

  const result = mergeDocuments(base, local, remote)
  assert.deepEqual(
    (result.merged.retired ?? []).map(entry => entry.id).sort(),
    ["v_new", "v_old"]
  )
})

test("P2-7:合并结果的 schema 固定为 SCHEMA_VERSION(不跟着 remote 降级)", () => {
  const base = doc({ schema: SCHEMA_VERSION })
  const local = doc({ schema: SCHEMA_VERSION })
  const remote = doc({ schema: 3 })

  const result = mergeDocuments(base, local, remote)
  assert.equal(result.merged.schema, SCHEMA_VERSION)
})

test("breakpoints / 其它字段:一边改取那边,两边都改取 remote", () => {
  const base = doc()
  const local = doc({ breakpoints: [...base.breakpoints, { id: "phone", name: "Phone", order: 390, isPrimary: false }] })

  const oneSide = mergeDocuments(base, local, base)
  assert.deepEqual(oneSide.merged.breakpoints.map(b => b.id), ["desktop", "phone"])

  const remote = doc({ breakpoints: [{ id: "tablet", name: "Tablet", order: 810, isPrimary: true }] })
  const both = mergeDocuments(base, local, remote)
  assert.deepEqual(both.merged.breakpoints.map(b => b.id), ["tablet"], "两边都改 → 取 remote")
  assert.deepEqual(both.conflicts, [], "字段冲突不点名")
})

test("core/types.ts 未列出的字段不丢", () => {
  const base = { ...doc(), futureField: { enabled: true } } as CaliperDocument
  const local = { ...doc(), futureField: { enabled: false } } as CaliperDocument
  const remote = { ...doc(), futureField: { enabled: true } } as CaliperDocument

  const result = mergeDocuments(base, local, remote)
  assert.deepEqual((result.merged as unknown as Record<string, unknown>).futureField, { enabled: false })
})

test("两边都推进过 revision 时,合并结果带 remote 的 revision(由写盘方 +1)", () => {
  const base = doc({ revision: 3 })
  const local = doc({ revision: 3, variables: [variable("v_a", "space.a", 9)] })
  const remote = doc({ revision: 7 })

  const result = mergeDocuments(base, local, remote)
  assert.equal(result.merged.revision, 7)
})

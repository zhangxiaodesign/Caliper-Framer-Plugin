import { test } from "node:test"
import assert from "node:assert/strict"

import {
  baseAfterExternalChange,
  decideExternalChange,
  interpretRemoteContent,
  isOwnWriteEcho,
  prepareDocumentWrite,
  replayLatest,
  sameDocumentContent,
  withForwardRevision,
  type ExternalChangeDecision,
} from "./reconcile.ts"
import { mergeDocuments } from "../core/mergeDocuments.ts"
import { mergeDocument } from "./portable.ts"
import { SCHEMA_VERSION, documentRevision, type CaliperDocument, type DesignVariable } from "../core/types.ts"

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
    ...overrides,
  }
}

test("revision 缺失按 0(documentRevision 是唯一读法)", () => {
  assert.equal(documentRevision(doc()), 0)
  assert.equal(documentRevision(doc({ revision: 0 })), 0)
  assert.equal(documentRevision(doc({ revision: 5 })), 5)
  assert.equal(documentRevision({ ...doc(), revision: -1 }), 0)
  assert.equal(documentRevision({ ...doc(), revision: 1.5 }), 0)
  assert.equal(documentRevision(null), 0)
})

// ── P0-1:空文件不能当空库 ─────────────────────────────────────

test("P0-1:base 有数据时,空文件按 corrupt 处理(不写)", () => {
  for (const content of ["", "   \n\t "]) {
    const result = interpretRemoteContent(content, { docExists: true, base: doc() })
    assert.deepEqual(result, { ok: false, reason: "corrupt" })
  }
})

test("P0-1:base 有 preset 也算有数据", () => {
  const base = doc({
    variables: [],
    presets: [{ id: "p_1", name: "Card" } as unknown as CaliperDocument["presets"][number]],
  })
  assert.deepEqual(interpretRemoteContent("", { docExists: true, base }), {
    ok: false,
    reason: "corrupt",
  })
})

test("P0-1:base 也没有数据 → 空文件才算首次使用", () => {
  const empty = doc({ breakpoints: [], variables: [], presets: [], retired: [] })
  const result = interpretRemoteContent("", { docExists: true, base: empty })
  assert.equal(result.ok, true)
  if (result.ok) assert.deepEqual(result.doc.variables, [])
})

test("P0-1:文件不存在时,首次使用按空库;已有 base 时按 unreadable 不写", () => {
  const first = interpretRemoteContent(null, { docExists: false, base: null })
  assert.equal(first.ok, true)

  const deleted = interpretRemoteContent(null, { docExists: true, base: doc() })
  assert.deepEqual(deleted, { ok: false, reason: "unreadable" })
})

test("P0-1:有内容但读不出对象 → corrupt(不写)", () => {
  assert.deepEqual(interpretRemoteContent("// nothing here\n", { docExists: true, base: doc() }), {
    ok: false,
    reason: "corrupt",
  })
})

test("P2-7:older-schema 的 remote 不进合并(读得出 revision)", () => {
  const content = `export const caliper = ${JSON.stringify({ schema: 3, revision: 7, breakpoints: [], variables: [] })} as const`
  assert.deepEqual(interpretRemoteContent(content, { docExists: true, base: doc() }), {
    ok: false,
    reason: "older-schema",
    revision: 7,
  })
})

// ── P0-2:内容才算数 ──────────────────────────────────────────

test("P0-2:内容相同、revision 不同 → 视为同一个文档", () => {
  assert.equal(sameDocumentContent(doc({ revision: 1 }), doc({ revision: 9 })), true)
  assert.equal(
    sameDocumentContent(doc({ revision: 1 }), doc({ revision: 1, variables: [variable("v_a", "space.a", 12)] })),
    false
  )
})

test("P0-2:文件 content 变过但 revision 没推进 → 必须合并,不能直接写本地", () => {
  const base = doc({ revision: 5 })
  const local = doc({ revision: 5 })
  // 手改文件 / 旧版插件:内容变了,revision 仍是 5
  const remote = doc({ revision: 5, variables: [variable("v_a", "space.a", 99)] })

  const prepared = prepareDocumentWrite(base, local, remote)
  assert.equal(prepared.merged, true)
  assert.equal(prepared.doc.variables[0].values["*"], 99, "外部改动不能被本地静默覆盖")
  assert.equal(prepared.doc.revision, 6)
})

test("P0-2:内容没变 → 直接写本地,revision + 1", () => {
  const base = doc({ revision: 4 })
  const local = doc({ revision: 4, variables: [variable("v_a", "space.a", 12)] })
  const remote = doc({ revision: 4 })

  const prepared = prepareDocumentWrite(base, local, remote)
  assert.equal(prepared.merged, false)
  assert.equal(prepared.doc.variables[0].values["*"], 12)
  assert.equal(prepared.doc.revision, 5)
  assert.deepEqual(prepared.conflicts, [])
})

test("P0-2:外部内容变了但 revision 没推进 → 订阅回调不能 ignore", () => {
  const base = doc({ revision: 2 })
  const local = doc({ revision: 2 })
  const remote = doc({ revision: 2, variables: [variable("v_a", "space.a", 99)] })

  const noUnsaved = decideExternalChange({ base, local, remote, hasUnsavedChanges: false })
  assert.equal(noUnsaved.kind, "reload")

  const unsaved = decideExternalChange({ base, local, remote, hasUnsavedChanges: true })
  assert.equal(unsaved.kind, "merge")
})

test("P0-2:remote 内容等于 local → ignore(与 revision 无关)", () => {
  const local = doc({ revision: 2 })
  const decision = decideExternalChange({
    base: doc({ revision: 1 }),
    local,
    remote: doc({ revision: 7 }),
    hasUnsavedChanges: false,
  })
  assert.deepEqual(decision, { kind: "ignore" })
})

test("P0-2:有未保存改动时,remote 内容回到 base → ignore", () => {
  const base = doc({ revision: 2 })
  const local = doc({ revision: 2, variables: [variable("v_a", "space.a", 12)] })
  const remote = doc({ revision: 6 })
  const decision = decideExternalChange({ base, local, remote, hasUnsavedChanges: true })
  assert.deepEqual(decision, { kind: "ignore" })
})

// ── P0-3:回声按解析后的文档判 ─────────────────────────────────

test("P0-3:同 revision 但内容不同 → 不是回声(不能吞掉对方同版本号的写入)", () => {
  const mine = doc({ revision: 5 })
  const theirs = doc({ revision: 5, variables: [variable("v_a", "space.a", 99)] })
  assert.equal(isOwnWriteEcho(mine, mine), true)
  assert.equal(isOwnWriteEcho(theirs, mine), false)
})

test("P0-3:revision 不同 → 不是回声;没有写过 → 不是回声", () => {
  assert.equal(isOwnWriteEcho(doc({ revision: 6 }), doc({ revision: 5 })), false)
  assert.equal(isOwnWriteEcho(doc({ revision: 5 }), null), false)
})

test("P0-3:parse 省略空 retired 时仍能认出自己的回声", () => {
  const written = doc({ revision: 5, retired: [] })
  const parsedLike = { ...written } as CaliperDocument
  delete parsedLike.retired
  assert.equal(isOwnWriteEcho(parsedLike, written), true)
})

// ── 其它现有契约 ──────────────────────────────────────────────

test("文件 revision 与 base 不等 → 合并后写 remote.revision + 1", () => {
  const base = doc({ revision: 4 })
  const local = doc({ revision: 4, variables: [variable("v_a", "space.a", 12)] })
  // 旧版插件把 revision 整个丢了 → 读成 0,和 base 的 4 不相等
  const remote = doc({ variables: [variable("v_a", "space.a", 16), variable("v_b", "space.b", 20)] })

  const prepared = prepareDocumentWrite(base, local, remote)
  assert.equal(prepared.merged, true)
  assert.deepEqual(prepared.doc.variables.map(v => v.id), ["v_a", "v_b"])
  // 同一个 variable 两边都改 → 取文件里的版本
  assert.equal(prepared.doc.variables[0].values["*"], 16)
  assert.equal(prepared.doc.revision, 1)
  assert.deepEqual(prepared.conflicts, [{ kind: "variable", id: "v_a", name: "space.a" }])
})

test("没有 base(还没同步过)时以本地为准,不凭空覆盖", () => {
  const local = doc({ variables: [variable("v_a", "space.a", 12)] })
  const remote = doc()

  const prepared = prepareDocumentWrite(null, local, remote)
  assert.equal(prepared.doc.variables[0].values["*"], 12)
  assert.equal(prepared.doc.revision, 1)
})

test("外部改动:没有未保存改动 → 直接加载;有未保存改动 → 合并", () => {
  const base = doc({ revision: 2 })
  const remote = doc({ revision: 3, variables: [variable("v_a", "space.a", 16)] })

  const reload = decideExternalChange({ base, local: base, remote, hasUnsavedChanges: false })
  assert.equal(reload.kind, "reload")

  const local = doc({ revision: 2, variables: [variable("v_a", "space.a", 12)] })
  const merge = decideExternalChange({ base, local, remote, hasUnsavedChanges: true })
  assert.equal(merge.kind, "merge")
  if (merge.kind === "merge") {
    assert.equal(merge.doc.variables[0].values["*"], 16)
    assert.deepEqual(merge.conflicts, [{ kind: "variable", id: "v_a", name: "space.a" }])
  }
})

test("两方交错保存同一个和不同 variable → 两边都不丢,revision 递增", () => {
  // 内存:base(rev 1) → 本地改了 v_a
  const base = doc({ revision: 1, variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 8)] })
  const local = doc({ revision: 1, variables: [variable("v_a", "space.a", 12), variable("v_b", "space.b", 8)] })
  // 外部(agent)在同一份文件上改了 v_b,revision 推进到 2
  const remote = doc({ revision: 2, variables: [variable("v_a", "space.a", 8), variable("v_b", "space.b", 24)] })

  const prepared = prepareDocumentWrite(base, local, remote)
  const byId = new Map(prepared.doc.variables.map(v => [v.id, v.values["*"]]))
  assert.equal(byId.get("v_a"), 12, "本地对 v_a 的改动要保留")
  assert.equal(byId.get("v_b"), 24, "外部对 v_b 的改动要保留")
  assert.equal(prepared.doc.revision, 3)
  assert.deepEqual(prepared.conflicts, [])

  // 第二次保存:基线是刚才写出去的那份 → 直接再 +1
  const next = prepareDocumentWrite(prepared.doc, prepared.doc, prepared.doc)
  assert.equal(next.doc.revision, 4)
  assert.equal(next.merged, false)
})

test("mergeDocuments 与 prepareDocumentWrite 的冲突名单一致(同一份规则)", () => {
  const base = doc({ revision: 1 })
  const local = doc({ revision: 1, variables: [variable("v_a", "space.a", 12)] })
  const remote = doc({ revision: 2, variables: [variable("v_a", "space.a", 16)] })

  assert.deepEqual(
    prepareDocumentWrite(base, local, remote).conflicts,
    mergeDocuments(base, local, remote).conflicts
  )
})

test("第一次保存(文件还不存在)→ 以空库为基线,整份写出去 revision 1", () => {
  const local = doc({ variables: [variable("v_a", "space.a", 12)] })
  const prepared = prepareDocumentWrite(null, local, doc({ breakpoints: [], variables: [], presets: [], retired: [] }))

  assert.deepEqual(prepared.doc.variables.map(v => v.id), ["v_a"])
  assert.equal(prepared.merged, true)
  assert.equal(prepared.doc.revision, 1)
})

test("P1-5:合并结果没写成前 base 不推进;直接加载 / 没权限时才跟内存", () => {
  const fileDoc = doc({ revision: 2 })
  const memory = doc({ revision: 2, variables: [variable("v_a", "space.a", 12)] })

  const reload: ExternalChangeDecision = { kind: "reload", doc: fileDoc }
  assert.equal(baseAfterExternalChange(reload, { memory, canWrite: true }), fileDoc)

  const merge: ExternalChangeDecision = { kind: "merge", doc: memory, conflicts: [] }
  assert.equal(
    baseAfterExternalChange(merge, { memory, canWrite: true }),
    null,
    "能写时必须等 commit 成功后再让 controller 推进 base"
  )
  assert.equal(baseAfterExternalChange(merge, { memory, canWrite: false }), memory)
})

test("P1-5:外部改动没被采纳(base 不动)时,下一次保存仍合并,不覆盖对方新增", () => {
  // 审查报告实测场景:外部加了 v_bbb222;合并结果被体积闸门拒绝,内存和 base 都还是旧的。
  const base = doc({ revision: 1 })
  const local = doc({ revision: 1, variables: [variable("v_a", "space.a", 12)] })
  const remote = doc({
    revision: 2,
    variables: [variable("v_a", "space.a", 8), variable("v_bbb222", "space.b", 24)],
  })

  // 下一次保存仍以旧 base 比较 → 走合并
  const prepared = prepareDocumentWrite(base, local, remote)
  assert.equal(prepared.merged, true)
  assert.deepEqual(prepared.doc.variables.map(v => v.id), ["v_a", "v_bbb222"])
  assert.equal(prepared.doc.variables[1].values["*"], 24)
})

// ── P2-9:处理期间到达的回调补跑 ─────────────────────────────────

test("P2-9:忙时到达的回调按最新一份补跑一次,第三次不排队", async () => {
  const pending: { current: string | null } = { current: null }
  const seen: string[] = []

  await replayLatest("第一次", pending, async value => {
    seen.push(value)
    if (value === "第一次") {
      // 处理第一次期间,回调先到「第二次」又到「第三次」—— 只认最新的
      pending.current = "第二次"
      pending.current = "第三次"
    }
    if (value === "第三次") {
      // 补跑期间再到的第四次不再排队
      pending.current = "第四次"
    }
  })

  assert.deepEqual(seen, ["第一次", "第三次"])
  assert.equal(pending.current, null, "收尾要把标记清掉")
})

test("P2-9:没有新回调时不补跑", async () => {
  const pending: { current: string | null } = { current: null }
  let calls = 0
  await replayLatest("only", pending, async () => {
    calls++
  })
  assert.equal(calls, 1)
})

test("第 4d 期:revision 硬闸 —— 写出去的版本号必须大于文件现值", () => {
  const remote = doc({ revision: 10 })
  // 合并路径本来就 +1
  assert.equal(documentRevision(withForwardRevision(remote, doc({ revision: 11 }))), 11)
  // 任何退化(相等 / 更小 / 缺失)都就地重编号,绝不倒退
  assert.equal(documentRevision(withForwardRevision(remote, doc({ revision: 10 }))), 11)
  assert.equal(documentRevision(withForwardRevision(remote, doc({ revision: 1 }))), 11)
  assert.equal(documentRevision(withForwardRevision(remote, doc())), 11)
  // 已经更大就不动它
  assert.equal(documentRevision(withForwardRevision(remote, doc({ revision: 12 }))), 12)
})

test("第 4d 期:revision 被写成 1 的路径 —— 导入结果不带版本号,下一次写入从现值 +1", () => {
  // 1) 面板 / CLI 的 Import 按设计不带 revision(portable.ts 刻意丢掉)
  const current = doc({ revision: 10 })
  const imported = doc({ variables: [variable("v_b", "space.b", 4)] })
  const replaced = mergeDocument(current, imported, "replace").doc
  assert.equal(documentRevision(replaced), 0, "导入的是一份词汇表,不是写入历史")
  const merged = mergeDocument(current, imported, "merge").doc
  assert.equal(documentRevision(merged), 0)

  // 2) 没有写前重读的写者把它整份落盘 → 文件里没有 revision,读回来是 0;
  // 下一次带写前比对的写入就是 0 + 1 = 1(11-16 读到的 10 → 1 就是这样来的)
  const fileWithoutRevision = replaced
  assert.equal(documentRevision(fileWithoutRevision), 0)
  const afterStaleWrite = prepareDocumentWrite(null, imported, { ...fileWithoutRevision, revision: 0 })
  assert.equal(documentRevision(afterStaleWrite.doc), 1)

  // 3) 走写前比对时永远在文件现值上 +1:现值 10 还是 11,不会退回 1
  const prepared = prepareDocumentWrite(current, imported, current)
  assert.equal(documentRevision(prepared.doc), 11)
})

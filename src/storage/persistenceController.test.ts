/**
 * — 持久化状态机(规格 )。
 *
 * 队列从 React 里拆出来成可注入的 persistenceController,这里用假 adapter 测。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { createPersistenceController, type PersistEnv } from "./persistenceController.ts"
import type { RemoteDocument } from "./reconcile.ts"
import { SCHEMA_VERSION, documentRevision, emptyDocument, type CaliperDocument } from "../core/types.ts"

let seq = 0
function makeDoc(name: string): CaliperDocument {
  seq++
  return {
    schema: SCHEMA_VERSION,
    breakpoints: [],
    variables: [{ id: `spacing.${name}`, name, category: "spacing", values: { "*": seq } }],
    presets: [],
  }
}

interface Harness {
  c: ReturnType<typeof createPersistenceController>
  saved: CaliperDocument[]
  calls: string[]
  notified: string[]
}

function makeEnv(overrides: Partial<PersistEnv> = {}): { env: PersistEnv; h: Omit<Harness, "c"> } {
  const saved: CaliperDocument[] = []
  const calls: string[] = []
  const notified: string[] = []
  const base: PersistEnv = {
    docExists: () => true,
    canCreateCodeFile: () => true,
    canSetFileContent: () => true,
    saveDocument: async doc => {
      calls.push("save")
      saved.push(doc)
    },
    notify: async (message, variant) => {
      notified.push(`${variant}:${message}`)
    },
    noPermissionMessage: () => "no-permission-msg",
    errorMessage: e => (e instanceof Error ? e.message : String(e)),
    ...overrides,
  }
  return { env: base, h: { saved, calls, notified } }
}

function harness(overrides: Partial<PersistEnv> = {}, opts: { docExists: boolean; locked: boolean } = { docExists: true, locked: false }) {
  const { env, h } = makeEnv(overrides)
  const c = createPersistenceController(env)
  c.init(opts)
  return { c, ...h }
}

test("第一次写失败 → 重试成功 → 保存的是最新完整文档", async () => {
  let attempts = 0
  const { c, saved, notified } = harness({
    saveDocument: async doc => {
      attempts++
      if (attempts === 1) throw new Error("disk full")
      saved.push(doc)
    },
  })

  const d1 = makeDoc("a")
  c.submit(d1)
  await c.flush()
  assert.equal(c.state, "error")
  assert.equal(saved.length, 0, "失败时不落盘")
  assert.ok(notified.some(n => n.startsWith("error:")), "失败要通知,不许吞")

  // 期间又有新编辑 —— 重试必须保存**最新**的完整文档,不是旧的 d1
  const d2 = makeDoc("b")
  c.submit(d2)
  await c.retry()
  assert.equal(c.state, "saved")
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0], d2)
})

test("写入飞行期间连续编辑三次 → 合并成一次写、且是最新版", async () => {
  let release!: () => void
  const gate = new Promise<void>(r => (release = r))
  const { c, saved } = harness({
    saveDocument: async doc => {
      saved.push(doc)
      await gate
    },
  })

  const d1 = makeDoc("one")
  c.submit(d1)
  const p1 = c.flush() // d1 在飞,卡在 gate

  // 飞行期间连续编辑三次(真实 app 里每次 commit 都会调 timer → flush)
  c.submit(makeDoc("two"))
  c.submit(makeDoc("three"))
  const d4 = makeDoc("four")
  c.submit(d4)
  const p2 = c.flush() // 在飞 → 置 dirty,立即返回

  release()
  await p1
  await p2

  // 只写 d1 一次 + 最新 d4 一次 —— 三次中间编辑被合并,绝无 d2/d3 落盘
  assert.deepEqual(saved.map(d => d.variables[0].name), ["one", "four"])
  assert.equal(c.state, "saved")
})

test("canPersist === false → 快照保留、状态 read-only、不调 saveDocument", async () => {
  const { c, calls, notified } = harness({
    canSetFileContent: () => false,
  })
  const d1 = makeDoc("a")
  c.submit(d1)
  await c.flush()

  assert.equal(c.state, "read-only")
  assert.equal(calls.length, 0, "没权限时绝不调 saveDocument")
  assert.ok(notified.includes("error:no-permission-msg"), "只在状态从可写变不可写时通知一次")

  // 再编辑一次 —— 不会再次弹通知
  c.submit(makeDoc("b"))
  await c.flush()
  assert.equal(notified.filter(n => n === "error:no-permission-msg").length, 1)
})

test("corrupt / newer-schema(locked)→ 任何 commit 都不落盘", async () => {
  const { c, calls } = harness({}, { docExists: true, locked: true })
  assert.equal(c.state, "read-only")

  c.submit(makeDoc("a"))
  await c.flush()
  c.submit(makeDoc("b"))
  await c.retry()

  assert.equal(calls.length, 0, "硬只读下连 retry 也不许落盘")
  assert.equal(c.state, "read-only")
})

test("R25.1 验收 #5:locked 状态 Reset 走 forceWrite → 覆盖落盘并解锁", async () => {
  const { c, saved, calls } = harness({}, { docExists: true, locked: true })
  assert.equal(c.state, "read-only")

  // 普通 commit 仍然不落盘(只读保护还在)
  c.submit(makeDoc("a"))
  await c.flush()
  assert.equal(calls.length, 0, "未显式 Reset 前,硬只读不许落盘")

  // Reset 逃生出口:forceWrite 覆盖只读保护,立即写空库
  const fresh = emptyDocument()
  await c.forceWrite(fresh)
  assert.equal(calls.length, 1)
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0], fresh, "落盘的必须是空库(schema 3)")
  assert.equal(c.state, "saved")

  // 解锁后普通 commit 恢复正常(用户已经从旧库里出来了)
  const d2 = makeDoc("b")
  c.submit(d2)
  await c.flush()
  assert.equal(c.state, "saved")
  assert.equal(saved.length, 2)
})

test("forceWrite 不绕过权限检查 —— 没权限仍只读并通知", async () => {
  const { c, calls, notified } = harness(
    { canSetFileContent: () => false },
    { docExists: true, locked: true }
  )
  await c.forceWrite(emptyDocument())
  assert.equal(calls.length, 0, "没权限时绝不调 saveDocument")
  assert.equal(c.state, "read-only")
  assert.ok(notified.includes("error:no-permission-msg"), "权限不足要通知,不许假装成功")
})

test("q.writing=true 时 forceWrite 仍等到真的写出去(逃生出口不被节流挡掉)", async () => {
  let release!: () => void
  const gate = new Promise<void>(r => (release = r))
  let saves = 0
  const { c, saved } = harness({
    saveDocument: async doc => {
      saves++
      saved.push(doc)
      if (saves === 1) await gate
    },
  })

  // 一个普通写盘在飞,卡在 gate 上
  c.submit(makeDoc("busy"))
  const inflight = c.flush()

  // 逃生出口:Reset 撞上有写在飞 —— forceWrite 不许静默返回、不许跳过
  const fresh = emptyDocument()
  const forceP = c.forceWrite(fresh)
  release()
  const result = await forceP
  await inflight

  assert.equal(result, "written", "forceWrite 必须等到真的写出去,不许报 skipped-busy 了事")
  assert.ok(
    saved.some(d => d.variables.length === 0),
    "空库最终必须真的落盘 —— 在飞的那次写完会接着写 q.latest"
  )
  assert.equal(c.state, "saved")
})

test("empty(首次,文件不存在)→ 走 create 权限分支并落盘", async () => {
  const { c, calls } = harness(
    {
      // 只给 create 权限,不给 set —— 验证 docExists=false 时用的是 create 分支
      canCreateCodeFile: () => true,
      canSetFileContent: () => false,
    },
    { docExists: false, locked: false }
  )

  const d1 = makeDoc("first")
  c.submit(d1)
  await c.flush()
  assert.equal(calls.length, 1)
  assert.equal(c.state, "saved")

  // 第一次写成功后文件已经存在 —— 再写走 set 分支;set 权限缺失 → 只读、不落盘
  // (两个权限分别检查的体现:create 能建,不代表 set 能写)
  c.submit(makeDoc("second"))
  await c.flush()
  assert.equal(calls.length, 1)
  assert.equal(c.state, "read-only")
})

test("文件不存在且没有 create 权限 → read-only,不落盘", async () => {
  const { c, calls } = harness(
    { canCreateCodeFile: () => false, canSetFileContent: () => true },
    { docExists: false, locked: false }
  )
  c.submit(makeDoc("a"))
  await c.flush()
  assert.equal(c.state, "read-only")
  assert.equal(calls.length, 0)
})

test("dispose:有未落盘改动时尽力写一次;失败要通知", async () => {
  // 成功路径
  const ok = harness()
  ok.c.submit(makeDoc("a"))
  await ok.c.dispose()
  assert.equal(ok.saved.length, 1)

  // 失败路径 —— 不许 .catch(() => {}) 吞掉
  const fail = harness({
    saveDocument: async () => {
      throw new Error("boom")
    },
  })
  fail.c.submit(makeDoc("b"))
  await fail.c.dispose()
  assert.ok(fail.notified.some(n => n.startsWith("error:")), "dispose 失败也要通知")
})

// ── 第 2 期:写前比对 + 三方合并(并发保护)──────────────────────────

function concurrencyHarness(initial: { doc: CaliperDocument; revision: number }) {
  let file: CaliperDocument = { ...initial.doc, revision: initial.revision }
  const saved: CaliperDocument[] = []
  const merged: { doc: CaliperDocument; conflicts: unknown[] }[] = []
  const notified: string[] = []
  const env: PersistEnv = {
    docExists: () => true,
    canCreateCodeFile: () => true,
    canSetFileContent: () => true,
    saveDocument: async doc => {
      saved.push(doc)
      file = doc
    },
    readRemoteDocument: async () => ({ ok: true, doc: file }),
    applyMergedDocument: (doc, conflicts) => {
      merged.push({ doc, conflicts })
    },
    remoteFailureMessage: reason => `remote:${reason}`,
    notify: async (message, variant) => {
      notified.push(`${variant}:${message}`)
    },
    noPermissionMessage: () => "no-permission-msg",
    errorMessage: e => (e instanceof Error ? e.message : String(e)),
  }
  const c = createPersistenceController(env)
  c.init({ docExists: true, locked: false, doc: file })
  return {
    c,
    saved,
    merged,
    notified,
    write(updater: (doc: CaliperDocument) => CaliperDocument) {
      file = updater(file)
    },
    get file() {
      return file
    },
  }
}

test("第 2 期:两次保存之间文件被外部推进 → 保存走合并,不覆盖外部改动,revision 递增", async () => {
  const base = makeDoc("a")
  const h = concurrencyHarness({ doc: base, revision: 1 })

  // 本地改了 a
  const local = { ...base, variables: [{ ...base.variables[0], values: { "*": 12 } }] }
  // 文件被外部改成:多了 b,revision 2
  h.write(file => ({
    ...file,
    revision: 2,
    variables: [...file.variables, { id: "spacing.b", name: "b", category: "spacing", values: { "*": 24 } }],
  }))

  h.c.submit(local)
  const result = await h.c.flush()

  assert.equal(result, "written")
  assert.equal(h.saved.length, 1)
  const written = h.saved[0]
  assert.deepEqual(written.variables.map(v => v.name).sort(), ["a", "b"], "两边都不丢")
  assert.equal(written.variables.find(v => v.name === "a")?.values["*"], 12)
  assert.equal(written.variables.find(v => v.name === "b")?.values["*"], 24)
  assert.equal(written.revision, 3, "写 remote.revision + 1")
  assert.equal(h.merged.length, 1, "合并结果要回写内存")
  assert.equal(h.c.base?.revision, 3, "写成功后 base 跟上")
})

test("第 2 期:纯本地写(文件没动)→ revision + 1,不调用合并回调", async () => {
  const base = makeDoc("a")
  const h = concurrencyHarness({ doc: base, revision: 7 })

  const local = { ...base, variables: [{ ...base.variables[0], values: { "*": 20 } }] }
  h.c.submit(local)
  await h.c.flush()

  assert.equal(h.saved[0].revision, 8)
  assert.equal(h.merged.length, 0)
  assert.equal(h.notified.length, 0)
})

test("第 2 期:文件读不回来(corrupt)→ 不写,走只读路径", async () => {
  const h = concurrencyHarness({ doc: makeDoc("a"), revision: 1 })
  // 文件在两次保存之间坏掉
  const broken: PersistEnv = {
    docExists: () => true,
    canCreateCodeFile: () => true,
    canSetFileContent: () => true,
    saveDocument: async () => {
      throw new Error("must not write")
    },
    readRemoteDocument: async () => ({ ok: false, reason: "corrupt" }),
    remoteFailureMessage: reason => `remote:${reason}`,
    notify: async (message, variant) => {
      h.notified.push(`${variant}:${message}`)
    },
    noPermissionMessage: () => "no-permission-msg",
    errorMessage: e => (e instanceof Error ? e.message : String(e)),
  }
  const c = createPersistenceController(broken)
  c.init({ docExists: true, locked: false, doc: makeDoc("a") })

  c.submit(makeDoc("local"))
  const result = await c.flush()

  assert.equal(result, "locked")
  assert.equal(c.state, "read-only")
  assert.equal(c.remoteFailureReason, "corrupt")
  assert.equal(c.pending, true, "快照保留,可重试")
  assert.ok(h.notified.includes("error:remote:corrupt"))
})

test("第 2 期:Reset(forceWrite)不合并,但 revision 在文件现值上 +1", async () => {
  const h = concurrencyHarness({ doc: makeDoc("a"), revision: 5 })
  // 文件被外部推进到 9
  h.write(file => ({ ...file, revision: 9, variables: [...file.variables] }))

  const fresh = emptyDocument()
  const result = await h.c.forceWrite(fresh)

  assert.equal(result, "written")
  assert.equal(h.saved.length, 1)
  assert.deepEqual(h.saved[0].variables, [])
  assert.equal(h.saved[0].revision, 10)
  assert.equal(h.merged.length, 0, "Reset 不合并")
  assert.equal(h.c.base?.revision, 10)
})

test("第 2 期:dispose 也先比对 —— 关闭前的最后一次写不覆盖外部改动", async () => {
  const base = makeDoc("a")
  const h = concurrencyHarness({ doc: base, revision: 1 })
  h.write(file => ({
    ...file,
    revision: 2,
    variables: [...file.variables, { id: "spacing.b", name: "b", category: "spacing", values: { "*": 4 } }],
  }))

  h.c.submit(base)
  await h.c.dispose()

  assert.deepEqual(h.saved[0].variables.map(v => v.name).sort(), ["a", "b"])
  assert.equal(h.saved[0].revision, 3)
})

test("第 2 期:合并期间又来了新编辑 → 不写过时的合并结果,拿最新状态重算", async () => {
  const base = makeDoc("a")
  let file: CaliperDocument = { ...base, revision: 1 }
  const saved: CaliperDocument[] = []
  const merged: unknown[] = []
  let firstRead = true
  const late: { controller: ReturnType<typeof createPersistenceController> | null } = {
    controller: null,
  }

  const env: PersistEnv = {
    docExists: () => true,
    canCreateCodeFile: () => true,
    canSetFileContent: () => true,
    saveDocument: async doc => {
      saved.push(doc)
      file = doc
    },
    applyMergedDocument: doc => {
      merged.push(doc)
    },
    readRemoteDocument: async () => {
      if (firstRead) {
        firstRead = false
        // 外部改：加一个 b
        file = {
          ...file,
          revision: 2,
          variables: [
            ...file.variables,
            { id: "spacing.b", name: "b", category: "spacing", values: { "*": 24 } },
          ],
        }
        // 读文件的这几毫秒里用户又编辑了一次(在旧内存上)
        late.controller?.submit({
          ...base,
          variables: [{ ...base.variables[0], values: { "*": 14 } }],
        })
      }
      return { ok: true, doc: file }
    },
    notify: async () => {},
    noPermissionMessage: () => "no-permission",
    errorMessage: e => (e instanceof Error ? e.message : String(e)),
  }
  const c = createPersistenceController(env)
  late.controller = c
  c.init({ docExists: true, locked: false, doc: base })

  // 第一次提交：值改成 12
  c.submit({ ...base, variables: [{ ...base.variables[0], values: { "*": 12 } }] })
  const result = await c.flush()

  assert.equal(result, "written")
  assert.equal(saved.length, 1, "过时的合并结果不许落盘")
  assert.deepEqual(saved[0].variables.map(v => v.name).sort(), ["a", "b"], "外部新增的 b 和本地 a 都要在")
  assert.equal(saved[0].variables.find(v => v.name === "a")?.values["*"], 14, "采纳窗口里最新的本地编辑")
  assert.equal(saved[0].revision, 3)
  assert.equal(c.state, "saved")
  assert.equal(c.pending, false)
})

// ── 第 2a 期修复:Reset 逃生口 / older-schema / 解锁 ──────────────────

function failureEnv(reason: "corrupt" | "newer-schema" | "older-schema" | "unreadable", revision = 0) {
  const saved: CaliperDocument[] = []
  const notified: string[] = []
  const read: RemoteDocument =
    reason === "older-schema"
      ? { ok: false, reason: "older-schema", revision }
      : reason === "corrupt"
        ? { ok: false, reason: "corrupt" }
        : reason === "newer-schema"
          ? { ok: false, reason: "newer-schema" }
          : { ok: false, reason: "unreadable" }
  const env: PersistEnv = {
    docExists: () => true,
    canCreateCodeFile: () => true,
    canSetFileContent: () => true,
    saveDocument: async doc => {
      saved.push(doc)
    },
    readRemoteDocument: async () => read,
    remoteFailureMessage: failureReason => `remote:${failureReason}`,
    notify: async (message, variant) => {
      notified.push(`${variant}:${message}`)
    },
    noPermissionMessage: () => "no-permission-msg",
    errorMessage: e => (e instanceof Error ? e.message : String(e)),
  }
  const c = createPersistenceController(env)
  c.init({ docExists: true, locked: false, doc: makeDoc("a") })
  return { c, saved, notified }
}

test("P1-4:corrupt 写前重读失败,Reset 仍必须落盘(revision 从 1 开始)", async () => {
  const { c, saved } = failureEnv("corrupt")

  c.submit(makeDoc("local"))
  assert.equal(await c.flush(), "locked", "普通保存仍然不写")

  const result = await c.forceWrite(emptyDocument())
  assert.equal(result, "written")
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].variables, [])
  assert.equal(saved[0].revision, 1)
  assert.equal(c.state, "saved")
})

test("P1-4:newer-schema 写前重读失败,Reset 仍必须落盘", async () => {
  const { c, saved } = failureEnv("newer-schema")
  const result = await c.forceWrite(emptyDocument())
  assert.equal(result, "written")
  assert.equal(saved.length, 1)
  assert.equal(saved[0].revision, 1)
})

test("P1-4:unreadable 写前重读失败,Reset 仍必须落盘", async () => {
  const { c, saved } = failureEnv("unreadable")
  const result = await c.forceWrite(emptyDocument())
  assert.equal(result, "written")
  assert.equal(saved[0].revision, 1)
})

test("P2-7:older-schema 的 remote 保存时不写;Reset 取它的 revision + 1", async () => {
  const { c, saved, notified } = failureEnv("older-schema", 7)

  c.submit(makeDoc("local"))
  const blocked = await c.flush()
  assert.equal(blocked, "error", "旧版文件不进合并,保存不写")
  assert.equal(saved.length, 0)
  assert.equal(c.state, "error")
  assert.equal(c.remoteFailureReason, "older-schema")
  assert.equal(c.pending, true, "快照保留,可重试 / 可 Reset")
  assert.ok(notified.includes("error:remote:older-schema"))

  const forced = await c.forceWrite(emptyDocument())
  assert.equal(forced, "written")
  assert.equal(saved.length, 1)
  assert.equal(saved[0].revision, 8, "读得出旧 revision 就在它上面 +1")
})

test("P2-8:clearReadOnly 解除 corrupt / newer-schema 只读锁并清掉失败原因", () => {
  const { c } = harness({}, { docExists: true, locked: true })
  assert.equal(c.state, "read-only")
  c.clearReadOnly()
  assert.equal(c.state, "saved")
  assert.equal(c.remoteFailureReason, null)

  const pending = harness({}, { docExists: true, locked: true }).c
  pending.submit(makeDoc("a"))
  pending.clearReadOnly()
  assert.equal(pending.state, "unsaved", "有未保存改动时回到 unsaved")

  // 权限只读不能被 clearReadOnly 假装解除
  const noPerm = harness({ canSetFileContent: () => false }).c
  noPerm.submit(makeDoc("b"))
  void noPerm.flush()
  assert.equal(noPerm.state, "read-only")
  noPerm.clearReadOnly()
  assert.equal(noPerm.state, "read-only")
})

test("P2-8:文件消失(setDocExists false)后能重新走 create 分支", async () => {
  let exists = true
  const { env, h } = makeEnv({
    docExists: () => exists,
    canSetFileContent: () => false,
    canCreateCodeFile: () => true,
  })
  const c = createPersistenceController(env)
  c.init({ docExists: true, locked: false })

  c.submit(makeDoc("a"))
  await c.flush()
  assert.equal(c.state, "read-only", "文件在但没 set 权限 → 只读")

  exists = false
  c.setDocExists(false)
  c.submit(makeDoc("b"))
  assert.equal(await c.flush(), "written")
  assert.equal(h.saved.length, 1, "文件消失后按 create 权限重新建")
})

test("第 4d 期:落盘的 revision 一定大于写前重读到的现值", async () => {
  const remote = { ...makeDoc("remote"), revision: 10 }
  const { c, saved } = harness({
    readRemoteDocument: async () => ({ ok: true, doc: remote }),
  })

  // 内存里的文档带着很旧的版本号(旧会话 / 导入),也会被抬到现值 + 1
  const local = { ...makeDoc("local"), revision: 1 }
  c.submit(local)
  await c.flush()

  assert.equal(c.state, "saved")
  assert.equal(documentRevision(saved[0]!), 11, "不许写出不大于文件现值的 revision")
})

test("第 4d 期:Reset 也把 revision 抬到文件现值 + 1", async () => {
  const remote = { ...makeDoc("remote"), revision: 10 }
  const { c, saved } = harness({
    readRemoteDocument: async () => ({ ok: true, doc: remote }),
  })

  const result = await c.forceWrite({ ...makeDoc("reset"), revision: 0 })
  assert.equal(result, "written")
  assert.equal(documentRevision(saved[0]!), 11)
})

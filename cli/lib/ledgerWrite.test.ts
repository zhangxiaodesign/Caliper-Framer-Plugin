/**
 * 第 8 期:账本 / 历史的并发写入(重读 → 三方合并 → 写 → 读回 → 重试)。
 *
 * 用假 Framer 复现真机场景:两个 CLI 进程几乎同时写 `CaliperBindings.ts`,
 * 先写的一方不能把后写的整份盖掉,后写的一方也不能丢前者刚写的待合流条目。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  emptyBindingIndex,
  parseBindingIndex,
  serializeBindingIndex,
  setPendingBindings,
  type PendingBinding,
} from "../../src/core/bindingIndex.ts"
import { HISTORY_FILE, appendBatch, emptyHistory, findBatch, parseHistory, serializeHistory, type BatchRecord } from "./history.ts"
import { appendHistorySafely, writeLedger } from "./ledgerWrite.ts"
import { CliError } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import { READ_MARKER, WRITE_MARKER } from "./writeScripts.ts"

const VERSION = "9.9.9"
const T1 = "2026-11-16T03:00:01.000Z"
const T2 = "2026-11-16T03:00:02.000Z"

function entry(overrides: Partial<PendingBinding> = {}): PendingBinding {
  return {
    nodeId: "blY9ZKlB1",
    property: "gap",
    slot: "horizontal",
    variable: "v_4r5c0c",
    batchId: "20261116T030000-aaaa",
    at: T1,
    ...overrides,
  }
}

function indexText(entries: readonly PendingBinding[]): string {
  return serializeBindingIndex(setPendingBindings(emptyBindingIndex(VERSION), entries, T1))
}

function record(batchId: string): BatchRecord {
  return {
    version: 1,
    batchId,
    projectId: "p1",
    createdAt: T1,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 1,
    before: {},
    after: {},
    operations: ["test"],
  }
}

interface Fake {
  deps: CliDeps
  files: Map<string, string | null>
  calls: string[]
}

function fakeDeps(
  initial: Record<string, string | null>,
  options: { beforeWrite?: (fileName: string, attempt: number) => void } = {}
): Fake {
  const files = new Map(Object.entries(initial))
  const calls: string[] = []
  let writes = 0
  const deps: CliDeps = {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId, source) => {
      if (source.includes(WRITE_MARKER)) {
        const fileName = JSON.parse(/^const fileName = (.*)$/m.exec(source)?.[1] ?? '""') as string
        const expected = JSON.parse(/^const expected = (.*)$/m.exec(source)?.[1] ?? "null") as string | null
        const next = JSON.parse(/^const next = (.*)$/m.exec(source)?.[1] ?? '""') as string
        writes += 1
        calls.push(`write:${fileName}`)
        options.beforeWrite?.(fileName, writes)
        const current = files.get(fileName) ?? null
        if (current !== expected) {
          return `${WRITE_MARKER}${JSON.stringify({ status: "conflict", current, readback: null, wrote: false, detail: null })}`
        }
        files.set(fileName, next)
        return `${WRITE_MARKER}${JSON.stringify({ status: "ok", current, readback: next, wrote: true, detail: null })}`
      }
      const fileName = JSON.parse(/^const fileName = (.*)$/m.exec(source)?.[1] ?? '""') as string
      calls.push(`read:${fileName}`)
      const content = files.get(fileName) ?? null
      return `${READ_MARKER}${JSON.stringify({ content, exists: content !== null, error: null })}`
    },
  }
  return { deps, files, calls }
}

test("第 8 期 CLI:另一条线在我们算完之后写了账本 → 三方合并,两边的条目都在", async () => {
  const base = indexText([])
  const fake = fakeDeps({ "CaliperBindings.ts": base }, {
    beforeWrite: (fileName, attempt) => {
      // 第一次写之前:另一条 CLI 线把它的 grid 条目写进账本(我们的基线已经过期)
      if (fileName !== "CaliperBindings.ts" || attempt !== 1) return
      fake.files.set(
        "CaliperBindings.ts",
        indexText([entry({ nodeId: "d28jjKKNM", property: "grid", slot: "columns", variable: "v_grid", batchId: "20261116T030000-bbbb" })])
      )
    },
  })

  const next = indexText([entry()])
  const result = await writeLedger({ deps: fake.deps, sessionId: "s1", base, next })

  const parsed = parseBindingIndex(result.content, VERSION)
  assert.deepEqual(
    parsed.pending?.map(item => `${item.nodeId}:${item.property}.${item.slot}`).sort(),
    ["blY9ZKlB1:gap.horizontal", "d28jjKKNM:grid.columns"],
    "两条都要在 —— 这就是原来被整份盖掉的那一条"
  )
  assert.equal(result.attempts, 2)
  assert.equal(result.report.keptFromTheirs, 1)
  assert.equal(parsed.ledgerRevision, 1, "旧文件第一次由新代码写入就补上版本号")
})

test("第 9 期 CLI:面板在中间合流改了 nodes —— 重试合并不拿 CLI 手里的旧 nodes 盖掉", async () => {
  const T0 = "2026-11-16T03:00:00.000Z"
  const T3 = "2026-11-16T03:00:03.000Z"
  const baseIndex = {
    ...setPendingBindings(emptyBindingIndex(VERSION), [entry()], T0),
    nodes: { n1: { gap: ["v_old"] } },
  }
  const base = serializeBindingIndex(baseIndex)
  // 面板在 T2 合流:更新 nodes、清掉待合流条目
  const panel = serializeBindingIndex({
    ...baseIndex,
    updatedAt: T2,
    fullScanAt: T2,
    pending: [],
    nodes: { n1: { gap: ["v_new"] } },
    ledgerRevision: 1,
  })

  const fake = fakeDeps({ "CaliperBindings.ts": base }, {
    beforeWrite: (fileName, attempt) => {
      if (fileName !== "CaliperBindings.ts" || attempt !== 1) return
      fake.files.set("CaliperBindings.ts", panel)
    },
  })

  // CLI 在 T0 读到 base,在 T3 写一条新条目 —— updatedAt 更晚,nodes 还是 T0 的
  const next = serializeBindingIndex(
    setPendingBindings(baseIndex, [entry({ nodeId: "n9", variable: "v_new_bind", batchId: "20261116T030003-hhhh", at: T3 })], T3)
  )
  const result = await writeLedger({ deps: fake.deps, sessionId: "s1", base, next })

  const parsed = parseBindingIndex(result.content, VERSION)
  assert.deepEqual(parsed.nodes, { n1: { gap: ["v_new"] } }, "nodes 取面板合流后的那份")
  assert.equal(parsed.fullScanAt, T2)
  assert.deepEqual(parsed.pending?.map(item => item.nodeId), ["n9"])
  assert.equal(result.report.nodes, undefined, "只有一方改了 nodes,不算冲突")
})

test("第 8 期 CLI:没冲突时一次写完,不多读也不多重写", async () => {
  const base = indexText([])
  const fake = fakeDeps({ "CaliperBindings.ts": base })
  const result = await writeLedger({ deps: fake.deps, sessionId: "s1", base, next: indexText([entry()]) })

  assert.equal(result.attempts, 1)
  assert.deepEqual(fake.calls, ["write:CaliperBindings.ts"])
  assert.equal(parseBindingIndex(result.content, VERSION).pending?.length, 1)
  assert.equal(parseBindingIndex(result.content, VERSION).ledgerRevision, 1)
})

test("第 8 期 CLI:账本一直被别人改 → 重试用尽报 CONFLICT,不静默覆盖", async () => {
  const base = indexText([])
  let injected = 0
  const fake = fakeDeps({ "CaliperBindings.ts": base }, {
    beforeWrite: fileName => {
      if (fileName !== "CaliperBindings.ts") return
      injected += 1
      fake.files.set(
        "CaliperBindings.ts",
        indexText([
          entry({
            nodeId: `n${injected}`,
            property: "padding",
            slot: "top",
            variable: `v_${injected}`,
            batchId: `20261116T03000${injected}-cccc`,
            at: T2,
          }),
        ])
      )
    },
  })

  await assert.rejects(
    () => writeLedger({ deps: fake.deps, sessionId: "s1", base, next: indexText([entry()]), maxAttempts: 3 }),
    (error: unknown) => {
      assert.ok(error instanceof CliError)
      assert.equal(error.code, "CONFLICT")
      return true
    }
  )
  assert.equal(fake.calls.filter(call => call.startsWith("write:")).length, 3, "有上限,不会无限重试")
})

test("第 8 期 CLI:两条线同时追加历史 —— 两批都在文件里", async () => {
  const first = record("20261116T030000-aaaa")
  const second = record("20261116T030000-bbbb")
  const third = record("20261116T030001-cccc")
  const seeded = appendBatch(emptyHistory(), first, { updatedAt: T1 }).history
  const fake = fakeDeps({ [HISTORY_FILE]: serializeHistory(seeded) }, {
    beforeWrite: (fileName, attempt) => {
      // 第一次写之前:另一条 CLI 线把它的批次追加进去了
      if (fileName !== HISTORY_FILE || attempt !== 1) return
      const theirs = appendBatch(parseHistory(fake.files.get(HISTORY_FILE) ?? null), third, { updatedAt: T2 }).history
      fake.files.set(HISTORY_FILE, serializeHistory(theirs))
    },
  })

  const result = await appendHistorySafely({ deps: fake.deps, sessionId: "s1", record: second })
  const history = parseHistory(result.content)
  assert.ok(findBatch(history, first.batchId), "原有批次不能丢")
  assert.ok(findBatch(history, third.batchId), "对方刚追加的批次不能丢")
  assert.ok(findBatch(history, second.batchId), "自己的批次要写进去")
  assert.equal(result.attempts, 2)
})

test("第 8 期 CLI:同一批号已经在文件里 → 幂等,不再写一次", async () => {
  const seeded = appendBatch(emptyHistory(), record("20261116T030000-aaaa"), { updatedAt: T1 }).history
  const fake = fakeDeps({ [HISTORY_FILE]: serializeHistory(seeded) })
  const result = await appendHistorySafely({
    deps: fake.deps,
    sessionId: "s1",
    record: record("20261116T030000-aaaa"),
  })
  assert.equal(result.alreadyPresent, true)
  assert.equal(fake.calls.filter(call => call.startsWith("write:")).length, 0)
})

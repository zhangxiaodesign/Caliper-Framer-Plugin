import { test } from "node:test"
import assert from "node:assert/strict"

import {
  appendBatch,
  diffSnapshots,
  emptyHistory,
  findBatch,
  historyBytes,
  isBatchId,
  newBatchId,
  parseHistory,
  sameSnapshot,
  serializeHistory,
  type BatchRecord,
} from "./history.ts"
import { CliError } from "./errors.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { emptyDocument } from "../../src/core/types.ts"

function doc(): CaliperDocument {
  return {
    ...emptyDocument(),
    variables: [{ id: "v_1", name: "space.card", category: "spacing", values: { "*": 24 } }],
  }
}

function record(batchId: string, projectId = "proj-1", extra: Partial<BatchRecord> = {}): BatchRecord {
  return {
    version: 1,
    batchId,
    projectId,
    createdAt: "2026-11-11T00:00:00.000Z",
    kind: "apply",
    undoes: null,
    revisionBefore: 3,
    revisionAfter: 4,
    before: { v_1: { name: "space.card", category: "spacing", values: { "*": 16 } } },
    after: { v_1: { name: "space.card", category: "spacing", values: { "*": 24 } } },
    operations: ["variables.set v_1"],
    ...extra,
  }
}

test("batch id 格式固定,挡掉路径穿越类输入", () => {
  assert.match(newBatchId(Date.UTC(2026, 10, 11, 10, 15, 30), () => 0.5), /^20261111T101530-[0-9a-z]{4}$/)
  assert.equal(isBatchId("20261111T101530-ab12"), true)
  assert.equal(isBatchId("../../etc/passwd"), false)
})

test("历史文件是合法的 .ts 文本,写入后能原样读回", () => {
  const batchId = "20261111T101530-ab12"
  const appended = appendBatch(emptyHistory(), record(batchId))
  const text = serializeHistory(appended.history)
  assert.match(text, /^\/\/ Caliper operation history/)
  assert.match(text, /export const caliperHistory = /)
  assert.equal(text.includes('"batchId":"20261111T101530-ab12"'), true)

  const parsed = parseHistory(text)
  const found = findBatch(parsed, batchId)
  assert.ok(found)
  assert.deepEqual(found.before, record(batchId).before)
  assert.deepEqual(found.after, record(batchId).after)
  assert.equal(found.revisionBefore, 3)
  assert.equal(found.undoes, null)
})

test("空文件 / 不存在 → 空历史;坏文件报 HISTORY_INVALID(不当空覆盖)", () => {
  assert.deepEqual(parseHistory(null), emptyHistory())
  assert.deepEqual(parseHistory(""), emptyHistory())
  assert.throws(
    () => parseHistory("not json"),
    (error: unknown) => error instanceof CliError && error.code === "HISTORY_INVALID"
  )
})

test("绑定记录往返:墓碑、被盖掉的旧条目、画布原值都不丢", () => {
  const batchId = "20261111T101530-ab12"
  const pendingBefore = {
    nodeId: "n1",
    property: "gap" as const,
    slot: "vertical",
    variable: "v_old",
    batchId: "20261110T101530-aaaa",
    at: "2026-11-10T10:15:30.000Z",
  }
  const rec = record(batchId, "proj-1", {
    bindings: [
      {
        nodeId: "n1",
        property: "gap",
        slot: "vertical",
        beforeVariable: "v_old",
        afterVariable: null,
        beforePending: pendingBefore,
        afterPending: { ...pendingBefore, variable: null, batchId, at: "2026-11-11T00:00:00.000Z" },
        canvasBefore: "24px",
        canvasAfter: null,
      },
    ],
  })
  const parsed = parseHistory(serializeHistory(appendBatch(emptyHistory(), rec).history))
  const back = findBatch(parsed, batchId)
  assert.ok(back?.bindings)
  assert.equal(back.bindings[0]?.afterVariable, null)
  assert.equal(back.bindings[0]?.beforePending?.batchId, "20261110T101530-aaaa")
  assert.equal(back.bindings[0]?.canvasBefore, "24px")
})

test("上限:只留最近 50 批,超出删最旧的", () => {
  let history = emptyHistory()
  let dropped = 0
  const ids: string[] = []
  for (let index = 0; index < 55; index++) {
    const id = `20261111T1015${String(index).padStart(2, "0")}-ab${String(index).padStart(2, "0")}`
    ids.push(id)
    const appended = appendBatch(history, record(id))
    history = appended.history
    dropped += appended.dropped
  }
  assert.equal(history.batches.length, 50)
  assert.equal(dropped, 5)
  assert.equal(findBatch(history, ids[0]!) !== null, false)
  assert.equal(findBatch(history, ids[54]!) !== null, true)
})

test("上限:体积超过 300 KB 时删最旧的,至少保留最新一批", () => {
  let history = emptyHistory()
  const ids: string[] = []
  for (let index = 0; index < 5; index++) {
    const id = `20261111T10153${index}-ab${String(index).padStart(2, "0")}`
    ids.push(id)
    history = appendBatch(history, record(id, "p", {
      operations: [`op ${"x".repeat(80_000)}`],
    })).history
  }
  assert.ok(history.batches.length < 5)
  assert.equal(historyBytes(history) <= 300 * 1024, true)
  assert.equal(findBatch(history, ids[4]!) !== null, true)
  assert.equal(findBatch(history, ids[0]!) !== null, false)

  const huge = appendBatch(emptyHistory(), record("20261111T101530-ab12", "p", {
    operations: [`op ${"x".repeat(400_000)}`],
  }))
  assert.equal(huge.history.batches.length, 1)
  assert.equal(huge.dropped, 0)
})

test("diffSnapshots 只收真正变了的 variable", () => {
  const before = doc()
  const after: CaliperDocument = {
    ...emptyDocument(),
    variables: [
      { id: "v_1", name: "space.card", category: "spacing", values: { "*": 28 } },
      { id: "v_2", name: "space.new", category: "spacing", values: { "*": 4 } },
    ],
  }
  const diff = diffSnapshots(before, after, ["v_1", "v_2", "v_3"])
  assert.deepEqual(diff.before, {
    v_1: { name: "space.card", category: "spacing", values: { "*": 24 } },
    v_2: null,
  })
  assert.deepEqual(diff.after, {
    v_1: { name: "space.card", category: "spacing", values: { "*": 28 } },
    v_2: { name: "space.new", category: "spacing", values: { "*": 4 } },
  })
})

test("sameSnapshot 比较名字和全部值", () => {
  const current = doc().variables[0]!
  assert.equal(sameSnapshot(current, { name: "space.card", category: "spacing", values: { "*": 24 } }), true)
  assert.equal(sameSnapshot(current, { name: "other", category: "spacing", values: { "*": 24 } }), false)
  assert.equal(sameSnapshot(current, { name: "space.card", category: "spacing", values: { "*": 25 } }), false)
})

test("第 4a 期:纯画布条目(canvasOnly)能往返,不冒充坏记录", () => {
  const batchId = "20261115T105848-0wmq"
  const rec = record(batchId, "proj-1", {
    bindings: [
      {
        nodeId: "n1",
        property: "gap",
        slot: "*",
        beforeVariable: null,
        afterVariable: null,
        beforePending: null,
        afterPending: null,
        canvasBefore: "20px 40px",
        canvasAfter: "24px 40px",
        canvasOnly: true,
      },
    ],
  })
  const parsed = parseHistory(serializeHistory(appendBatch(emptyHistory(), rec).history))
  const back = findBatch(parsed, batchId)
  assert.equal(back?.bindings?.[0]?.canvasOnly, true)
  assert.equal(back?.bindings?.[0]?.afterPending, null)
  assert.equal(back?.bindings?.[0]?.canvasAfter, "24px 40px")
})

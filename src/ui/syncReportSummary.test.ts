import { test } from "node:test"
import assert from "node:assert/strict"
import type { SyncReport } from "../services/syncEngine.ts"
import { syncReportTitle } from "./syncReportSummary.ts"

const empty: SyncReport = {
  scope: "all-pages",
  pagesVisited: 1,
  nodesScanned: 10,
  nodesBound: 2,
  nodesUpdated: 0,
  unresolved: [],
  pagesFailed: [],
  incompletePages: [],
  nodesUnreadable: 0,
  pendingApplied: 0,
  pendingKept: 0,
  pendingFailed: 0,
  indexUpdated: true,
  status: "complete",
  errors: [],
  presetsReapplied: 0,
  stalePresetsCleared: 0,
  skippedTooLarge: 0,
}

test("同步报告：无变化与实际更新分开说明", () => {
  assert.equal(syncReportTitle(empty), "sync.upToDate")
  assert.equal(syncReportTitle({ ...empty, nodesUpdated: 2 }), "sync.updated")
})
test("同步报告：页面失败或写入失败不能声称全部最新", () => {
  assert.equal(syncReportTitle({ ...empty, status: "partial", pagesFailed: ["Home"] }), "sync.incomplete")
  assert.equal(
    syncReportTitle({ ...empty, status: "partial", errors: [{ nodeId: "private-node", message: "write failed" }] }),
    "sync.incomplete"
  )
})
test("同步报告：一页都没处理成功 → 失败；部分完成优先于更新数", () => {
  assert.equal(syncReportTitle({ ...empty, status: "failed", pagesVisited: 0 }), "sync.failed")
  assert.equal(syncReportTitle({ ...empty, status: "partial", nodesUpdated: 3 }), "sync.incomplete")
})
test("同步报告：仅预设数据变化也确实完成了工作", () => {
  assert.equal(syncReportTitle({ ...empty, presetsReapplied: 1 }), "sync.completed")
  assert.equal(syncReportTitle({ ...empty, stalePresetsCleared: 1 }), "sync.completed")
})

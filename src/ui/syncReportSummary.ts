import type { SyncReport } from "../services/syncEngine.ts"

/** 零画布写入不等于全是最新：失败、跳过和预设数据变动分别说明。 */
export function syncReportTitle(report: SyncReport) {
  if (report.status === "failed") return "sync.failed" as const
  if (report.status === "partial") return "sync.incomplete" as const
  if (report.nodesUpdated > 0) return "sync.updated" as const
  if (
    report.pagesFailed.length ||
    report.errors.length ||
    report.unresolved.length ||
    report.skippedTooLarge > 0
  )
    return "sync.incomplete" as const
  if (report.presetsReapplied || report.stalePresetsCleared) return "sync.completed" as const
  return "sync.upToDate" as const
}

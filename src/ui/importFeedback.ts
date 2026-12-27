import type { StorageIssue } from "../storage/serialize.ts"
import type { MessageKey } from "./i18nDict.ts"
import type { FlushResult } from "../storage/persistenceController.ts"

/**
 * 导入落盘后的唯一终态路由。
 *
 * `no-permission` / `error` 已由 persistenceController 的既有 notify 机制报错;
 * `locked` 和 busy 超时没有 notify,由 useCaliper 发本地化状态提示。这样每次
 * Merge/Replace 只会走成功、重试或一种错误反馈中的一种。
 */
export type ImportFlushOutcome = "success" | "retry" | "controller-error" | "status-error"

export function importFlushOutcome(result: FlushResult): ImportFlushOutcome {
  if (result === "written") return "success"
  if (result === "skipped-busy") return "retry"
  if (result === "locked") return "status-error"
  return "controller-error"
}

/** 导入解析失败不会清空现有库,因此不能复用加载失败的空库提示。 */
export function importParseFeedback(error: StorageIssue | null): {
  code: MessageKey
  vars?: Record<string, string | number>
} {
  if (error?.code === "err.badJson") {
    return { code: "err.importBadJson", vars: error.vars }
  }
  // 结构损坏的变量走既有的「数据格式不正确 · 现有库未更改」提示 ——
  // 用户不需要区分是哪一种格式问题,重点是库没被动过。
  if (error?.code === "err.malformedVariables") {
    return { code: "err.importInvalidFormat" }
  }
  if (!error || error.code === "err.notObject" || error.code === "err.noData") {
    return { code: "err.importInvalidFormat" }
  }
  return error
}

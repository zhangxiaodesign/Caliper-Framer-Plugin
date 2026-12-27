/**
 * 第 3b / 3c 期:批次留底 —— 每次 `--apply` 前把改动前的值存进**项目**。
 *
 * 第 6 期起格式与读写全是插件 / CLI 共用的纯函数,正本在
 * `src/core/caliperHistory.ts`;这里只保留 CLI 需要的东西:
 * · 原样再导出,老调用点(和测试)不用改;
 * · `parseHistory` 把 HistoryError 包成 CliError,错误码仍是 HISTORY_INVALID。
 */

import { CliError } from "./errors.ts"
import {
  HistoryError,
  parseHistory as parseSharedHistory,
  type ProjectHistory,
} from "../../src/core/caliperHistory.ts"

export * from "../../src/core/caliperHistory.ts"

export function parseHistory(content: string | null | undefined): ProjectHistory {
  try {
    return parseSharedHistory(content)
  } catch (error) {
    if (error instanceof HistoryError) throw new CliError("HISTORY_INVALID", error.message)
    throw error
  }
}

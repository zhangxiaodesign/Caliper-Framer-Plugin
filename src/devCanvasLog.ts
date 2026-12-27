// DEV-only canvas-root event log。
//
// 用途:在真机上证实 的根因假设 —— 「画布根回调只在插件自己写画布时触发」。
// 每次画布根变化记一条,用户按任务书五步操作后把条数发回给写规格方。
// 只留最近 20 条。生产构建里整个模块被 import.meta.env.DEV 摇掉(和 devOverflowStore 同一套),
// 本模块自身不含任何可被 grep 识别的标识字符串。
export interface CanvasLogEntry {
  /** 本地时间 HH:MM:SS */
  at: string
  /** 回调触发时插件自己的静默窗口是否还开着 */
  suppressed: boolean
  /** 回调触发时面板上有没有审计结果 */
  hasAudit: boolean
}

const MAX = 20
let logs: CanvasLogEntry[] = []
const listeners = new Set<() => void>()

export function pushCanvasLog(entry: CanvasLogEntry) {
  logs = [...logs, entry].slice(-MAX)
  for (const l of listeners) l()
}

export function subscribeCanvasLog(cb: () => void) {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function getCanvasLogs() {
  return logs
}

/**
 * 小条上显示哪一行字。
 *
 * 优先级:
 * 出错 > 待写入 > 刚应用(4 秒)> 已同步
 *
 * 纯函数:输入状态条消息、待写入条数、最近一次应用的时间和「现在」,
 * 输出一个可判定的结果 —— 组件只管翻译,不在这里判优先级。
 */

import type { MessageKey } from "./i18nDict.ts"

/** 「已应用 Agent 的 n 处改动」显示多久 */
export const STRIP_APPLIED_MS = 4000

export interface StatusLike {
  key: MessageKey
  vars?: Record<string, string | number>
}

export interface StripStatusInput {
  /** useCaliper 的状态条消息(和完整面板同一条) */
  status: StatusLike | null
  /** 账本里还有多少条待合流 */
  waiting: number
  /** 最近一次真正写进去的条数与时间 */
  applied: { n: number; at: number } | null
  /** 现在(毫秒),由调用方给,测试可控 */
  now: number
}

export type StripStatus =
  | { kind: "error"; key: MessageKey; vars?: Record<string, string | number> }
  | { kind: "waiting"; n: number }
  | { kind: "applied"; n: number }
  | { kind: "sync" }

export function stripStatusFor({ status, waiting, applied, now }: StripStatusInput): StripStatus {
  // 出错优先:复用完整面板状态条的错误文案(同一批 err.* key)
  if (status && status.key.startsWith("err.")) {
    return { kind: "error", key: status.key, vars: status.vars }
  }
  // 有没写进去的条目 → 先告诉人「在等」,别显示「已同步」
  if (waiting > 0) return { kind: "waiting", n: waiting }
  // 刚写完 4 秒内给一次确认;时间倒流(时钟被改)按过期处理,不显示负数
  if (applied) {
    const age = now - applied.at
    if (age >= 0 && age < STRIP_APPLIED_MS) return { kind: "applied", n: applied.n }
  }
  return { kind: "sync" }
}

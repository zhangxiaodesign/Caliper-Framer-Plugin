/**
 * 第 4b 期:合流择时 —— 账本变了以后不再固定等 2 秒,而是等人**连续 3 秒**
 * 没有操作(选区变化 / 画布改动)再写。
 *
 * 为什么:插件写节点 plugin data 会进人的撤销历史(11-09 真机测过),
 * 人正在改画布时插一笔写,按 Cmd+Z 会先撤掉插件那一步。所以成批之外还要挑空闲。
 *
 * 纯逻辑 + 注入时钟 / 定时器,单测不碰真定时器、也不碰 React / framer。
 */

/** 连续多久没操作才算空闲 —— 规格-Agent接口 之一(11-15 ) */
export const MERGE_IDLE_MS = 3000

export interface IdleGateOptions {
  idleMs?: number
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export interface IdleGate {
  /** 人动了(选区变化 / 画布改动):从现在起重新数满 idleMs */
  touch(): void
  /** 请求空闲时执行;多次调用只保留最后一次(账本连变合成一次合流) */
  schedule(fn: () => void): void
  /** 撤销还没执行的那一次 */
  cancel(): void
  /** 有没有排着队、还没执行的合流 */
  isWaiting(): boolean
  /** 距离放行还有多少毫秒;0 = 已经可以写 */
  msUntilIdle(): number
}

export function createIdleGate(options: IdleGateOptions = {}): IdleGate {
  const idleMs = options.idleMs ?? MERGE_IDLE_MS
  const now = options.now ?? (() => Date.now())
  const setTimer =
    options.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer =
    options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  // 创建那一刻算「刚有操作」—— 打开面板后先给 3 秒缓冲,不抢在人动手之前写
  let lastActivity = now()
  let pending: (() => void) | null = null
  let timer: unknown = null

  const msUntilIdle = () => Math.max(0, idleMs - (now() - lastActivity))

  const arm = () => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    if (!pending) return
    const fn = pending
    timer = setTimer(() => {
      timer = null
      if (!pending) return // 期间被 cancel 掉了
      pending = null
      fn()
    }, msUntilIdle())
  }

  return {
    touch() {
      lastActivity = now()
      // 已经排了队的人在动 → 重新从这一秒起数,直到连续 3 秒没有操作
      if (pending) arm()
    },
    schedule(fn) {
      pending = fn
      arm()
    },
    cancel() {
      if (timer !== null) {
        clearTimer(timer)
        timer = null
      }
      pending = null
    },
    isWaiting: () => pending !== null,
    msUntilIdle,
  }
}

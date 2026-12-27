/**
 * 画布根变化时重新归纳断点 —— 纯逻辑,可单测。
 *
 * 关键约束:**只在有写库权限时才落盘**。没权限时只更新内存里的文档,
 * 既不 `commit`(→ `submit` → 写盘)也不 `notify`。
 *
 * 为什么这样安全:断点本来就是每次从画布重新推导的,不落盘也不会丢数据;
 * 只读项目里用户没有做任何操作,不该被弹「没有权限」的通知。
 */
import { mergeBreakpoints, type PhysicalBreakpoint } from "./breakpoints.ts"
import type { CaliperDocument } from "./types.ts"

export interface BreakpointResyncIO {
  /** 有写库权限:真正落盘(useCaliper 传 commit) */
  persist: (doc: CaliperDocument) => void
  /** 没权限:只更新内存(setDoc + docRef),不提交、不通知 */
  memoryOnly: (doc: CaliperDocument) => void
  /** 通知出口 —— 这个纯逻辑**永不调用**它;测试据此断言「没权限时一声不吭」 */
  notify?: (message: string) => void
}

/** 返回断点表是否发生了变化(变化了才写) */
export function resyncBreakpoints(
  current: CaliperDocument,
  physical: readonly PhysicalBreakpoint[],
  canWriteLibrary: boolean,
  io: BreakpointResyncIO
): boolean {
  if (physical.length === 0) return false
  const next = mergeBreakpoints(current.breakpoints, physical)
  if (JSON.stringify(next) === JSON.stringify(current.breakpoints)) return false

  const doc: CaliperDocument = { ...current, breakpoints: next }
  if (canWriteLibrary) io.persist(doc)
  else io.memoryOnly(doc)
  return true
}

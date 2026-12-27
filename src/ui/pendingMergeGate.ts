/**
 * 面板合流的「要不要叫醒」判定（复核 F1）。
 *
 * 账本有两本独立文件：固定属性 `CaliperBindings.ts` 与控件 `CaliperControls.ts`。
 * 面板打开后必须比较两本账的内容；只比较固定账本时，CLI 的纯控件变更不会
 * 更新待写入数量，也不会调度合流。这段判定是纯函数，单独可测。
 */

import { parseBindingIndex } from "../core/bindingIndex.ts"

export interface LedgerContents {
  /** CaliperBindings.ts 原文，文件不在为 null */
  index: string | null
  /** CaliperControls.ts 原文，文件不在为 null */
  controlIndex: string | null
}

export interface PendingMergeDecision {
  /** 两本账任一内容变了 */
  changed: boolean
  /** 两本账里待合流条目总数（给面板小条） */
  waiting: number
  /** 有待合流条目 —— 应该调度同一串行合流 */
  shouldMerge: boolean
}

function pendingCount(content: string | null, pluginVersion: string): number {
  if (content === null) return 0
  // 读不懂的账本按 0 条算：和面板原先的行为一致，不因坏文件报错。
  return parseBindingIndex(content, pluginVersion).pending?.length ?? 0
}

/**
 * 比较上一次处理过的两本账与这一次的原文。
 *
 * `changed` 只按原文判断：派生索引刷新也会让内容变，所以调用方仍要按
 * `shouldMerge` 决定是否排队；只有存在待合流条目时才叫醒合流。
 */
export function pendingMergeDecision(
  previous: LedgerContents,
  next: LedgerContents,
  pluginVersion: string
): PendingMergeDecision {
  const changed =
    previous.index !== next.index || previous.controlIndex !== next.controlIndex
  const waiting =
    pendingCount(next.index, pluginVersion) + pendingCount(next.controlIndex, pluginVersion)
  return { changed, waiting, shouldMerge: waiting > 0 }
}

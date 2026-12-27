/**
 * 第 6 期:Cmd+Z / Shift+Cmd+Z 的判定 —— 纯函数,方便单测。
 *
 * 只在焦点位于 Caliper 面板内时调用(面板根节点的 onKeyDown),所以这里
 * 只判断修饰键、键名,以及「焦点是不是在文本输入里」:
 * 输入框里的 Cmd+Z 仍然是浏览器撤销文字,不许抢。
 */

export interface ShortcutEventLike {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export interface ShortcutTargetLike {
  tagName?: string
  isContentEditable?: boolean
}

export type UndoShortcut = "undo" | "redo"

export function undoShortcut(
  event: ShortcutEventLike,
  target: ShortcutTargetLike | null
): UndoShortcut | null {
  if (!event.metaKey && !event.ctrlKey) return null
  if (event.altKey) return null
  if (event.key.toLowerCase() !== "z") return null

  const tag = target?.tagName?.toUpperCase()
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return null
  if (target?.isContentEditable === true) return null

  return event.shiftKey ? "redo" : "undo"
}

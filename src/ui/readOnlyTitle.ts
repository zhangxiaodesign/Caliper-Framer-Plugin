/**
 * 第 5 条:只读原因 → 该显示哪条说明。
 *
 * CaliperPanel 的禁用 tooltip 和 App 的 Sync 报告按钮共用同一份判定 ——
 * 不许两处各写一段长得像的三元(同源复用铁律,)。
 *
 * 注意 null 的语义:调用方只在 `persistState === "read-only"` 时才调它。
 * 而 useCaliper 只在 corrupt / newer-schema 两种状态给 readOnlyReason 设值 ——
 * 所以「只读但 reason 为 null」在实践里就是 no-permission,必须落到 readOnlyNoPermission,
 * 否则没有写 code file 权限时用户会看不到任何原因(旧三分支的 else 就是它)。
 */
import type { MessageKey } from "./i18nDict.ts"

export type ReadOnlyReason = "corrupt" | "newer-schema" | "no-permission" | null

/** 只读原因 → 该显示哪条说明。调用方负责在「只读」时才调它。 */
export function readOnlyTitleKey(reason: ReadOnlyReason): MessageKey {
  if (reason === "corrupt") return "persist.readOnlyCorrupt"
  if (reason === "newer-schema") return "persist.readOnlyNewer"
  return "persist.readOnlyNoPermission"
}

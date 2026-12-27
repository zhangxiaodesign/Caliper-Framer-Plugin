/**
 * 第 4c 期 off-page 结果的类型与「留底里的确认记录」读取器。
 *
 * 从 `cli/lib/offpage.ts` 挪出来:面板和 CLI 共用同一份历史格式,
 * 历史文件里可能带 CLI 写的 offpage 确认记录,插件读历史时不能用 CLI 的错误类,
 * 所以读取器放在 core 里、读不懂一律返回 undefined(旧文件 / 坏记录当没有)。
 */

export interface OffpageResultItem {
  id: string
  property: string
  status: "written" | "unchanged" | "conflict" | "framer-variable" | "missing" | "error"
  before: string | null
  after: string | null
  readBack: string | null
  detail?: string | null
}

/** 写进留底 / 汇总用的确认记录 */
export interface OffpageConfirmation {
  confirmedAt: string
  items: OffpageResultItem[]
}

export const OFFPAGE_RESULT_STATUSES: readonly OffpageResultItem["status"][] = [
  "written",
  "unchanged",
  "conflict",
  "framer-variable",
  "missing",
  "error",
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readItem(raw: unknown): OffpageResultItem | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== "string" || raw.id.length === 0) return undefined
  if (typeof raw.property !== "string" || raw.property.length === 0) return undefined
  if (!OFFPAGE_RESULT_STATUSES.includes(raw.status as OffpageResultItem["status"])) return undefined
  const read = (name: string): string | null | undefined => {
    const value = raw[name]
    if (value === null || value === undefined) return null
    return typeof value === "string" ? value : undefined
  }
  const before = read("before")
  const after = read("after")
  const readBack = read("readBack")
  if (before === undefined || after === undefined || readBack === undefined) return undefined
  return {
    id: raw.id,
    property: raw.property,
    status: raw.status as OffpageResultItem["status"],
    before,
    after,
    readBack,
    ...(typeof raw.detail === "string" ? { detail: raw.detail } : {}),
  }
}

/** 留底里的确认记录 —— 兼容旧文件(没有就是 undefined) */
export function readOffpageConfirmation(raw: unknown): OffpageConfirmation | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.confirmedAt !== "string" || !Array.isArray(raw.items)) return undefined
  const items: OffpageResultItem[] = []
  for (const item of raw.items) {
    const parsed = readItem(item)
    if (!parsed) return undefined
    items.push(parsed)
  }
  return { confirmedAt: raw.confirmedAt, items }
}

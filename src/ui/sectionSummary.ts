import type { NodeSnapshot } from "../adapters/framerAdapter.ts"
import { anchorCanvasText } from "../core/anchor.ts"
import { sizeCanvasText } from "../core/size.ts"

/**
 * 判断格子弹层里是否应隐藏「把 {value} 存为变量」动作：
 * 当格子处于非算式态且当前值为 off 时，存为变量没有语义意义。
 */
export function shouldHideSaveAsVariable(opts: {
  exprActive: boolean
  sizeCell: boolean
  sizeToken: string
  rawText: string
}): boolean {
  if (opts.exprActive) return false
  if (opts.sizeCell) return opts.sizeToken.trim().toLowerCase() === "off"
  return opts.rawText.trim().toLowerCase() === "off"
}

/** 多个单值字符串汇总：全部一致返回该值，否则返回 "—" */
export function mergeSummaryValues(values: readonly string[]): string {
  if (values.length === 0) return "—"
  const first = values[0]
  return values.every(v => v === first) ? first : "—"
}

/** 多选分量级汇总：每个分量全部一致保留原值，不一致或缺失则标 "—" */
export function mergePartRows(
  rows: readonly (readonly (string | null)[] | null)[]
): string[] | null {
  if (rows.length === 0) return null
  const first = rows[0]
  if (first === null) return null
  const len = first.length
  if (rows.some(r => r === null || r.length !== len)) {
    return Array.from({ length: len }, () => "—")
  }
  return Array.from({ length: len }, (_, i) => {
    const head = first[i]
    if (head === null) return "—"
    return rows.every(r => r !== null && r[i] === head) ? head : "—"
  })
}

/** 网格摘要（支持多选）：列数全部一致时显示，否则 "—" */
export function multiGridSummary(snapshots: readonly NodeSnapshot[]): string {
  if (snapshots.length === 0) return "—"
  const values = snapshots.map(s => {
    const count = s.gridState?.columnCount
    return count === null || count === undefined ? "—" : String(count)
  })
  return mergeSummaryValues(values)
}

/** 锚点摘要（支持多选）：上 · 右 · 下 · 左，不一致的分量显示 "—" */
export function multiAnchorSummary(snapshots: readonly NodeSnapshot[]): string {
  if (snapshots.length === 0 || snapshots.every(s => !s.anchorState)) return "—"
  const rows = snapshots.map(s =>
    s.anchorState
      ? [
          anchorCanvasText(s.anchorState.top),
          anchorCanvasText(s.anchorState.right),
          anchorCanvasText(s.anchorState.bottom),
          anchorCanvasText(s.anchorState.left),
        ]
      : null
  )
  const merged = mergePartRows(rows)
  if (!merged) return "—"
  return merged.join(" · ")
}

/** 尺寸摘要（支持多选）：宽 × 高，各自一致则显示原值，不一致显示 "—"；两者都不同且无有效一致值时返回 "—" */
export function multiSizeSummary(snapshots: readonly NodeSnapshot[]): string {
  if (snapshots.length === 0 || snapshots.every(s => !s.sizeState)) return "—"
  const widths = snapshots.map(s => (s.sizeState ? sizeCanvasText(s.sizeState.width) : "—"))
  const heights = snapshots.map(s => (s.sizeState ? sizeCanvasText(s.sizeState.height) : "—"))
  const w = mergeSummaryValues(widths)
  const h = mergeSummaryValues(heights)
  if (w === "—" && h === "—" && snapshots.length > 1) return "—"
  return `${w} × ${h}`
}

/** 粘性摘要（支持多选）：偏移数字 / 关闭 / —，多选不一致时返回 "—" */
export function multiStickySummary(
  snapshots: readonly NodeSnapshot[],
  offLabel: string
): string {
  if (snapshots.length === 0) return "—"
  const values = snapshots.map(s => {
    const value = s.values.sticky ?? null
    if (value === null) return "—"
    if (value === "off") return offLabel
    const px = parseFloat(value)
    return Number.isNaN(px) ? value : String(Math.round(px))
  })
  return mergeSummaryValues(values)
}

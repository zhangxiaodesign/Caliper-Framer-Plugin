/**
 * 带分量标签的槽位格 —— 供 SizeControl、GridControl、AnchorControl 共用，
 * 消除三处重复的 `.grid-cell` + `.grid-cell-label` + `<SlotCell>` 骨架。
 */

import type { ReactNode } from "react"

export function LabeledSlotCell({
  slotKey,
  label,
  children,
}: {
  slotKey: string
  label: string
  children: ReactNode
}) {
  return (
    <div className="grid-cell" data-slot={slotKey}>
      <span className="grid-cell-label">{label}</span>
      {children}
    </div>
  )
}

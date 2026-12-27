import { IconLinkHoriz, IconLinkVert } from "./Icons.tsx"
import type { SlotLinkDirection } from "./slotLinkDirection.ts"

/** Gap axes and link icons share the same reserved position in every slot. */
export function CellMarker({ axis, linkDirection }: { axis?: string; linkDirection?: SlotLinkDirection }) {
  if (!axis && !linkDirection) return null
  return (
    <i className="cell-axis" aria-hidden="true">
      {linkDirection === "vertical" ? <IconLinkVert width={12} height={12} />
        : linkDirection === "horizontal" ? <IconLinkHoriz width={12} height={12} /> : axis}
    </i>
  )
}

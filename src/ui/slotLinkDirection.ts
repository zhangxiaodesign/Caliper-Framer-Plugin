import { ALL_SLOTS, type FusedProperty, type SlotRef } from "../core/cssValue.ts"
import { isLinked, type LinkGroups } from "../core/links.ts"

export type SlotLinkDirection = "horizontal" | "vertical"

/** Only stored pair links produce a marker; equal values do not imply a link. */
export function slotLinkDirection(links: LinkGroups, property: FusedProperty, slot: SlotRef<FusedProperty>): SlotLinkDirection | undefined {
  if (property !== "padding" || slot === ALL_SLOTS) return undefined
  if ((slot === "top" || slot === "bottom") && isLinked(links, property, ["top", "bottom"])) return "vertical"
  if ((slot === "left" || slot === "right") && isLinked(links, property, ["left", "right"])) return "horizontal"
  return undefined
}

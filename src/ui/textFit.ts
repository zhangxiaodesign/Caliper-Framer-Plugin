import { useLayoutEffect, useState, type RefObject } from "react"
import { truncateText } from "./truncateText.ts"

/**
 * ui-full-audit D1:截断方向不再可调,
 * 固定「保留末尾(截头留尾)」;Settings 里的开关与 prefs 的读写已移除。
 */
const RETENTION = "end" as const

/** Both names and numeric slot values use the same measured text layout. */
export function useHeadTruncated(text: string, elementRef: RefObject<HTMLElement | null>): string {
  const [display, setDisplay] = useState(text)
  useLayoutEffect(() => {
    const el = elementRef.current
    if (!el) return
    const canvas = document.createElement("canvas")
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const recompute = () => {
      const style = window.getComputedStyle(el)
      ctx.font = style.font
      const width = el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
      setDisplay(truncateText(text, width, value => ctx.measureText(value).width, RETENTION))
    }
    recompute()
    const observer = new ResizeObserver(recompute)
    observer.observe(el)
    const attributes = new MutationObserver(recompute)
    attributes.observe(el, { attributes: true, attributeFilter: ["class"] })
    return () => {
      observer.disconnect()
      attributes.disconnect()
    }
  }, [text, elementRef])
  return display
}

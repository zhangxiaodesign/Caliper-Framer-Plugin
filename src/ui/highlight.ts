/**
 * 引导高亮 —— 「Import JSON」/「Set values manually」跳页后,
 * 用蓝色描边圈住目标区块,用户有任何操作后 300ms 淡出。
 *
 * 用法(同源,不许各处写一份):
 * highlightRegion("io-box") → 圈住 Settings 的整个 .io-box
 * highlightRegion("layer-sections") → 圈住 Layer 页所有可改分区的外框
 *
 * 视觉:outline 2px tint + offset 2px,不改布局(不许用 border,会挤位移)。
 * 消失:任何 pointerdown / keydown 都取消,并带 300ms 淡出。
 */
const FADE_MS = 300
/** 淡出中不再重复触发 */
let active: HTMLElement | null = null
let fadeTimer: ReturnType<typeof setTimeout> | null = null
let boundDismiss: (() => void) | null = null

function clear() {
  if (fadeTimer) {
    clearTimeout(fadeTimer)
    fadeTimer = null
  }
  if (boundDismiss) {
    window.removeEventListener("pointerdown", boundDismiss, true)
    window.removeEventListener("keydown", boundDismiss, true)
    boundDismiss = null
  }
  if (active) {
    active.classList.remove("region-highlight-fade")
    active.classList.remove("region-highlight")
    active = null
  }
}

export function highlightRegion(selector: string): void {
  clear()
  const el = document.querySelector<HTMLElement>(`[data-highlight="${selector}"]`)
  if (!el) return
  // 目标不在视野里就白高亮了 —— 滚动必须在高亮之前或同帧。
  // block:"center" 让用户看清整块,顶到最上面反而容易被工具条盖住;
  // smooth 尊重 prefers-reduced-motion,命中时降级成 auto。
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  el.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" })
  active = el
  el.classList.add("region-highlight")

  const dismiss = () => {
    if (!active) return
    const node = active
    // 先触发淡出,300ms 后真正移除
    node.classList.add("region-highlight-fade")
    fadeTimer = setTimeout(() => {
      node.classList.remove("region-highlight-fade")
      node.classList.remove("region-highlight")
      if (active === node) active = null
      fadeTimer = null
    }, FADE_MS)
    if (boundDismiss) {
      window.removeEventListener("pointerdown", boundDismiss, true)
      window.removeEventListener("keydown", boundDismiss, true)
      boundDismiss = null
    }
  }
  boundDismiss = dismiss
  window.addEventListener("pointerdown", dismiss, true)
  window.addEventListener("keydown", dismiss, true)
}

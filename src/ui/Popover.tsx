/**
 * 弹层定位。
 *
 * ⚠️ **必须走 portal + `position: fixed`。**
 *
 * 之前用的是 `position: absolute` 挂在格子里,于是被两层东西夹击:
 * 1. 滚动容器 `.tf` 会裁掉超出的部分
 * 2. 插件窗口本身会裁掉超出的部分,而且**滚动插件也够不到** ——
 * 因为弹层是绝对定位的,不参与文档流,滚动条不会为它延长
 *
 * 挂到 body 上、用视口坐标定位就都绕开了。位置每次打开时量一遍:
 * 下方放不下就朝上翻,右边放不下就贴右,再不够就压缩最大高度并允许内部滚动。
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { createPortal } from "react-dom"

/** 弹层和触发元素之间留的缝 */
const GAP = 3
/** 离窗口边缘至少留这么多,免得贴死 */
const MARGIN = 6

export interface PopoverProps {
  /** 触发元素 —— 用它的位置算弹层放哪 */
  anchor: RefObject<HTMLElement | null>
  onClose: () => void
  children: ReactNode
  className?: string
}

export function Popover({ anchor, onClose, children, className = "" }: PopoverProps) {
  const panel = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<React.CSSProperties>({
    // 量出来之前先藏着,避免在错误的位置闪一帧
    visibility: "hidden",
    position: "fixed",
    top: 0,
    left: 0,
  })
  const [arrowStyle, setArrowStyle] = useState<React.CSSProperties>({
    visibility: "hidden",
    position: "fixed",
  })

  useLayoutEffect(() => {
    const trigger = anchor.current
    const box = panel.current
    if (!trigger || !box) return

    const rect = trigger.getBoundingClientRect()
    const size = box.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight

    const spaceBelow = vh - rect.bottom - GAP - MARGIN
    const spaceAbove = rect.top - GAP - MARGIN
    // 下面放不下、而且上面更宽敞 → 朝上翻
    const flipUp = size.height > spaceBelow && spaceAbove > spaceBelow

    const sideHeight = Math.max(0, flipUp ? spaceAbove : spaceBelow)
    const options = box.querySelector<HTMLElement>(":scope > .picker-options")
    // Keep the fixed header/footer visible even if neither side of the anchor fits.
    const requiredHeight = options ? size.height - options.getBoundingClientRect().height + 28 : 0
    const maxHeight = requiredHeight > sideHeight ? Math.max(0, vh - MARGIN * 2) : sideHeight
    const height = Math.min(size.height, maxHeight)
    const preferredTop = flipUp ? rect.top - GAP - height : rect.bottom + GAP
    const top = Math.max(MARGIN, Math.min(preferredTop, vh - MARGIN - height))

    // 左对齐放不下就贴右;还放不下就顶到左边界
    let left = rect.left
    if (left + size.width > vw - MARGIN) left = rect.right - size.width
    if (left < MARGIN) left = MARGIN

    setStyle({
      position: "fixed",
      top,
      left,
      maxHeight,
      maxWidth: vw - MARGIN * 2,
      visibility: "visible",
    })

    // 箭头：12px 旋转方块骑在浮层边缘,成为面板的一部分(底色+描边见 App.css)
    const arrowSize = 12
    const arrowLeft = rect.left + rect.width / 2 - arrowSize / 2
    const arrowTop = flipUp ? top + height - arrowSize / 2 : top - arrowSize / 2
    setArrowStyle({
      position: "fixed",
      left: arrowLeft,
      top: arrowTop,
      visibility: "visible",
      transform: flipUp ? "rotate(225deg)" : "rotate(45deg)",
    })
  }, [anchor])

  useLayoutEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (panel.current?.contains(target)) return
      if (anchor.current?.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    // 插件窗口本身被拖动改变大小时,已经量好的位置就作废了
    const onResize = () => onClose()

    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    window.addEventListener("resize", onResize)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
      window.removeEventListener("resize", onResize)
    }
  }, [anchor, onClose])

  /**
   * 浮层打开期间锁住外部滚轮(2026-12-22 author:底下内容被划走,箭头指空)。
   * 浮层自己的候选列表照常滚(panel 内不拦);外部一律 preventDefault ——
   * 面板体和画布都不动,来源格和箭头保持对齐。卸载即解锁,崩溃/热更新不留锁。
   */
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (panel.current?.contains(e.target as Node)) return
      e.preventDefault()
    }
    document.addEventListener("wheel", onWheel, { capture: true, passive: false })
    return () => document.removeEventListener("wheel", onWheel, { capture: true })
  }, [])

  return createPortal(
    <>
      <div
        ref={panel}
        className={`popover ${className}`}
        style={style}
      >
        {children}
      </div>
      {/* 箭头指示：指向触发元素 */}
      <div
        className="popover-arrow"
        style={arrowStyle}
        aria-hidden="true"
      />
    </>,
    document.body
  )
}

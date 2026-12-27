/**
 * 下半屏分屏面板 —— 审计结果这类「一大坨、要对照着看」的内容放这里,
 * 不塞进主列表末尾(否则得一路滚到底才看得见)。
 *
 * 分隔条可拖动改高度,再点一次触发按钮收起。
 *
 * 审计抽屉与 CoverageDrawer 共用的「抽屉外壳」就是这一份。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { useI18n } from "./useI18n.ts"
import { IconRefresh } from "./Icons.tsx"
import { nextSplitHeight } from "./splitPaneHeight.ts"

export function SplitPane({
  title,
  children,
  onRefresh,
  busy,
  outdated = false,
  onHeightChange,
}: {
  title: string
  children: ReactNode
  /** 重新扫描。收起由触发按钮负责(它的箭头已经表达了开合状态) */
  onRefresh?: () => void
  busy?: boolean
  /** refresh 三态:数据新鲜 = tertiary 灰;检测到画布编辑 = 主文本色 + Outdated */
  outdated?: boolean
  /** ui-full-audit D2:高度变化时上报 —— App 层靠它把保留的底部横幅抬到抽屉上沿之上 */
  onHeightChange?: (height: number) => void
}) {
  const { t } = useI18n()
  const [height, setHeight] = useState(220)
  useEffect(() => {
    onHeightChange?.(height)
  }, [height, onHeightChange])
  const drag = useRef<{ pointerId: number; startClientY: number; startHeight: number } | null>(null)

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    drag.current = { pointerId: e.pointerId, startClientY: e.clientY, startHeight: height }
    // 捕获指针,拖出面板范围也不丢事件;必须用 currentTarget —— target 可能是手柄里的子元素
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [height])

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.pointerId) return
      setHeight(nextSplitHeight(d.startHeight, d.startClientY, e.clientY, window.innerHeight))
    }
    const endDrag = (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.pointerId) return
      drag.current = null
      const target = e.target as HTMLElement | null
      if (target?.hasPointerCapture?.(e.pointerId)) {
        target.releasePointerCapture(e.pointerId)
      }
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", endDrag)
    window.addEventListener("pointercancel", endDrag)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", endDrag)
      window.removeEventListener("pointercancel", endDrag)
    }
  }, [])

  return (
    <aside className="split-pane" style={{ height }}>
      <div
        className="split-handle"
        onPointerDown={onPointerDown}
        role="separator"
        aria-orientation="horizontal"
        title={t("audit.dragHint")}
      />
      <header className="split-head">
        <span className="split-title">{title}</span>
        {onRefresh && (
          <button
            className={`split-refresh ${outdated ? "outdated" : ""}`}
            onClick={onRefresh}
            disabled={busy}
            // 不再挂 aria-label —— 有 title 时 aria-label 会覆盖 title,
            // 让读屏用户拿到的信息比看得见的人更少;tooltip 跟着 outdated 状态走。
            title={t(outdated ? "audit.refreshHintOutdated" : "audit.refreshHint")}
          >
            {/* ui-full-audit P1-B:渲染尺寸从奇数 13×13 改为 14×14,和全插件图标同尺 */}
            <IconRefresh width={14} height={14} />
            {outdated && <span className="split-outdated">{t("audit.outdated")}</span>}
          </button>
        )}
      </header>
      <div className="split-body">{children}</div>
    </aside>
  )
}

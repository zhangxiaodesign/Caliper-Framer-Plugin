/**
 * 小条模式:面板缩成一条常驻,Agent 的改动随到随合。
 *
 * 一行:左边状态(出错 > 待写入 > 刚应用 > 已同步),右边「展开」图标。
 * 整条就是一个按钮 —— 点哪儿都展开回完整面板。状态选择在 stripStatus.ts(纯函数),这里只管翻译和排版。
 *
 * 尺寸失效兜底:用户手动拖过窗口后 showUI 的尺寸不再生效(11-09 探针),
 * 小条可能待在一个大窗口里 —— 布局按「只占一行、顶部对齐」写(见 App.css 的 .strip-panel)。
 */

import { useEffect, useState } from "react"

import { IconExpand, IconWarning } from "./Icons.tsx"
import { STRIP_APPLIED_MS, stripStatusFor, type StatusLike } from "./stripStatus.ts"
import { useI18n } from "./useI18n.ts"

export interface StripBarProps {
  /** 完整面板那一条状态消息 —— 出错时小条复用它 */
  status: StatusLike | null
  /** 账本里还有多少条待合流 */
  waiting: number
  /** 最近一次真正写进去的条数与时间 */
  applied: { n: number; at: number } | null
  onExpand: () => void
}

export function StripBar({ status, waiting, applied, onExpand }: StripBarProps) {
  const { t } = useI18n()
  // 「刚应用」只显示 4 秒 —— 到点主动重渲染一次,不靠轮询
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!applied) return
    const left = STRIP_APPLIED_MS - (Date.now() - applied.at)
    if (left <= 0) return
    const timer = setTimeout(() => setTick(n => n + 1), left + 20)
    return () => clearTimeout(timer)
  }, [applied])

  const state = stripStatusFor({ status, waiting, applied, now: Date.now() })

  return (
    <button
      type="button"
      className={`strip${state.kind === "error" ? " error" : ""}`}
      onClick={onExpand}
      title={t("strip.expand")}
    >
      {state.kind === "error" && <IconWarning width={12} height={12} />}
      <span className="strip-text">
        {state.kind === "error"
          ? t(state.key, state.vars)
          : state.kind === "waiting"
            ? t("strip.waiting", { n: state.n })
            : state.kind === "applied"
              ? t("status.agentBindingsApplied", { n: state.n })
              : t("strip.inSync")}
      </span>
      <IconExpand className="strip-expand" width={14} height={14} />
    </button>
  )
}

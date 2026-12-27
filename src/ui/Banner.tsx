/**
 * 共享提示横幅 —— 统一权限提示、Library 孤儿/异常警告与普通警示横幅的
 * 图标对齐、间距与按钮布局。
 */

import type { ReactNode } from "react"

export type BannerTone = "info" | "warn"
export type BannerLayout = "inline" | "stacked"

export function Banner({
  tone = "warn",
  layout = "inline",
  icon,
  action,
  className = "",
  role,
  children,
}: {
  tone?: BannerTone
  layout?: BannerLayout
  icon?: ReactNode
  action?: ReactNode
  className?: string
  role?: "status" | "alert"
  children: ReactNode
}) {
  const cls = [
    "banner",
    tone === "warn" ? "warn" : "info",
    layout === "stacked" ? "banner-stacked" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <div className={cls} role={role}>
      <div className="banner-message">
        {icon}
        <span>{children}</span>
      </div>
      {action != null && <div className="banner-action">{action}</div>}
    </div>
  )
}

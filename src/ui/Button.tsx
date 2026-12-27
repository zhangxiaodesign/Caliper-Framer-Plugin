/**
 * 共享按钮 primitive —— 组件层统一的唯一下沉点。
 *
 * 背景:项目此前没有统一按钮件。普通 secondary / neutral 按钮靠 framer.css 原生样式
 * + `.tf button` 的统一 hover;作者卡却是五颗自绘的 `<a class="about-link">`,
 * hover 改描边而不是背景色 —— 和全项目「hover 变背景」的语言不一致。
 *
 * 这里把 neutral 按钮面收敛成唯一实现 `.btn-ghost`(见 App.css),并让 primitive
 * 同时支持 `<button>` 与 `<a>`(给了 `href` 就渲染链接),这样链接按钮也能继承
 * 同一套 hover / active / focus / theme 行为,不必在业务侧再造一套。
 *
 * 尺寸 / 排布(高度、内边距、图标间距)仍由调用方的 `className` 决定 —— 本组件
 * 只负责按钮「面」与交互语言,不锁死尺寸。
 *
 * 无障碍:`label` 同时写进 `title` 与 `aria-label` —— 两者内容必须一致(tooltip
 * 闸门 #2),不如由 primitive 保证同源,而不是让每个调用方各自拼一遍。
 */

import type { MouseEvent, ReactNode } from "react"

export type ButtonVariant = "ghost" | "primary" | "danger" | "link" | "icon"

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  ghost: "btn-ghost",
  primary: "framer-button-primary",
  danger: "danger",
  link: "link",
  icon: "btn-icon",
}

export interface ButtonProps {
  /** 语义变体:ghost / primary / danger / link / icon */
  variant?: ButtonVariant
  /** 给了 href → 渲染 `<a>`(外链 / 链接语义);否则 `<button>` */
  href?: string
  target?: string
  rel?: string
  /** 无障碍名称 / tooltip 文案(同一值写进 title 与 aria-label) */
  label?: string
  /** 仅用于 tooltip 的补充说明(不覆盖无障碍文字标签) */
  title?: string
  /** 禁用原因提示 —— 按 自动外包 <span> 承载 tooltip */
  disabledHint?: string
  onClick?: (e: MouseEvent<HTMLElement>) => void
  onMouseDown?: (e: MouseEvent<HTMLElement>) => void
  disabled?: boolean
  /** 尺寸 / 排布等附加 class(如作者的 `about-link icon-only`) */
  className?: string
  children: ReactNode
}

export function Button({
  variant = "ghost",
  href,
  target,
  rel,
  label,
  title,
  disabledHint,
  onClick,
  onMouseDown,
  disabled = false,
  className,
  children,
}: ButtonProps) {
  const cls = [VARIANT_CLASS[variant], className].filter(Boolean).join(" ")

  if (href !== undefined) {
    return (
      <a
        className={cls}
        href={href}
        target={target}
        rel={rel}
        title={label}
        aria-label={label}
        onClick={onClick}
        onMouseDown={onMouseDown}
      >
        {children}
      </a>
    )
  }

  const resolvedTitle = title ?? label
  const btn =
    label !== undefined ? (
      <button
        className={cls}
        type="button"
        disabled={disabled}
        title={label}
        aria-label={label}
        onClick={onClick}
        onMouseDown={onMouseDown}
      >
        {children}
      </button>
    ) : (
      <button
        className={cls}
        type="button"
        disabled={disabled}
        title={disabled && disabledHint ? undefined : resolvedTitle}
        onClick={onClick}
        onMouseDown={onMouseDown}
      >
        {children}
      </button>
    )

  if (disabled && disabledHint) {
    return (
      <span className="btn-disabled-wrap" title={disabledHint}>
        {btn}
      </span>
    )
  }
  return btn
}

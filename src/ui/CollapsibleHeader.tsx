/**
 * 列表折叠头三套实现合并成**一个组件**。
 *
 * Layer 分区头 · Preset 行头/属性头 · Library 与审计分组头共用这一个
 * (操作规范 —— 不许各写一份;连 framer.css 底色 / user-select 的
 * 逐个列举名单都收敛成 .collapsible-header 一条)。
 *
 * 🔴 四条约束(任务书 ):
 * 1. 三处视觉差异(字号 / 行高 / 颜色 / 间距)用 variant 表达,**不许压成一样**
 * 2. as="summary" 保留 <details>/<summary> 原生语义 —— Library / 审计分组
 * 靠它记开合,不降级成 button 自己管状态
 * 3. user-select:none + 深色无底色收敛成一个类名
 * 4. 行为不变 —— 折叠记忆、点击热区、键盘可达性照旧
 */
import type { ReactNode } from "react"

import { IconArrowRight } from "./Icons.tsx"

export type CollapsibleHeaderVariant =
  | "layer" // Layer 分区头 —— 12px,比 Library 分组头大一号
  | "preset-row" // Preset 行头
  | "preset-property" // Preset 属性头
  | "lib-group" // Library 分组头 —— <details>/<summary>
  | "audit-group" // Coverage 属性分组 —— 复用 lib-group 结构,用独立 variant 表达层级
  | "lib-variable" // Library variable 行头—— summary 形制复用 lib-group,
  // 标题 = 名字 + (n),摘要 = 右侧值列
  | "things" // Settings 「Things worth knowing」折叠头
  | "audit-entry" // Coverage 审计散值条目展开头(统一 12px 箭头)

const HEAD_CLASS: Record<CollapsibleHeaderVariant, string> = {
  layer: "layer-section-toggle",
  "preset-row": "preset-row-head",
  "preset-property": "preset-property-head",
  "lib-group": "lib-group-summary",
  "audit-group": "lib-group-summary audit-group-summary",
  "lib-variable": "lib-group-summary",
  things: "things-summary",
  "audit-entry": "audit-expander",
}

const TITLE_CLASS: Record<CollapsibleHeaderVariant, string> = {
  layer: "layer-section-title",
  "preset-row": "preset-row-name",
  "preset-property": "preset-property-label",
  "lib-group": "lib-group-title",
  "audit-group": "lib-group-title audit-group-title",
  "lib-variable": "variable-name-line",
  things: "things-title",
  "audit-entry": "audit-entry-title",
}

const SUMMARY_CLASS: Record<CollapsibleHeaderVariant, string> = {
  layer: "layer-section-summary",
  "preset-row": "preset-row-summary",
  "preset-property": "preset-property-summary",
  "lib-group": "",
  "audit-group": "",
  "lib-variable": "variable-value",
  things: "",
  "audit-entry": "",
}

export function CollapsibleHeader({
  as,
  variant,
  open,
  onToggle,
  title,
  summary,
  summaryTitle,
  right,
  className = "",
}: {
  as: "button" | "summary"
  variant: CollapsibleHeaderVariant
  /** summary 变体由 <details> 的 open 状态驱动,传 false 即可(CSS 负责旋转) */
  open: boolean
  onToggle?: () => void
  title: ReactNode
  /** 右侧摘要,可选 */
  summary?: ReactNode
  /** 摘要被 ellipsis 截断时悬停看到的全文,可选 */
  summaryTitle?: string
  /** 右侧控件(All/Sides、联动芯片…),可选 */
  right?: ReactNode
  className?: string
}) {
  const headClass = `${HEAD_CLASS[variant]} collapsible-header ${className}`.trim()
  const summaryClass = SUMMARY_CLASS[variant]
  const content = (
    <>
      <span className={`tri ${open ? "open" : ""}`} aria-hidden="true">
        <IconArrowRight width={12} height={12} />
      </span>
      <span className={TITLE_CLASS[variant]}>{title}</span>
      {summary != null && summaryClass !== "" && (
        <span className={summaryClass} title={summaryTitle}>
          {summary}
        </span>
      )}
      {right != null && <span className="collapsible-header-right">{right}</span>}
    </>
  )

  if (as === "summary") {
    // summary 变体补 onToggle 透传 —— Library 的 <details> 受控时,
    // 展开态由 <details> 的 onToggle 记录(详情见调用方);这里把回调透传给
    // <summary> 供需要时使用。注意受控 <details> 的真相源是 details 的
    // onToggle(e.currentTarget.open),不要在 summary 上做「点一下取反」——
    // 那会和浏览器原生 toggle 撞成双击效果。
    return <summary className={headClass} onClick={onToggle}>{content}</summary>
  }

  return (
    <button type="button" className={headClass} onClick={onToggle} aria-expanded={open}>
      {content}
    </button>
  )
}

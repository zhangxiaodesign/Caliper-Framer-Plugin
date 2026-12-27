/**
 * 3.6(1):格子 picker 顶部的固定状态条。
 *
 * 两种状态共用**同一个组件**(操作规范 —— 不许各写一份):
 * - 绑定的 variable 已删除(unresolved)→ 一条出口(保留数值 / 解绑)
 * - 值和 variable 对不上(modified,方案 B)→ 两个出口
 * (Revert to variable / Update variable to {value}),**两个按钮的容器也共用**。
 *
 * 状态标题行 + 动作按钮由调用方传入;按钮里需要保焦(防 blur 关弹层)的
 * 调用方(SlotCell 有数值输入框)自己包 onMouseDown={keepFocus}。
 */
import type { ReactNode } from "react"

export function UnresolvedBanner({
  title,
  actions,
}: {
  /** 状态标题行 —— 警示图标由调用方用 IconWarning 拼进来(图标铁律:不用文字 ⚠) */
  title: ReactNode
  /** 出口按钮(一个或两个)。两个按钮并排共用同一个容器。 */
  actions: ReactNode
}) {
  return (
    <>
      <div className="picker-drift unresolved">{title}</div>
      <div className="picker-banner-actions">{actions}</div>
    </>
  )
}

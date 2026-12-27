/**
 * 确认弹窗 —— Sync site、删除交互、撞名对话共用同一份,
 * 不许各处写一个长得像的。
 * 支持 0..N 个复选框(删除交互有「解绑并保留数值」+「不再提示」两个)。
 *
 * 新增可选 secondary(第二个主操作)。撞名对话用它给
 * `Create as new`(主位、拿焦点)/ `Reconnect them`(次位)两个动作;
 * 🔴 破坏性的 Reconnect 必须放次位,回车默认落在安全的 Create as new。
 *
 * 破坏性动作不能是回车就中的那个 —— `ConfirmDialog` 自己贯彻这条:
 * - 动作数组 `actions`
 * - `kind: "danger"` 的动作用 `.danger` 样式,/的 Replace / Delete 用它
 * - `cancelDefault` 时焦点给 Cancel(安全默认),否则给第一个主动作
 * - a11y 四项:role=dialog + aria-modal 已有;补 aria-labelledby / aria-describedby、
 * 焦点圈定(Tab 不跑出弹窗)、关闭后焦点回到触发它的按钮
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"

import { useI18n } from "./useI18n.ts"

export interface ConfirmDialogCheck {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}

export interface DialogAction {
  label: string
  /** primary = 蓝色主按钮(默认);secondary = 次级;danger = 红色警示 */
  kind?: "primary" | "secondary" | "danger"
  onClick: () => void
  /** 只读等状态下动作被禁用 —— 禁用仍可见,用 title 说明(不许隐藏) */
  disabled?: boolean
  /** 禁用原因 / 怎样才能启用(禁用态 tooltip 规矩) */
  title?: string
}

function actionClass(kind?: "primary" | "secondary" | "danger"): string {
  if (kind === "danger") return "btn-center dialog-action danger"
  if (kind === "secondary") return "btn-center dialog-action"
  return "framer-button-primary btn-center dialog-action"
}

export function ConfirmDialog({
  title,
  body,
  actions,
  checks = [],
  onCancel,
  cancelDefault = false,
}: {
  title: string
  body: string
  /** 动作数组 */
  actions: DialogAction[]
  checks?: ConfirmDialogCheck[]
  onCancel: () => void
  /** 安全默认:焦点给 Cancel。破坏性弹窗与生成类弹窗用 */
  cancelDefault?: boolean
}) {
  const { t } = useI18n()
  const uid = useId()
  const titleId = `dialog-title-${uid}`
  const bodyId = `dialog-body-${uid}`
  const overlayRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  /** 打开弹窗前焦点在哪个元素上 —— 关闭后把它还回去(触发它的按钮) */
  const restoreRef = useRef<HTMLElement | null>(null)
  /** 三个按钮横排放不下 → 整组竖排(FILL 宽)。用实际布局量,
      不写死断点:任何一个按钮换行(offsetTop 变大)就切竖排。 */
  const [stacked, setStacked] = useState(false)

  useLayoutEffect(() => {
    const el = actionsRef.current
    if (!el) return
    const buttons = Array.from(el.querySelectorAll<HTMLElement>("button"))
    if (buttons.length < 2) {
      setStacked(false)
      return
    }
    const firstTop = buttons[0].offsetTop
    setStacked(buttons.some(b => b.offsetTop > firstTop + 1))
  }, [actions.length, checks.length])

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null
    const root = overlayRef.current
    if (root) {
      const target = cancelDefault
        ? root.querySelector<HTMLElement>(".dialog-cancel")
        : root.querySelector<HTMLElement>(".dialog-action")
      target?.focus()
    }
    return () => {
      restoreRef.current?.focus?.()
    }
  }, [cancelDefault])

  /** 焦点圈定:Tab 只在弹窗内循环,不跑出去 */
  const trapFocus = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
      return
    }
    if (e.key !== "Tab") return
    const root = overlayRef.current
    if (!root) return
    const focusables = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      )
    ).filter(el => !el.hasAttribute("disabled") && el.offsetParent !== null)
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement
    if (e.shiftKey) {
      if (active === first || !root.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last || !root.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="dialog-overlay" ref={overlayRef} onKeyDown={trapFocus}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <h4 id={titleId}>{title}</h4>
        <p id={bodyId}>{body}</p>
        {checks.map((c, i) => (
          <label key={i} className="check-row">
            <input
              className="check-input"
              type="checkbox"
              checked={c.checked}
              onChange={e => c.onChange(e.target.checked)}
            />
            <span>{c.label}</span>
          </label>
        ))}
        <div className={`dialog-actions${stacked ? " stacked" : ""}`} ref={actionsRef}>
          {actions.map((a, i) => (
            <button
              key={i}
              className={actionClass(a.kind)}
              onClick={a.onClick}
              disabled={a.disabled}
              title={a.title}
            >
              {a.label}
            </button>
          ))}
          <button className="btn-center dialog-cancel" onClick={onCancel}>
            {t("common.cancel")}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Shared confirmation for removing bindings in both Layer and Preset pickers. */
export function UnbindConfirmDialog({ onConfirm, onCancel, disabled = false }: {
  onConfirm: () => void
  onCancel: () => void
  disabled?: boolean
}) {
  const { t } = useI18n()
  return (
    <ConfirmDialog
      title={t("picker.unbindAction")}
      body={t("picker.unbindConfirmBody")}
      cancelDefault
      onCancel={onCancel}
      actions={[{ label: t("picker.unbindAction"), kind: "danger", disabled, onClick: onConfirm }]}
    />
  )
}

/** One clear-value confirmation shared by the library and picker editor. */
export function ClearValueConfirmDialog({ name, breakpointName, onConfirm, onCancel, disabled = false, disabledTitle }: {
  name: string
  breakpointName: string
  onConfirm: () => void
  onCancel: () => void
  disabled?: boolean
  disabledTitle?: string
}) {
  const { t } = useI18n()
  return (
    <ConfirmDialog
      title={t("variable.clearTitle", { name, bp: breakpointName })}
      body={t("variable.clearValueHint")}
      cancelDefault
      onCancel={onCancel}
      actions={[{ label: t("variable.clearValue"), kind: "danger", disabled, title: disabledTitle, onClick: onConfirm }]}
    />
  )
}

/**
 * 库界面顶部刻度栏(规格 之二「库界面」「刻度规则可选」)。
 *
 * 一行标题(有规则显示 `刻度 · 4 × 倍数`,没有显示 `刻度 · 未设置`),整行可点开合;
 * 展开后是「基准」数字输入 + 倍数表格(倍数 · 像素 · 引用数)+ 一行灰字说明。
 *
 * 只负责呈现与确认,真正改库 / 改画布在 useCaliper 的 `setScaleBase`(复用现有
 * 写库与同步路径)。展开态记进现有视图记忆,和分类折叠同一机制。
 */

import { useEffect, useState } from "react"

import { suggestScaleBase } from "../core/scaleSuggest.ts"
import type { DesignVariable, ScaleRule } from "../core/types.ts"
import { CollapsibleHeader } from "./CollapsibleHeader.tsx"
import { ConfirmDialog } from "./ConfirmDialog.tsx"
import {
  scaleConfirmBody,
  scaleImpact,
  scaleTableRows,
  variablesUsingScale,
} from "./scaleView.ts"
import { useI18n } from "./useI18n.ts"

/** 视图记忆里刻度栏的键 —— 和分类 / Unused 同一套,默认收起 */
export const SCALE_VIEW_KEY = "scale"

export function ScaleBar({
  variables,
  scale,
  counts,
  ensureCounts,
  disabled = false,
  readOnlyTitle = null,
  viewOpen,
  onToggleView,
  onSetBase,
  onJumpToVariable,
}: {
  variables: readonly DesignVariable[]
  /** 文档里的刻度规则;undefined = 还没设置 */
  scale?: ScaleRule | undefined
  /** App 层现成的 uses 预估(每个 variable 占几个逻辑图层);null = 还没算出来 */
  counts: ReadonlyMap<string, number> | null
  /** counts 还没算出来时补算一次(调用方给,本组件不直连 services) */
  ensureCounts?: () => Promise<ReadonlyMap<string, number> | null>
  /** 只读 / 没权限时输入框禁用,表格照常可跳 */
  disabled?: boolean
  readOnlyTitle?: string | null
  viewOpen: Record<string, boolean>
  onToggleView: (key: string, value: boolean) => void
  /** 改基准 —— 写库 + 走现有同步路径更新画布;返回是否真的写成 */
  onSetBase: (base: number) => Promise<boolean>
  /** 点引用数跳到第一个引用它的 variable */
  onJumpToVariable: (variable: DesignVariable) => void
}) {
  const { t, lang } = useI18n()
  const base = typeof scale?.base === "number" && Number.isFinite(scale.base) ? scale.base : null
  const open = viewOpen[SCALE_VIEW_KEY] ?? false

  // 数字输入的受控草稿 —— 基准从外部变了(同步 / 撤销)就跟着走
  const [draft, setDraft] = useState(base === null ? "" : String(base))
  useEffect(() => {
    setDraft(base === null ? "" : String(base))
  }, [base])

  /** 有引用时要先给人看影响 —— 确认后才改 */
  const [pending, setPending] = useState<{ base: number; n: number; m: number } | null>(null)

  const rows = scaleTableRows(variables, scale ?? null)

  // 还没设规则、库里又算得出推荐时才给建议。已设规则时界面一字不变。
  // 建议只进 placeholder 和那行灰字——**不预填 value**:输入框失焦就提交,
  // 预填会让人点开再点走就被设了基准,和「可采用,也可保留纯数字」相反。
  const suggestion = base === null ? suggestScaleBase(variables).recommended : null
  const suggestionText =
    suggestion === null
      ? null
      : t("lib.scale.suggest", {
          base: suggestion.base,
          covered: suggestion.covered,
          total: suggestion.total,
          percent: Math.round(suggestion.ratio * 100),
        })

  const commitDraft = async () => {
    const text = draft.trim()
    const parsed = Number(text)
    // 正整数;空 / 0 / 小数 / 非数字都不提交,退回当前值
    if (text === "" || !Number.isInteger(parsed) || parsed < 1) {
      setDraft(base === null ? "" : String(base))
      return
    }
    if (parsed === base) {
      setDraft(String(parsed))
      return
    }

    const affected = variablesUsingScale(variables)
    if (affected.length > 0) {
      // counts 还没算出来时当场补算一次,确认框里的图层数才有据
      let map = counts
      if (!map && ensureCounts) {
        try {
          map = await ensureCounts()
        } catch {
          map = null
        }
      }
      const impact = scaleImpact(variables, map)
      setPending({ base: parsed, n: impact.variables, m: impact.layers })
      return
    }

    const applied = await onSetBase(parsed)
    setDraft(applied ? String(parsed) : base === null ? "" : String(base))
  }

  return (
    <details
      className="lib-group lib-scale"
      open={open}
      onToggle={e => onToggleView(SCALE_VIEW_KEY, e.currentTarget.open)}
    >
      <CollapsibleHeader
        as="summary"
        variant="lib-group"
        open={false}
        title={base === null ? t("lib.scale.none") : t("lib.scale.title", { base })}
      />

      <div className="lib-scale-body">
        <label className="lib-scale-base">
          <span className="lib-scale-label">{t("lib.scale.base")}</span>
          <input
            className="variable-value-input lib-scale-input"
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={draft}
            placeholder={suggestion === null ? undefined : String(suggestion.base)}
            disabled={disabled}
            title={readOnlyTitle ?? undefined}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => void commitDraft()}
            onKeyDown={e => {
              if (e.key !== "Enter") return
              e.preventDefault()
              void commitDraft()
            }}
          />
        </label>

        {rows.length === 0 ? (
          <p className="lib-scale-empty">{suggestionText ?? t("lib.scale.empty")}</p>
        ) : (
          <table className="lib-scale-table">
            <thead>
              <tr>
                <th>{t("lib.scale.colStep")}</th>
                <th>{t("lib.scale.colPx")}</th>
                <th>{t("lib.scale.colUsedBy")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.step}>
                  <td>×{row.step}</td>
                  <td>{row.px === null ? "—" : row.px}</td>
                  <td>
                    <button
                      type="button"
                      className="link lib-scale-count"
                      onClick={() => onJumpToVariable(row.firstVariable)}
                    >
                      {row.count}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <p className="lib-scale-hint">{t("lib.scale.convertHint")}</p>
      </div>

      {pending && (
        <ConfirmDialog
          title={t("lib.scale.title", { base: pending.base })}
          body={scaleConfirmBody(lang, pending.n, pending.m)}
          actions={[
            {
              label: t("lib.scale.confirmAction"),
              onClick: () => {
                const next = pending.base
                setPending(null)
                // 没写成(没权限 / 体积闸门拒绝)就把草稿退回真实基准,不给假象
                void onSetBase(next).then(applied => {
                  if (!applied) setDraft(base === null ? "" : String(base))
                })
              },
            },
          ]}
          onCancel={() => setPending(null)}
        />
      )}
    </details>
  )
}

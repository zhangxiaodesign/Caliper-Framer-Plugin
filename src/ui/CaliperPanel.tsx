/**
 * 主面板内容区(不含常驻底栏 —— 底栏在 App 层,所有标签页共享)。
 *
 * 顶层标签: Layer / Library / Settings(见 App.tsx)
 * Library 内部再分:Variables / Presets(本文件 LibraryZone)
 */

import { expandThroughLinks } from "../core/links.ts"
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react"

import { widestFirst, selectionBreakpoint } from "../core/breakpoints.ts"
import {
  ALL_SLOTS,
  SLOTS,
  expand,
  oppositeSlot,
  type FusedProperty,
  type Slot,
  type SlotRef,
} from "../core/cssValue.ts"
import {
  describePreset,
  hasCapturableContent,
  linkPresetSlots,
  presetDriftSlots,
  presetCurrentMode,
  removePresetProperty,
  restorePresetProperty,
  setSlotValues,
  setSlots,
  switchPresetMode,
  unbindSlotsPreservingValues,
  type Preset,
} from "../core/presets.ts"
import {
  ANY_BREAKPOINT,
  NAME_MAX,
  isExprValue,
  isVariableBinding,
  pickVariableValueAt,
  type Binding,
  type CaliperDocument,
  type DesignVariable,
  type LogicalBreakpoint,
  type VariableCategory,
  type VariableValue,
} from "../core/types.ts"
import { parseExpression, formatExpression, nearestScaleStep, variablesReferencing } from "../core/expression.ts"
import {
  expressionInputFromValue,
  isExpressionText,
  matchScaleSteps,
  pendingScaleQuery,
  replaceText,
  startExpressionFrom,
} from "../core/exprInput.ts"
import { useExpressionInput } from "./useExpressionInput.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "../core/valueModel.ts"
import { missedChange, recommendVariable, summaryValuePart } from "../core/specCheck.ts"
import {
  CATEGORY_ORDER,
  autoNameRank,
  categoryToggleWrites,
  groupVariables,
  namespaceOf,
  type VariableCategoryGroup,
  type VariableGroupBy,
  type VariableSortBy,
} from "../core/variableGrouping.ts"
import { migrateGroupViewMemory, type GroupRenameErrorCode } from "../core/groupRename.ts"
import type { NodeSnapshot } from "../adapters/framerAdapter.ts"
import type { CurrentValues } from "../core/sync.ts"
import type { AuditEntry, AuditResult, CoverageReadResult } from "../services/auditService.ts"
import { coverageDisplay } from "./coverageDisplay.ts"
import { expressionErrorText } from "./expressionMessages.ts"
import {
  countPresetUsageOnPage,
  countUsageOnPage,
} from "../services/syncEngine.ts"
import { PresetPropertySection } from "./PresetEditor.tsx"
import { NameLimitHint } from "./NameLimitHint.tsx"
import { isNameTooLong } from "./nameLimit.ts"
import { findRetiredById } from "../core/idgen.ts"
import { formatPropertyRead } from "./propertyRead.ts"
import {
  mergePartRows,
  multiAnchorSummary,
  multiGridSummary,
  multiSizeSummary,
  multiStickySummary,
} from "./sectionSummary.ts"
import { variableValueColumn } from "./variableValueSummary.ts"
import { decideValueWrite, writeKeyForBreakpoint } from "./breakpointValueWrite.ts"
import { BoxControl, LinkChips, ModeSeg } from "./BoxControl.tsx"
import { ClearValueConfirmDialog, ConfirmDialog } from "./ConfirmDialog.tsx"
import { highlightRegion } from "./highlight.ts"
import { CollapsibleHeader } from "./CollapsibleHeader.tsx"
import { Banner } from "./Banner.tsx"
import { Button } from "./Button.tsx"
import { SegmentedControl } from "./SegmentedControl.tsx"
import { BreakpointLabel } from "./breakpointValues.tsx"
import { VariablePickerList } from "./VariablePickerList.tsx"
import { IconAdd, IconArrowDown, IconArrowRight, IconClose, IconDelete, IconDone, IconMyLocation, IconRemove, IconSearch, IconSort, IconStar, IconWarning } from "./Icons.tsx"
import { Popover } from "./Popover.tsx"
import { presetSummary } from "./presetSummary.ts"
import { readOnlyTitleKey } from "./readOnlyTitle.ts"
import { ScaleBar } from "./ScaleBar.tsx"
import { StickyControl } from "./StickyControl.tsx"
import { stickyCategoryVariables, stickySingleColumnRisk } from "../core/sticky.ts"
import { GridControl } from "./GridControl.tsx"
import { SizeControl } from "./SizeControl.tsx"
import { AnchorControl } from "./AnchorControl.tsx"
import { gridCategoryVariables, type GridSlot } from "../core/grid.ts"
import { sizeCategoryVariables } from "../core/size.ts"
import { anchorCategoryVariables } from "../core/anchor.ts"
import { hasRefValues, refValueColumn, refValueText } from "./scaleView.ts"
import type { BindScope } from "./SlotCell.tsx"
import { joinNames, type MessageKey } from "./i18nDict.ts"
import { readLibraryTab, writeLibraryTab } from "./prefs.ts"
import { useI18n } from "./useI18n.ts"
import { PROPERTY_CATEGORY, useCaliper } from "./useCaliper.ts"
import { undoShortcut } from "./undoShortcut.ts"

/** 属性名 → 字典 key(模板字面量不会自动收窄成 MessageKey) */
const PROPERTY_KEY: Record<FusedProperty, MessageKey> = {
  padding: "property.padding",
  gap: "property.gap",
  borderRadius: "property.radius",
  sticky: "section.sticky",
  grid: "section.grid",
  size: "section.size",
  anchor: "section.anchor",
}

/** category 转成字典 key —— 模板字面量不会自动收窄成 MessageKey */
function categoryKey(category: VariableCategory): MessageKey {
  return `category.${category}` as MessageKey
}

/**
 * 改组名失败 → 现有状态条上的提示。
 * 任何一条都只说明原因、不改库;输入框留在原地让用户改。
 */
const GROUP_RENAME_ERROR_KEY: Record<GroupRenameErrorCode, MessageKey> = {
  EMPTY_FROM: "group.renameEmptyFrom",
  FROM_HAS_DOT: "group.renameFromHasDot",
  EMPTY_TO: "group.renameEmpty",
  TO_HAS_WHITESPACE: "group.renameWhitespace",
  TO_HAS_DOT: "group.renameDot",
  TO_TOO_LONG: "group.renameTooLong",
  FROM_EQUALS_TO: "group.renameSame",
  EMPTY_GROUP: "group.renameEmptyGroup",
  NAME_COLLISION: "group.renameCollision",
}

export type PanelTab = "layer" | "library"

export function CaliperPanel({
  tab,
  tf,
  coverage,
  counts,
  unresolvedCount,
  onClearAllUnresolved,
  onUnresolvedCleared,
  onAudit,
  onNavigate,
  onCanvasDirty,
  viewOpen,
  onToggleView,
}: {
  tab: PanelTab
  tf: ReturnType<typeof useCaliper>
  /** 视图记忆 —— 当前 tab 的折叠展开态,App 层持有 */
  viewOpen: Record<string, boolean>
  /** 折叠头展开态写入(切页不丢) */
  onToggleView: (key: string, value: boolean) => void
  /** 底栏覆盖率数字 —— S01b 空态副行要用。unsupported/error 时不含数字 */
  coverage: CoverageReadResult | null
  /**
   * variable 用量 counts,App 层持有 —— 切 tab 回来是已知值,不重扫也不闪。
   * null = 还不知道(保持上一次呈现);失败不归零。
   */
  counts: ReadonlyMap<string, number> | null
  /**
   * 当前页孤儿绑定计数,App 层持有 —— 切 tab 回来是已知值,不重扫也不闪。
   * null = 还不知道 → 保持上一次呈现;只有确认为 0 才隐藏提示栏。
   */
  unresolvedCount: number | null
  /** Clear on all pages(带进度) */
  onClearAllUnresolved: () => Promise<void>
  /** 清除本页孤儿后让 App 层重算计数(数字原地归零才隐藏) */
  onUnresolvedCleared: () => void
  /** 空态「收编现有值」/ S01b「Review unbound layers」都走审计;S01b 要求切到 Unbound */
  onAudit: (filter?: AuditFilter) => void
  /** 空态卡跨标签导航:导入 → Settings,手动设置 → Layer */
  onNavigate: (to: "layer" | "settings") => void
  /**
   * 写路径包在 suppressCanvasEvents 里、算出的画布更新为空时不触发画布根
   * 回调 —— App 的派生数字(覆盖率/counts)会停在旧值。写路径返回 canvasDirty 时
   * 调用方(本组件)通过它让 App 层显式重算(和 onResetDone 同一套做法)。
   */
  onCanvasDirty?: () => void
}) {
  const { t } = useI18n()
  // 两个不同的权限域 —— 写库(code file)和写画布(节点)。
  // 各自从权限表算 disabled,置灰原因走 i18n(权限可能在点击之后才变,执行时还会再查一次)。
  const layerDisabled =
    !tf.can("canvas.setBinding") || tf.busy || tf.persistState === "read-only"
  const libraryDisabled =
    !tf.can("library.createVariable") || tf.busy || tf.persistState === "read-only"
  const layerDisabledTitle =
    tf.persistState === "read-only"
      ? t(readOnlyTitleKey(tf.readOnlyReason))
      : !tf.can("canvas.setBinding")
        ? t(tf.permissionReason("canvas.setBinding") ?? "perm.readOnlyProject")
        : undefined
  const libraryDisabledTitle =
    tf.persistState === "read-only"
      ? t(readOnlyTitleKey(tf.readOnlyReason))
      : !tf.can("library.createVariable")
        ? t(tf.permissionReason("library.createVariable") ?? "perm.readOnlyProject")
        : undefined

  // 选中节点所属的逻辑断点 —— 全部快照一致才取那一档;
  // 跨断点 = mixed(设计提案 ,不许默认当某一档)。
  const selectionBp = selectionBreakpoint(
    tf.selection.snapshots.map(s => s.breakpointName),
    tf.doc.breakpoints
  )
  const currentBreakpointId = selectionBp.id

  if (tf.loading) return <p className="hint">{t("loading.doc")}</p>

  /**
   * 老文件横幅上的出路按钮 —— 跳到 Settings 的 Reset 一节并高亮。
   * 复用 highlightRegion(和「Import JSON / Set values manually」同一套跳页高亮)。
   */
  const goResetFromBanner = () => {
    onNavigate("settings")
    // 等 Settings 渲染完再圈(React 批处理,setTimeout 0 在 commit 之后)
    setTimeout(() => highlightRegion("block-reset"), 0)
  }

  return (
    <div
      className="tf"
      onKeyDown={event => {
        // 第 6 期:焦点在面板内才拦;输入框里的 Cmd+Z 仍是浏览器撤销文字
        const action = undoShortcut(event.nativeEvent, event.target as HTMLElement)
        if (!action) return
        event.preventDefault()
        event.stopPropagation()
        void (action === "undo" ? tf.undoLast() : tf.redoLast()).then(result => {
          // 撤销可能写了画布 —— 让 App 层重算派生数字(和别的写路径同一套)
          if (result.canvasDirty) onCanvasDirty?.()
        })
      }}
    >
      {tf.warnings.map((w, i) =>
        w.code === "err.olderSchema" ? (
          <div key={i} className="banner warn lib-unresolved">
            <div className="banner-message">
              <IconWarning width={14} height={14} />
              <span>{t(w.code, w.vars)}</span>
            </div>
            <div className="banner-action">
              <button type="button" className="link" onClick={goResetFromBanner}>
                {t("err.olderSchemaAction")}
              </button>
            </div>
          </div>
        ) : (
          <div key={i} className="banner warn">
            {t(w.code, w.vars)}
          </div>
        )
      )}

      {/* Layer —— 选中图层的 padding / gap / radius */}
      {tab === "layer" && (
        <SelectionZone
          tf={tf}
          coverage={coverage}
          breakpointId={currentBreakpointId}
          selectionMixed={selectionBp.mixed}
          disabled={layerDisabled}
          disabledTitle={layerDisabledTitle}
          onAudit={onAudit}
          onCanvasDirty={onCanvasDirty}
          viewOpen={viewOpen}
          onToggleView={onToggleView}
        />
      )}

      {/* Library —— Variables / Presets 分段切换 */}
      {tab === "library" && (
        <LibraryZone
          tf={tf}
          disabled={libraryDisabled}
          disabledTitle={libraryDisabledTitle}
          breakpointId={currentBreakpointId}
          selectionMixed={selectionBp.mixed}
          counts={counts}
          unresolvedCount={unresolvedCount}
          onClearAllUnresolved={onClearAllUnresolved}
          onUnresolvedCleared={onUnresolvedCleared}
          onAudit={onAudit}
          onNavigate={onNavigate}
          onCanvasDirty={onCanvasDirty}
          viewOpen={viewOpen}
          onToggleView={onToggleView}
        />
      )}
    </div>
  )
}

/**
 * Library —— Variables / Presets 两个视图,顶部用分段控件切换。
 *
 * 设计稿 Screen/Library 的 SegmentedControl 就是这两个选项;
 * 之前它们是顶层标签,现在收进 Library 内部。
 * 库为空时(首次上手)落 B7 空态,而不是空列表。
 */
function LibraryZone({
  tf,
  disabled,
  disabledTitle,
  breakpointId,
  selectionMixed,
  counts,
  unresolvedCount,
  onClearAllUnresolved,
  onUnresolvedCleared,
  onAudit,
  onNavigate,
  onCanvasDirty,
  viewOpen,
  onToggleView,
}: {
  tf: ReturnType<typeof useCaliper>
  disabled: boolean
  /** 置灰原因(权限不足 / 只读) */
  disabledTitle?: string
  /** 当前选中节点的逻辑断点 —— 展开态解析绑定值用 */
  breakpointId: string | null
  /** 视图记忆 —— 当前 tab 的折叠展开态(App 层持有) */
  viewOpen: Record<string, boolean>
  onToggleView: (key: string, value: boolean) => void
  /** 选区是否跨多个断点 —— 不标「当前档」 */
  selectionMixed: boolean
  /** App 层持有的 counts —— null = 还不知道,保持上一次呈现 */
  counts: ReadonlyMap<string, number> | null
  /** App 层持有的孤儿绑定计数(null = 还不知道) */
  unresolvedCount: number | null
  /** Clear on all pages —— App 层持有进度条,照 Sync site 那套 */
  onClearAllUnresolved: () => Promise<void>
  /** 清除本页孤儿后让 App 层重算计数 */
  onUnresolvedCleared: () => void
  onAudit: (filter?: AuditFilter) => void
  onNavigate: (to: "layer" | "settings") => void
  /** 写路径返回 canvasDirty 时让 App 层显式重算派生数字 */
  onCanvasDirty?: () => void
}) {
  const { t } = useI18n()
  // 记住上次在 Variable 还是 Preset —— 离开 Library 页时组件卸载,
  // 下次回来从 localStorage 读;和 的「库为空时默认落 Library 顶层 tab」
  // 互不干扰(那条管顶层 tab,这条管 Library 内部子页)。
  const [view, setView] = useState<"variables" | "presets">(readLibraryTab)

  const changeView = (next: "variables" | "presets") => {
    setView(next)
    writeLibraryTab(next)
  }

  // 只读原因文案 —— 给禁用控件当 title,用户悬停就知道为什么不能改。
  // 三分支抽成 readOnlyTitleKey(和 App 的 Sync 报告按钮共用同一份判定)
  // 权限不足时优先用权限原因
  const readOnlyTitle =
    disabledTitle ??
    (tf.persistState !== "read-only"
      ? null
      : t(readOnlyTitleKey(tf.readOnlyReason)))

  // ── 删除交互 ────────────────────────────────────────
  /** 待确认删除的 variable(带当前页影响面数字) */
  const [deleteVariableTarget, setDeleteVariableTarget] = useState<{
    variable: DesignVariable
    layersOnPage: number
  } | null>(null)
  /** 待确认删除的 preset(带当前页影响面数字) */
  const [deletePresetTarget, setDeletePresetTarget] = useState<{
    preset: Preset
    layersOnPage: number
  } | null>(null)
  const [unbindChecked, setUnbindChecked] = useState(true)
  /** 点 `Clear…` 后打开范围选择确认弹窗(本页 / 所有页面) */
  const [clearScopeOpen, setClearScopeOpen] = useState(false)
  /** 合并提示条(≥2 个问题 / 单条只读)的 Details 弹窗 */
  const [issuesOpen, setIssuesOpen] = useState(false)

  // ── Library 顶部提示条合并 —— 最多占一行 ─────────────
  // 0 个问题不显示;1 个问题 = 最短表述 + 行内动作;≥2 个 = {n} issues + Details。
  // Details 复用 ConfirmDialog;每条动作和行内按钮走**同一个 handler**。
  // 🔴 合并只改呈现,不改任何一条的触发条件。
  type LibraryIssue =
    | {
        kind: "readonly"
        text: string
        actionLabel?: string
        onAction?: () => void
        disabled?: boolean
        disabledTitle?: string
      }
    | {
        kind: "writeFailed"
        text: string
        actionLabel: string
        onAction: () => void
        disabled?: boolean
        disabledTitle?: string
      }
    | {
        kind: "orphan"
        text: string
        actionLabel: string
        onAction: () => void
        /** 只读态下 Details 里的解决按钮按现有只读规则禁用并说明(不是隐藏) */
        disabled?: boolean
        disabledTitle?: string
      }

  const exportRaw = () => {
    void tf.exportRaw().catch(() => tf.setStatus("persist.exportRaw"))
  }

  const issues: LibraryIssue[] = []
  if (tf.persistState === "read-only") {
    const canExport = tf.readOnlyReason === "corrupt" || tf.readOnlyReason === "newer-schema"
    issues.push({
      kind: "readonly",
      text: readOnlyTitle ?? t("lib.readonlyShort"),
      ...(canExport
        ? { actionLabel: t("persist.exportRaw"), onAction: exportRaw }
        : {}),
    })
  }
  if (tf.persistState === "error") {
    issues.push({
      kind: "writeFailed",
      text: t("persist.writeFailed"),
      actionLabel: t("common.retry"),
      onAction: () => void tf.retryPersist(),
    })
  }
  if (unresolvedCount !== null && unresolvedCount > 0) {
    issues.push({
      kind: "orphan",
      text: t("orphan.banner", { n: unresolvedCount }),
      actionLabel: t("orphan.clear"),
      onAction: () => setClearScopeOpen(true),
      disabled: tf.persistState === "read-only",
      disabledTitle: readOnlyTitle ?? undefined,
    })
  }

  const single = issues.length === 1 ? issues[0] : null
  const singleText =
    single?.kind === "readonly"
      ? t("lib.readonlyShort")
      : single?.kind === "writeFailed"
        ? t("lib.writeFailedShort")
        : single?.text

  /**
   * 刻度表格里点引用数 —— 展开目标 variable 所在的分类(其余照「一次只开一个」关掉),
   * 再滚动过去并套用现有引导高亮。分组方式切到 namespace / none 时同样可用。
   */
  const jumpToVariable = (variable: DesignVariable) => {
    for (const category of CATEGORY_ORDER) {
      if (category !== variable.category) onToggleView(category, false)
    }
    onToggleView(variable.category, true)
    const namespace = namespaceOf(variable.name)
    if (namespace !== null) onToggleView(`${variable.category}:${namespace}`, true)
    // 等展开态落到 DOM 再滚动 + 高亮(highlightRegion 自己做 scrollIntoView)
    window.setTimeout(() => highlightRegion(`variable:${variable.id}`), 0)
  }

  const requestDeleteVariable = async (variable: DesignVariable, layersOnPage: number | null) => {
    // counts === null(还没算出来)时不许拿 0 当「没人用」—— 当场补算一次
    if (layersOnPage === null) {
      try {
        const map = await countUsageOnPage([variable])
        layersOnPage = map.get(variable.id) ?? 0
      } catch {
        layersOnPage = -1 // 算不出来:弹窗里显示不带数量的版本
      }
    }
    setUnbindChecked(true)
    setDeleteVariableTarget({ variable, layersOnPage })
  }

  const confirmDeleteVariable = async () => {
    const target = deleteVariableTarget
    if (!target) return
    setDeleteVariableTarget(null)
    if (unbindChecked) await tf.unbindVariableOnPage(target.variable.id)
    await tf.removeVariable(target.variable.id)
  }

  const requestDeletePreset = async (preset: Preset) => {
    const layersOnPage = await countPresetUsageOnPage(preset.id)
    setDeletePresetTarget({ preset, layersOnPage })
  }

  const confirmDeletePreset = async () => {
    const target = deletePresetTarget
    if (!target) return
    setDeletePresetTarget(null)
    await tf.removePreset(target.preset.id)
  }

  /**
   * 删除确认里要列出的引用者 —— `var:` 和算式里的项都算,
   * 和 CLI `DELETE_IN_USE` 用同一个判定(`valueReferencesVariable`)。
   */
  const deleteReferrers =
    deleteVariableTarget === null
      ? []
      : variablesReferencing(tf.doc.variables, deleteVariableTarget.variable.id)

  const clearThisPage = async () => {
    const { cleared: n } = await tf.clearUnresolvedOnPage()
    if (n > 0) tf.setStatus("orphan.cleared", { n })
    // 计数在 App 层 —— 清完让它在原地归零(而不是卸载重挂再闪一次)
    onUnresolvedCleared()
  }

  return (
    <div className="library">
      {/* 提示条合并 —— 0 个问题不显示不留占位;1 个问题一行 + 行内动作;
          ≥2 个一行 {n} issues + Details。Details 里每条动作走同一个 handler。 */}
      {issues.length > 0 && (
        <Banner
          tone="warn"
          className="lib-issues"
          icon={
            issues.length > 1 || single?.kind === "orphan" ? (
              <IconWarning width={14} height={14} />
            ) : undefined
          }
          action={
            single ? (
              single.kind === "readonly" ? (
                /* 单条只读:一行只说结论,原因和出路(Export raw)进 Details */
                <Button variant="link" onClick={() => setIssuesOpen(true)}>
                  {t("lib.issuesDetails")}
                </Button>
              ) : (
                <Button
                  variant="link"
                  onClick={single.onAction}
                  disabled={single.disabled}
                  disabledHint={single.disabledTitle}
                >
                  {single.actionLabel}
                </Button>
              )
            ) : (
              <Button variant="link" onClick={() => setIssuesOpen(true)}>
                {t("lib.issuesDetails")}
              </Button>
            )
          }
        >
          {issues.length === 1 ? singleText : t("lib.issues", { n: issues.length })}
        </Banner>
      )}

      {/* Details —— 复用 ConfirmDialog 的动作数组,逐条列出 + 每条解决按钮。
          按钮和行内走同一个 handler;只读态下非导出动作按只读规则禁用并说明。 */}
      {issuesOpen && (
        <ConfirmDialog
          title={t("lib.issuesTitle")}
          body={issues.map((issue, i) => `${i + 1}. ${issue.text}`).join("\n")}
          actions={issues.flatMap(issue =>
            issue.onAction
              ? [
                  {
                    label: issue.actionLabel ?? "",
                    kind: "secondary" as const,
                    onClick: issue.onAction,
                    disabled: issue.disabled,
                    title: issue.disabledTitle,
                  },
                ]
              : []
          )}
          onCancel={() => setIssuesOpen(false)}
        />
      )}

      {/* 附二:库快满(>700 KB)的黄色提示 —— 复用现有 banner 组件 */}
      {tf.libraryNearFull !== null && tf.persistState !== "read-only" && (
        <div className="banner warn">
          {t("lib.nearFull", { bytes: Math.round(tf.libraryNearFull / 1024) })}
        </div>
      )}

      <SegmentedControl
        className="seg library-seg"
        aria-label={t("tab.library")}
        value={view}
        onChange={changeView}
        options={[
          { value: "variables", label: t("library.variables") },
          { value: "presets", label: t("library.presets") },
        ]}
      />

      {/* 规格 之二「库界面」:变量页最上面一行刻度,默认收起;库为空时也能先设基准 */}
      {view === "variables" && (
        <ScaleBar
          variables={tf.doc.variables}
          scale={tf.doc.scale}
          counts={counts}
          ensureCounts={() => countUsageOnPage(tf.doc.variables)}
          disabled={disabled}
          readOnlyTitle={readOnlyTitle}
          viewOpen={viewOpen}
          onToggleView={onToggleView}
          onSetBase={tf.setScaleBase}
          onJumpToVariable={jumpToVariable}
        />
      )}

      {view === "variables" ? (
        tf.doc.variables.length === 0 ? (
          <EmptyVariables
            tf={tf}
            disabled={disabled}
            readOnlyTitle={readOnlyTitle}
            onAudit={onAudit}
            onNavigate={onNavigate}
          />
        ) : (
          <VariableList
            tf={tf}
            counts={counts}
            disabled={disabled}
            readOnlyTitle={readOnlyTitle}
            onRequestDeleteVariable={requestDeleteVariable}
            viewOpen={viewOpen}
            onToggleView={onToggleView}
          />
        )
      ) : (
        <PresetList
          tf={tf}
          disabled={disabled}
          breakpointId={breakpointId}
          selectionMixed={selectionMixed}
          readOnlyTitle={readOnlyTitle}
          onRequestDeletePreset={requestDeletePreset}
          onCanvasDirty={onCanvasDirty}
          viewOpen={viewOpen}
          onToggleView={onToggleView}
        />
      )}

      {/* 删除 variable 确认弹窗 —— 始终确认，默认勾选「解绑并保留当前数值」 */}
      {deleteVariableTarget && (
        <ConfirmDialog
          title={t("delete.variable.title", { name: deleteVariableTarget.variable.name })}
          body={
            (deleteVariableTarget.layersOnPage === 0
              ? t("delete.variable.bodyNoUse")
              : deleteVariableTarget.layersOnPage === -1
                ? t("delete.variable.bodyUnknown")
                : t("delete.variable.body", {
                    layers: deleteVariableTarget.layersOnPage,
                    presets: tf.doc.presets.filter(p =>
                      p.bindings.some(b => isVariableBinding(b) && b.variable === deleteVariableTarget.variable.id)
                    ).length,
                  })) +
            (deleteReferrers.length > 0
              ? " " + t("delete.variable.referencedBy", { names: deleteReferrers.map(v => v.name).join(", ") })
              : "")
          }
          actions={[{ label: t("common.delete"), kind: "danger", onClick: () => void confirmDeleteVariable() }]}
          checks={[
            {
              label: t("delete.variable.unbind"),
              checked: unbindChecked,
              onChange: setUnbindChecked,
            },
          ]}
          cancelDefault
          onCancel={() => setDeleteVariableTarget(null)}
        />
      )}

      {/* 删除 preset 确认弹窗 —— 绑定保留,只是不再跟随 */}
      {deletePresetTarget && (
        <ConfirmDialog
          title={t("delete.preset.title", { name: deletePresetTarget.preset.name })}
          body={t("delete.preset.body", { layers: deletePresetTarget.layersOnPage })}
          actions={[{ label: t("common.delete"), kind: "danger", onClick: () => void confirmDeletePreset() }]}
          cancelDefault
          onCancel={() => setDeletePresetTarget(null)}
        />
      )}

      {/* Explicit scope selection confirms removal; Cancel is the safe default. */}
      {clearScopeOpen && (
        <ConfirmDialog
          title={t("orphan.clearScopeTitle")}
          body={t("orphan.clearScopeBody", { n: unresolvedCount ?? 0 })}
          actions={[
            {
              label: t("orphan.scopeAllPages"),
              kind: "danger",
              onClick: () => {
                setClearScopeOpen(false)
                void onClearAllUnresolved()
              },
            },
            {
              label: t("orphan.scopeThisPage"),
              kind: "danger",
              onClick: () => {
                setClearScopeOpen(false)
                void clearThisPage()
              },
            },
          ]}
          cancelDefault
          onCancel={() => setClearScopeOpen(false)}
        />
      )}
    </div>
  )
}

/**
 * Variable 列表 —— 工具条(搜索 / View chip / + New)+ 按 category 两层分组。
 *
 * B8/B9 是同一个控件的两组取值:B8 = Category + Name,B9 = Category + Most used。
 * 排序永远发生在分组内部 —— 「Most used」也不能把 Spacing 和 Radius 混在一起。
 */
function VariableList({
  tf,
  counts,
  disabled = false,
  readOnlyTitle = null,
  onRequestDeleteVariable,
  viewOpen,
  onToggleView,
}: {
  tf: ReturnType<typeof useCaliper>
  /** 视图记忆 —— Library 分组的展开态(App 层持有) */
  viewOpen: Record<string, boolean>
  onToggleView: (key: string, value: boolean) => void
  /**
   * App 层持有的 counts —— 切 tab 回来是已知值,不重扫也不闪。
   * null = 还不知道(保持上一次呈现);失败不归零。
   */
  counts: ReadonlyMap<string, number> | null
  /** read-only 时项目级编辑全部禁用 */
  disabled?: boolean
  /** 禁用原因(title),read-only 时悬停可见 */
  readOnlyTitle?: string | null
  /** 点删除时走确认弹窗,不进直接删。null = counts 还没算出来 */
  onRequestDeleteVariable: (variable: DesignVariable, layersOnPage: number | null) => void
}) {
  const { t, lang } = useI18n()
  const breakpoints = tf.doc.breakpoints
  const [query, setQuery] = useState("")
  const [groupBy, setGroupBy] = useState<VariableGroupBy>("category")
  const [sortBy, setSortBy] = useState<VariableSortBy>("name")
  const [newOpen, setNewOpen] = useState(false)

  const q = query.trim().toLowerCase()
  const filtered =
    q === "" ? tf.doc.variables : tf.doc.variables.filter(tok => tok.name.toLowerCase().includes(q))
  const { flat, groups, unused } = groupVariables(
    filtered,
    groupBy,
    sortBy,
    counts ?? new Map(),
    breakpoints,
    tf.doc
  )

  /**
   * 分类一次只开一个(之二):打开某类就把其余类全部显式写成 false,全部可收起。
   * 逐条写视图记忆 —— App 每次写入都从 store 现值合并,顺序写不会互相覆盖。
   */
  const toggleCategory = (category: VariableCategory, open: boolean) => {
    for (const write of categoryToggleWrites(groups.map(group => group.category), category, open)) {
      onToggleView(write.key, write.value)
    }
  }

  /**
   * 二层组改名:一次写一批(勾完再写,失败不改库)。
   * 成功后把组展开记忆迁到新组名 —— 和 groupRename.ts 的纯函数同一判据。
   */
  const renameSubgroup = async (category: VariableCategory, from: string, to: string) => {
    const result = await tf.renameGroup(from, to, category)
    if (!result.ok) {
      // 权限 / 体积闸门自己已经写过状态条,不再盖一条别的
      if (result.code === "NOT_ALLOWED" || result.code === "WRITE_FAILED") return false
      tf.setStatus(
        GROUP_RENAME_ERROR_KEY[result.code],
        result.names && result.names.length > 0 ? { names: joinNames(lang, result.names) } : undefined
      )
      return false
    }
    for (const write of migrateGroupViewMemory(viewOpen, category, from, to)) {
      onToggleView(write.key, write.value)
    }
    tf.setStatus("group.renamed", { from, to, n: result.changes.length })
    return true
  }

  const renderVariable = (variable: DesignVariable) => (
    <VariableRow
      key={variable.id}
      variable={variable}
      breakpoints={breakpoints}
      doc={tf.doc}
      count={counts?.get(variable.id) ?? null}
      disabled={disabled}
      readOnlyTitle={readOnlyTitle}
      onSetValue={(bp, v) => void tf.setVariableValue(variable.id, bp, v)}
      onRename={name => void tf.updateVariable(variable.id, { name })}
      onRemove={() => onRequestDeleteVariable(variable, counts?.get(variable.id) ?? null)}
    />
  )

  return (
    <>
      {/* 工具条:搜索 grow · chip + New HUG 贴右(B8 `337:8842` 的 toolbar) */}
      <div className="lib-toolbar">
        <div className="lib-search">
          <IconSearch width={14} height={14} />
          <input
            className="lib-search-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t("view.search")}
          />
          {/* ui-full-audit P1-A #7:有输入才有清空 —— 和 .dismiss 同一先例(只挂 title) */}
          {query !== "" && (
            <button
              type="button"
              className="lib-search-clear"
              onClick={() => setQuery("")}
              title={t("lib.searchClear")}
            >
              <IconClose width={12} height={12} />
            </button>
          )}
        </div>
        <ViewChip
          groupBy={groupBy}
          sortBy={sortBy}
          countsAvailable={counts !== null}
          onGroupBy={setGroupBy}
          onSortBy={setSortBy}
        />
        <button
          className="lib-new"
          onClick={() => setNewOpen(o => !o)}
          aria-expanded={newOpen}
          disabled={disabled}
          title={readOnlyTitle ?? undefined}
        >
          <IconAdd width={14} height={14} />
          {t("view.new")}
        </button>
      </div>

      {newOpen && <NewVariableRow onAdd={tf.addVariable} disabled={disabled} readOnlyTitle={readOnlyTitle} />}

      {/* 搜出来 0 条 —— 给一句空态,不把下方整块留白 */}
      {q !== "" && filtered.length === 0 && (
        <p className="hint lib-search-empty">{t("lib.searchEmpty")}</p>
      )}

      {flat != null ? (
        flat.map(renderVariable)
      ) : (
        <>
          {groups.map((g, index) => (
            <VariableCategorySection
              key={g.category}
              group={g}
              renderVariable={renderVariable}
              viewOpen={viewOpen}
              onToggleView={onToggleView}
              onToggleCategory={toggleCategory}
              onRenameGroup={renameSubgroup}
              disabled={disabled}
              readOnlyTitle={readOnlyTitle}
              // 没记忆时只展开第一组 —— 「一次只开一个」从默认态就成立
              defaultOpen={index === 0}
            />
          ))}
          {/* Unused —— 0 次引用,恒在最后、默认收起;它是待清理清单,不是一类 variable */}
          {unused.length > 0 && (
            <details
              className="lib-group unused"
              // Library 的 <details> 受控 —— 展开态记进视图记忆
              open={viewOpen["unused"] ?? false}
              onToggle={e => onToggleView("unused", e.currentTarget.open)}
            >
              <CollapsibleHeader as="summary" variant="lib-group" open={false} title={t("view.unused")} />
              {unused.map(renderVariable)}
            </details>
          )}
        </>
      )}
    </>
  )
}

/** 一层 category 折叠组;namespace 模式下嵌二层子组 */
function VariableCategorySection({
  group,
  renderVariable,
  viewOpen,
  onToggleView,
  onToggleCategory,
  onRenameGroup,
  disabled,
  readOnlyTitle,
  defaultOpen,
}: {
  group: VariableCategoryGroup
  renderVariable: (t: DesignVariable) => ReactNode
  /** 视图记忆 —— 分组展开态(App 层持有) */
  viewOpen: Record<string, boolean>
  /** 二层 namespace 子组自己的开合(仍按记忆走,不受「一次只开一个」约束) */
  onToggleView: (key: string, value: boolean) => void
  /** 一次只开一个 —— 由列表统一写视图记忆,分组自己不关别人 */
  onToggleCategory: (category: VariableCategory, open: boolean) => void
  /** 路线图 B2:双击二层组名改整组前缀(一次写一批,失败不改库) */
  onRenameGroup: (category: VariableCategory, from: string, to: string) => Promise<boolean>
  /** 只读 / 无权限时双击无效,和单个改名同一禁用条件 */
  disabled: boolean
  readOnlyTitle?: string | null
  /** 没记忆时的默认展开态(只有第一组是 true) */
  defaultOpen: boolean
}) {
  const { t } = useI18n()
  // key 稳定且唯一 —— 一层用 category,二层用 category + ":" + namespace。
  // 记忆里有 → 用记忆;没有 → 第一组展开、其余收起(之二「一次只开一个」)。
  const groupKey = group.category
  return (
    <details
      className="lib-group"
      open={viewOpen[groupKey] ?? defaultOpen}
      onToggle={e => onToggleCategory(group.category, e.currentTarget.open)}
    >
      <CollapsibleHeader as="summary" variant="lib-group" open={false} title={t(categoryKey(group.category))} />

      {group.flat != null && group.flat.map(renderVariable)}

      {group.nested != null &&
        group.nested.map(ns =>
          ns.namespace === null ? (
            ns.variables.map(renderVariable)
          ) : (
            <VariableSubgroup
              key={ns.namespace}
              category={group.category}
              namespace={ns.namespace}
              count={ns.variables.length}
              open={viewOpen[`${groupKey}:${ns.namespace}`] ?? true}
              onToggle={open => onToggleView(`${groupKey}:${ns.namespace}`, open)}
              onRenameGroup={onRenameGroup}
              disabled={disabled}
              readOnlyTitle={readOnlyTitle}
            >
              {ns.variables.map(renderVariable)}
            </VariableSubgroup>
          )
        )}
    </details>
  )
}

/**
 * 二层 namespace 子组 —— 路线图 B2:双击组名就地改名。
 *
 * 单击仍是原生 <summary> 的开合(双击期间浏览器会开合两次,净状态不变);
 * 双击把标题换成一个输入框(复用 `rename` 输入的样式类),回车提交、
 * Esc / 失焦取消。提交走一次写库(useCaliper.renameGroup,一个批次),
 * 失败只写现有状态条、输入框留在原地 —— 不改库,也不新加按钮。
 */
function VariableSubgroup({
  category,
  namespace,
  count,
  open,
  onToggle,
  onRenameGroup,
  disabled,
  readOnlyTitle,
  children,
}: {
  category: VariableCategory
  namespace: string
  count: number
  open: boolean
  onToggle: (open: boolean) => void
  onRenameGroup: (category: VariableCategory, from: string, to: string) => Promise<boolean>
  disabled: boolean
  readOnlyTitle?: string | null
  children: ReactNode
}) {
  const { t } = useI18n()
  /** null = 不在编辑;字符串 = 输入框里的草稿(双击标题才进来) */
  const [draft, setDraft] = useState<string | null>(null)

  const submitRename = async () => {
    if (draft === null) return
    const next = draft.trim()
    if (next === "" || next === namespace || isNameTooLong(next)) {
      setDraft(null)
      return
    }
    if (await onRenameGroup(category, namespace, next)) setDraft(null)
  }

  return (
    <details
      className="lib-subgroup"
      open={open}
      onToggle={e => onToggle(e.currentTarget.open)}
      onDoubleClick={e => {
        // 只读 / 无权限时双击无效 —— 和单个改名的禁用条件一致
        if (disabled || draft !== null) return
        // 只认**本组自己的** summary:双击组里的 variable 行不许带出组改名
        const summary = (e.target as HTMLElement).closest("summary")
        if (summary === null || summary.parentElement !== e.currentTarget) return
        setDraft(namespace)
      }}
    >
      {draft === null ? (
        <CollapsibleHeader as="summary" variant="lib-group" open={false} title={<>{namespace} · {count}</>} />
      ) : (
        // 编辑态沿用折叠头的行样式(含三角),但点输入框不再开合分组
        <summary
          className="lib-group-summary collapsible-header"
          onClick={e => e.preventDefault()}
        >
          <span className="tri" aria-hidden="true">
            <IconArrowRight width={12} height={12} />
          </span>
          <div className="name-field">
            <input
              className="rename"
              autoFocus
              value={draft}
              disabled={disabled}
              title={readOnlyTitle ?? t("group.renameHint")}
              onChange={e => setDraft(e.target.value)}
              onBlur={() => setDraft(null)}
              onKeyDown={e => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  void submitRename()
                }
                if (e.key === "Escape") {
                  e.preventDefault()
                  setDraft(null)
                }
              }}
            />
            <NameLimitHint name={draft} />
          </div>
        </summary>
      )}
      {children}
    </details>
  )
}

/**
 * 排序 chip 的共用件 —— 锚点按钮(chip 外观)+ Popover + 选项列表 + 勾选态。
 * ViewChip / AuditSortChip 都走它(操作规范 复用 = 共用同一个组件)。
 */
function ChipSelect({
  className = "",
  icon,
  label,
  hint,
  children,
}: {
  className?: string
  /** chip 左侧图标(可选) */
  icon?: ReactNode
  /** chip 上的短标签(右侧自动跟 ▾) */
  label: ReactNode
  /** 图标 + 缩写标签的悬停说明 */
  hint?: string
  /** 弹层内容;close() 在选项点击后调用,弹层收起 */
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)

  return (
    <>
      <button
        ref={anchor}
        className={`view-chip ${className}`.trim()}
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        title={hint}
      >
        {icon}
        <span className="view-chip-label">{label}</span>
        <IconArrowDown width={14} height={14} />
      </button>
      {open && (
        <Popover anchor={anchor} onClose={() => setOpen(false)} className="view-popover">
          {children(() => setOpen(false))}
        </Popover>
      )}
    </>
  )
}

/**
 * View chip —— 一个控件管两个轴(分组 + 排序)。
 * chip 上显示当前排序名;下拉分两段。排序永远发生在分组内部。
 * 外观 + 弹层 + 选项列表已抽成 ChipSelect,这里只管两个轴的选项。
 */
function ViewChip({
  groupBy,
  sortBy,
  countsAvailable,
  onGroupBy,
  onSortBy,
}: {
  groupBy: VariableGroupBy
  sortBy: VariableSortBy
  /** uses 算不出来时 Most used 选项不可用 —— 不许选一个没有数据的排序 */
  countsAvailable: boolean
  onGroupBy: (g: VariableGroupBy) => void
  onSortBy: (s: VariableSortBy) => void
}) {
  const { t } = useI18n()

  const groupOptions: [VariableGroupBy, MessageKey][] = [
    ["category", "view.group.category"],
    ["namespace", "view.group.namespace"],
    ["none", "view.group.none"],
  ]
  const sortOptions: [VariableSortBy, MessageKey][] = [
    ["name", "view.sort.name"],
    ["mostUsed", "view.sort.mostUsed"],
    ["valueAsc", "view.sort.valueAsc"],
    ["valueDesc", "view.sort.valueDesc"],
  ]

  return (
    <ChipSelect
      icon={<IconSort width={14} height={14} />}
      // chip 显示短名(设计稿 B8 的 chip 是 "Name"),下拉里才是 "Name A → Z"
      label={sortBy === "name" ? t("view.sortName") : t(`view.sort.${sortBy}` as MessageKey)}
      // 图标 + 缩写标签 —— 说不全它同时管分组和排序
      hint={t("view.chipHint")}
    >
      {close => (
        <>
          <div className="view-pop-label">{t("view.groupBy")}</div>
          {groupOptions.map(([value, key]) => (
            <button
              key={value}
              className={`picker-item ${groupBy === value ? "on" : ""}`}
              onClick={() => {
                onGroupBy(value)
                close()
              }}
            >
              <span>{t(key)}</span>
              {groupBy === value && <IconDone width={12} height={12} />}
            </button>
          ))}
          <div className="picker-sep" />
          <div className="view-pop-label">{t("view.sortBy")}</div>
          {sortOptions.map(([value, key]) => (
            <button
              key={value}
              className={`picker-item ${sortBy === value ? "on" : ""}`}
              disabled={value === "mostUsed" && !countsAvailable}
              // 禁用态说清怎么启用 —— counts 还没算出来时 Most used 不可选
              title={
                value === "mostUsed" && !countsAvailable
                  ? t("view.mostUsedDisabledHint")
                  : undefined
              }
              onClick={() => {
                onSortBy(value)
                close()
              }}
            >
              <span>{t(key)}</span>
              {sortBy === value && <IconDone width={12} height={12} />}
            </button>
          ))}
        </>
      )}
    </ChipSelect>
  )
}

/**
 * 空态 —— 首次上手 B7(295:9059)。
 * variables.length === 0 时落这一屏;四张卡文案照 B7 定稿,四个 emoji 保留不动(用户)。
 *
 * Start from a standard scale 要二次确认 + 可勾选 ——
 * 复用 ConfirmDialog(0..N 复选框),把即将生成的每个 variable 列一行,默认全勾。
 * Import JSON / Set values manually 跳页后 highlightRegion 圈住目标区块。
 */
const SCALE_VALUES = [4, 8, 12, 16, 24, 32, 48, 64]

function EmptyVariables({
  tf,
  disabled = false,
  readOnlyTitle = null,
  onAudit,
  onNavigate,
}: {
  tf: ReturnType<typeof useCaliper>
  /** read-only 时禁用「一键建 8 个 variable」 */
  disabled?: boolean
  readOnlyTitle?: string | null
  /** derive(收编现有值)必须落在 Unbound,调用方负责传 "unbound" */
  onAudit: (filter?: "unbound" | "all") => void
  onNavigate: (to: "layer" | "settings") => void
}) {
  const { t } = useI18n()
  // 每个刻度值一行复选框,默认全勾
  const [scaleOpen, setScaleOpen] = useState(false)
  const [scaleChecks, setScaleChecks] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(SCALE_VALUES.map(v => [String(v), true]))
  )

  const createScale = async () => {
    // 只建勾选的那些 —— 卡片副标题写的是 8 个值,默认全勾时建的就是这 8 个
    const picked = SCALE_VALUES.filter(v => scaleChecks[String(v)])
    let created = 0
    for (const v of picked) {
      // 没建成(库放不下 / 撞名对话取消)就停下 —— 保留那条错误提示,不报「建了 N 个」
      if (!(await tf.addVariable(String(v), "spacing", { "*": v }))) return
      created++
    }
    tf.setStatus("status.scaleCreated", { n: created })
  }

  return (
    <div className="b7">
      <div className="b7-head">
        <h4 className="b7-title">{t("b7.title")}</h4>
        <p className="b7-subtitle">{t("b7.subtitle")}</p>
      </div>
      <div className="b7-cards">
        <OnboardingCard
          emoji="📐"
          title={t("b7.derive")}
          desc={t("b7.deriveDesc")}
          recommended
          onClick={() => onAudit("unbound")}
        />
        <OnboardingCard
          emoji="📏"
          title={t("b7.scale")}
          desc={t("b7.scaleDesc")}
          disabled={disabled}
          titleOverride={readOnlyTitle ?? undefined}
          onClick={() => setScaleOpen(true)}
        />
        <OnboardingCard
          emoji="📥"
          title={t("b7.import")}
          desc={t("b7.importDesc")}
          onClick={() => {
            onNavigate("settings")
            // 等 Settings 渲染完再圈(React 批处理,setTimeout 0 在 commit 之后)
            setTimeout(() => highlightRegion("io-box"), 0)
          }}
        />
        <OnboardingCard
          emoji="✏️"
          title={t("b7.manual")}
          desc={t("b7.manualDesc")}
          onClick={() => {
            onNavigate("layer")
            setTimeout(() => highlightRegion("layer-sections"), 0)
          }}
        />
      </div>

      {/* 标准刻度二次确认 —— 生成是蓝色主按钮;Cancel 是安全默认
          (一口气建 8 个 variable 是批量改动,回车不该误触)。 */}
      {scaleOpen && (
        <ConfirmDialog
          title={t("b7.scaleConfirmTitle", { n: SCALE_VALUES.length })}
          body={t("b7.scaleConfirmBody")}
          actions={[
            {
              label: t("b7.generate"),
              kind: "primary",
              onClick: () => {
                setScaleOpen(false)
                void createScale()
              },
            },
          ]}
          checks={SCALE_VALUES.map(v => ({
            label: String(v),
            checked: scaleChecks[String(v)],
            onChange: on => setScaleChecks(c => ({ ...c, [String(v)]: on })),
          }))}
          cancelDefault
          onCancel={() => setScaleOpen(false)}
        />
      )}
    </div>
  )
}

/** B7 的引导卡 —— emoji + 标题 + 描述;Recommended 徽标只在第一张卡上 */
function OnboardingCard({
  emoji,
  title,
  desc,
  recommended = false,
  disabled = false,
  titleOverride,
  onClick,
}: {
  emoji: string
  title: string
  desc: string
  recommended?: boolean
  /** read-only 时禁用的卡(如「一键建 8 个 variable」) */
  disabled?: boolean
  titleOverride?: string
  onClick: () => void
}) {
  const { t } = useI18n()
  return (
    <button
      className={`onboard-card${recommended ? " recommended" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title={titleOverride ?? undefined}
    >
      <span className="onboard-emoji" aria-hidden="true">
        {emoji}
      </span>
      <span className="onboard-text">
        {/* 标题 + 徽标同一个横向 auto-layout,徽标 flex:0 0 auto,
            标题自然让位 —— 不写死 padding-right,零语言适配成本 */}
        <span className="onboard-title-row">
          <span className="onboard-title">{title}</span>
          {recommended && <span className="onboard-badge">{t("b7.recommended")}</span>}
        </span>
        <span className="onboard-desc">{desc}</span>
      </span>
    </button>
  )
}

/** 预设管理 —— Library 的 Presets 视图 */
function PresetList({
  tf,
  disabled,
  breakpointId,
  selectionMixed,
  readOnlyTitle = null,
  onRequestDeletePreset,
  onCanvasDirty,
  viewOpen,
  onToggleView,
}: {
  tf: ReturnType<typeof useCaliper>
  disabled: boolean
  breakpointId: string | null
  selectionMixed: boolean
  /** 视图记忆 —— Preset 行 / 属性节的展开态(App 层持有) */
  viewOpen: Record<string, boolean>
  onToggleView: (key: string, value: boolean) => void
  /** read-only 禁用原因(title) */
  readOnlyTitle?: string | null
  /** 点删除时走确认弹窗,不进直接删 */
  onRequestDeletePreset: (preset: Preset) => void
  /** 套预设写路径返回 canvasDirty 时让 App 层显式重算派生数字 */
  onCanvasDirty?: () => void
}) {
  const { t } = useI18n()
  const canApply = tf.selection.nodes.length > 0
  const presetBreakpointId =
    breakpointId ?? (tf.doc.breakpoints.find(b => b.isPrimary) ?? tf.doc.breakpoints[0])?.id ?? null
  const canvasValues: CurrentValues | null = tf.selection.selected[0]?.values ?? null

  return (
    <section className="preset-list">
      {tf.doc.presets.length === 0 && <p className="hint">{t("preset.empty")}</p>}
      {tf.doc.presets.map(preset => (
        <PresetRow
          key={preset.id}
          preset={preset}
          variables={tf.doc.variables}
          breakpoints={tf.doc.breakpoints}
          doc={tf.doc}
          breakpointId={breakpointId}
          selectionMixed={selectionMixed}
          canApply={canApply}
          disabled={disabled}
          readOnlyTitle={readOnlyTitle}
          viewOpen={viewOpen}
          onToggleView={onToggleView}
          canvasValues={tf.selection.presetId === preset.id ? canvasValues : null}
          onApply={() => {
            void tf.usePreset(preset.id).then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onRename={name => void tf.updatePreset(preset.id, { name })}
          onRemove={() => onRequestDeletePreset(preset)}
          onAddBinding={(property, variableId) => {
            // 整属性绑定:全部分量绑同一个 variable —— 走同一个纯函数 setSlots
            const slots = SLOTS[property] as readonly Slot<FusedProperty>[]
            void tf.updatePreset(preset.id, { bindings: setSlots(preset.bindings, property, slots, variableId) })
          }}
          onSlotBind={(property, slots, variableId) => {
            slots = expandThroughLinks(preset.links ?? {}, property, slots) as Slot<FusedProperty>[]
            const bindings = variableId === null
              ? unbindSlotsPreservingValues(
                  preset.bindings,
                  property,
                  slots,
                  slot => {
                    const binding = preset.bindings.find(
                      candidate => candidate.property === property && candidate.slot === slot
                    )
                    if (!binding || !isVariableBinding(binding)) return binding?.value ?? null
                    const variable = tf.doc.variables.find(candidate => candidate.id === binding.variable)
                    return variable
                      ? resolvedNumber(resolveVariable(tf.doc, variable, presetBreakpointId))
                      : null
                  }
                )
              : setSlots(preset.bindings, property, slots, variableId)
            void tf.updatePreset(preset.id, {
              bindings,
            })
          }}
          onSlotSetValue={(property, slots, value) => {
            slots = expandThroughLinks(preset.links ?? {}, property, slots) as Slot<FusedProperty>[]
            // 分格填数字 → 写成字面量槽(setSlotValues 与 setSlots 平级)
            void tf.updatePreset(preset.id, {
              bindings: setSlotValues(preset.bindings, property, slots, value),
            })
          }}
          onToggleLink={(property, slots, linked) => {
            // 联动芯片 —— 与 Layer 页 setLinked 同一语义(见 presets.linkPresetSlots)
            const next = linkPresetSlots(
              preset,
              property,
              slots as Slot<FusedProperty>[],
              linked
            )
            void tf.updatePreset(preset.id, { bindings: next.bindings, links: next.links })
          }}
          onModeChange={(property, unified) => {
            // 切换 All/Sides 时把暂存写回 Preset 自己(code file)。
            // 点当前已生效的模式 = no-op,不写盘。
            const next = switchPresetMode(preset, property, unified)
            if (presetCurrentMode(preset.modes, property, preset.bindings) === next.modes[property]) return
            void tf.updatePreset(preset.id, {
              bindings: next.bindings,
              modes: next.modes,
              stash: next.stash,
            })
          }}
          onRemoveProperty={property => {
            // 一步移除属性 —— 搁置(可逆),四处活状态清干净 + 快照存起来
            const next = removePresetProperty(preset, property)
            void tf.updatePreset(preset.id, {
              bindings: next.bindings,
              links: next.links,
              modes: next.modes,
              stash: next.stash,
              shelved: next.shelved,
            })
          }}
          onRestoreProperty={property => {
            // + Add property 点一个被搁置的属性 → 直接还原,不再弹变量选择器
            const next = restorePresetProperty(preset, property)
            if (!next) return
            void tf.updatePreset(preset.id, {
              bindings: next.bindings,
              links: next.links,
              modes: next.modes,
              stash: next.stash,
              shelved: next.shelved,
            })
          }}
        />
      ))}
    </section>
  )
}

/**
 * 一个预设 = 一行,点整行展开。
 * 收起态:三角 + 名字(左)+ 覆盖属性摘要(右)—— 没有任何输入框、没有按钮。
 * 展开态:逐条 bindings + `+ Add property` + 动作行(Apply / Rename / Delete)。
 * Rename 是动作,点了名字才就地变成输入框(Enter/blur 存、Esc 取消)。
 */
function PresetRow({
  preset,
  variables,
  breakpoints,
  doc,
  breakpointId,
  selectionMixed,
  canApply,
  disabled,
  readOnlyTitle,
  viewOpen,
  onToggleView,
  canvasValues,
  onApply,
  onRename,
  onRemove,
  onAddBinding,
  onSlotBind,
  onSlotSetValue,
  onToggleLink,
  onModeChange,
  onRemoveProperty,
  onRestoreProperty,
}: {
  preset: Preset
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 第 3a 期:跟引用 / scale 用 */
  doc: CaliperDocument
  breakpointId: string | null
  selectionMixed: boolean
  canApply: boolean
  disabled: boolean
  /** read-only 禁用原因(title) */
  readOnlyTitle: string | null
  /** 视图记忆 —— 行 / 属性节展开态(App 层持有) */
  viewOpen: Record<string, boolean>
  onToggleView: (key: string, value: boolean) => void
  /** 当前选中图层的画布值;没有选中时不计算 Preset 漂移 */
  canvasValues: CurrentValues | null
  onApply: () => void
  onRename: (name: string) => void
  onRemove: () => void
  onAddBinding: (property: FusedProperty, variableId: string) => void
  /** 分格改绑定:单格绑一个 / 整属性绑同一个;variableId null = 解绑 */
  onSlotBind: (property: FusedProperty, slots: readonly Slot<FusedProperty>[], variableId: string | null) => void
  /** 分格填数字 → 字面量槽 */
  onSlotSetValue: (property: FusedProperty, slots: readonly Slot<FusedProperty>[], value: number) => void
  /** 联动芯片开关(和 Layer 页同一套 LinkChips) */
  onToggleLink: (property: FusedProperty, slots: string[], linked: boolean) => void
  /** 切换统一/分别 —— 由 PresetList 调用 switchPresetMode 写回预设 */
  onModeChange: (property: FusedProperty, unified: boolean) => void
  /** − Remove property —— 移除该属性(搁置,可逆) */
  onRemoveProperty: (property: FusedProperty) => void
  /** + Add property 点一个被搁置的属性 → 直接还原 */
  onRestoreProperty: (property: FusedProperty) => void
}) {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(preset.name)
  const [adding, setAdding] = useState(false)
  const [pickVariable, setPickVariable] = useState<FusedProperty | null>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  // 行 / 属性节折叠态统一从视图记忆读(切页不丢),不再各写一份 useState。
  // key 稳定且唯一:行 = preset.id,属性节 = preset.id + ":" + property;默认收起。
  const open = viewOpen[preset.id] ?? false
  const setOpen = (value: boolean) => onToggleView(preset.id, value)
  const openProp = (property: string) => viewOpen[`${preset.id}:${property}`] ?? false
  const toggleProp = (property: string, value: boolean) =>
    onToggleView(`${preset.id}:${property}`, value)

  const covered = new Set(describePreset(preset).map(c => c.property))
  const effectiveBpId =
    breakpointId ?? (breakpoints.find(b => b.isPrimary) ?? breakpoints[0])?.id ?? null
  const driftedSlots = canvasValues
    ? presetDriftSlots(preset, canvasValues, variables, breakpoints, effectiveBpId)
    : new Set<string>()
  // + Add property 只列还没加进来的真实属性(—— SLOTS 里没有 maxWidth 之类)
  const available = (["padding", "gap", "borderRadius"] as FusedProperty[]).filter(
    p => !covered.has(p)
  )
  const byProperty = new Map<FusedProperty, Binding[]>()
  for (const b of preset.bindings) {
    const arr = byProperty.get(b.property) ?? []
    arr.push(b)
    byProperty.set(b.property, arr)
  }

  const commitRename = () => {
    const trimmed = name.trim()
    if (trimmed && trimmed !== preset.name && !isNameTooLong(name)) onRename(trimmed)
    setEditing(false)
  }

  return (
    <div className="preset-row">
      {editing ? (
        // 编辑行不是折叠开关,但沿用同一个折叠头的行样式(含 user-select 禁选)
        <div className="preset-row-head collapsible-header">
          <span className={`tri ${open ? "open" : ""}`} aria-hidden="true">
            <IconArrowRight width={12} height={12} />
          </span>
          <div className="name-field">
            <input
              className="preset-rename-input"
              autoFocus
              value={name}
              onChange={e => setName(e.target.value)}
              onBlur={commitRename}
              onKeyDown={e => {
                if (e.key === "Enter" && !isNameTooLong(name)) commitRename()
                if (e.key === "Escape") {
                  setName(preset.name)
                  setEditing(false)
                }
              }}
            />
            <NameLimitHint name={name} />
          </div>
        </div>
      ) : (
        <CollapsibleHeader
          as="button"
          variant="preset-row"
          open={open}
          onToggle={() => setOpen(!open)}
          title={preset.name}
          summary={presetSummary(preset, t)}
        />
      )}

      {open && (
        <div className="preset-row-body">
          {/* Preset 的字面量是全局值;断点只用于解析 variable 的只读显示,
              不提供 Preset breakpoint selector 或 per-breakpoint 写入口。 */}
          {byProperty.size === 0 && <p className="hint">{t("preset.emptySummary")}</p>}
          {(["padding", "gap", "borderRadius"] as FusedProperty[]).map(prop => {
            const bindings = byProperty.get(prop)
            if (!bindings || bindings.length === 0) return null
            const propOpen = openProp(prop)
            return (
              <PresetPropertySection
                key={prop}
                property={prop}
                label={t(PROPERTY_KEY[prop])}
                open={propOpen}
                onToggle={() => toggleProp(prop, !propOpen)}
                bindings={bindings}
                variables={variables.filter(tok => tok.category === PROPERTY_CATEGORY[prop])}
                breakpoints={breakpoints}
                doc={doc}
                breakpointId={effectiveBpId}
                selectionMixed={selectionMixed}
                driftedSlots={driftedSlots}
                links={preset.links ?? {}}
                disabled={disabled}
                readOnlyTitle={readOnlyTitle}
                // ui-full-audit P1-A #2:孤儿格子查退休名单里的原名字(和 Layer 页同一份)
                deletedVariableName={id => findRetiredById(doc, id)?.name ?? null}
                onBind={(slots, variableId) => onSlotBind(prop, slots, variableId)}
                onSetValue={(slots, value) => onSlotSetValue(prop, slots, value)}
                onToggleLink={(slots, linked) => onToggleLink(prop, slots, linked)}
                modes={preset.modes ?? {}}
                onModeChange={unified => onModeChange(prop, unified)}
                onRemoveProperty={() => onRemoveProperty(prop)}
              />
            )
          })}

          {available.length > 0 ? (
            <div className="preset-add">
              <button
                ref={addRef}
                className="preset-add-btn"
                onClick={() => setAdding(o => !o)}
                aria-expanded={adding}
                disabled={disabled}
                title={readOnlyTitle ?? undefined}
              >
                <IconAdd width={14} height={14} />
                <span>{t("preset.addProperty")}</span>
                <IconArrowDown width={12} height={12} />
              </button>
              {adding && (
                <Popover anchor={addRef} onClose={() => setAdding(false)} className="preset-add-popover">
                  {available.map(p => {
                    // 被搁置过的属性 → 点它直接还原,不再弹变量选择器;
                    // 那一项右侧标 Restore,点之前就知道会还原()。
                    const shelved = preset.shelved?.[p] !== undefined
                    return (
                      <button
                        key={p}
                        className="picker-item"
                        onClick={() => {
                          setAdding(false)
                          if (shelved) onRestoreProperty(p)
                          else setPickVariable(p)
                        }}
                      >
                        <span>{t(PROPERTY_KEY[p])}</span>
                        {shelved && <span className="preset-restore-mark">{t("preset.restoreHint")}</span>}
                      </button>
                    )
                  })}
                </Popover>
              )}
              {pickVariable && (
                <PresetVariablePicker
                  property={pickVariable}
                  anchor={addRef}
                  variables={variables.filter(tok => tok.category === PROPERTY_CATEGORY[pickVariable])}
                  breakpoints={breakpoints}
                  doc={doc}
                  breakpointId={effectiveBpId}
                  selectionMixed={selectionMixed}
                  onPick={variableId => {
                    onAddBinding(pickVariable, variableId)
                    setPickVariable(null)
                  }}
                  onClose={() => setPickVariable(null)}
                />
              )}
            </div>
          ) : (
            <p className="hint preset-all-covered">{t("preset.allCovered")}</p>
          )}

          <div className="preset-row-actions">
            <button
              className="btn-center"
              onClick={onApply}
              disabled={disabled || !canApply}
              title={readOnlyTitle ?? (canApply ? undefined : t("preset.applyDisabledHint"))}
            >
              {t("preset.apply")}
            </button>
            <button
              className="btn-center"
              onClick={() => {
                setName(preset.name)
                setEditing(true)
              }}
              disabled={disabled}
              title={readOnlyTitle ?? undefined}
            >
              {t("preset.rename")}
            </button>
            <button
              type="button"
              className="danger-icon"
              // tooltip 说清删的是谁 —— 图标本身就是 Delete,复述一遍零信息量
              title={readOnlyTitle ?? t("common.deleteNamed", { name: preset.name })}
              aria-label={t("common.deleteNamed", { name: preset.name })}
              disabled={disabled}
              onClick={onRemove}
            >
              <IconDelete width={14} height={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * + Add property 选完属性后的 variable 选择器 —— 复用 SlotCell 的 picker 视觉语言
 * (picker-item + variable-value 右侧淡显值),不另造一套。
 */
function PresetVariablePicker({
  property,
  anchor,
  variables,
  breakpoints,
  doc,
  breakpointId,
  selectionMixed,
  onPick,
  onClose,
}: {
  property: FusedProperty
  anchor: React.RefObject<HTMLElement | null>
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  doc: CaliperDocument
  breakpointId: string | null
  selectionMixed: boolean
  onPick: (variableId: string) => void
  onClose: () => void
}) {
  const { t } = useI18n()

  return (
    <Popover anchor={anchor} onClose={onClose} className="slot-picker">
      <div className="view-pop-label">{t(PROPERTY_KEY[property])}</div>
      {/* variable 列表 + 贴着行弹出的断点详情卡(只读:不传 onSetValue) */}
      <VariablePickerList
        variables={variables}
        breakpoints={breakpoints}
        breakpointId={breakpointId}
        selectionMixed={selectionMixed}
        doc={doc}
        onSelect={onPick}
      >
        {variables.length === 0 && <div className="picker-empty">{t("picker.noVariables")}</div>}
      </VariablePickerList>
    </Popover>
  )
}

// ─────────────────────────────────────────────────────────────

function SelectionZone({
  tf,
  coverage,
  breakpointId,
  selectionMixed,
  disabled,
  disabledTitle,
  onAudit,
  onCanvasDirty,
  viewOpen,
  onToggleView,
}: {
  tf: ReturnType<typeof useCaliper>
  coverage: CoverageReadResult | null
  breakpointId: string | null
  selectionMixed: boolean
  disabled: boolean
  /** 置灰原因(权限不足 / 只读)—— 传给禁用控件当 title */
  disabledTitle?: string
  onAudit: (filter?: AuditFilter) => void
  /** 写路径返回 canvasDirty 时让 App 层显式重算派生数字 */
  onCanvasDirty?: () => void
  /** 视图记忆 —— 三个分区的展开态(App 层持有) */
  viewOpen: Record<string, boolean>
  onToggleView: (key: string, value: boolean) => void
}) {
  const { t } = useI18n()
  const { selection, doc } = tf

  // 没选中时也把控件画出来(置灰) —— 界面结构保持稳定,
  // 不会「一选中就凭空冒出三块东西」,视线也不用重新找位置
  const empty = selection.nodes.length === 0

  // 展开态统一从视图记忆读()—— 记忆里有 → 用记忆;
  // 没有 → 各分区自己的首次默认(ui-full-audit D3,author 已):
  // 核心高频区(padding / gap / borderRadius)默认展开;
  // grid 只在当前图层是 Grid 容器时渲染(见 gridVisible),默认展开;
  // 低频或易不适用的 sticky / size / anchor 首次默认折叠成摘要行,
  // 手动展开后照常进 viewOpen 记忆,不被默认值覆盖。
  // key = property(稳定且唯一)。
  const open: Record<string, boolean> = {
    padding: viewOpen["padding"] ?? true,
    gap: viewOpen["gap"] ?? true,
    borderRadius: viewOpen["borderRadius"] ?? true,
    sticky: viewOpen["sticky"] ?? false,
    grid: viewOpen["grid"] ?? true,
    size: viewOpen["size"] ?? false,
    anchor: viewOpen["anchor"] ?? false,
  }
  const toggleOpen = (property: string, value: boolean) => onToggleView(property, value)

  const multi = selection.logicalCount > 1
  const first = selection.snapshots[0]
  // unsupported / error / 未就绪 → 无数字,副行显示明确的不可用说明
  const cov = coverageDisplay(coverage)
  const noLayout = selection.logicalNoLayout
  // 只要有一个开了布局,padding/gap 就还有意义;一个都没开才整块禁用
  const anyHasLayout = selection.snapshots.some(s => s.hasLayout)
  // 只读库的禁用 tooltip 复用 readOnlyTitle(Library 页同一套判定)
  // 权限不足时也要给出原因 —— 优先权限原因,其次只读原因
  const readOnlyTitle =
    disabledTitle ??
    (tf.persistState !== "read-only"
      ? null
      : t(readOnlyTitleKey(tf.readOnlyReason)))
  // 「把当前值存成 variable」需要库权限 —— 与绑定(画布权限)分开置灰
  const createVariableDisabled = !tf.can("library.createVariable")
  const createVariableDisabledHint = createVariableDisabled
    ? t(tf.permissionReason("library.createVariable") ?? "perm.readOnlyProject")
    : undefined
  // sticky 只受整体禁用影响 —— 不要求布局(padding / gap 才依赖 layout)
  const sectionDisabledForSticky = disabled || empty
  // BRIEF B:只有全部选中图层的布局都是 grid 才显示网格分区
  const gridVisible =
    !empty && selection.snapshots.length > 0 && selection.snapshots.every(snapshot => snapshot.layoutType === "grid")
  const sectionDisabledForGrid = disabled || empty

  return (
    <section>
      {/* 标题行 —— 设计稿 title-row:名字在左(sentence case),右侧 Desktop · Stack */}
      <div
        className={`selection-title${!empty && !multi ? " selection-title-sticky" : ""}`}
      >
        <h3 className="selection-name">
          {empty
            ? selection.unsupported
              ? t("selection.unsupported")
              : t("selection.empty")
            : multi
              ? t("selection.multi", { n: selection.logicalCount })
              : first?.name}
        </h3>
        {!empty && !multi && first?.breakpointName && (
          <span className="selection-context">
            {/* 断点名统一走 BreakpointLabel —— 主断点自动跟 ★ 图标 */}
            <BreakpointLabel
              bp={
                doc.breakpoints.find(b => b.name === first.breakpointName) ?? {
                  name: first.breakpointName,
                  isPrimary: false,
                }
              }
            />
            {first.hasLayout && (
              <>
                {" · "}
                {t(first.layoutType === "grid" ? "layout.grid" : "layout.stack")}
              </>
            )}
          </span>
        )}
      </div>

      {/* S01b —— Layer 空态:提示 + 分隔线 + 未绑定图层入口 + 覆盖率副行。
          `Review unbound layers` 打开审计并切到 Unbound(差异表 L5 重做版)。 */}
      {empty && !selection.unsupported && (
        <div className="s01b">
          <p className="hint">{t("selection.emptyHint")}</p>
          <div className="s01b-divider" aria-hidden="true" />
          <p className="hint">{t("selection.orReview")}</p>
          <p className="s01b-coverage">
            {cov.unavailable
              ? t(cov.unavailable)
              : t("selection.coverageLine", {
                  percent: cov.percent ?? 0,
                  bound: cov.bound ?? 0,
                  total: cov.total ?? 0,
                })}
          </p>
          <button
            className="s01b-review"
            onClick={() => onAudit("unbound")}
            // 会拉开半屏抽屉,且作用域是本页 —— 两件事标签都没说
            title={t("selection.reviewUnboundHint")}
          >
            {t("selection.reviewUnbound")}
          </button>
        </div>
      )}
      {empty && selection.unsupported && (
        <p className="hint">{t("selection.unsupportedHint")}</p>
      )}

      {!empty && noLayout > 0 && anyHasLayout && (
        <div className="banner warn">
          {t("selection.noLayout", { n: noLayout })}
        </div>
      )}

      {/* 预设在属性控件**之上** —— 它是更高一层的动作:
          先决定「这是个卡片」,再微调具体某条边。 */}
      {!empty && (
        <PresetBar
          tf={tf}
          disabled={disabled}
          breakpointId={breakpointId}
          onCanvasDirty={onCanvasDirty}
        />
      )}

      {/* 一个都没开布局时,把原因在这里说一次,不再塞进分区标题(1.2) */}
      {!empty && !anyHasLayout && (
        <div className="banner warn">
          {t("selection.needsLayout")}
        </div>
      )}

      {/* 所有可改分区的外框 —— 引导高亮(Set values manually)圈这个容器,
          以后加 Anchor / Size Restriction 分区时自动包进去,不许写死分区数。 */}
      <div className="layer-sections" data-highlight="layer-sections">
      {(
        [
          ["padding", t("section.padding")],
          ["gap", t("section.gap")],
          ["borderRadius", t("section.radius")],
        ] as [FusedProperty, string][]
      ).map(([property, label]) => {
        // 「该不该显示」和「能不能用」分开 —— busy 只进 disabled,
        // 一进渲染条件,每次写入控件就会卸载再挂上,界面抽动。
        const sectionUnavailable = empty || (needsLayout(property) && !anyHasLayout)
        const sectionDisabled = disabled || sectionUnavailable
        // 标题栏不再拼原因;空态才需要 unavailableReason(1.2)
        const reason = empty ? t("selection.empty") : null
        const unified = selection.modes[property] !== "individual"
        return (
          <Fragment key={property}>
          <LayerSection
            title={label}
            summary={propertySummary(selection.snapshots, property, unified)}
            open={open[property]}
            onToggle={() => toggleOpen(property, !open[property])}
            headRight={
              <>
                {/* 顺序即视觉顺序:行右对齐,联动芯片在左、All/Sides 恒贴右
                    (用户 2026-08-13:箭头不该从右边出现顶开 All/Sides) */}
                {!sectionUnavailable && !unified && (
                  <LinkChips
                    property={property}
                    links={selection.links}
                    disabled={sectionDisabled}
                    onToggle={(slots, linked) =>
                      void tf.setLinked(property, slots as Slot<FusedProperty>[], linked)
                    }
                  />
                )}
                {!sectionUnavailable && (
                  <ModeSeg
                    unified={unified}
                    disabled={sectionDisabled}
                    onModeChange={u => void tf.setUnifiedMode(property, u)}
                  />
                )}
              </>
            }
          >
            <BoxControl
              property={property}
              label={label}
              headless
              nodes={selection.selected}
              variables={doc.variables.filter(t => t.category === PROPERTY_CATEGORY[property])}
              breakpoints={doc.breakpoints}
              doc={doc}
              breakpointId={breakpointId}
              selectionMixed={selectionMixed}
              // padding / gap 在没开布局的 Frame 上根本不生效 —— 整块禁用并置灰,
              // 比让人绑完发现没反应要好
              disabled={sectionDisabled}
              disabledReason={readOnlyTitle}
              unavailableReason={reason}
              resolve={variableId => {
                const variable = doc.variables.find(t => t.id === variableId)
                return variable ? resolvedNumber(resolveVariable(doc, variable, breakpointId)) : null
              }}
              deletedVariableName={id => findRetiredById(doc, id)?.name ?? null}
              createVariableDisabled={createVariableDisabled}
              createVariableDisabledHint={createVariableDisabledHint}
              onRestore={() => {
                // Restore 返回 canvasDirty(真实写画布时) → 让 App 显式重算派生数字
                void tf.reapplyBindings().then(r => {
                  if (r.canvasDirty) onCanvasDirty?.()
                })
              }}
              onAdoptValue={(variableId, px) => {
                void tf.setVariableValue(variableId, breakpointId ?? "*", px)
                tf.setStatus("status.variableWritten")
              }}
              onBind={(slot, scope, variableId) => {
                // setBindingScoped 返回 canvasDirty —— 绑定值和画布现值相同
                // 时不写画布、画布根不响,派生数字停在旧值,这里显式让 App 重算
                const apply = (property: FusedProperty, slots: readonly Slot<FusedProperty>[], variableId: string | null) => {
                  void tf.setBindingScoped(property, slots, variableId).then(r => {
                    if (r.canvasDirty) onCanvasDirty?.()
                  })
                }
                // 「取消勾选」类操作:解开**别的**格子,自己保留
                if (scope === "pair-off" || scope === "all-off") {
                  const others = scopeSlots(
                    property,
                    slot,
                    scope === "pair-off" ? "pair" : "all"
                  ).filter(s => s !== slot)
                  if (others.length > 0) apply(property, others, null)
                  return
                }
                apply(property, scopeSlots(property, slot, scope), variableId)
              }}
              mode={selection.modes[property] ?? "unified"}
              links={selection.links}
              onToggleLink={(slots, linked) => {
                void tf.setLinked(property, slots as Slot<FusedProperty>[], linked)
              }}
              onSetRaw={(slot, px) => tf.setRawValue(property, slot, px)}
              onSetRadiusRaw={(_slot, token) => void tf.setRadiusRaw(token)}
              onCreateRadiusVariable={(_slot, _scope, name, token) =>
                void tf.createRadiusVariableFromValue(name, token)
              }
              onSetVariableValue={(variableId, bp, v) =>
                void tf.setVariableValue(variableId, bp, v)
              }
              onCreateVariable={(slot, scope, name, px) =>
                tf.createVariableFromValue(
                  property,
                  scopeSlots(property, slot, scope),
                  name,
                  px
                )
              }
              onCreateExpressionVariable={(slot, scope, name, value) =>
                void tf.createExpressionVariable(
                  property,
                  scopeSlots(property, slot, scope),
                  name,
                  value
                )
              }
            />
          </LayerSection>
          {/* BRIEF D:网格分区放在 Gap 之后 */}
          {property === "gap" && gridVisible && (
            <LayerSection
              title={t("section.grid")}
              summary={multiGridSummary(selection.snapshots)}
              open={open.grid}
              onToggle={() => toggleOpen("grid", !open.grid)}
              unavailable={empty}
            >
              <GridControl
                nodes={selection.selected}
                variables={gridCategoryVariables(doc.variables)}
                breakpoints={doc.breakpoints}
                breakpointId={breakpointId}
                selectionMixed={selectionMixed}
                doc={doc}
                grids={selection.snapshots.map(snapshot => snapshot.gridState)}
                disabled={sectionDisabledForGrid}
                disabledHint={readOnlyTitle}
                createVariableDisabled={createVariableDisabled}
                createVariableDisabledHint={createVariableDisabledHint}
                resolve={variableId => {
                  const variable = doc.variables.find(candidate => candidate.id === variableId)
                  return variable ? resolvedNumber(resolveVariable(doc, variable, breakpointId)) : null
                }}
                deletedVariableName={id => findRetiredById(doc, id)?.name ?? null}
                onBind={(slot: GridSlot, variableId) => {
                  void tf.setBindingScoped("grid", [slot], variableId).then(r => {
                    if (r.canvasDirty) onCanvasDirty?.()
                  })
                }}
                onSetRaw={(slot: GridSlot, px) => void tf.setRawValue("grid", slot, px)}
                onCreateVariable={(slot: GridSlot, name, px) =>
                  tf.createVariableFromValue("grid", [slot], name, px)
                }
                onCreateExpressionVariable={(slot: GridSlot, name, value) =>
                  tf.createExpressionVariable("grid", [slot], name, value)
                }
                onRestore={() => {
                  void tf.reapplyBindings().then(r => {
                    if (r.canvasDirty) onCanvasDirty?.()
                  })
                }}
                onAdoptValue={(variableId, px) => {
                  void tf.setVariableValue(variableId, breakpointId ?? "*", px)
                  tf.setStatus("status.variableWritten")
                }}
                onSetVariableValue={(variableId, bp, value) =>
                  void tf.setVariableValue(variableId, bp, value)
                }
              />
            </LayerSection>
          )}
        </Fragment>
      )
    })}

      {/* 粘性分区放在现有属性分区最后(BRIEF D) */}
      <LayerSection
        title={t("section.sticky")}
        summary={multiStickySummary(selection.snapshots, t("lib.value.off"))}
        open={open.sticky}
        onToggle={() => toggleOpen("sticky", !open.sticky)}
        unavailable={empty}
      >
        <StickyControl
          nodes={selection.selected}
          variables={stickyCategoryVariables(doc.variables)}
          breakpoints={doc.breakpoints}
          breakpointId={breakpointId}
          selectionMixed={selectionMixed}
          doc={doc}
          positions={selection.snapshots.map(snapshot => snapshot.position)}
          trapped={
            selection.snapshots.some(snapshot => snapshot.stickyTrapped === true)
              ? true
              : selection.snapshots.some(snapshot => snapshot.stickyTrapped === null)
                ? null
                : false
          }
          singleColumn={
            selection.snapshots.some(snapshot =>
              stickySingleColumnRisk({
                position: snapshot.position,
                stickyTop: snapshot.values.sticky,
                parent: snapshot.stickyParent,
              })
            )
              ? true
              : selection.snapshots.some(snapshot => snapshot.stickyParent === null)
                ? null
                : false
          }
          disabled={sectionDisabledForSticky}
          disabledHint={readOnlyTitle}
          createVariableDisabled={createVariableDisabled}
          createVariableDisabledHint={createVariableDisabledHint}
          resolve={variableId => {
            const variable = doc.variables.find(candidate => candidate.id === variableId)
            return variable ? resolvedNumber(resolveVariable(doc, variable, breakpointId)) : null
          }}
          deletedVariableName={id => findRetiredById(doc, id)?.name ?? null}
          onBind={variableId => {
            void tf.setBindingScoped("sticky", ["top"], variableId).then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onSetRaw={px => void tf.setRawValue("sticky", "top", px)}
          onCreateVariable={(name, px) =>
            tf.createVariableFromValue("sticky", ["top"], name, px)
          }
          onCreateExpressionVariable={(name, value) =>
            tf.createExpressionVariable("sticky", ["top"], name, value)
          }
          onRestore={() => {
            void tf.reapplyBindings().then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onAdoptValue={(variableId, px) => {
            void tf.setVariableValue(variableId, breakpointId ?? "*", px)
            tf.setStatus("status.variableWritten")
          }}
          onSetVariableValue={(variableId, bp, value) =>
            void tf.setVariableValue(variableId, bp, value)
          }
        />
      </LayerSection>

      {/* 尺寸分区(第 7 行 D):六个分量、值可带单位;放在现有属性分区最后 */}
      <LayerSection
        title={t("section.size")}
        summary={multiSizeSummary(selection.snapshots)}
        open={open.size}
        onToggle={() => toggleOpen("size", !open.size)}
        unavailable={empty}
      >
        <SizeControl
          nodes={selection.selected}
          variables={sizeCategoryVariables(doc.variables)}
          breakpoints={doc.breakpoints}
          breakpointId={breakpointId}
          selectionMixed={selectionMixed}
          doc={doc}
          disabled={disabled || empty}
          disabledHint={readOnlyTitle}
          createVariableDisabled={createVariableDisabled}
          createVariableDisabledHint={createVariableDisabledHint}
          resolve={variableId => {
            const variable = doc.variables.find(candidate => candidate.id === variableId)
            return variable ? resolvedNumber(resolveVariable(doc, variable, breakpointId)) : null
          }}
          deletedVariableName={id => findRetiredById(doc, id)?.name ?? null}
          onBind={(slot, variableId) => {
            void tf.setBindingScoped("size", [slot], variableId).then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onSetRaw={(slot, token) => void tf.setSizeRaw(slot, token)}
          onCreateVariable={(slot, name, token) => tf.createSizeVariableFromValue(slot, name, token)}
          onRestore={() => {
            void tf.reapplyBindings().then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onAdoptSizeValue={(variableId, token) =>
            void tf.adoptSizeValue(variableId, breakpointId ?? "*", token)
          }
          onSetVariableValue={(variableId, bp, value) => void tf.setVariableValue(variableId, bp, value)}
        />
      </LayerSection>

      {/* 锚点分区(B4):四个 pin、只对绝对 / 固定定位开放;放在属性分区最后 */}
      <LayerSection
        title={t("section.anchor")}
        summary={multiAnchorSummary(selection.snapshots)}
        open={open.anchor}
        onToggle={() => toggleOpen("anchor", !open.anchor)}
        unavailable={empty}
      >
        <AnchorControl
          nodes={selection.selected}
          variables={anchorCategoryVariables(doc.variables)}
          breakpoints={doc.breakpoints}
          breakpointId={breakpointId}
          selectionMixed={selectionMixed}
          doc={doc}
          positions={selection.snapshots.map(snapshot => snapshot.position)}
          disabled={disabled || empty}
          disabledHint={readOnlyTitle}
          createVariableDisabled={createVariableDisabled}
          createVariableDisabledHint={createVariableDisabledHint}
          resolve={variableId => {
            const variable = doc.variables.find(candidate => candidate.id === variableId)
            return variable ? resolvedNumber(resolveVariable(doc, variable, breakpointId)) : null
          }}
          deletedVariableName={id => findRetiredById(doc, id)?.name ?? null}
          onBind={(slot, variableId) => {
            void tf.setBindingScoped("anchor", [slot], variableId).then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onSetRaw={(slot, px) => void tf.setAnchorRaw(slot, px)}
          onCreateVariable={(slot, name, px) =>
            tf.createVariableFromValue("anchor", [slot], name, px)
          }
          onCreateExpressionVariable={(slot, name, value) =>
            tf.createExpressionVariable("anchor", [slot], name, value)
          }
          onRestore={() => {
            void tf.reapplyBindings().then(r => {
              if (r.canvasDirty) onCanvasDirty?.()
            })
          }}
          onAdoptValue={(variableId, px) => {
            void tf.setVariableValue(variableId, breakpointId ?? "*", px)
            tf.setStatus("status.variableWritten")
          }}
          onSetVariableValue={(variableId, bp, value) =>
            void tf.setVariableValue(variableId, bp, value)
          }
        />
      </LayerSection>
      </div>
    </section>
  )
}

/** padding 和 gap 依赖布局;radius 不依赖 */
function needsLayout(property: FusedProperty): boolean {
  return property === "padding" || property === "gap"
}

/**
 * 预设条 —— variable 之上的一层。
 *
 * 层级关系:**预设 → variable → 数值**。选中图层先套预设(一步到位),
 * 需要微调时再进下面的方框控件改具体某条边。
 */
function PresetBar({
  tf,
  disabled,
  breakpointId,
  onCanvasDirty,
}: {
  tf: ReturnType<typeof useCaliper>
  disabled: boolean
  breakpointId: string | null
  /** 套预设写路径返回 canvasDirty 时让 App 层显式重算派生数字 */
  onCanvasDirty?: () => void
}) {
  const { t } = useI18n()
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState("")
  // 新建预设的属性勾选。默认 = 这个图层在该属性上有可收的内容(第 2 条)。
  // 只在命名态存在;Escape / 建完 / 换选中图层时和命名行一起清掉。
  const [include, setInclude] = useState<Record<FusedProperty, boolean>>({
    padding: false,
    gap: false,
    borderRadius: false,
    sticky: false,
    grid: false,
    size: false,
    anchor: false,
  })
  const anyIncluded = include.padding || include.gap || include.borderRadius
  // usePreset 返回 canvasDirty —— 预设值和画布现值相同时不写画布,
  // 画布根不响,派生数字停在旧值,这里显式让 App 重算
  const applyPreset = (presetId: string | null) => {
    void tf.usePreset(presetId).then(r => {
      if (r.canvasDirty) onCanvasDirty?.()
    })
  }
  // 只读库的禁用 tooltip 复用 readOnlyTitle(和其它分区同一套判定)
  const readOnlyTitle =
    tf.persistState !== "read-only"
      ? null
      : t(readOnlyTitleKey(tf.readOnlyReason))

  const current = tf.doc.presets.find(p => p.id === tf.selection.presetId)
  // 套着预设但绑定被单独改过 —— 如实标出来,不自作主张改回去
  const drifted =
    current !== undefined &&
    tf.selection.selected.length > 0 &&
    presetDriftSlots(
      current,
      tf.selection.selected[0].values,
      tf.doc.variables,
      tf.doc.breakpoints,
      breakpointId ?? tf.doc.breakpoints.find(b => b.isPrimary)?.id ?? tf.doc.breakpoints[0]?.id ?? null,
      tf.doc.scale
    ).size > 0

  // 1.2 第 2 条:默认勾选 = 该属性有可收内容(有绑定,或画布值至少一格读得出 px)
  const hasContent = (property: FusedProperty): boolean => {
    const layer = tf.selection.selected[0]
    return layer
      ? hasCapturableContent(layer.bindings, layer.values, property)
      : false
  }

  const startCreate = () => {
    // 每次点开重新按「这个图层有没有可收内容」算默认勾选(第 5 条)
    setInclude({
      padding: hasContent("padding"),
      gap: hasContent("gap"),
      borderRadius: hasContent("borderRadius"),
      // 预设编辑器的属性勾选不含 sticky / grid(本期只做 Layer 页与 CLI)
      sticky: false,
      grid: false,
      size: false,
      anchor: false,
    })
    setNaming(true)
    setName("")
  }
  const submitCreate = () => {
    if (!name.trim() || isNameTooLong(name)) return
    // 🔴 建的时候把勾选的属性带下去 —— 撞名对话的两条分支也都透传(见 useCaliper)
    const properties = (["padding", "gap", "borderRadius"] as FusedProperty[]).filter(
      p => include[p]
    )
    if (properties.length === 0) return
    void tf.createPreset(name.trim(), properties)
    setNaming(false)
    setName("")
  }

  // 🔴 命名态开着时选中图层变了 → 关掉命名行并清空。否则会拿 A 图层的勾选去建
  // B 图层的预设(第 6 条)。用 useEffect 盯 tf.selection.nodes[0]?.id。
  const namingSelIdRef = useRef<string | null>(null)
  useEffect(() => {
    const id = tf.selection.nodes[0]?.id ?? null
    if (id === namingSelIdRef.current) return
    namingSelIdRef.current = id
    if (naming) {
      setNaming(false)
      setName("")
    }
  }, [tf.selection.nodes, naming])

  return (
    <div className="preset-bar">
      {/* 第一行:预设选择 + 常驻 New preset(旧款,见 Figma PresetBar 母版) */}
      <div className="row">
        <select
          className={`preset-select${tf.selection.presetId ? "" : " placeholder"}`}
          value={tf.selection.presetId ?? ""}
          disabled={disabled}
          onChange={e => applyPreset(e.target.value || null)}
        >
          <option value="">{t("preset.none")}</option>
          {tf.doc.presets.map(preset => (
            <option key={preset.id} value={preset.id}>
              {preset.name}
            </option>
          ))}
        </select>
        <button
          className="btn-center"
          disabled={disabled}
          title={readOnlyTitle ?? t("preset.saveAsHint")}
          onClick={startCreate}
        >
          {t("preset.new")}
        </button>
      </div>

      {/* 属性勾选行 —— 只在命名态出现,和命名行同生同灭。默认勾选 =
          该属性有可收内容(有绑定或画布值读得出 px);没内容的属性:不勾 + disabled +
          tooltip 说为什么。 */}
      {naming && (
        <div className="preset-include" role="group" aria-label={t("preset.includeGroup")}>
          {(["padding", "gap", "borderRadius"] as FusedProperty[]).map(property => {
            const has = hasContent(property)
            return (
              // 🔴 disabled 的 <input> 不派发 mouseover —— title 挂在外层 label 上(第 7 条)
              <label
                key={property}
                className="check-row"
                title={has ? undefined : t("preset.noContentHint")}
              >
                <input
                  type="checkbox"
                  className="check-input"
                  checked={include[property]}
                  onChange={e =>
                    setInclude(prev => ({ ...prev, [property]: e.target.checked }))
                  }
                  disabled={!has}
                />
                {t(PROPERTY_KEY[property])}
              </label>
            )
          })}
        </div>
      )}

      {/* 新建预设的命名行 */}
      {naming && (
        <div className="row">
          <div className="name-field">
            <input
              className="preset-name-input"
              autoFocus
              placeholder={t("preset.name")}
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !isNameTooLong(name)) submitCreate()
                if (e.key === "Escape") {
                  setNaming(false)
                  setName("")
                }
              }}
            />
            <NameLimitHint name={name} />
          </div>
          <button
            className="btn-center"
            onClick={submitCreate}
            disabled={!name.trim() || !anyIncluded || isNameTooLong(name)}
            title={
              isNameTooLong(name)
                ? t("name.tooLong", { max: NAME_MAX })
                : !anyIncluded
                  ? t("preset.createNoPropertyHint")
                  : !name.trim()
                    ? t("preset.createDisabledHint")
                    : undefined
            }
          >
            {t("common.create")}
          </button>
        </div>
      )}

      {/* (取代 的「恒占位」):摘要行只在**真的绑了 preset** 时渲染 ——
          没绑 preset 时不再为它预留行高,Preset 区自然 hug(selector + New preset)。
          有 preset 时这一行恒在且与 drift 无关,保证「绑 A ↔ 绑 B」不跳。 */}
      {current && (
        <p className="hint preset-summary">
          <b>{current.name}</b> · {presetSummary(current, t)}
        </p>
      )}

      {/* Modified —— 行内两个动作(旧款第三行)。按钮用短标签,完整解释放 title(2026-08-13:
          长译文会把按钮挤截断)。
          只在**真的偏离**时才渲染这一行 —— 不预留稳定槽位、不用
          visibility:hidden 占位。Preset 区高度随实际内容动态变化:Modified 出现就
          自然增高,消失就完全退出布局、自然缩回。这是预期行为,不做 anti-layout-jump
          占位。 */}
      {drifted && current && (
        <div className="row preset-modified-row">
          {/* 3.2:Modified 缺一个 tooltip —— 用户悬停知道「被改的是什么、相对谁」 */}
          <span className="preset-modified" title={t("preset.modifiedHint", { name: current.name })}>
            {t("preset.modified")}
          </span>
          <button
            className="link"
            disabled={disabled}
            title={t("preset.revert")}
            onClick={() => applyPreset(current.id)}
          >
            {t("preset.revertShort")}
          </button>
          <button
            className="link"
            disabled={disabled}
            title={t("preset.update")}
            onClick={() => void tf.savePresetFromSelection(current.id)}
          >
            {t("preset.updateShort")}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * 把「范围」翻译成实际要写的**具体**分量列表。
 *
 * `all` 展开成该属性的全部分量,而不是写一条 `slot:"all"` ——
 * 数据里不再有整体绑定的概念(理由见 core/types.ts 的 Binding 注释)。
 */
function scopeSlots(
  property: FusedProperty,
  slot: SlotRef<FusedProperty>,
  scope: BindScope
): Slot<FusedProperty>[] {
  const all = SLOTS[property] as readonly Slot<FusedProperty>[]

  if (scope === "all" || slot === ALL_SLOTS) return [...all]
  if (scope === "pair") {
    const opposite = oppositeSlot(property, slot)
    return opposite ? [slot, opposite] : [slot]
  }
  return [slot]
}

function NewVariableRow({
  onAdd,
  fixedCategory,
  disabled = false,
  readOnlyTitle = null,
}: {
  onAdd: (name: string, category: VariableCategory) => Promise<unknown>
  /** 在分类小节里新建时 category 已经确定,不用再选 */
  fixedCategory?: VariableCategory
  /** read-only 时禁用新建 */
  disabled?: boolean
  readOnlyTitle?: string | null
}) {
  const { t } = useI18n()
  const [name, setName] = useState("")
  // 之前 category 写死成 spacing,导致圆角 variable 永远建不出来
  const [category, setCategory] = useState<VariableCategory>("spacing")
  const effective = fixedCategory ?? category
  const tooLong = isNameTooLong(name)

  const submit = async () => {
    if (!name.trim() || tooLong) return
    // 没建成(库放不下 / 撞名对话取消)时保留输入,用户不用重打
    if (await onAdd(name.trim(), effective)) setName("")
  }

  return (
    <div className="row">
      <div className="name-field">
        <input
          className="variable-name-input"
          placeholder={fixedCategory ? t("variable.new", { category: t(categoryKey(fixedCategory)) }) : t("variable.newGeneric")}
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => e.key === "Enter" && !disabled && !tooLong && void submit()}
          disabled={disabled}
          title={readOnlyTitle ?? undefined}
        />
        <NameLimitHint name={name} />
      </div>
      {/* ui-full-audit P1-A #1:分类选项遍历 CATEGORY_ORDER 全部分类 ——
          之前写死 spacing / radius,`size` / `position` / `sticky` / `layout` 建不出来,
          用户只能绕路去 Layer 格子「Save as variable」。 */}
      {!fixedCategory && (
        <select className="variable-category-select" value={category} onChange={e => setCategory(e.target.value as VariableCategory)} disabled={disabled}>
          {CATEGORY_ORDER.map(cat => (
            <option key={cat} value={cat}>
              {t(categoryKey(cat))}
            </option>
          ))}
        </select>
      )}
      <button className="btn-center" onClick={submit} disabled={disabled || !name.trim() || tooLong} title={readOnlyTitle ?? undefined}>
        {t("common.create")}
      </button>
    </div>
  )
}

function VariableRow({
  variable,
  breakpoints,
  doc,
  count,
  onSetValue,
  onRename,
  onRemove,
  disabled = false,
  readOnlyTitle = null,
}: {
  variable: DesignVariable
  breakpoints: readonly LogicalBreakpoint[]
  /** 第 3a 期:跟引用 / scale 用 */
  doc: CaliperDocument
  /** 当前页引用次数;null = 还没算出来 / 算不出来,不显示 */
  count: number | null
  onSetValue: (breakpointId: string, value: VariableValue | null) => void
  onRename: (name: string) => void
  onRemove: () => void
  /** read-only 时禁用改值 / 改名 / 删 */
  disabled?: boolean
  readOnlyTitle?: string | null
}) {
  const { t } = useI18n()
  // 第 3a 期显示口径(之二 库界面):纯数字的行照原来那份;有引用 / 关闭时
  // 把引用本身显示出来 —— 刻度 `×6 · 24`、引用 variable `→ 名字 · 24`、关闭用文案。
  const offText = t("lib.value.off")
  const column = hasRefValues(variable)
    ? refValueColumn(variable, breakpoints, doc, offText)
    : variableValueColumn(variable, breakpoints, doc)
  // 改名输入框 —— 受控草稿,判断「没变化/为空」置灰 Rename
  const [draft, setDraft] = useState(variable.name)
  const [clearTarget, setClearTarget] = useState<LogicalBreakpoint | null>(null)
  // 算式输入错误:按断点记,只标出错的那一格(和 SlotCell 的 `invalid` 同一套提示)
  const [exprErrors, setExprErrors] = useState<Record<string, string>>({})
  // 正在编辑的那一格草稿 —— 算式要逐字输入,不能用受控值把半截文本吃掉
  const [valueDraft, setValueDraft] = useState<{ bp: string; text: string } | null>(null)
  const trimmed = draft.trim()
  const renameDisabled = trimmed === "" || trimmed === variable.name

  /**
   * ui-full-audit P1-A #3:改名提交 —— 按钮和回车走同一份判据
   * (非空、未超长、确实改了名),之前只能点 Rename 按钮。
   */
  const submitRename = () => {
    if (renameDisabled || isNameTooLong(draft)) return
    onRename(trimmed)
    setDraft(trimmed)
  }

  /** 清掉某一格的算式错(没有错就不新建对象,避免白渲染) */
  const clearExprError = (bpId: string) => {
    setExprErrors(previous => {
      if (previous[bpId] === undefined) return previous
      const next = { ...previous }
      delete next[bpId]
      return next
    })
  }

  return (
    <details className="variable lib-variable" data-highlight={`variable:${variable.id}`}>
      {/* VariableRow 的 summary 改走 CollapsibleHeader —— 左侧三角与
          Library 分组头同一个展开信号;title = 名字 + (n) 用量,summary = 右侧值列 */}
      <CollapsibleHeader
        as="summary"
        variant="lib-variable"
        open={false}
        title={
          <>
            {/* variable 名后紧跟 (12) —— tertiary、只算当前页、0 也显示;
                hover tip 写明「当前页」(五语言),避免裸数字被当成全站用量 */}
            {/* 之二:名字仍是自动格式的排在后面、用次要文字色(判断和排序同一个函数) */}
            <span
              className={
                autoNameRank(variable, breakpoints) === 1
                  ? "variable-name auto-named"
                  : "variable-name"
              }
            >
              {variable.name}
            </span>
            {count !== null && (
              <span className="variable-usage" title={t("variable.usageOnPage", { n: count })}>
                ({count})
              </span>
            )}
          </>
        }
        summary={<code>{column.text}</code>}
        summaryTitle={column.tip}
      />

      {clearTarget && (
        <ClearValueConfirmDialog
          name={variable.name}
          breakpointName={clearTarget.name}
          disabled={disabled}
          disabledTitle={readOnlyTitle ?? undefined}
          onCancel={() => setClearTarget(null)}
          onConfirm={() => { onSetValue(clearTarget.id, null); setClearTarget(null) }}
        />
      )}

      <div className="values">
        {widestFirst(breakpoints).map(bp => {
          // value 只表示「这一档有没有自有值」;继承来的数字只在 placeholder。
          // 主断点把 `*` 当自家的值 —— 自有值取 values[primaryId] ?? values["*"]。
          const isPrimary = bp.isPrimary
          const ownRaw = isPrimary
            ? variable.values[bp.id] ?? variable.values[ANY_BREAKPOINT]
            : variable.values[bp.id]
          const resolution = resolveVariable(doc, variable, bp.id)
          const effective = resolvedNumber(resolution)
          const ownNumber = typeof ownRaw === "number" ? ownRaw : null
          // B1:自有值是算式时,格子显示 `= ...` 的文字形式(不是解析后的数字)——
          // 用户要能看见「这个值是怎么算出来的」;解析出的像素放在 hover title 里。
          const ownExpression = ownRaw !== undefined && isExprValue(ownRaw) ? ownRaw : null
          const exprError = exprErrors[bp.id]
          // 第 3a 期:自有值是引用时,格子显示解析后的数字;`"off"` / 失效显示 —。
          // 用户在这一格手动改数字 = 把该断点定格成纯数字(其它断点的引用原样保留)。
          const displayValue =
            ownNumber !== null
              ? String(ownNumber)
              : ownExpression !== null
                ? formatExpression(ownExpression, doc.variables)
                : ownRaw !== undefined && effective !== null
                  ? String(effective)
                  : ""
          const editableOwn =
            ownRaw !== undefined &&
            (ownNumber !== null || ownExpression !== null || effective !== null)
          const inherited = ownRaw === undefined && effective !== null
          const source = pickVariableValueAt(variable, bp.id, breakpoints)
          const sourceName = breakpoints.find(item => item.id === source?.breakpointId)?.name ?? t("variable.primaryBreakpointTip")
          /**
           * ui-full-audit P1-A #3:这一格的**提交** —— 只在 Enter / blur 跑。
           * 之前 onChange 每打一个字就 onSetValue:输 120 会连写 1→12→120 三条历史,
           * 删空准备重新输入时还会立刻弹出清空确认弹窗打断输入。
           * 返回 false = 算式解析不过,留在输入框里改,不关草稿、不写库。
           */
          const commitCell = (text: string): boolean => {
            if (isExpressionText(text)) {
              // B1 + 算式 2.0:以 `=` / `＝` 开头 = 算式输入 —— 和 CLI 共用 parseExpression
              const parsed = doc.scale
                ? parseExpression(text, doc.variables, { scale: doc.scale })
                : parseExpression(text, doc.variables)
              if (!parsed.ok) {
                setExprErrors(previous => ({ ...previous, [bp.id]: expressionErrorText(t, parsed) }))
                return false
              }
              clearExprError(bp.id)
              onSetValue(writeKeyForBreakpoint(isPrimary, bp.id, variable.values), parsed.value)
              return true
            }
            // 算式 2.0:#<px> 直接按最接近标尺档位索引绑定 ScaleRef
            const hashMatch = /^#(\d+(?:\.\d+)?)$/.exec(text.trim())
            if (hashMatch && doc.scale) {
              clearExprError(bp.id)
              const nearest = nearestScaleStep(Number(hashMatch[1]), doc.scale)
              onSetValue(writeKeyForBreakpoint(isPrimary, bp.id, variable.values), {
                ref: "scale",
                step: nearest.step,
              })
              return true
            }
            clearExprError(bp.id)
            // 同一份纯函数决定「该不该写、写什么」
            const decision = decideValueWrite(editableOwn, isPrimary, text)
            if (decision.kind === "none") return true
            if (decision.kind === "write" && decision.value === null) {
              setClearTarget(bp)
              return true
            }
            onSetValue(writeKeyForBreakpoint(isPrimary, bp.id, variable.values), decision.kind === "setZero" ? 0 : decision.value)
            return true
          }
          /**
           * 提交前先比一下 —— 没改就别写、也不弹清空确认;
           * 否则碰一下就离开输入框会凭空多一条历史。
           */
          const commitCellIfChanged = (text: string) => {
            if (text === displayValue) return
            const before = Number(displayValue.trim())
            const after = Number(text.trim())
            if (Number.isFinite(before) && Number.isFinite(after) && before === after) return
            commitCell(text)
          }
          const clearMessage = readOnlyTitle ?? (
            isPrimary
              ? t("variable.primaryBreakpointTip")
              : ownRaw === undefined
                ? (source ? t("variable.inheritedFrom", { bp: sourceName }) : t("variable.noValue"))
                : t("variable.clearValueHint")
          )
          return (
            <LibraryBreakpointValueRow
              key={bp.id}
              bp={bp}
              variable={variable}
              doc={doc}
              ownRaw={ownRaw}
              ownExpression={ownExpression}
              effective={effective}
              inherited={inherited}
              sourceName={sourceName}
              displayValue={displayValue}
              exprError={exprError}
              clearMessage={clearMessage}
              disabled={disabled}
              readOnlyTitle={readOnlyTitle}
              offText={offText}
              valueDraft={valueDraft}
              setValueDraft={setValueDraft}
              commitCell={commitCell}
              commitCellIfChanged={commitCellIfChanged}
              clearExprError={clearExprError}
              setExprError={(msg) => setExprErrors(previous => ({ ...previous, [bp.id]: msg }))}
              onSetValue={onSetValue}
              clearButton={
                <span className="variable-clear-wrap" title={clearMessage}>
                  <button
                    type="button"
                    className="variable-clear-value"
                    disabled={disabled || isPrimary || ownRaw === undefined}
                    title={clearMessage}
                    aria-label={clearMessage}
                    onClick={() => setClearTarget(bp)}
                  >
                    <IconRemove width={14} height={14} />
                  </button>
                </span>
              }
            />
          )
        })}
      </div>

      {/* 改名行 —— Rename 蓝色主按钮在输入框右侧,没变化/为空置灰;
          Delete 改成无底色的红色图标按钮(Icon=delete 14×14,颜色 --caliper-danger) */}
      <div className="row">
        <div className="name-field">
          <input
            className="rename"
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault()
                submitRename()
              }
            }}
            disabled={disabled}
            title={readOnlyTitle ?? undefined}
          />
          <NameLimitHint name={draft} />
        </div>
        <button
          className="framer-button-primary btn-center"
          disabled={renameDisabled || disabled || isNameTooLong(draft)}
          title={readOnlyTitle ?? (renameDisabled ? t("variable.renameDisabledHint") : t("variable.renameHint"))}
          onClick={submitRename}
        >
          {t("variable.rename")}
        </button>
        <button
          type="button"
          className="danger-icon"
          // tooltip 说清删的是谁 —— 图标本身就是 Delete,复述一遍零信息量
          title={readOnlyTitle ?? t("common.deleteNamed", { name: variable.name })}
          aria-label={t("common.deleteNamed", { name: variable.name })}
          disabled={disabled}
          onClick={onRemove}
        >
          <IconDelete width={14} height={14} />
        </button>
      </div>
      <p className="hint">
        {t(categoryKey(variable.category))}
        {count !== null && <> · {t("variable.usesOnPage", { n: count })}</>}
      </p>
    </details>
  )
}

function LibraryBreakpointValueRow({
  bp,
  variable,
  doc,
  ownRaw,
  ownExpression,
  effective,
  inherited,
  sourceName,
  displayValue,
  exprError,
  disabled,
  readOnlyTitle,
  offText,
  valueDraft,
  setValueDraft,
  commitCell,
  commitCellIfChanged,
  clearExprError,
  setExprError,
  onSetValue,
  clearButton,
}: {
  bp: LogicalBreakpoint
  variable: DesignVariable
  doc: CaliperDocument
  ownRaw: VariableValue | undefined
  ownExpression: import("../core/types.ts").ExprValue | null
  effective: number | null
  inherited: boolean
  sourceName: string
  displayValue: string
  exprError: string | undefined
  clearMessage: string
  disabled: boolean
  readOnlyTitle: string | null
  offText: string
  valueDraft: { bp: string; text: string } | null
  setValueDraft: React.Dispatch<React.SetStateAction<{ bp: string; text: string } | null>>
  commitCell: (text: string) => boolean
  commitCellIfChanged: (text: string) => void
  clearExprError: (bpId: string) => void
  setExprError: (msg: string) => void
  onSetValue: (breakpointId: string, value: VariableValue | null) => void
  clearButton: ReactNode
}) {
  const { t } = useI18n()
  const isPrimary = bp.isPrimary
  const candidates = doc.variables.filter(v => v.id !== variable.id)
  const [normalScaleHighlight, setNormalScaleHighlight] = useState(0)

  const exprHook = useExpressionInput({
    variables: candidates,
    scale: doc.scale,
    onSubmit: (_state, parsed) => {
      if (!parsed.ok) {
        setExprError(expressionErrorText(t, parsed))
        return
      }
      clearExprError(bp.id)
      onSetValue(writeKeyForBreakpoint(isPrimary, bp.id, variable.values), parsed.value)
      exprHook.setExpr(null)
      setValueDraft(null)
    },
    onCancel: () => {
      exprHook.setExpr(null)
      setValueDraft(null)
      clearExprError(bp.id)
    },
    onExit: () => {
      setValueDraft({ bp: bp.id, text: "" })
      clearExprError(bp.id)
    },
  })

  const activeDraft = valueDraft?.bp === bp.id ? valueDraft.text : null
  const normalScaleQuery =
    exprHook.expr === null && activeDraft !== null
      ? pendingScaleQuery(activeDraft, activeDraft.length)
      : null
  const normalScaleMatches =
    normalScaleQuery !== null ? matchScaleSteps(normalScaleQuery.text, doc.scale) : []

  const keepFocus = (e: React.MouseEvent) => e.preventDefault()

  return (
    <div className="value-wrap">
      <label
        className="value"
        title={bp.isPrimary ? t("variable.primaryBreakpointTip") : undefined}
      >
        <span>
          <BreakpointLabel bp={bp} starSize={12} />
        </span>
        <input
          ref={el => {
            exprHook.inputRef.current = el
          }}
          className={`variable-value-input${exprError || exprHook.liveError ? " invalid" : ""}`}
          type="text"
          inputMode="text"
          value={
            exprHook.expr !== null
              ? exprHook.expr.text
              : activeDraft !== null
                ? activeDraft
                : displayValue
          }
          aria-invalid={exprError || exprHook.liveError ? true : undefined}
          onFocus={() => {
            if (ownExpression !== null) {
              exprHook.setExpr(expressionInputFromValue(ownExpression, doc.variables))
              setValueDraft({ bp: bp.id, text: displayValue })
              return
            }
            setValueDraft({ bp: bp.id, text: displayValue })
          }}
          onSelect={e => {
            exprHook.handleSelect(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
          }}
          onBlur={() => {
            if (exprHook.expr !== null) {
              if (exprHook.parsed !== null) {
                if (exprHook.parsed.ok) {
                  clearExprError(bp.id)
                  onSetValue(
                    writeKeyForBreakpoint(isPrimary, bp.id, variable.values),
                    exprHook.parsed.value
                  )
                } else {
                  setExprError(expressionErrorText(t, exprHook.parsed))
                }
              }
              exprHook.setExpr(null)
              setValueDraft(null)
              return
            }
            commitCellIfChanged(activeDraft !== null ? activeDraft : displayValue)
            setValueDraft(null)
          }}
          onKeyDown={e => {
            if (exprHook.expr !== null) {
              exprHook.handleKeyDown(e)
              return
            }
            if (normalScaleMatches.length > 0 && doc.scale) {
              if (e.key === "ArrowDown") {
                e.preventDefault()
                setNormalScaleHighlight(prev => Math.min(prev + 1, normalScaleMatches.length - 1))
                return
              }
              if (e.key === "ArrowUp") {
                e.preventDefault()
                setNormalScaleHighlight(prev => Math.max(prev - 1, 0))
                return
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault()
                const picked =
                  normalScaleMatches[Math.min(normalScaleHighlight, normalScaleMatches.length - 1)]
                if (picked) {
                  clearExprError(bp.id)
                  onSetValue(writeKeyForBreakpoint(isPrimary, bp.id, variable.values), {
                    ref: "scale",
                    step: picked.step,
                  })
                  setValueDraft(null)
                }
                return
              }
            }
            if (e.key === "=" || e.key === "＝") {
              e.preventDefault()
              clearExprError(bp.id)
              const current = activeDraft !== null ? activeDraft : displayValue
              exprHook.setExpr(startExpressionFrom(current))
              return
            }
            if (e.key === "Enter") {
              if (commitCell(activeDraft !== null ? activeDraft : displayValue)) {
                setValueDraft(null)
              }
              return
            }
            if (e.key === "Escape") {
              setValueDraft(null)
              clearExprError(bp.id)
            }
          }}
          placeholder={inherited ? String(effective) : "—"}
          title={
            readOnlyTitle ??
            exprError ??
            (exprHook.liveError ? expressionErrorText(t, exprHook.liveError) : undefined) ??
            (ownRaw !== undefined && typeof ownRaw !== "number"
              ? refValueText(ownRaw, effective, doc.variables, offText)
              : inherited
                ? t("variable.inheritedFrom", { bp: sourceName })
                : undefined)
          }
          onChange={e => {
            const raw = e.target.value
            if (exprHook.expr !== null) {
              const handled = exprHook.handleChange(
                raw,
                e.target.selectionStart,
                e.target.selectionEnd
              )
              if (handled) {
                setValueDraft({ bp: bp.id, text: raw })
                return
              }
            }
            if (isExpressionText(raw)) {
              clearExprError(bp.id)
              exprHook.setExpr(
                replaceText(
                  startExpressionFrom(""),
                  raw,
                  e.target.selectionStart,
                  e.target.selectionEnd
                )
              )
              setValueDraft({ bp: bp.id, text: raw })
              return
            }
            setNormalScaleHighlight(0)
            setValueDraft({ bp: bp.id, text: raw })
            clearExprError(bp.id)
          }}
          disabled={disabled}
        />
        {clearButton}
      </label>

      {exprHook.expr !== null && exprHook.autofixes.length > 0 && exprHook.parsed?.ok && (
        <div className="picker-autofix-pill variable-expr-autofix">
          <span>{t("picker.autofixLabel")}</span>
          <code>{formatExpression(exprHook.parsed.value, doc.variables)}</code>
        </div>
      )}

      {exprHook.expr !== null && exprHook.scaleMatches.length > 0 && doc.scale && (
        <div className="variable-expr-match">
          {exprHook.scaleMatches.map((item, idx) => (
            <button
              key={item.step}
              type="button"
              className={`picker-item${idx === Math.min(exprHook.scaleHighlight, exprHook.scaleMatches.length - 1) ? " kb-active" : ""}`}
              onMouseDown={keepFocus}
              onClick={() => exprHook.pickScaleStep(item.step)}
            >
              <span>
                #{item.px}
                {item.nearest && <span className="picker-scale-near">{t("picker.scaleNearest")}</span>}
              </span>
              <span className="picker-item-hint">scale:{item.step}</span>
            </button>
          ))}
        </div>
      )}

      {exprHook.expr !== null && exprHook.scaleMatches.length === 0 && exprHook.matches.length > 0 && (
        <div className="variable-expr-match">
          {exprHook.matches.slice(0, 6).map(candidate => (
            <button
              key={candidate.id}
              type="button"
              className={`picker-item${exprHook.highlightedVariable?.id === candidate.id ? " kb-active" : ""}`}
              onMouseDown={keepFocus}
              onClick={() => exprHook.pickVariable(candidate)}
            >
              <span>{candidate.name}</span>
            </button>
          ))}
        </div>
      )}

      {exprHook.expr === null && normalScaleMatches.length > 0 && doc.scale && (
        <div className="variable-expr-match">
          {normalScaleMatches.map((item, idx) => (
            <button
              key={item.step}
              type="button"
              className={`picker-item${idx === Math.min(normalScaleHighlight, normalScaleMatches.length - 1) ? " kb-active" : ""}`}
              onMouseDown={keepFocus}
              onClick={() => {
                clearExprError(bp.id)
                onSetValue(writeKeyForBreakpoint(isPrimary, bp.id, variable.values), {
                  ref: "scale",
                  step: item.step,
                })
                setValueDraft(null)
              }}
            >
              <span>
                #{item.px}
                {item.nearest && <span className="picker-scale-near">{t("picker.scaleNearest")}</span>}
              </span>
              <span className="picker-item-hint">scale:{item.step}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export type AuditFilter = "unbound" | "all"
type AuditSort = "frequency" | "valueAsc" | "valueDesc"

/**
 * 审计抽屉内容 —— O11 半屏。
 *
 * 共用件:
 * - 抽屉外壳(白底 + 顶边 divider + 把手 + 从底栏升起)= App 层同一个 SplitPane
 * - 组头(三角 + 属性名)= 与 Library 同一个 `.lib-group` / `.lib-group-summary` 结构
 * - 值列 = **直接调 `variableValueColumn()`**(和 Library VariableRow 同一份,)
 * - 数值读法 = `formatPropertyRead()`(已有,Layer / Preset 共用;审计的签名读法
 * 走 variableValueColumn,两处都是同一套「只列已定义断点、>3 折叠」的规则)
 */
export function AuditView({
  result,
  variables,
  breakpoints,
  doc,
  coverage,
  initialFilter = "unbound",
  onAdopt,
  onAdoptExisting,
  onLocate,
  adoptDisabled = false,
  adoptDisabledTitle = null,
}: {
  result: AuditResult
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 完整值模型:算式 / 引用 / 刻度都要能解析出 px 才能参与推荐 */
  doc: ResolveContext
  coverage: CoverageReadResult | null
  initialFilter?: AuditFilter
  onAdopt: (entry: AuditEntry, name: string) => void
  onAdoptExisting: (entry: AuditEntry, variableId: string) => void
  onLocate: (entry: AuditEntry) => void
  /** adopt 需要库 + 画布权限 —— 不够时整块置灰并说明原因 */
  adoptDisabled?: boolean
  adoptDisabledTitle?: string | null
}) {
  const { t } = useI18n()
  const [filter, setFilter] = useState<AuditFilter>(initialFilter)
  const [sort, setSort] = useState<AuditSort>("frequency")
  // 抽屉已打开时再点「收编现有值」/「Review unbound layers」,
  // 要跟着调用方指定的 filter 走 —— 不许停留在用户上次手动选的分类。
  useEffect(() => {
    setFilter(initialFilter)
  }, [initialFilter])
  const [active, setActive] = useState<AuditEntry | null>(null)
  const [name, setName] = useState("")
  const [bindValue, setBindValue] = useState("")
  const [nameHint, setNameHint] = useState(false)
  // 建议名是**真正的初值**,不是只给看的假象 ——
  // touched 标记「用户有没有手动改过」,决定要不要保留浅灰视觉。
  const [touched, setTouched] = useState(false)
  const nameInput = useRef<HTMLInputElement>(null)

  const mixedNodes = result.mixed.reduce((n, m) => n + m.nodeIds.length, 0)
  // unsupported / error / 未就绪 → 不渲染 0 of 0
  const cov = coverageDisplay(coverage)

  const openEntry = (entry: AuditEntry) => {
    const next = active === entry ? null : entry
    setActive(next)
    // spec-check:展开时把已有的推荐 variable 预选进下拉;不自动绑定,
    // 用户仍要点 Bind。没有推荐就照旧空着。
    setBindValue(next ? recommendVariable(next, variables, breakpoints, doc)?.variable.id ?? "" : "")
    setName(next ? suggestedName(entry) : "")
    setTouched(false)
    setNameHint(false)
    if (next) {
      // 下一次渲染后 input 才挂上,再全选
      setTimeout(() => {
        const el = nameInput.current
        if (el) {
          el.focus()
          el.select()
        }
      }, 0)
    }
  }

  const doCreate = (entry: AuditEntry) => {
    if (adoptDisabled) return
    const trimmed = name.trim()
    // Create 空名字时仍是蓝色主按钮 —— 点了只出黄提示,不灰掉
    // 超长名字直接不提交(按钮置灰,红字由 NameLimitHint 给出)
    if (!trimmed || isNameTooLong(name)) {
      setNameHint(true)
      return
    }
    onAdopt(entry, trimmed)
    setName("")
    setNameHint(false)
    setActive(null)
  }

  const doBind = (entry: AuditEntry) => {
    if (adoptDisabled) return
    if (!bindValue) return
    onAdoptExisting(entry, bindValue)
    setBindValue("")
    setActive(null)
  }

  /** 值列排序的参照值:取签名里最宽断点的那一档 */
  const keyValue = (entry: AuditEntry) => {
    let best: number | null = null
    let bestOrder = -Infinity
    for (const bp of breakpoints) {
      const v = entry.signature[bp.id] ?? entry.signature["*"]
      if (v === undefined) continue
      if (bp.order > bestOrder) {
        bestOrder = bp.order
        best = v
      }
    }
    return best ?? 0
  }

  /** 排序在**每个属性组内部**,不跨组混(设计稿 O11) */
  const groupEntries = (property: FusedProperty) => {
    let list = result.entries.filter(e => e.property === property)
    if (filter === "unbound") list = list.filter(e => e.alreadyBound < e.logicalLayers)
    list = [...list]
    if (sort === "frequency") list.sort((a, b) => b.logicalLayers - a.logicalLayers) // R34.1:和显示的数字同一口径
    else if (sort === "valueAsc") list.sort((a, b) => keyValue(a) - keyValue(b))
    else list.sort((a, b) => keyValue(b) - keyValue(a))
    return list
  }

  // ui-full-audit P1-A #7:「未绑定」筛完为 0 时要给出口 —— 之前抽屉里就是一片空白,
  // 也不会走进 entries.length === 0 的空态分支。
  const AUDIT_PROPERTIES: readonly FusedProperty[] = ["padding", "gap", "borderRadius"]
  const visibleCount = AUDIT_PROPERTIES.reduce((n, p) => n + groupEntries(p).length, 0)
  const unboundEmpty = filter === "unbound" && result.entries.length > 0 && visibleCount === 0

  const scope = (
      <p className="audit-scope">
        {cov.unavailable
          ? t(cov.unavailable)
          : t("audit.subtitle", {
              bound: cov.bound ?? 0,
              total: cov.total ?? 0,
            })}
        {mixedNodes > 0 && (
          <span className="audit-mixed" title={t("audit.mixedHint")}>
            {" · "}
            {t("audit.mixed", { n: mixedNodes })}
          </span>
        )}
      </p>
  )

  if (result.entries.length === 0 && mixedNodes === 0) {
    return <div className="audit">{scope}<div className="banner">{t("audit.none")}</div></div>
  }

  return (
    <div className="audit">
      {scope}

      {/* 筛选分段 Unbound / All —— 没有 Fixed。
          aria-label 换成描述这个组**做什么**的说法 —— 它是把结果列表收窄的
          筛选器,复用界面里已有的 Filter 词(view.search 已经是 Filter…);旧 key 是
          只有读屏听得到的死文案,已连同五语言删掉。 */}
      <div className="audit-toolbar">
        <SegmentedControl
          className="seg library-seg"
          aria-label={t("audit.filter")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "unbound", label: t("audit.unbound") },
            { value: "all", label: t("audit.all") },
          ]}
        />
        <AuditSortChip sort={sort} onSort={setSort} />
      </div>

      {/* 按属性分组,组头与 Library 同一个结构 */}
      {/* ui-full-audit P1-A #5:组头走 t(PROPERTY_KEY[property]) ——
          之前是写死的英文属性名常量,中日法西下抽屉组头仍是英文。 */}
      {(["padding", "gap", "borderRadius"] as FusedProperty[]).map(property => {
        const list = groupEntries(property)
        if (list.length === 0) return null
        return (
          <details key={property} className="lib-group audit-group" open>
            <CollapsibleHeader as="summary" variant="audit-group" open={false} title={t(PROPERTY_KEY[property])} />
            {list.map(entry => (
              <AuditEntryRow
                key={entry.property + ":" + Object.entries(entry.signature).map(([k, v]) => `${k}=${v}`).join(",")}
                entry={entry}
                breakpoints={breakpoints}
                variables={variables}
                doc={doc}
                active={active === entry}
                name={name}
                bindValue={bindValue}
                nameHint={nameHint}
                touched={touched}
                nameInputRef={nameInput}
                onToggle={() => openEntry(entry)}
                onName={value => {
                  setName(value)
                  setTouched(true)
                  setNameHint(false)
                }}
                onBind={v => setBindValue(v)}
                onCreate={() => doCreate(entry)}
                onBindNow={() => doBind(entry)}
                onLocate={() => onLocate(entry)}
                adoptDisabled={adoptDisabled}
                adoptDisabledTitle={adoptDisabledTitle}
              />
            ))}
          </details>
        )
      })}

      {/* 筛完 0 项 —— 说清原因并给切回「全部」的出口 */}
      {unboundEmpty && (
        <p className="hint audit-unbound-empty">
          {t("audit.unboundEmpty")}
          <button type="button" className="audit-show-all" onClick={() => setFilter("all")}>
            {t("audit.showAll")}
          </button>
        </p>
      )}

      {/* Mixed —— 配不上的图层,只显示不参与批量 Adopt */}
      {result.mixed.length > 0 && (
        <details className="lib-group audit-group audit-mixed-group" open>
          <CollapsibleHeader as="summary" variant="audit-group" open={false} title={t("audit.mixedGroup")} />
          {result.mixed.map((m, i) => (
            <div key={i} className="usage audit-entry">
              <div className="audit-entry-row">
                <span className="audit-signature">
                  {m.value}px
                </span>
                <span className="audit-count">
                  {t("audit.layers", { n: m.nodeIds.length })}
                  {" · "}
                  {t("audit.mixedReason", { bp: m.bpName })}
                </span>
              </div>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

/**
 * 审计新建行的建议 variable 名 —— category + 签名值拼接。
 * 它是打开行时的**初值**(回车即可建成),不是只给看的假象。
 * 数据模型没有「单位」概念,名字里也不该带单位()。
 */
function suggestedName(entry: AuditEntry): string {
  return `${entry.property}.${Object.values(entry.signature).join("-")}`
}

/** 排序 chip —— 和 Library 的 View chip 同一套视觉,共用 ChipSelect */
function AuditSortChip({ sort, onSort }: { sort: AuditSort; onSort: (s: AuditSort) => void }) {
  const { t } = useI18n()

  const options: [AuditSort, MessageKey][] = [
    ["frequency", "audit.sort.frequency"],
    ["valueAsc", "audit.sort.valueAsc"],
    ["valueDesc", "audit.sort.valueDesc"],
  ]

  return (
    <ChipSelect
      className="audit-sort-chip"
      icon={<IconSort width={14} height={14} />}
      label={t(`audit.sort.${sort}` as MessageKey)}
      // 图标 + 缩写标签 —— 说不出它管排序这些结果
      hint={t("audit.sortHint")}
    >
      {close => (
        <>
          <div className="view-pop-label">{t("audit.sortBy")}</div>
          {options.map(([value, key]) => (
            <button
              key={value}
              className={`picker-item ${sort === value ? "on" : ""}`}
              onClick={() => {
                onSort(value)
                close()
              }}
            >
              <span>{t(key)}</span>
              {sort === value && <IconDone width={12} height={12} />}
            </button>
          ))}
        </>
      )}
    </ChipSelect>
  )
}

/**
 * coverage board 的值列 —— 不再在第三个断点后省略号。
 * 两种形态(用户给的方案):
 * all (各断点值都一样)→ `all 15`,一个数就够,大幅省宽
 * sides (不等)→ 逐断点列出,主断点的数字后加 ★ 图标
 * 省略规则只在真放不下时才生效(CSS text-overflow 兜底),不写死断点数。
 */
function AuditSignature({
  signature,
  property,
  breakpoints,
}: {
  signature: Record<string, number>
  property: FusedProperty
  breakpoints: readonly LogicalBreakpoint[]
}) {
  const { t, lang } = useI18n()
  // spec-check:窄断点和主断点取值相同 → 用现有签名文字的颜色提示,不新增行 / 按钮
  const missed = missedChange({ property, signature }, breakpoints)
  const missedTitle = missed
    ? t("audit.sameAsPrimaryHint", {
        bps: joinNames(lang, missed.narrower.map(bp => bp.name)),
        primary: missed.primary.name,
      })
    : null
  const signatureClass = missed ? "audit-signature audit-warn" : "audit-signature"
  const defined = widestFirst(breakpoints).filter(bp => signature[bp.id] !== undefined)
  const tip = defined.map(d => `${d.name} ${signature[d.id]}`).join(" · ")

  if (defined.length === 0) {
    const v = signature[ANY_BREAKPOINT]
    return (
      <span className="audit-signature" title={tip || (v === undefined ? undefined : t("coverage.allValue", { value: String(v) }))}>
        <span className="audit-signature-text">
          {v === undefined ? "—" : t("coverage.allValue", { value: String(v) })}
        </span>
      </span>
    )
  }

  const distinct = new Set(defined.map(d => signature[d.id]))
  if (distinct.size === 1) {
    return (
      <span className={signatureClass} title={missedTitle ?? tip}>
        <span className="audit-signature-text">
          {t("coverage.allValue", { value: String(signature[defined[0].id]) })}
        </span>
      </span>
    )
  }

  // U08:值序列拆成「主断点(含)之前」与「之后」两段独立文字盒,★ 作为不收缩的
  // 固定项夹在中间。inline-flex 容器上的 text-overflow 对匿名 flex item 不生效,
  // 真机表现为硬裁切;文字落进各自的 block 盒后 ellipsis 才真正渲染,而 ★ 在盒外
  // 不会被裁掉,宽屏下位置仍紧跟主断点数值。
  const primaryIndex = defined.findIndex(d => d.isPrimary)
  const splitAt = primaryIndex < 0 ? defined.length : primaryIndex + 1
  const before = defined.slice(0, splitAt)
  const after = defined.slice(splitAt)
  const segment = (items: readonly LogicalBreakpoint[], startIndex: number) =>
    items.map((d, j) => `${startIndex + j > 0 ? " · " : ""}${d.name} ${signature[d.id]}`).join("")

  return (
    <span className={signatureClass} title={missedTitle ?? tip}>
      <span className="audit-signature-text">{segment(before, 0)}</span>
      {primaryIndex >= 0 && (
        <span
          className="audit-sig-star"
          title={t("variable.primaryBreakpointTip")}
          aria-hidden="true"
        >
          <IconStar width={10} height={10} />
        </span>
      )}
      {after.length > 0 && (
        <span className="audit-signature-text">{segment(after, splitAt)}</span>
      )}
    </span>
  )
}

/** 一条审计 entry:整行是展开器;右端 ⌖ 选中图层;全绑了就地变 Adopted ✓ */
function AuditEntryRow({
  entry,
  breakpoints,
  variables,
  doc,
  active,
  name,
  bindValue,
  nameHint,
  touched,
  nameInputRef,
  onToggle,
  onName,
  onBind,
  onCreate,
  onBindNow,
  onLocate,
  adoptDisabled = false,
  adoptDisabledTitle = null,
}: {
  entry: AuditEntry
  breakpoints: readonly LogicalBreakpoint[]
  variables: readonly DesignVariable[]
  doc: ResolveContext
  active: boolean
  name: string
  bindValue: string
  nameHint: boolean
  /** 用户有没有手动改过建议名 —— 决定浅灰视觉是否保留 */
  touched: boolean
  nameInputRef: React.RefObject<HTMLInputElement>
  onToggle: () => void
  onName: (value: string) => void
  onBind: (value: string) => void
  onCreate: () => void
  onBindNow: () => void
  onLocate: () => void
  /** adopt 入口置灰(库 + 画布权限不足) */
  adoptDisabled?: boolean
  adoptDisabledTitle?: string | null
}) {
  const { t } = useI18n()
  const fullyBound = entry.alreadyBound >= entry.logicalLayers

  const candidates = variables.filter(t => t.category === PROPERTY_CATEGORY[entry.property])
  // 和展开时同一个纯函数:只给下拉写 title,不改选项、不加按钮
  const recommended = recommendVariable(entry, variables, breakpoints, doc)
  const bindTitle = adoptDisabled
    ? (adoptDisabledTitle ?? undefined)
    : recommended && bindValue === recommended.variable.id
      ? recommended.kind === "exact"
        ? t("audit.bindExactHint")
        : t("audit.bindNearHint", { px: recommended.maxDelta })
      : undefined

  return (
    <div className="usage audit-entry">
      <div className="audit-entry-row">
        <button
          type="button"
          className="link audit-expander"
          onClick={onToggle}
          aria-expanded={active}
        >
          <span className={`tri ${active ? "open" : ""}`} aria-hidden="true">
            <IconArrowRight width={12} height={12} />
          </span>
          <AuditSignature
            signature={entry.signature}
            property={entry.property}
            breakpoints={breakpoints}
          />
          <span className="audit-count">
            {entry.alreadyBound > 0
              ? t("audit.countBound", { bound: entry.alreadyBound, n: entry.logicalLayers })
              : t("audit.layers", { n: entry.logicalLayers })}
          </span>
        </button>
        {fullyBound ? (
          <span className="audit-adopted">
            <IconDone width={12} height={12} />
            {t("audit.adoptedTag")}
          </span>
        ) : (
          <button
            type="button"
            className="link audit-locate"
            title={t("audit.locateHint")}
            onClick={onLocate}
          >
            <IconMyLocation width={14} height={14} />
          </button>
        )}
      </div>

      {active && (
        <div className="audit-actions">
          {/* ① 绑到已有 variable —— 未选时 Bind 置灰 */}
          {candidates.length > 0 && (
            <div className="row audit-bind-row">
              <select
                className="audit-bind-select"
                value={bindValue}
                onChange={e => onBind(e.target.value)}
                disabled={adoptDisabled}
                title={bindTitle}
              >
                <option value="">{t("audit.bindExisting")}</option>
                {candidates.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <button
                className="btn-center"
                disabled={!bindValue || adoptDisabled}
                title={adoptDisabled ? (adoptDisabledTitle ?? undefined) : t("audit.bindHint")}
                onClick={onBindNow}
              >
                {t("audit.bind")}
              </button>
            </div>
          )}
          {/* ② 名字输入 + px ▾ + Create(空名字仍蓝色,点了出黄提示) */}
          <div className="row">
            <input
              ref={nameInputRef}
              className={(!touched ? "audit-suggest" : "") + (nameHint ? " audit-name-warn" : "")}
              value={name}
              onChange={e => onName(e.target.value)}
              onFocus={e => {
                if (name === "") e.target.select()
              }}
              onKeyDown={e => {
                if (e.key === "Enter") onCreate()
              }}
              disabled={adoptDisabled}
              title={adoptDisabled ? (adoptDisabledTitle ?? undefined) : t("audit.createNew")}
            />
            <button
              className="btn-center"
              title={
                adoptDisabled
                  ? (adoptDisabledTitle ?? undefined)
                  : isNameTooLong(name)
                    ? t("name.tooLong", { max: NAME_MAX })
                    : t("audit.createHint")
              }
              onClick={onCreate}
              disabled={isNameTooLong(name) || adoptDisabled}
            >
              {t("common.create")}
            </button>
          </div>
          <NameLimitHint name={name} />
          {nameHint && <p className="hint audit-warn">{t("audit.emptyNameHint")}</p>}
        </div>
      )}
    </div>
  )
}

function LayerSection({
  title,
  summary,
  open,
  onToggle,
  unavailable = false,
  headRight,
  children,
}: {
  title: string
  summary: string
  open: boolean
  onToggle: () => void
  unavailable?: boolean
  headRight?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <div className="layer-section">
      {/* 整行可点 —— 点击热区是整条 header(标题 + 分隔线 + 留白),
          不只标题文字;摘要保持自己的 span 并 stopPropagation,它是数值文本,
          不该变成折叠触发器(也别被 user-select:none 禁掉复制)。 */}
      <div
        className={`layer-section-head ${unavailable ? "unavailable" : ""}`}
        onClick={e => {
          // CollapsibleHeader 按钮自己会切 —— 别让它冒泡到行上再切一次(等于没切)
          if ((e.target as HTMLElement).closest("button")) return
          onToggle()
        }}
      >
        {/* 折叠头用共用组件;分隔线 + 摘要保持按钮外的兄弟位(点击热区不变) */}
        <CollapsibleHeader
          as="button"
          variant="layer"
          open={open}
          onToggle={onToggle}
          title={title}
        />
        <span className="layer-section-divider" aria-hidden="true" />
        {/* 摘要恒在标题行右侧 —— 展开态不再移到内容下方(用户 2026-08-13 ) */}
        {summary && (
          <span
            className="layer-section-summary"
            onClick={e => e.stopPropagation()}
          >
            {summary}
          </span>
        )}
      </div>
      {/* chip(All/Sides + 联动)属于分区内容 —— 收起时一起收进去 */}
      {open && headRight && <div className="layer-section-chips">{headRight}</div>}
      {open && children}
    </div>
  )
}

/** 选中节点的属性摘要（支持多选）—— 数值来源是全部选中节点;读法与 Preset 页共用 formatPropertyRead */
function propertySummary(
  snapshots: readonly NodeSnapshot[],
  property: FusedProperty,
  unified: boolean
): string {
  if (snapshots.length === 0 || snapshots.every(s => s.values[property] == null)) return "—"
  // % 值保留单位(圆角 50% 曾显示成 all 50);px 仍去掉单位
  const rows = snapshots.map(snapshot =>
    snapshot.values[property] == null
      ? null
      : expand(property, snapshot.values[property] ?? null).map(summaryValuePart)
  )
  const merged = mergePartRows(rows)
  if (!merged || merged.every(p => p === "—")) return "—"
  // All 模式只讲一个值(all 24);Sides 才上下左右分别展示(用户 2026-08-13)
  return formatPropertyRead(property, merged, unified)
}

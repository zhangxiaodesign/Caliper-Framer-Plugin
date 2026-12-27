import type { FusedProperty } from "./core/cssValue.ts"
import { framer } from "@framer/plugin"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react"

import * as framerAdapter from "./adapters/framerAdapter.ts"
import { PROPERTY_CATEGORY, errorText, useCaliper } from "./ui/useCaliper.ts"
import {
  adoptEntry,
  auditCurrentPage,
  captureAuditedCanvasFingerprint,
  coverageCurrentPage,
  type AuditEntry,
  type AuditResult,
  type CoverageReadResult,
} from "./services/auditService.ts"
import { countUnresolvedOnPage, countUsageOnPage, runSync, type SyncProgress, type SyncReport, type SyncTargetingInput } from "./services/syncEngine.ts"
import { syncReportTitle } from "./ui/syncReportSummary.ts"
import { countUnresolvedByReason } from "./core/sync.ts"
import { changedVariables, nonVariableDocChanges, pendingChangeNames } from "./core/pendingChanges.ts"
import { readOnlyTitleKey } from "./ui/readOnlyTitle.ts"
import { coverageDisplay } from "./ui/coverageDisplay.ts"
import type { CaliperDocument } from "./core/types.ts"
import { CaliperPanel, type AuditFilter, type PanelTab } from "./ui/CaliperPanel.tsx"
import { ProbePanel } from "./ui/ProbePanel.tsx"
import { bindingConsistencySelfCheck } from "./bindingSelfCheck.ts"
import { SettingsPanel } from "./ui/SettingsPanel.tsx"
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx"
import { I18nProvider } from "./ui/i18n.tsx"
import { readAutoFocusLayer, readAutoSync, readConfirmSync, readDiagReport, writeAutoFocusLayer, writeConfirmSync } from "./ui/prefs.ts"
import { useI18n } from "./ui/useI18n.ts"
import { joinNames, type MessageKey } from "./ui/i18nDict.ts"
import { useViewMemory } from "./ui/viewMemory.ts"
import { AuditView } from "./ui/CaliperPanel.tsx"
import { SplitPane } from "./ui/SplitPane.tsx"
import { ConfirmDialog } from "./ui/ConfirmDialog.tsx"
import { IconArrowUp, IconClose, IconCollapseStrip, IconDone, IconWarning } from "./ui/Icons.tsx"
import { shouldAutoFocusLayerSelection } from "./ui/autoFocusLayer.ts"
import { setOverflowHits } from "./devOverflowStore.ts"
import { pushCanvasLog } from "./devCanvasLog.ts"
import { StripBar } from "./ui/StripBar.tsx"
import { Banner } from "./ui/Banner.tsx"
import { readStripMode, writeStripMode } from "./ui/prefs.ts"
import { FULL_HEIGHT, FULL_WIDTH, STRIP_HEIGHT, STRIP_WIDTH, sizeApplied } from "./ui/stripWindow.ts"
import {
  auditContentChanged,
  type AuditFingerprint,
  shouldMarkAuditOutdated,
} from "./core/canvasAudit.ts"
import "./App.css"

// 第 4b 期:小条模式是可选的常驻形态 —— 打开面板时就按上次选的模式给窗口尺寸。
// 只在这里定一次:先按完整面板 showUI、再在 React 里缩,会看到一次明显的收缩过程。
const stripOnOpen = readStripMode()
framer.showUI({
  position: "top right",
  // 对齐 Framer 自己属性面板的宽度;高度到「新建 variable」输入框露头即可。
  // 小条模式:内容区约 240×28(11-09 探针:内容区可小到 60×24)。
  width: stripOnOpen ? STRIP_WIDTH : FULL_WIDTH,
  height: stripOnOpen ? STRIP_HEIGHT : FULL_HEIGHT,
  // 11-15 真机:窗口被拖过尺寸后,resizable:true 时 Framer 沿用记住的大小、不听 showUI;
  // 小条模式关掉 resizable 就能缩到一条。展开时再打开,完整面板仍可拖。
  resizable: !stripOnOpen,
})

export function App() {
  return (
    <I18nProvider>
      {/* 顶层崩溃兜底 —— 渲染期抛异常时不再白屏。
          放在 I18nProvider **里面**,崩溃屏才有 t();正常情况下它是透传,零行为差异。 */}
      <ErrorBoundary>
        <Shell />
      </ErrorBoundary>
    </I18nProvider>
  )
}

type Tab = PanelTab | "settings" | "diagnostics"

/** 订阅 localStorage 里 auto-sync 键的变化 —— useSyncExternalStore 用的 */
function subscribeAutoSync(cb: () => void) {
  window.addEventListener("storage", cb)
  return () => window.removeEventListener("storage", cb)
}

/**
 * B3:Sync site 的状态位 —— 数字 = 自上次全站同步以来改过几个 variable,
 * 0 显示勾,不知道基线(null)时显示原来的圆点。
 * 单独成组件:底栏那颗按钮的条件已经够密,状态位不该再嵌三层三元。
 */
function SitePendingMark({ count }: { count: number | null }) {
  if (count === null) return <span className="sync-state pending" aria-hidden="true" />
  if (count === 0) {
    return (
      <span className="sync-state done" aria-hidden="true">
        <IconDone width={12} height={12} />
      </span>
    )
  }
  return (
    <span className="sync-state count" aria-hidden="true">
      {count}
    </span>
  )
}

/**
 * ui-full-audit P1-A #6 —— 进度属于哪个入口。
 *
 * progress 被 Sync page / Sync site / Coverage 审计 / Clear all unresolved /
 * Settings Reset 五个入口共用,之前底栏两颗同步按钮只要 progress 非 null
 * 就同时写成 `Syncing…` —— 点 Coverage 或 Reset 时误导用户以为在同步。
 * 引擎回调只给 SyncProgress,kind 由 App 层入口自己贴上。
 */
export type ProgressKind = "sync-page" | "sync-site" | "audit" | "reset" | "clear-orphans"

type AppProgress = SyncProgress & { kind: ProgressKind }

function Shell() {
  const { t, lang } = useI18n()
  const [tab, setTab] = useState<Tab>("layer")
  const tf = useCaliper()

  // 第 4b 期:小条模式。窗口尺寸在模块加载时已按 localStorage 里的选择给过一次,
  // 这里只管界面和「缩 / 展」;缩小前的实际宽高记下来,展开时回到它。
  const [strip, setStrip] = useState(stripOnOpen)
  const preStripSize = useRef({ width: FULL_WIDTH, height: FULL_HEIGHT })

  /**
   * 把窗口改到指定尺寸。返回这次有没有真的生效 ——
   * 11-09 真机:用户手动拖过窗口尺寸之后 showUI 的尺寸不再生效(关掉重开也不恢复)。
   * 没生效时不做别的补救:小条的布局本来就只占一行、顶部对齐(App.css .strip-panel)。
   */
  const resizeUI = useCallback(async (width: number, height: number) => {
    try {
      await framer.showUI({ position: "top right", width, height, resizable: width !== STRIP_WIDTH })
    } catch {
      return false
    }
    // 给宿主一点时间真的改完再量;量不到就当没生效
    await new Promise(resolve => setTimeout(resolve, 120))
    const applied = sizeApplied({ width: window.innerWidth, height: window.innerHeight }, { width, height })
    if (!applied && import.meta.env.DEV) {
      console.log(`[strip] showUI ${width}×${height} 没生效,实际内容区 ${window.innerWidth}×${window.innerHeight}`)
    }
    return applied
  }, [])

  const collapseToStrip = useCallback(() => {
    // 记「缩小前的宽高」要按实际内容区量:用户拖过窗口的话,他要回去的是他拖出来的大小
    preStripSize.current = {
      width: window.innerWidth || FULL_WIDTH,
      height: window.innerHeight || FULL_HEIGHT,
    }
    writeStripMode(true)
    setStrip(true)
    void resizeUI(STRIP_WIDTH, STRIP_HEIGHT)
  }, [resizeUI])

  const expandPanel = useCallback(() => {
    writeStripMode(false)
    setStrip(false)
    const { width, height } = preStripSize.current
    void resizeUI(width, height)
  }, [resizeUI])

  // 视图记忆(折叠展开态 + 滚动位置)按 tab 记,App 层持有 ——
  // 切 tab 时三个 zone 整个卸载,useState 的折叠态随之消失;存这里,切回来再恢复。
  const { read: readView, write: writeView } = useViewMemory()

  const contentRef = useRef<HTMLDivElement>(null)
  // tab 的镜像 ref —— switchTab 里要拿「切走前的 tab」去存滚动位置
  const tabRef = useRef<Tab>(tab)
  // 切走前把当前 tab 的 scrollTop 存进它的槽;换页后内容渲染完再恢复(useLayoutEffect,避免闪顶)
  const switchTab = useCallback(
    (next: Tab) => {
      const el = contentRef.current
      if (el && next !== tabRef.current) {
        writeView(tabRef.current, { scrollTop: el.scrollTop })
      }
      tabRef.current = next
      setTab(next)
    },
    [writeView]
  )
  // 切回来在内容渲染完之后恢复滚动位置(useLayoutEffect 在 paint 前跑,不闪一下顶部再跳)
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const saved = readView(tab).scrollTop
    if (saved > 0) el.scrollTop = saved
  }, [tab, readView])

  // 库为空时默认落 Library(首次上手 B7 直接可见),库非空仍默认 Layer。
  // 只在文档加载完判定一次,不跟着用户手动切换走。
  const initialTabDecided = useRef(false)
  useEffect(() => {
    if (tf.loading || initialTabDecided.current) return
    initialTabDecided.current = true
    switchTab(tf.doc.variables.length === 0 ? "library" : "layer")
  }, [tf.loading, tf.doc.variables.length, switchTab])

  // 同步 / 审计 / 覆盖率 —— 全部页面共享,底栏常驻(App 层持有,
  // 切标签不丢状态;之前这些状态住在 CaliperPanel 里,Settings 页没有底栏)
  const [progress, setProgress] = useState<AppProgress | null>(null)
  const [report, setReport] = useState<SyncReport | null>(null)
  const [audit, setAudit] = useState<AuditResult | null>(null)
  // refresh 三态:检测到画布编辑 → Outdated;Adopt 后自动刷新回 fresh
  const [auditOutdated, setAuditOutdated] = useState(false)
  const [auditFilter, setAuditFilter] = useState<AuditFilter>("unbound")
  // ui-full-audit D2:Coverage 抽屉当前高度 —— 保留的底部横幅靠它抬到抽屉上沿之上
  const [splitHeight, setSplitHeight] = useState(0)
  // ui-full-audit D2:进度条比例 —— 多页按页序,单页按页内节点;没有确定比例时 null
  const progressRatio = useMemo<number | null>(() => {
    if (!progress) return null
    if (progress.pageCount > 1) return Math.min(1, (progress.pageIndex + 1) / progress.pageCount)
    if (progress.pageNodes && progress.pageDone != null && progress.pageDone > 0)
      return Math.min(1, progress.pageDone / progress.pageNodes)
    return null
  }, [progress])
  // 待同步基线(B3)—— 页面 / 全站各记一份同步成功时的文档快照,只存内存、不落盘。
  // null = 这次会话还没同步过 → 两颗按钮照旧只显示状态点,不显示数字。
  const [siteBaseline, setSiteBaseline] = useState<CaliperDocument | null>(null)
  const [pageBaseline, setPageBaseline] = useState<CaliperDocument | null>(null)
  // 覆盖率芯片 —— 只算当前页,口径见 auditService.coverageCurrentPage。
  // null = 还没扫出结果;status 区分 ok / unsupported-root / error,不许把后两者当 0/0。
  const [coverage, setCoverage] = useState<CoverageReadResult | null>(null)
  // variable 用量 counts 的外部刷新钥匙 —— 画布根一变就 +1,
  // VariableList 把它加进重算依赖,「切页 / 绑格子数字不刷新」一起修掉。
  const [countsRefreshKey, setCountsRefreshKey] = useState(0)
  // variable 用量 counts 提升到不随 tab 卸载的 App 层 —— 切 tab 回来
  // 是已知值,不重扫也不闪。null = 还不知道(保持上一次呈现);失败不归零。
  const [counts, setCounts] = useState<ReadonlyMap<string, number> | null>(null)
  const countsVariablesRef = useRef(tf.doc.variables)
  countsVariablesRef.current = tf.doc.variables
  const countsVariableIds = tf.doc.variables.map(tok => tok.id).join("|")
  useEffect(() => {
    let alive = true
    void countUsageOnPage(countsVariablesRef.current)
      .then(map => {
        if (alive) setCounts(map)
      })
      .catch(() => {
        // 扫描失败 ≠ 问题消失 —— 保持上一次已知值,不归零
      })
    return () => {
      alive = false
    }
  }, [countsVariableIds, countsRefreshKey])

  // 当前页孤儿绑定计数 —— 提升到不随 tab 卸载的 App 层。
  // 初值 null = 还不知道(保持上一次呈现);只有确认为 0 才隐藏提示栏;
  // 扫描失败保持上一次的值(失败不等于问题消失),不归 0。
  const [unresolvedCount, setUnresolvedCount] = useState<number | null>(null)
  // Sync site 首次确认弹窗
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [dontAsk, setDontAsk] = useState(false)
  // 选中新图层时自动切到 Layer 页 —— 设置页可关,默认开
  const [autoFocusLayer, setAutoFocusLayer] = useState(readAutoFocusLayer)

  // 底栏两级标签 —— 空间不够时两个同步按钮同时切到最小文案。
  // 不许写死语言判断:用 ResizeObserver 量实际宽度,并加 8px 滞后防抖动。
  const toolbarRef = useRef<HTMLElement>(null)
  const [compact, setCompactState] = useState(false)
  const compactRef = useRef(false)
  /** 切到最小态那一刻的底栏宽度 —— 回宽超过它 +8px 才切回来 */
  const compactAt = useRef(0)

  const setCompact = useCallback((next: boolean) => {
    compactRef.current = next
    setCompactState(next)
  }, [])

  const measureToolbar = useCallback(() => {
    const el = toolbarRef.current
    if (!el) return
    if (!compactRef.current) {
      // 完整文案排不下 → 两个按钮一起切到最小态
      if (el.scrollWidth > el.clientWidth) {
        compactAt.current = el.clientWidth
        setCompact(true)
      }
    } else if (el.clientWidth >= compactAt.current + 8) {
      // 回宽了 8px 以上才切回来 —— 否则会在临界宽度反复抖动
      setCompact(false)
    }
  }, [setCompact])

  // 内容变了或盒子尺寸变了都重量一次(在 autoSync 声明之后挂 —— 依赖它)。
  // 依赖 compact:切回完整文案后立即复测,若仍放不下(临界宽度)就再切回最小态,
  // 不会卡在「完整文案被裁掉」的状态。
  const autoSync = useSyncExternalStore(subscribeAutoSync, readAutoSync)
  useLayoutEffect(() => {
    measureToolbar()
  }, [measureToolbar, compact, autoSync])

  // 窗口尺寸变化走 ResizeObserver —— 底栏变窄/变宽都触发重量
  useEffect(() => {
    const el = toolbarRef.current
    if (!el) return
    const ro = new ResizeObserver(measureToolbar)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measureToolbar])

  // 待同步清单由各自基线现算:文档一改就变,同步成功记下新基线后归零。
  // 只比 variable —— 断点表 / 预设 / revision 的动静不影响画布上的值。
  const siteChanges = useMemo(() => changedVariables(siteBaseline, tf.doc), [siteBaseline, tf.doc])
  const pageChanges = useMemo(() => changedVariables(pageBaseline, tf.doc), [pageBaseline, tf.doc])
  // P3:定向输入 —— 只有「变量值改动 + 没有其它文档改动」才定向;
  // 算不出来 / 空集 / 有其它改动一律返回 undefined(引擎全扫,和老行为一致)。
  const pageTargeting: SyncTargetingInput | undefined = useMemo(
    () => (pageChanges && pageChanges.length > 0 && !nonVariableDocChanges(pageBaseline, tf.doc)
      ? { changedVariableIds: pageChanges.map(change => change.id), nonVariableChanges: false }
      : undefined),
    [pageChanges, pageBaseline, tf.doc]
  )
  const siteTargeting: SyncTargetingInput | undefined = useMemo(
    () => (siteChanges && siteChanges.length > 0 && !nonVariableDocChanges(siteBaseline, tf.doc)
      ? { changedVariableIds: siteChanges.map(change => change.id), nonVariableChanges: false }
      : undefined),
    [siteChanges, siteBaseline, tf.doc]
  )
  // P3:自动同步 effect 的依赖表不能加基线相关值 —— 基线一更新就重臂 timer,
  // 会在「刚同步完」那一刻多跑一次无意义的全扫。用 ref 持有最新定向,
  // timer 触发时读当下值(和 autoSyncing / skipFirstDoc 同一套写法)。
  const targetingRef = useRef<{ page: SyncTargetingInput | undefined; site: SyncTargetingInput | undefined }>({
    page: undefined,
    site: undefined,
  })
  targetingRef.current = { page: pageTargeting, site: siteTargeting }
  const pagePending = pageChanges === null || pageChanges.length > 0
  const siteCount = siteChanges === null ? null : siteChanges.length
  // 数字只在「知道几个」时出现;0 是 ✓,null 是原来的点
  const sitePendingTitle = useMemo(() => {
    if (siteChanges === null || siteChanges.length === 0) return null
    const { names, rest } = pendingChangeNames(siteChanges)
    const joined = joinNames(lang, names)
    return rest > 0
      ? t("toolbar.pendingMore", { names: joined, rest })
      : t("toolbar.pending", { names: joined })
  }, [siteChanges, lang, t])

  // 诊断页是探针面板 —— 生产界面不出现,用 Cmd/Ctrl+Shift+D 唤起
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "D" || e.key === "d")) {
        switchTab(tabRef.current === "diagnostics" ? "layer" : "diagnostics")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [switchTab])

  const coverageSeq = useRef(0)
  const refreshCoverage = useCallback(async () => {
    const seq = ++coverageSeq.current
    try {
      const next = await coverageCurrentPage(tfRef.current.doc)
      if (seq === coverageSeq.current) setCoverage(next)
    } catch {
      // 扫描失败必须显式置状态 —— 不许静默保留旧数字,把「失败」冒充成合法覆盖率
      if (seq === coverageSeq.current) setCoverage({ status: "error" })
    }
  }, [])

  // /插件自己写完画布(静默窗口内)后自动重算,不再「静默过期」。
  // 三条约束:
  // 1. 防抖 250ms —— 连续绑好几格不要扫好几遍
  // 2. 自增序号 —— 异步回来时序号对不上就丢弃(快速切页/连点会撞)
  // 3. 审计抽屉没开时不扫审计 —— 那是整页遍历,白花钱
  const refreshSeq = useRef(0)
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 审计快照对应的画布内容指纹。审计重扫(commitAuditScan)时对齐;无来源
  // canvas-root 回调到来时当作「是否真的变了」的对账基准,而不是凭时间猜测就标 Outdated。
  const auditFpRef = useRef<AuditFingerprint>(new Map())

  // 审计快照重扫的**原子统一入口** —— 一次完成「结果 + 对应指纹 + fresh 状态」。
  // 所有让审计变 fresh 的地方(首次 scan / Rescan(runAudit) / Adopt(finishAdopt) /
  // 插件写后重扫(refreshDerived))都必须走这里,否则指纹基线和 audit 不同步,
  // 首个 unsuppressed 回调会拿空/旧指纹误判。自带序号防串流:只提交“最新那次扫描”。
  const auditScanSeq = useRef(0)
  const commitAuditScan = useCallback(async (doc: CaliperDocument): Promise<AuditResult | null> => {
    const seq = ++auditScanSeq.current
    const result = await auditCurrentPage(doc)
    if (seq !== auditScanSeq.current) return null // 有更晚的扫描在跑,丢弃这份
    const fp = await captureAuditedCanvasFingerprint()
    if (seq !== auditScanSeq.current) return null // 指纹抓取期间又有新扫描,丢弃
    setAudit(result)
    auditFpRef.current = fp
    setAuditOutdated(false)
    return result
  }, [])

  const refreshDerived = useCallback(
    (opts: { audit: boolean }) => {
      const seq = ++refreshSeq.current
      if (refreshTimer.current) clearTimeout(refreshTimer.current)
      refreshTimer.current = setTimeout(async () => {
        try {
          await refreshCoverage()
          // counts(「N uses on this page」)和覆盖率一样是便宜数字,每次画布根变化都刷
          setCountsRefreshKey(k => k + 1)
          // 孤儿计数同一个防抖+序号 —— 切 tab 回来是已知值,不重扫也不闪
          const unresolved = await countUnresolvedOnPage(
            tfRef.current.doc.variables.map(t => t.id)
          )
          if (seq !== refreshSeq.current) return // 过期结果,丢弃
          setUnresolvedCount(unresolved)
          if (opts.audit && auditRef.current) {
            await commitAuditScan(tfRef.current.doc)
          }
        } catch {
          // 读不到就保留旧值 —— 扫描失败不等于问题消失,不归 0
        }
      }, 250)
    },
    [refreshCoverage, commitAuditScan]
  )

  useEffect(() => {
    if (!tf.loading) void refreshCoverage()
  }, [tf.loading, refreshCoverage])

  // variable 集合变化(删 variable / 新增)时刷新孤儿计数 ——
  // 和 refreshDerived 同一套防抖 + 序号,不另起一个;删一个被引用的 variable → 数字原地增加。
  useEffect(() => {
    if (tf.loading) return
    refreshDerived({ audit: false })
  }, [tf.doc.variables, tf.doc.breakpoints, tf.loading, refreshDerived])

  // refresh 三态 —— 画布根一变就标 Outdated(用户手动编辑了画布,
  // 审计数据可能过期)。自己 Adopt / 点 refresh 之后会重扫并清掉这个标记。
  // 🔴 订阅回环修法(两条都要):
  // 1. 依赖数组去掉 audit —— 订阅只建一次,用 auditRef 判断当前有没有审计结果;
  // 之前 effect 依赖 [audit],refresh 后 audit 一变就退订重订,
  // subscribeToCanvasRoot 订阅时会立刻回调一次 → 又把 Outdated 标回去(永远卡死)。
  // 2. 跳过订阅后的第一次回调 —— firstRef 首次回调只当基线,不置 Outdated。
  // 顺带复用同一个订阅:画布根变化时重新归纳断点,新建断点不用重开插件。
  const auditRef = useRef(audit)
  auditRef.current = audit
  const tfRef = useRef(tf)
  tfRef.current = tf

  // 无来源 canvas-root 回调到来时,抓当前画布内容指纹并与审计快照对账。
  // 内容真的变了 → 标 Outdated(用户改过画布,快照过期);没变 → 是插件自身写
  // 画布的迟到回波,保持 fresh,不误报。对账本身也是捕获最新的内容状态(识别后续真实编辑)。
  const probeCanvasChangedForOutdated = useCallback(async () => {
    if (!auditRef.current) return
    try {
      const next = await captureAuditedCanvasFingerprint()
      if (auditContentChanged(auditFpRef.current, next)) {
        auditFpRef.current = next
        setAuditOutdated(true)
      }
      // 没变:插件迟到回执,不标 Outdated,也不重置指纹(保持审计快照对应的基准)
    } catch {
      // 读不到就跳过 —— 不因为一次失败的读去误标或误清
    }
  }, [])

  useEffect(() => {
    let first = true
    return framerAdapter.subscribeCanvasRoot(() => {
      if (first) {
        first = false
        return // 订阅时的第一次回调只用来记基线
      }
      // 画布根一变,配对映射缓存立即失效 —— 同一页增删图层也得重配
      framerAdapter.invalidatePairingCache()
      // DEV 日志 —— 每次真实触发记一条(订阅基线不算),
      // 供用户在真机上证实「画布根回调只在插件自己写画布时触发」。
      // 基线那一次被 first 拦掉,否则步骤①「干等」也会多出一条,没法判读。
      if (import.meta.env.DEV) {
        const suppressed = framerAdapter.isCanvasSuppressed()
        const hasAudit = Boolean(auditRef.current)
        console.log(`[canvas-root] suppressed=${suppressed} hasAudit=${hasAudit}`)
        pushCanvasLog({
          at: new Date().toLocaleTimeString("en-GB"),
          suppressed,
          hasAudit,
        })
      }
      void tfRef.current.refreshBreakpoints()
      // /画布根变化 = 三种情况,处理方式各不同 ——
      // · 插件自己写画布(suppressed):自动重算(覆盖率 + counts + 审计开着就重扫),不标 Outdated
      // · 用户手动编辑 / 切页:覆盖率 + counts 照刷(它们只是数字,便宜),
      // 审计结果标 Outdated(它是整页快照,已经过期)
      const suppressed = framerAdapter.isCanvasSuppressed()
      if (suppressed) {
        // 回调被抑制 → 它是插件自己写波的回声。touch 向 settle 机制确认“波已开始”,
        // 好让迟到的多拍写回执续静默、直到确认波收尾或硬上限,再释放抑制。
        framerAdapter.touchCanvasSettling()
        refreshDerived({ audit: true })
      } else {
        // 第 4b 期:人改画布 → 合流往后推 3 秒(插件自己的写波走上面的 suppressed 分支,不算人动)
        tfRef.current.noteHumanActivity()
        refreshDerived({ audit: false })
        // 不再把每个无来源 canvas-root 回调都当用户编辑(那会把插件自身写画布的
        // 迟到回执误判成 Outdated)。改成先抓当前画布内容指纹、和审计快照对账:
        // 内容真的变了才标 Outdated;没变(插件写的回波)则保持 fresh。
        const hasAudit = Boolean(auditRef.current)
        if (hasAudit && shouldMarkAuditOutdated({ suppressed: false, first: false, hasAudit })) {
          void probeCanvasChangedForOutdated()
        }
      }
    })
  }, [refreshDerived, probeCanvasChangedForOutdated])

  // 选中新图层时自动切到 Layer 页(可关)。条件全满足才切:
  // 没有弹窗打开 · 没有 picker / 输入框处于编辑态 · 审计抽屉没在跑 · 没在同步
  const lastSelectionKey = useRef("")
  useEffect(() => {
    if (!autoFocusLayer) return
    const key = tf.selection.nodes.map(n => n.id).join("|")
    const shouldSwitch = shouldAutoFocusLayerSelection(key, lastSelectionKey.current)
    lastSelectionKey.current = key
    if (!shouldSwitch) return
    if (tab === "layer") return
    if (audit || progress) return
    if (document.querySelector(".dialog-overlay, .slot-picker, .view-popover")) return
    const ae = document.activeElement
    if (
      ae &&
      (ae.tagName === "INPUT" || ae.tagName === "SELECT" || ae.tagName === "TEXTAREA")
    ) {
      return
    }
    switchTab("layer")
  }, [tf.selection, autoFocusLayer, tab, audit, progress, switchTab])

  // 自动同步当前页 —— 静默、防抖、不重入;不动 report / audit,
  // 成功后只更新「本页」那颗的基线,Sync site 的计数照旧等全站同步
  const autoSyncing = useRef(false)
  const skipFirstDoc = useRef(true)

  useEffect(() => {
    if (tf.loading) return
    if (skipFirstDoc.current) {
      skipFirstDoc.current = false
      return // 加载后的第一次不算「编辑」
    }
    if (!autoSync) return
    // 没有画布写权限时直接不调度 —— 不调用 API、不弹通知。
    // 只读项目顶部已有整体说明,不需要每次编辑都提示一遍。
    if (!tf.can("canvas.sync")) return
    const doc = tf.doc
    const timer = setTimeout(async () => {
      if (autoSyncing.current || progress) return // 手动同步在跑就跳过这一拍
      autoSyncing.current = true
      try {
        // P3:自动同步带定向输入 —— 稳态下只碰受影响节点;
        // 算不出定向(无基线 / 空集 / 其它文档改动)时引擎自己全扫。
        await runSync(doc, "current-page", () => {}, undefined, undefined, targetingRef.current.page)
        setPageBaseline(doc)
      } catch {
        // 自动同步失败不打扰用户,下次编辑会再试
      } finally {
        autoSyncing.current = false
        void refreshCoverage()
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [tf, tf.doc, tf.loading, progress, autoSync, refreshCoverage])

  const sync = useCallback(
    async (scope: "current-page" | "all-pages") => {
      // 执行时再查一次 —— 权限可能在点击之后才变。
      // 不通过就直接返回,不设置 progress、不清空 report。
      if (!tf.ensureAllowed("canvas.sync")) return
      setReport(null)
      setAudit(null)
      const kind: ProgressKind = scope === "all-pages" ? "sync-site" : "sync-page"
      setProgress({ pageName: "", pageIndex: 0, pageCount: 1, nodesScanned: 0, nodesUpdated: 0, kind })
      // 引擎只回调 SyncProgress —— kind 由入口自己补回去
      const push = (p: SyncProgress) => setProgress({ ...p, kind })
      try {
        // 第 6 期:同步写过的画布值收成一批 —— 面板 Cmd+Z 能撤掉它
        const writes: {
          nodeId: string
          property: FusedProperty
          slot?: string
          before: string | null
          after: string
        }[] = []
        const doc = tf.doc
        // P3/P4:手动同步也带定向 —— 改动集小时只碰受影响节点 / 跳过无关节;
        // 前提不满足时引擎全扫,和老行为一致。
        const result = await runSync(
          doc,
          scope,
          push,
          notice => writes.push(notice),
          undefined,
          scope === "all-pages" ? siteTargeting : pageTargeting
        )
        tf.recordSyncBatch(scope === "all-pages" ? "sync site" : "sync page", writes)
        setReport(result)
        // 页面同步只清页面那颗;全站同步两颗都清(它必然也写过当前页)
        setPageBaseline(doc)
        if (scope === "all-pages") setSiteBaseline(doc)
        await framerAdapter.notify(
          result.nodesUpdated > 0
            ? t("sync.updated", { n: result.nodesUpdated })
            : t("sync.upToDate"),
          "success"
        )
        void refreshCoverage()
      } catch (e) {
        await framerAdapter.notify(errorText(e, t), "error")
      } finally {
        setProgress(null)
        await tf.refreshSelection()
      }
    },
    [tf, t, refreshCoverage, pageTargeting, siteTargeting]
  )

  /** 点 Sync site 的入口 —— 首次弹确认,勾了「不再询问」就直接跑 */
  const requestSync = useCallback(
    (scope: "current-page" | "all-pages") => {
      if (scope !== "all-pages") {
        void sync(scope)
        return
      }
      const ask = readConfirmSync()
      if (!ask) {
        void sync("all-pages")
        return
      }
      setDontAsk(false)
      setConfirmOpen(true)
    },
    [sync]
  )

  /**
   * Clear on all pages —— 复用 Sync site 那套(进度条 + 逐页 + 跑完回原位)。
   * 真正的遍历在 useCaliper.clearUnresolvedAllPages;这里只管进度条和通知。
   */
  const clearAllUnresolved = useCallback(async () => {
    setReport(null)
    setProgress({ pageName: "", pageIndex: 0, pageCount: 1, nodesScanned: 0, nodesUpdated: 0, kind: "clear-orphans" })
    try {
      const result = await tf.clearUnresolvedAllPages(p => setProgress({ ...p, kind: "clear-orphans" }))
      await framerAdapter.notify(
        t("orphan.cleared", { n: result.cleared }),
        result.pagesFailed.length > 0 ? "info" : "success"
      )
      if (result.pagesFailed.length > 0) {
        await framerAdapter.notify(t("sync.pagesFailed", { names: joinNames(lang, result.pagesFailed) }), "error")
      }
    } catch (e) {
      await framerAdapter.notify(errorText(e, t), "error")
    } finally {
      setProgress(null)
      // 清完全站后重算当前页计数 —— 数字原地归零提示栏才消失
      refreshDerived({ audit: false })
    }
  }, [tf, t, lang, refreshDerived])

  const runAudit = useCallback(
    async (filter: AuditFilter = "unbound") => {
      setReport(null)
      setProgress({ pageName: t("coverage.title"), pageIndex: 0, pageCount: 1, nodesScanned: 0, nodesUpdated: 0, kind: "audit" })
      try {
        await commitAuditScan(tf.doc)
        setAuditFilter(filter)
        void refreshCoverage()
      } finally {
        setProgress(null)
      }
    },
    [t, commitAuditScan, refreshCoverage, tf.doc]
  )

  const finishAdopt = useCallback(
    async (entry: AuditEntry, variableId: string, label: string) => {
      const { bound, failed } = await adoptEntry(entry, variableId)
      await framerAdapter.notify(
        failed > 0
          ? t("sync.errors", { n: failed })
          : t("audit.adopted", { n: bound, name: label }),
        failed > 0 ? "info" : "success"
      )
      // Adopt 后自动刷新 —— 那行就地变 Adopted ✓ 留在原位(不删条目)
      await commitAuditScan(tf.doc)
      void refreshCoverage()
      await tf.refreshSelection()
    },
    [tf, t, commitAuditScan, refreshCoverage]
  )

  const adopt = useCallback(
    async (entry: AuditEntry, name: string) => {
      // adopt 同时写库和画布 —— 执行时再查一次 canvas.adopt
      if (!tf.ensureAllowed("canvas.adopt")) return
      // 第 5 步:variable 的 values 按断点填,所有配对 node 绑同一个 variable
      const variable = await tf.addVariable(name, PROPERTY_CATEGORY[entry.property], {
        ...entry.signature,
      })
      // 撞名对话里取消 → 不绑
      if (!variable) return
      await finishAdopt(entry, variable.id, name)
    },
    [tf, finishAdopt]
  )

  /** 绑到已有 variable —— 不建新的,避免值相同的重复 variable */
  const adoptExisting = useCallback(
    async (entry: AuditEntry, variableId: string) => {
      // 绑到已有 variable 也写画布 —— 执行时再查一次
      if (!tf.ensureAllowed("canvas.adopt")) return
      const variable = tf.doc.variables.find(t => t.id === variableId)
      await finishAdopt(entry, variableId, variable?.name ?? variableId)
    },
    [tf, finishAdopt]
  )

  const tabs: { id: Tab; label: string }[] = [
    { id: "layer", label: t("tab.layer") },
    { id: "library", label: t("tab.library") },
    { id: "settings", label: t("tab.settings") },
  ]

  // 同步写画布 —— disabled / 原因都从权限表算
  const canSync = tf.can("canvas.sync")
  const syncDisabledTitle = !canSync ? t(tf.permissionReason("canvas.sync") ?? "perm.readOnlyProject") : null
  // unsupported / error / 未就绪时不产生数字,芯片显示占位符而不是 0%
  const cov = coverageDisplay(coverage)

  // 第 4b 期:小条模式 —— 整个面板只留一行状态,合流照常跑(useCaliper 一直在)。
  // 注意所有 hook 都在这个 return 之前,切模式不会改变 hook 顺序。
  if (strip) {
    return (
      <main className="panel strip-panel">
        <StripBar
          status={tf.status}
          waiting={tf.mergeWaiting}
          applied={tf.mergeApplied}
          onExpand={expandPanel}
        />
      </main>
    )
  }

  return (
    <main className="panel">
      {/* DEV 溢出监视器 —— 常驻右下角徽标,生产构建整个不存在 */}
      {import.meta.env.DEV && <DevOverflowMonitor />}
      {/* 顶层只有三个平级标签;诊断页走 Cmd/Ctrl+Shift+D,不在 UI 里出现 */}
      {/* 别把装三个标签的容器念成「Layer 导航」—— 用中性的 nav.sections */}
      <nav className="tabs" aria-label={t("nav.sections")}>
        <div className="tabs-track">
          {tabs.map(item => (
            <button
              key={item.id}
              className={tab === item.id ? "active" : ""}
              onClick={() => switchTab(item.id)}
              aria-current={tab === item.id ? "page" : undefined}
            >
              {item.label}
            </button>
          ))}
        </div>
        {/* 第 4b 期:缩成小条 —— 复用 .dismiss 的图标按钮样式,和标签同一行,不新增一行。
            ui-full-audit D2:图标从减号 IconRemove 换成 Material Round unfold_less
            (IconCollapseStrip,与 StripBar 的 IconExpand 成对)—— 减号读起来像「删除」。 */}
        <button
          type="button"
          className="dismiss strip-toggle"
          onClick={collapseToStrip}
          title={t("strip.collapse")}
        >
          <IconCollapseStrip width={14} height={14} />
        </button>
      </nav>

      {/* 第 5 条:只读项目整体提示 —— 四个权限全都没有时,别让用户面对一屏灰按钮 */}
      {tf.readOnlyProject && (
        <Banner
          tone="warn"
          className="permission-banner"
          icon={<IconWarning width={14} height={14} />}
        >
          {t("perm.readOnlyProject")}
        </Banner>
      )}

      <div className="content" ref={contentRef}>
        {import.meta.env.DEV && tab === "diagnostics" ? (
          <ProbePanel
            onBack={() => switchTab("settings")}
            // 绑定一致性自检 —— 只读,扫当前页配对组,输出谁在组内不一致
            bindingSelfCheck={() => bindingConsistencySelfCheck(tf.doc.variables)}
            // Reset 自检 —— 真实跑一次 Reset,把四个判定值打出来。
            // 不许再用「按代码推断它应该好了」交差;输出直接指认根因。
            resetSelfCheck={async () => {
              const result = await tf.resetEverything()
              return {
                id: "RESET-SELFCHECK",
                question: "Reset 自检 —— 跑一次 Reset 并重读,暴露四个判定值",
                status: result.libraryCleared ? "pass" : "manual",
                answer: [
                  `flushResult        = ${result.flushResult}`,
                  `libraryCleared     = ${result.libraryCleared}`,
                  `reloadedStatus     = ${result.reloadedStatus ?? "(读取失败)"}`,
                  `variables.length   = ${result.variablesLength}`,
                ].join("\n"),
                detail: [
                  "判定:",
                  "  no-permission = 没有写 code file 的权限 —— 这才是真根因,和 Reset 无关",
                  "  written 但 reloadedStatus 仍是 older-schema = 写入和读取不是同一个文件,查 STORAGE_KEYS.documentFile",
                  "  written + reloadedStatus === ok = 库确实清了,banner 是 UI 没重渲染,查 warnings 的消费方",
                ].join("\n"),
              }
            }}
          />
        ) : tab === "settings" ? (
          <SettingsPanel
            tf={tf}
            autoFocusLayer={autoFocusLayer}
            onAutoFocusLayerChange={on => {
              writeAutoFocusLayer(on)
              setAutoFocusLayer(on)
            }}
            onResetProgress={p => setProgress(p ? { ...p, kind: "reset" } : null)}
            // Clear all bindings / Reset everything 只改节点 plugin data、
            // 不碰 doc —— 两个派生触发源都不响,收尾必须显式重算
            // (canvasDirty 由 useCaliper 在返回值里给出,不许在 useCaliper 里调 App)。
            onResetDone={result => {
              if (result.canvasDirty) refreshDerived({ audit: true })
            }}
            onOpenDiagnostics={
              import.meta.env.DEV ? () => switchTab("diagnostics") : undefined
            }
          />
        ) : (
          <CaliperPanel
            tab={tab as PanelTab}
            tf={tf}
            coverage={coverage}
            counts={counts}
            unresolvedCount={unresolvedCount}
            onClearAllUnresolved={clearAllUnresolved}
            onUnresolvedCleared={() => refreshDerived({ audit: false })}
            onAudit={filter => void runAudit(filter)}
            onNavigate={to => switchTab(to)}
            // 视图记忆 —— 折叠展开态统一从 App 层读、往 App 层写
            viewOpen={readView(tab).open}
            onToggleView={(key, value) =>
              writeView(tab, { open: { ...readView(tab).open, [key]: value } })
            }
            // 绑定/预设/联动/模式切换在 suppress 窗口内算出的画布更新为空时,
            // 画布根不响,派生数字停在旧值 —— 写路径返回 canvasDirty 时由这里显式重算
            // (canvasDirty 由 useCaliper 在返回值里给出,不许在 useCaliper 里调 App)。
            onCanvasDirty={() => refreshDerived({ audit: true })}
          />
        )}
      </div>

      {/* 覆盖率抽屉(审计)—— 从底栏芯片展开,所有页面共享 */}
      {audit && (
        <SplitPane
          title={t("coverage.title")}
          onRefresh={() => void runAudit(auditFilter)}
          busy={progress !== null}
          outdated={auditOutdated}
          onHeightChange={setSplitHeight}
        >
          <AuditView
            result={audit}
            variables={tf.doc.variables}
            breakpoints={tf.doc.breakpoints}
            doc={tf.doc}
            coverage={coverage}
            initialFilter={auditFilter}
            onAdopt={adopt}
            onAdoptExisting={adoptExisting}
            onLocate={entry => void framerAdapter.selectNodes(entry.nodeIds)}
            adoptDisabled={!tf.can("canvas.adopt")}
            adoptDisabledTitle={
              !tf.can("canvas.adopt")
                ? t(tf.permissionReason("canvas.adopt") ?? "perm.readOnlyProject")
                : null
            }
          />
          {readDiagReport() && coverage?.status === "ok" && (
            <details className="coverage-diagnostics">
              <summary>{t("coverage.diagnostics")}</summary>
              <pre>{JSON.stringify({ slots: coverage.coverage.slots, issues: coverage.coverage.issues }, null, 2)}</pre>
            </details>
          )}
        </SplitPane>
      )}

      {/* 固定横幅:同步进度 / 结果 / 瞬时状态,始终可见,不用滚。
          ui-full-audit D2:Coverage 抽屉打开时不再被 .split-pane ~ .banner-bar 吞掉 ——
          progress / 报告 / 状态横幅加 keep-above-split,抬到抽屉上沿之上(不遮抽屉操作)。
          进度态同步挂 --banner-progress(顶边 2px tint 进度条)。
          比例:多页按 (pageIndex+1)/pageCount;单页有 pageDone/pageNodes 按其比例;
          都没有时走 .indeterminate 的滑动动画(prefers-reduced-motion 下收掉)。 */}
      {(progress || report || tf.status) && (
        <div
          className={
            "banner-bar" +
            (audit ? " keep-above-split" : "") +
            (progress ? " banner-bar--progress" : "") +
            (progress && progressRatio === null ? " indeterminate" : "")
          }
          style={
            audit
              ? { bottom: 44 + splitHeight }
              : progress && progressRatio !== null
                ? ({ "--banner-progress": String(progressRatio) } as CSSProperties)
                : undefined
          }
        >
          {progress ? (
            <span>
              {progress.step
                ? t("sync.progressStep", {
                    page:
                      (progress.pageName ?? t("sync.currentPage")) +
                      (progress.pageCount > 1 ? ` (${progress.pageIndex + 1}/${progress.pageCount})` : ""),
                    step: t(`sync.step.${progress.step}` as MessageKey),
                    done: progress.pageDone ?? 0,
                    total: progress.pageNodes ?? 0,
                  })
                : t("sync.progress", {
                    page:
                      (progress.pageName ?? t("sync.currentPage")) +
                      (progress.pageCount > 1 ? ` (${progress.pageIndex + 1}/${progress.pageCount})` : ""),
                    scanned: progress.nodesScanned,
                    updated: progress.nodesUpdated,
                  })}
            </span>
          ) : report ? (
            <SyncReportView
              report={report}
              onDismiss={() => setReport(null)}
              // Sync 报告的 Clear on all pages 直接复用既有的全站清除入口,
              // 不另造一份全站遍历(操作规范 之三)
              onClearOrphans={clearAllUnresolved}
              // 🔴 只读时按钮禁用 + 挂只读原因 —— 和 CaliperPanel 同一套判定(readOnlyTitleKey)
              readOnly={tf.persistState === "read-only"}
              readOnlyTitle={
                tf.persistState === "read-only"
                  ? t(readOnlyTitleKey(tf.readOnlyReason))
                  : null
              }
            />
          ) : (
            <span className={`status-line${tf.status?.key.startsWith("err.") ? " error" : ""}`}>
              {tf.status?.key.startsWith("err.") && <IconWarning width={12} height={12} />}
              {tf.status && t(tf.status.key, tf.status.vars)}
            </span>
          )}
        </div>
      )}

      {/* 常驻底栏 —— 覆盖率芯片 + 同步本页 + 同步全站 */}
      <footer ref={toolbarRef} className={`toolbar ${compact ? "compact" : ""}`}>
        <button
          className={`coverage-chip ${audit ? "on" : ""}`}
          onClick={() => (audit ? setAudit(null) : void runAudit())}
          disabled={progress !== null}
          title={
            cov.unavailable
              ? t(cov.unavailable)
              : `${t("audit.subtitle", { bound: cov.bound ?? 0, total: cov.total ?? 0 })}. ${t("coverage.hint")}`
          }
        >
          <CoverageRing percent={cov.percent ?? 0} />
          <span>{cov.percent === null ? "—" : `${cov.percent}%`}</span>
          <IconArrowUp className={`caret ${audit ? "open" : ""}`} width={16} height={16} />
        </button>
        <div className="toolbar-spacer" />
        {autoSync && !progress ? (
          <span className="toolbar-status" title={t("toolbar.pageSyncedHint")}>
            <IconDone width={12} height={12} />
            <span className="toolbar-label">
              {t(compact ? "toolbar.pageSyncedShort" : "toolbar.pageSynced")}
            </span>
          </span>
        ) : (
          <button
            className="btn-center"
            onClick={() => void sync("current-page")}
            disabled={progress !== null || !canSync}
            title={syncDisabledTitle ?? t("toolbar.syncPageHint")}
          >
            {/* ui-full-audit P1-A #6:只有「同步本页」自己的进度才写 Syncing…,
                另一颗按钮保持原标签并禁用 —— 审计 / Reset 在跑时不许冒充同步。 */}
            <span className="toolbar-label">
              {progress?.kind === "sync-page"
                ? t("toolbar.syncing")
                : t(compact ? "toolbar.syncPageShort" : "toolbar.syncPage")}
            </span>
            {!progress && (
              <span className={`sync-state ${pagePending ? "pending" : "done"}`} aria-hidden="true">
                {pagePending ? null : <IconDone width={12} height={12} />}
              </span>
            )}
          </button>
        )}
        <button
          className="framer-button-primary btn-center"
          onClick={() => requestSync("all-pages")}
          disabled={progress !== null || !canSync}
          title={
            syncDisabledTitle ??
            (sitePendingTitle
              ? `${t("toolbar.syncAllHint")}\n${sitePendingTitle}`
              : t("toolbar.syncAllHint"))
          }
        >
          <span className="toolbar-label">
            {progress?.kind === "sync-site"
              ? t("toolbar.syncing")
              : t(compact ? "toolbar.syncAllShort" : "toolbar.syncAll")}
          </span>
          {!progress && <SitePendingMark count={siteCount} />}
        </button>
      </footer>

      {/* Sync site 首次确认弹窗 —— 勾了「不再询问」后直接跑;Settings 里能重新打开。
          抽成共用 ConfirmDialog,删除交互(SlotCell 的 variable 删除)复用同一个。 */}
      {confirmOpen && (
        <ConfirmDialog
          title={t("sync.confirmTitle")}
          body={t("sync.confirmBody")}
          actions={[
            {
              label: t("toolbar.syncAll"),
              kind: "primary",
              onClick: () => {
                if (dontAsk) {
                  writeConfirmSync(false)
                }
                setConfirmOpen(false)
                void sync("all-pages")
              },
            },
          ]}
          checks={[
            {
              label: t("sync.confirmDontAsk"),
              checked: dontAsk,
              onChange: setDontAsk,
            },
          ]}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      {/* 撞名对话 —— 名字推出的 id 已退休、当前页还有孤儿绑定指向它。
          Create as new(主位、拿焦点)是安全默认;Reconnect them 会重写画布值(破坏性)。 */}
      {tf.pendingCollision && (
        <ConfirmDialog
          title={t("reuse.title", { n: tf.pendingCollision.layers })}
          body={
            tf.pendingCollision.kind === "variable"
              ? t("reuse.body", { n: tf.pendingCollision.layers })
              : t("reuse.bodyPreset", { n: tf.pendingCollision.layers })
          }
          actions={[
            {
              label: t("reuse.asNew"),
              kind: "primary",
              onClick: () => tf.pendingCollision?.resolve("as-new"),
            },
            {
              label: t("reuse.reconnect"),
              kind: "secondary",
              onClick: () => tf.pendingCollision?.resolve("reconnect"),
            },
          ]}
          onCancel={() => tf.pendingCollision?.resolve("cancel")}
        />
      )}
    </main>
  )
}


function DevOverflowMonitor() {
  const holderRef = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [hits, setHits] = useState<string[]>([])

  const scan = useCallback(() => {
    const W = document.documentElement.clientWidth
    const canCheckVisibility = typeof Element.prototype.checkVisibility === "function"
    const hitEls = new Set<Element>()
    const hitRects = new Map<Element, DOMRect>()
    for (const el of document.querySelectorAll("*")) {
      const r = el.getBoundingClientRect()
      // 没有布局盒(0×0)的元素不可能造成用户能看到的横向溢出。
      if (r.width === 0 && r.height === 0) continue
      if (r.right > W + 0.5 || r.left < -0.5) {
        // 老 Chromium 没有 checkVisibility —— 特性检测,跳过这一步而不是抛错。
        if (
          canCheckVisibility &&
          !el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })
        )
          continue
        hitEls.add(el)
        hitRects.set(el, r)
      }
    }
    const found: string[] = []
    for (const el of hitEls) {
      const r = hitRects.get(el)
      if (!r) continue
      const isRoot = !(el.parentElement && hitEls.has(el.parentElement))
      let clipped = false
      let inScroller = false
      for (let a = el.parentElement; a; a = a.parentElement) {
        const overflowX = getComputedStyle(a).overflowX
        if (overflowX === "hidden" || overflowX === "clip") clipped = true
        if (overflowX === "auto" || overflowX === "scroll") inScroller = true
      }
      const tags = [isRoot ? "ROOT" : "child"]
      if (clipped) tags.push("clipped")
      if (inScroller) tags.push("in-h-scroller")
      // SVG 元素的 className 是 SVGAnimatedString,不能直接拼字符串,所以下面走 getAttribute。
      found.push(
        `[${tags.join("][")}] ${el.tagName.toLowerCase()}.${el.getAttribute("class") || "(no class)"}  left=${Math.round(r.left)} right=${Math.round(r.right)} (viewport ${W})`
      )
    }
    setOverflowHits(found)
    setHits(prev =>
      prev.length === found.length && prev.every((v, i) => v === found[i]) ? prev : found
    )
  }, [])

  useEffect(() => {
    const schedule = () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(scan, 200)
    }

    const root = holderRef.current?.parentElement ?? document.querySelector(".panel")
    if (!root) return
    scan()
    const ro = new ResizeObserver(schedule)
    ro.observe(root)
    const mo = new MutationObserver(schedule)
    mo.observe(root, { subtree: true, childList: true, characterData: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [scan])

  if (hits.length === 0) {
    return <div ref={holderRef} className="dev-overflow-holder" aria-hidden="true" />
  }

  // roots/total —— ROOT 数才是缺陷数量的近似,total 保留是为了和历史数字对得上。
  const rootsCount = hits.filter(h => h.startsWith("[ROOT]")).length

  return (
    <div ref={holderRef} className="dev-overflow-holder" aria-hidden="true">
      <button
        type="button"
        className="dev-overflow-badge"
        onClick={async () => {
          const W = document.documentElement.clientWidth
          const report = [`Caliper DEV overflow — ${hits.length} element(s) @ ${W}px`, ...hits].join("\n")
          console.group(`Caliper DEV overflow — ${hits.length} element(s) @ ${W}px`)
          console.table(hits)
          console.groupEnd()
          try {
            await navigator.clipboard.writeText(report)
            await framer.notify(`Copied ${hits.length} overflow hits`, { variant: "success" })
          } catch {
            await framer.notify("Clipboard blocked — see console", { variant: "error" })
          }
        }}
        title="Copy the overflow report"
      >
        ⚠ {rootsCount}/{hits.length}
      </button>
    </div>
  )
}

/** 覆盖率芯片的进度环 —— 12px,底环 divider、进度环 tint */
function CoverageRing({ percent }: { percent: number }) {
  const r = 5
  const c = 2 * Math.PI * r
  const dash = Math.max(0, Math.min(1, percent / 100)) * c
  return (
    <svg className="coverage-ring" viewBox="0 0 12 12" aria-hidden="true">
      <circle className="ring-bg" cx="6" cy="6" r={r} fill="none" strokeWidth="2" />
      <circle
        className="ring-fg"
        cx="6"
        cy="6"
        r={r}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${c - dash}`}
        transform="rotate(-90 6 6)"
      />
    </svg>
  )
}

function SyncReportView({
  report,
  onDismiss,
  onClearOrphans,
  readOnly,
  readOnlyTitle,
}: {
  report: SyncReport
  onDismiss: () => void
  /** `variable-missing` 那行的行内清除 —— 直接复用 App 的 clearAllUnresolved */
  onClearOrphans: () => Promise<void>
  /** 🔴 只读库时按钮禁用 —— 库损坏时 `doc.variables` 可能空/残,「有效 id 集合」不可信 */
  readOnly: boolean
  /** 只读原因文案 —— 和 CaliperPanel 同一份判定(readOnlyTitleKey) */
  readOnlyTitle: string | null
}) {
  const { t, lang } = useI18n()
  const [clearOpen, setClearOpen] = useState(false)
  // 检修模式 —— 只在显示端读,开着时多一行技术计数
  const diagReport = readDiagReport()
  // 两种成因分开计数、分开渲染 —— variable-missing 是故障(给出口),
  // no-value-for-breakpoint 是正常设计(陈述句,不给按钮)。哪一行为 0 就不渲染那一行。
  const { variableMissing, noValueForBreakpoint } = countUnresolvedByReason(report.unresolved)
  return (
    <div className="banner report">
      {clearOpen && (
        <ConfirmDialog
          title={t("orphan.clearScopeTitle")}
          body={t("sync.orphans", { n: variableMissing }) + " " + t("sync.confirmBody")}
          cancelDefault
          onCancel={() => setClearOpen(false)}
          actions={[{
            label: t("orphan.scopeAllPages"),
            kind: "danger",
            disabled: readOnly,
            title: readOnlyTitle ?? undefined,
            onClick: () => { setClearOpen(false); void onClearOrphans() },
          }]}
        />
      )}
      {/* 标题行横向(标题 + 关闭图标),关闭只挤标题不挤正文;正文行独占整宽 */}
      <div className="banner-title-row">
        {/* 主行只回答「改了什么」 —— 有改动报 Updated {n},
            0 改动说清没白跑;扫了多少 / 多少已绑是诊断,进检修模式 */}
        <span className="banner-title">
          {t(syncReportTitle(report), { n: report.nodesUpdated })}
        </span>
        <button className="dismiss" onClick={onDismiss} title={t("common.close")}>
          <IconClose width={14} height={14} />
        </button>
      </div>
      {diagReport && (
        <div className="diag">
          {t("sync.diag", { scanned: report.nodesScanned, bound: report.nodesBound })}
        </div>
      )}
      {/* ui-full-audit P1-A #5:失败页名拼接走 joinNames —— 之前写死中文顿号,
          英 / 法 / 西语下会夹一个中文标点(SettingsPanel 已用同一函数) */}
      {report.pagesFailed.length > 0 && (
        <div className="warn">{t("sync.pagesFailed", { names: joinNames(lang, report.pagesFailed) })}</div>
      )}
      {report.incompletePages.length > 0 && (
        <div className="warn">{t("sync.pagesIncomplete", { names: joinNames(lang, report.incompletePages) })}</div>
      )}
      {report.scope === "all-pages" && !report.indexUpdated && (
        <div className="warn">{t("sync.indexSkipped")}</div>
      )}
      {report.pendingApplied > 0 && (
        <div className="diag">{t("sync.pendingMerged", { n: report.pendingApplied })}</div>
      )}
      {report.pendingKept > 0 && (
        <div className="warn">{t("sync.pendingKept", { n: report.pendingKept })}</div>
      )}
      {/* P3/P4(同步性能):定向 / 跳页 / 计时 —— 让「只碰了受影响节点」和
          「哪些页没扫」看得见,不把没扫说成扫过。计时只在检修模式下出。 */}
      {report.targeted && diagReport && (
        <div className="diag">{t("sync.targeted")}</div>
      )}
      {report.skippedPages && report.skippedPages.length > 0 && (
        <div className="diag">{t("sync.skippedPages", { names: joinNames(lang, report.skippedPages) })}</div>
      )}
      {diagReport && report.timing && (
        <div className="diag">
          {t("sync.timing", {
            switch: report.timing.switchMs.toFixed(0),
            scan: report.timing.scanMs.toFixed(0),
            read: report.timing.readMs.toFixed(0),
            write: report.timing.writeMs.toFixed(0),
            merge: report.timing.mergeMs.toFixed(0),
            total: report.timing.totalMs.toFixed(0),
          })}
        </div>
      )}
      {variableMissing > 0 && (
        // The scope is already known, but removal still requires explicit confirmation.
        // ui-full-audit P1-B:内联 style 抽成 .banner-inline-row,按钮复用 .link
        // (颜色 / 无底 / 无框都由 .link 与全局禁用规则给,不再逐条内联)。
        <div className="warn banner-inline-row">
          <span>{t("sync.orphans", { n: variableMissing })}</span>
          <button
            type="button"
            className="link"
            disabled={readOnly}
            title={readOnly ? (readOnlyTitle ?? undefined) : undefined}
            onClick={() => setClearOpen(true)}
          >
            {t("orphan.scopeAllPages")}
          </button>
        </div>
      )}
      {noValueForBreakpoint > 0 && (
        // 正常设计(这个断点故意留空)—— 陈述句,右侧没有按钮(第 3 条)
        <div className="warn">{t("sync.noValueAtBreakpoint", { n: noValueForBreakpoint })}</div>
      )}
      {diagReport && report.presetsReapplied > 0 && (
        <div>{t("sync.presets", { n: report.presetsReapplied })}</div>
      )}
      {diagReport && report.stalePresetsCleared > 0 && (
        <div>{t("sync.presetsCleared", { n: report.stalePresetsCleared })}</div>
      )}
      {report.errors.length > 0 && <div className="warn">{t("sync.errors", { n: report.errors.length })}</div>}
      {/* 跨页诊断 —— 只出现在开发版,生产构建被 import.meta.env.DEV 摇掉 */}
      {import.meta.env.DEV && diagReport && report.pageFrameDiagnostics && (
        <div className="frame-diag">
          <div className="frame-diag-head">
            per-page: readableFrames / fromRoot / scanned / written
          </div>
          {report.pageFrameDiagnostics.map(d => (
            <div key={d.pageName}>
              {d.pageName}: {d.readableFramesCount} / {d.fromRootCount} / {d.actuallyProcessed} /{" "}
              {d.actuallyWritten}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

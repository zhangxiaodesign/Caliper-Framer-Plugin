/**
 * 设置页 —— 低频但需要固定去处的东西都收在这里。
 *
 * 五块(与设计稿 Screen/Settings 母版一致):
 * Language · Sync · Import / Export JSON · Things worth knowing · About。
 */

import { useRef, useState } from "react"

import * as framerAdapter from "../adapters/framerAdapter.ts"
import { APP_VERSION } from "../version.ts"
import type { SyncProgress } from "../services/syncEngine.ts"
import { detectLang, joinNames, type Lang } from "./i18nDict.ts"
import { ConfirmDialog } from "./ConfirmDialog.tsx"
import { Button } from "./Button.tsx"
import { CollapsibleHeader } from "./CollapsibleHeader.tsx"
import { IconCoffee, IconGitHub, IconInstagram, IconLanguage } from "./Icons.tsx"
import {
  readAutoSync,
  readBlurBehavior,
  readConfirmSync,
  readDiagReport,
  writeAutoSync,
  writeBlurBehavior,
  writeConfirmSync,
  writeDiagReport,
  type BlurBehavior,
} from "./prefs.ts"
import { useI18n } from "./useI18n.ts"
import { errorText, type useCaliper } from "./useCaliper.ts"
import { importFromJson } from "../storage/portable.ts"
import { importParseFeedback } from "./importFeedback.ts"
import { buildAgentPrompt } from "./agentPrompt.ts"

/** 每种语言用**它自己的文字**标注 —— 用户要认的是「切过去之后长什么样」 */
/** G6:Buy me a coffee 链接 —— 用具名常量,不许字面量散在 JSX 里 */
const COFFEE_URL = "https://buymeacoffee.com/ZhangXiaoDesign"

const NATIVE: Record<Lang, string> = {
  zh: "简体中文",
  en: "English",
  fr: "Français",
  ja: "日本語",
  es: "Español",
}

const LANGS: Lang[] = ["zh", "en", "fr", "ja", "es"]

export function SettingsPanel({
  tf,
  autoFocusLayer,
  onAutoFocusLayerChange,
  onOpenDiagnostics,
  onResetProgress,
  onResetDone,
}: {
  tf: ReturnType<typeof useCaliper>
  /** 自动切 Layer 的开关状态(App 层持有,设置页只是开关) */
  autoFocusLayer: boolean
  onAutoFocusLayerChange: (on: boolean) => void
  onOpenDiagnostics?: () => void
  /** Reset 的进度条接到 App 层常驻 banner(复用 SyncProgress) */
  onResetProgress: (progress: SyncProgress | null) => void
  /**
   * Reset 跑完后 App 层刷新派生数字(孤儿计数 / 覆盖率)。
   * clearAllBindings / resetEverything 只改节点 plugin data、
   * 不碰 doc,两个派生触发源都不响 —— result.canvasDirty 为 true 时必须显式重算。
   */
  onResetDone: (result: { canvasDirty: boolean }) => void
}) {
  const { t, override, setLang, lang } = useI18n()
  const [askSync, setAskSync] = useState(readConfirmSync)
  const [blurBehavior, setBlurBehavior] = useState<BlurBehavior>(readBlurBehavior)
  const [autoSync, setAutoSync] = useState(readAutoSync)
  // 检修模式 —— 默认关。只影响 Sync 汇报多一行计数,不影响行为。
  const [diagReport, setDiagReport] = useState(readDiagReport)
  // Reset —— 弹窗**立刻**出现,不做任何前置扫描(
  // 之前先 countBindingsAcrossSite 逐页跳一圈,用户看到「闪了一圈」,
  // 而且计数抛错时走 catch 弹窗根本不出现)。真实数量跑完之后由
  // reset.cleared 的 {n} / {p} 报。
  const [resetBusy, setResetBusy] = useState(false)
  const [resetDialog, setResetDialog] = useState<{ kind: "clearBindings" | "everything" } | null>(null)

  // 🔴 结构闸门:setResetDialog(...) 之前不许有任何 await。
  // 这条被破坏 = 用户确认前先跑全站扫描的老 bug 复活。
  const requestReset = (kind: "clearBindings" | "everything") => {
    if (resetBusy) return
    setResetDialog({ kind })
  }

  const runReset = async () => {
    const dialog = resetDialog
    setResetDialog(null)
    if (!dialog) return
    setResetBusy(true)
    onResetProgress({
      pageName: "",
      pageIndex: 0,
      pageCount: 1,
      nodesScanned: 0,
      nodesUpdated: 0,
    })
    try {
      const result =
        dialog.kind === "clearBindings"
          ? await tf.clearAllBindings(onResetProgress)
          : await tf.resetEverything(onResetProgress)
      if (dialog.kind === "clearBindings") {
        await framerAdapter.notify(
          t("reset.cleared", { n: result.cleared, p: result.pagesVisited }),
          result.pagesFailed.length > 0 ? "info" : "success"
        )
      } else {
        // Reset 报成功之前必须核实库那半写没写成 —— 以 forceWrite 后
        // reload() 重读的结果为准,不许拿「没抛错」当成功。
        // ("libraryCleared" in result 才说明走的是 resetEverything,而不是 clearBindings)
        const libraryCleared = "libraryCleared" in result && result.libraryCleared
        const cleared = libraryCleared
          ? t("reset.resetDone", { n: result.cleared })
          : t("reset.libraryFailed", { n: result.cleared })
        await framerAdapter.notify(
          cleared,
          libraryCleared
            ? (result.pagesFailed.length > 0 ? "info" : "success")
            : "error"
        )
      }
      if (result.pagesFailed.length > 0) {
        await framerAdapter.notify(
          t("sync.pagesFailed", { names: joinNames(lang, result.pagesFailed) }),
          "error"
        )
      }
    } catch (e) {
      await framerAdapter.notify(errorText(e, t), "error")
    } finally {
      onResetProgress(null)
      onResetDone({ canvasDirty: true })
    }
  }

  return (
    <div className="tf settings">
      {/* Language —— 标签与下拉同一行,gap 16(设计稿 block-LANGUAGE) */}
      <section className="block-lang">
        <h3 className="block-title">{t("settings.language")}</h3>
        <select
          className="lang-select"
          value={override ?? "auto"}
          onChange={e => setLang(e.target.value === "auto" ? null : (e.target.value as Lang))}
          title={t("settings.languageHint")}
        >
          <option value="auto">
            {t("settings.auto")} · {NATIVE[detectLang()]}
          </option>
          {LANGS.map(code => (
            <option key={code} value={code}>
              {NATIVE[code]}
            </option>
          ))}
        </select>
      </section>

      {/* Sync —— 只有 auto-sync 一行开关;「同步前确认」收在下面的 Confirmations 一节,
          避免同一偏好出现两个开关让人误以为是不同东西(S1)。 */}
      <section className="block-sync">
        <h3 className="block-title">{t("settings.sync")}</h3>
        <label className="check-row">
          <input
            className="check-input"
            type="checkbox"
            checked={autoSync}
            onChange={e => {
              writeAutoSync(e.target.checked)
              setAutoSync(e.target.checked)
            }}
          />
          <span>{t("settings.autoSync")}</span>
        </label>
      </section>

      {/* Confirmations —— 所有「可跳过的确认」都能改回来,默认全开。
          新增的确认(Replace / Delete)也收进这一节,不留不可反悔的。 */}
      <section className="block-confirmations">
        <h3 className="block-title">{t("settings.confirmations")}</h3>
        {/* ui-full-audit P1-B:title 挂到整行 label —— 14×14 的 checkbox
            热区太小,悬停整行文字也要能看到提示 */}
        <label className="check-row" title={t("settings.confirmSyncHint")}>
          <input
            className="check-input"
            type="checkbox"
            checked={askSync}
            onChange={e => {
              writeConfirmSync(e.target.checked)
              setAskSync(e.target.checked)
            }}
          />
          <span>{t("settings.confirmSync")}</span>
        </label>
        <label className="settings-select-row">
          <span>{t("settings.blurBehavior")}</span>
          <select
            className="settings-select"
            value={blurBehavior}
            onChange={e => {
              const next = e.target.value as BlurBehavior
              writeBlurBehavior(next)
              setBlurBehavior(next)
            }}
          >
            <option value="ask">{t("settings.blurAsk")}</option>
            <option value="commit">{t("settings.blurCommit")}</option>
            <option value="discard">{t("settings.blurDiscard")}</option>
          </select>
        </label>
      </section>

      {/* Behaviour —— 自动切 Layer 可关。
          ui-full-audit D1(owner 2026-12 拍板方案 A):「长名称与数值」截断方向
          开关移除,截断固定「保留末尾(截头留尾)」;textFit.ts 直接按 end 截。 */}
      <section className="block-behaviour">
        <h3 className="block-title">{t("settings.behaviour")}</h3>
        {/* 检修模式开关只在 DEV 出现 —— 正式包里整个分支不存在,
            用户 localStorage 里的旧值读不到即可,不用清理。 */}
        {import.meta.env.DEV && (
          <label className="check-row" title={t("settings.diagReportHint")}>
            <input
              className="check-input"
              type="checkbox"
              checked={diagReport}
              onChange={e => {
                writeDiagReport(e.target.checked)
                setDiagReport(e.target.checked)
              }}
            />
            <span>{t("settings.diagReport")}</span>
          </label>
        )}
        <label className="check-row" title={t("settings.autoFocusLayerHint")}>
          <input
            className="check-input"
            type="checkbox"
            checked={autoFocusLayer}
            onChange={e => onAutoFocusLayerChange(e.target.checked)}
          />
          <span>{t("settings.autoFocusLayer")}</span>
        </label>
      </section>

      {/* Import / Export JSON —— 标题 + 粘贴框 + 按钮行 */}
      {/* 四之二:data-highlight 从 .io-box 挪到外层 section ——
          从空态点 Import JSON 跳页后,蓝色描边要把「标题 + 输入框」一起圈进去。
          highlightRegion() 是共用机制(layer-sections 也在用),只改选择器落点。 */}
      <section className="block-io" data-highlight="io-box">
        <h3 className="block-title">{t("settings.importExport")}</h3>
        <PortableBox tf={tf} />
      </section>

      {/* Agent —— 商店包不含 CLI,这里给一段提示词,用户粘给自己的 Agent 去 GitHub 装 */}
      <section className="block-agent">
        <h3 className="block-title">{t("settings.agent")}</h3>
        <AgentBox tf={tf} />
      </section>

      {/* Things worth knowing —— 整栏一个折叠开关,默认收起 */}
      <section className="block-things">
        <details className="things-fold">
          {/* + P1-C:统一走 CollapsibleHeader */}
          <CollapsibleHeader as="summary" variant="things" open={false} title={t("settings.notes")} />
          <ul className="notes">
            <li>{t("settings.note.binding.body")}</li>
            <li>{t("settings.note.delete.body")}</li>
            <li>{t("settings.note.preset.body")}</li>
            <li>{t("settings.note.coverage.body")}</li>
            <li>{t("settings.note.modified.body")}</li>
            <li>{t("settings.note.autoSync.body")}</li>
          </ul>
        </details>
      </section>

      {/* About —— 元信息行 + 作者卡 */}
      <section className="block-about">
        <h3 className="block-title">{t("settings.about")}</h3>
        <div className="about-meta-row">
          <span>Caliper for Framer</span>
          {/* #2:版本号不是硬编码 —— 从 version.ts 读,显示端只加 V 前缀 */}
          <span>V{APP_VERSION}</span>
        </div>
        {/* byline 就挂在名字那行底下 —— 和商店 byline 同一句(用户 2026-08-20 定了
            统一成祈使句)。在此之前这个 key 五语言都写好了却**零调用点**,
            是只存在于字典里的死文案 —— 和 R30 删掉的 `audit.title` 同一类,只是方向相反:
            那条该删,这条该显示出来。 */}
        <p className="about-tagline">{t("settings.tagline")}</p>
        <AboutCard />
      </section>

      {/* Reset —— Settings 页最下方;两个动作是「动作本身」,
          不是可跳过的确认,所以不进 Confirmations 一节;都是破坏性的 →
          ConfirmDialog 用 .danger + cancelDefault,不承诺 undo。 */}
      {/* data-highlight="block-reset" —— 老文件横幅的出路按钮
          跳到这一节并 highlightRegion 圈住它。 */}
      <section className="block-reset" data-highlight="block-reset">
        <h3 className="block-title">{t("reset.title")}</h3>
        <button
          type="button"
          className="btn-center danger reset-button"
          disabled={resetBusy || !tf.can("canvas.clearOrphans")}
          title={
            resetBusy
              ? t("reset.busyHint")
              : !tf.can("canvas.clearOrphans")
                ? t(tf.permissionReason("canvas.clearOrphans") ?? "perm.readOnlyProject")
                : undefined
          }
          onClick={() => void requestReset("clearBindings")}
        >
          {t("reset.clearBindings")}
        </button>
        <button
          type="button"
          className="btn-center danger reset-button"
          disabled={resetBusy || !tf.can("library.reset")}
          title={
            resetBusy
              ? t("reset.busyHint")
              : !tf.can("library.reset")
                ? t(tf.permissionReason("library.reset") ?? "perm.readOnlyProject")
                : undefined
          }
          onClick={() => void requestReset("everything")}
        >
          {t("reset.everything")}
        </button>
      </section>

      {/* Reset 确认弹窗 —— 正文**不给精确数字**,范围明确即可;
          真实数量在跑完后由 reset.cleared / reset.resetDone 报。
          danger + cancelDefault(回车安全落在 Cancel);两个按钮每次都要问,
          不加 Don't ask again,因此也不进 Settings 的 Confirmations 一节。 */}
      {resetDialog && (
        <ConfirmDialog
          title={t(
            resetDialog.kind === "clearBindings"
              ? "reset.clearBindingsTitle"
              : "reset.everythingTitle"
          )}
          body={t(
            resetDialog.kind === "clearBindings"
              ? "reset.clearBindingsBody"
              : "reset.everythingBody"
          )}
          actions={[
            {
              label: t(
                resetDialog.kind === "clearBindings"
                  ? "reset.clearBindingsConfirm"
                  : "reset.everythingConfirm"
              ),
              kind: "danger",
              onClick: () => void runReset(),
            },
          ]}
          cancelDefault
          onCancel={() => setResetDialog(null)}
        />
      )}

      {/* 开发期专属的探针入口 —— 上架版本整个不存在 */}
      {import.meta.env.DEV && onOpenDiagnostics && (
        <section className="block-dev">
          <button className="io-ghost" onClick={onOpenDiagnostics}>
            Diagnostics
          </button>
          <p className="dev-note">Development only — not included in the published plugin.</p>
        </section>
      )}
    </div>
  )
}

function AboutCard() {
  const { t: tr } = useI18n()
  // 164:7777:沿用作者卡的居中布局和统一间距。
  const [madeBefore, madeAfter] = tr("settings.aboutMade", { username: "{username}" }).split("{username}")
  return (
    <div className="about-card">
      <p className="about-made">
        {madeBefore}<a className="about-username" href="https://www.instagram.com/zhangxiaodesign" target="_blank" rel="noopener noreferrer" aria-label="@zhangxiaodesign · Instagram">@zhangxiaodesign</a>{madeAfter}
      </p>
      <ElliotWordmark />
      <p className="about-intro">{tr("settings.aboutIntro")}</p>
      <p className="about-check">{tr("settings.aboutCheck")}</p>
      <div className="about-links">
        {/* 作者卡按钮统一走共享 Button primitive(链接语义),按钮面 / hover / focus
            全部继承 .btn-ghost,不在 Settings 里再造一套。 */}
        <Button
          className="about-link"
          href="https://zhangxiaodesign.com"
          target="_blank"
          rel="noopener noreferrer"
        >
          <IconLanguage />
          zhangxiaodesign.com
        </Button>
        {/* 窄窗时这组小按钮整体折到下一行 —— 网站长按钮独占第一行,
            不被压缩着硬塞一个小按钮(见 docs/UI视觉规范.md) */}
        <span className="about-links-social">
          {/* 专有名词保持不译(Instagram),不给它套 i18n */}
          <Button
            className="about-link icon-only"
            href="https://www.instagram.com/zhangxiaodesign"
            target="_blank"
            rel="noopener noreferrer"
            label="Instagram"
          >
            <IconInstagram />
          </Button>
          <Button
            className="about-link icon-only about-rednote"
            href="https://xhslink.cn/o/AHfW6ZLvte"
            target="_blank"
            rel="noopener noreferrer"
            label="小红书 / Rednote"
          >
            <span className="about-rednote-icon" aria-hidden="true" />
          </Button>
        </span>
      </div>
      <p className="about-enjoy">{tr("settings.aboutEnjoy")}</p>
      <Button
        className="about-link"
        href={COFFEE_URL}
        target="_blank"
        rel="noopener noreferrer"
      >
        <IconCoffee width={14} height={14} />
        {tr("settings.aboutCoffee")}
      </Button>
      <p className="about-check">{tr("settings.aboutFeedback")}</p>
      <Button
        className="about-link"
        href="https://github.com/zhangxiaodesign"
        target="_blank"
        rel="noopener noreferrer"
        label="GitHub"
      >
        <IconGitHub />
        GitHub
      </Button>
    </div>
  )
}

/**
 * Elliot 字标 —— 用户提供的 SVG 原样内联(design/Creator Info/Elliot Word Mark - Pixcript Serif.svg),
 * 尺寸照设计稿 86.262×26(母版 Frame 16 的框),`fill="currentColor"` 跟正文色走(深色模式也可见)。
 */
const ELLIOT_PATH =
  "M0,33.6H4.8V14.4H0v-4.8H4.8V4.8h4.8V0h4.8V4.8h4.8v4.8h-4.8v9.6h4.8v-4.8h4.8v14.4h-4.8v-4.8h-4.8v9.6h19.2v4.8H0v-4.8ZM19.2,0h14.4V9.6h-4.8V4.8h-9.6V0Zm14.4,28.8h4.8v4.8h-4.8v-4.8Zm9.6-19.2V4.8h4.8V0h4.8V33.6h4.8v4.8h-9.6v-4.8h-4.8v-4.8h-4.8v-4.8h4.8V14.4h-4.8v-4.8h4.8Zm14.4,19.2h4.8v4.8h-4.8v-4.8Zm4.8-4.8h4.8V14.4h-4.8v-4.8h4.8V4.8h4.8V0h4.8V33.6h4.8v4.8h-9.6v-4.8h-4.8v-4.8h-4.8v-4.8Zm19.2,4.8h4.8v4.8h-4.8v-4.8Zm4.8-4.8h4.8V14.4h9.6v19.2h4.8v4.8h-9.6v-4.8h-4.8v-4.8h-4.8v-4.8ZM91.21,0h9.6V9.6h-4.8V4.8h-4.8V0Zm14.4,28.8h4.8v-9.6h4.8v-4.8h19.2v4.8h-4.8v4.8h-4.8v-4.8h-4.8v14.4h14.4v4.8h-19.2v-4.8h-9.6v-4.8Zm24-4.8h4.8v-4.8h9.6V4.8h4.8V0h4.8V14.4h4.8v-4.8h4.8v9.6h-9.6v14.4h9.6v4.8h-14.4v-4.8h-4.8v-9.6h-4.8v9.6h-4.8v-4.8h-4.8v-4.8Zm33.6,4.8h4.8v4.8h-4.8v-4.8Z"

function ElliotWordmark() {
  // 专有名词保持不译(Elliot 字标),不给它套 i18n
  return (
    <svg
      className="elliot-wordmark"
      viewBox="0 0 168.01 38.4"
      width="86.262"
      height="26"
      role="img"
      aria-label="Elliot"
    >
      <path d={ELLIOT_PATH} fill="currentColor" />
    </svg>
  )
}

function AgentBox({ tf }: { tf: ReturnType<typeof useCaliper> }) {
  const { t } = useI18n()
  // 剪贴板不可用(宿主 iframe 的权限限制)时退回到文本框,让用户手动复制
  const [fallback, setFallback] = useState<string | null>(null)

  const doCopy = async () => {
    const projectId = await framerAdapter.getProjectId().catch(() => null)
    const prompt = buildAgentPrompt(projectId)
    try {
      await navigator.clipboard.writeText(prompt)
      setFallback(null)
      tf.setStatus("io.copied")
    } catch {
      setFallback(prompt)
    }
  }

  return (
    <div className="io-box agent-box">
      <p className="agent-hint">{t("settings.agentHint")}</p>
      <div className="io-buttons">
        <button className="framer-button-primary" onClick={doCopy} title={t("settings.agentCopyHint")}>
          {t("settings.agentCopy")}
        </button>
      </div>
      {fallback !== null && (
        <textarea
          className="io-text agent-fallback"
          readOnly
          value={fallback}
          spellCheck={false}
          onFocus={e => e.currentTarget.select()}
        />
      )}
    </div>
  )
}

function PortableBox({ tf }: { tf: ReturnType<typeof useCaliper> }) {
  const { t } = useI18n()
  const [text, setText] = useState("")
  // Replace 整库是破坏性的,必须先确认 —— 数字就地数,不许写死
  const [importStrategy, setImportStrategy] = useState<"merge" | "replace" | null>(null)
  // D5:文件导入决策框状态 —— 选完文件后自动校验,通过则弹 Merge/Replace/Cancel
  const [fileDecisionDialog, setFileDecisionDialog] = useState<{
    fileVars: number
    filePresets: number
  } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const doExport = async () => {
    const json = await tf.exportDocument()
    try {
      await navigator.clipboard.writeText(json)
      tf.setStatus("io.copied")
    } catch {
      setText(json)
    }
  }

  const doImport = async (strategy: "merge" | "replace") => {
    if (!text.trim()) return
    const result = await tf.importDocument(text, strategy)
    if (result) setText("")
  }

  /** D5:选完文件后预校验,通过则弹决策框 */
  const handleFileSelect = async (file: File) => {
    const content = await file.text()
    setText(content)
    // 预校验
    const parsed = importFromJson(content)
    if (!parsed.doc) {
      // 校验失败:不弹决策框,直接报告错误(文本留在文本框方便用户查看)
      const feedback = importParseFeedback(parsed.error)
      tf.setStatus(feedback.code, feedback.vars)
      return
    }
    // 校验通过:弹出 Merge/Replace/Cancel 决策框
    setFileDecisionDialog({
      fileVars: parsed.doc.variables.length,
      filePresets: parsed.doc.presets.length,
    })
  }

  /** D5:决策框确认后执行导入 */
  const handleFileDecision = (strategy: "merge" | "replace") => {
    setFileDecisionDialog(null)
    void doImport(strategy)
  }

  /** D5:一键撤销上次导入 */
  const handleUndoImport = async () => {
    await tf.undoLastImport()
  }

  const hasText = text.trim().length > 0

  return (
    <div className="io-box">
      {/* 四之二:data-highlight 已挪到外层 section(.block-io),这里不再圈自己 */}
      {/* Both import strategies can overwrite existing data and require confirmation. */}
      {importStrategy && (
        <ConfirmDialog
          title={t(importStrategy === "replace" ? "io.replaceTitle" : "io.merge")}
          body={importStrategy === "merge" ? t("io.mergeHint") : t("io.replaceBody", {
            variables: tf.doc.variables.length,
            presets: tf.doc.presets.length,
          })}
          actions={[
            {
              label: t(importStrategy === "replace" ? "io.replaceConfirm" : "io.merge"),
              kind: "danger",
              onClick: () => {
                setImportStrategy(null)
                void doImport(importStrategy)
              },
            },
          ]}
          cancelDefault
          onCancel={() => setImportStrategy(null)}
        />
      )}
      {/* D5:文件导入决策框 —— 选完文件校验通过后弹出 */}
      {fileDecisionDialog && (
        <ConfirmDialog
          title={t("io.fileDecisionTitle")}
          body={t("io.fileDecisionBody", {
            fileVars: fileDecisionDialog.fileVars,
            filePresets: fileDecisionDialog.filePresets,
            curVars: tf.doc.variables.length,
            curPresets: tf.doc.presets.length,
          })}
          actions={[
            {
              label: t("io.merge"),
              kind: "primary",
              onClick: () => handleFileDecision("merge"),
            },
            {
              label: t("io.replace"),
              kind: "danger",
              onClick: () => handleFileDecision("replace"),
            },
          ]}
          cancelDefault
          onCancel={() => setFileDecisionDialog(null)}
        />
      )}
      {/* D5:导入回退提示行 —— 最近一次导入成功后显示 */}
      {tf.lastImportRollback !== null && (
        <div className="io-rollback-row">
          <span className="io-rollback-text">
            {t(tf.lastImportRollback.strategy === "replace" ? "io.replace" : "io.merge")}
            {tf.lastImportRollback.bindingsApplied && (
              <span className="io-rollback-note">{t("io.undoImportBindingsNote")}</span>
            )}
          </span>
          <button
            className="link io-rollback-btn"
            onClick={() => void handleUndoImport()}
          >
            {t("io.undoLastImport")}
          </button>
        </div>
      )}
      {/* 设计稿 block-IMPORT/EXPORT: 按钮独立一行 FILL 宽 */}
      <div className="io-buttons">
        <button
          className="io-ghost"
          onClick={() => fileInput.current?.click()}
          title={t("io.importHint")}
        >
          {t("io.import")}
        </button>
        <button className="framer-button-primary" onClick={doExport} title={t("io.exportHint")}>
          {t("io.export")}
        </button>
      </div>

      {/* Frame 9 —— 粘贴框 */}
      <textarea
        className="io-text"
        placeholder={t("io.importPaste")}
        value={text}
        onChange={e => setText(e.target.value)}
        spellCheck={false}
      />

      {/* Frame 8 —— merge / replace 右对齐;禁用态 tooltip 外包 span 承载 */}
      <div className="io-links">
        <span title={!hasText ? t("io.importDisabledHint") : undefined}>
          <button
            className="link"
            disabled={!hasText}
            title={hasText ? t("io.mergeHint") : undefined}
            onClick={() => setImportStrategy("merge")}
          >
            {t("io.merge")}
          </button>
        </span>
        <span title={!hasText ? t("io.importDisabledHint") : undefined}>
          <button
            className="link"
            disabled={!hasText}
            title={hasText ? t("io.replaceHint") : undefined}
            onClick={() => setImportStrategy("replace")}
          >
            {t("io.replace")}
          </button>
        </span>
      </div>

      <input
        className="file-input"
        ref={fileInput}
        type="file"
        accept="application/json,.json"
        style={{ display: "none" }}
        onChange={async e => {
          const file = e.target.files?.[0]
          if (file) await handleFileSelect(file)
          e.target.value = ""
        }}
      />
    </div>
  )
}

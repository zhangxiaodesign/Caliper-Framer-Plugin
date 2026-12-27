/** 面板偏好 —— 都放 localStorage,和 caliper.lang 一样 */
export const CONFIRM_SYNC_KEY = "caliper.confirmSyncSite"
export const AUTO_SYNC_KEY = "caliper.autoSyncPage"
// Destructive actions always confirm; legacy delete/replace flags are ignored.
// 选中新图层时自动切到 Layer 页,默认开(用户说「方便快速编辑」)。
export const AUTO_FOCUS_LAYER_KEY = "caliper.autoFocusLayer"
// 检修模式 —— 默认关。开着时 Sync 汇报多一行技术计数
// (Scanned n · m bound),给用户报 bug 时抄数字用。只影响显示,不影响任何行为。
// 正式包拿掉检修模式 —— 整个读取路径在 DEV 之外不存在。
// 键名**内联在 DEV 分支里**,这样生产构建的 dead-code elimination 会连字符串一起丢掉
// (否则 bundle 里仍会命中 `caliper.diagReport`)。
export const DIAG_REPORT_KEY = "caliper.diagReport"

/** 没存过就用 dflt。显式写默认值,不要靠「缺省即开」这种约定 —— 两个键的默认值不一样 */
function readFlag(key: string, dflt: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    return v === null ? dflt : v !== "false"
  } catch {
    return dflt
  }
}
function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "true" : "false")
  } catch {
    // 存不下就只在本次会话生效
  }
}

export const readConfirmSync = () => readFlag(CONFIRM_SYNC_KEY, true)
export const writeConfirmSync = (on: boolean) => writeFlag(CONFIRM_SYNC_KEY, on)
export const readAutoSync = () => readFlag(AUTO_SYNC_KEY, false)
export const writeAutoSync = (on: boolean) => writeFlag(AUTO_SYNC_KEY, on)
export const readAutoFocusLayer = () => readFlag(AUTO_FOCUS_LAYER_KEY, true)
export const writeAutoFocusLayer = (on: boolean) => writeFlag(AUTO_FOCUS_LAYER_KEY, on)
export const readDiagReport = (): boolean =>
  import.meta.env.DEV ? readFlag(DIAG_REPORT_KEY, false) : false
export const writeDiagReport = (on: boolean): void => {
  if (import.meta.env.DEV) writeFlag(DIAG_REPORT_KEY, on)
}

// Library 记住上次在 Variable 还是 Preset。键必须收在这里,
// 不许在别处又定义一个 localStorage 键。
export const LIBRARY_TAB_KEY = "caliper.libraryTab"

export type LibraryTab = "variables" | "presets"

export function readLibraryTab(): LibraryTab {
  try {
    return localStorage.getItem(LIBRARY_TAB_KEY) === "presets" ? "presets" : "variables"
  } catch {
    return "variables"
  }
}

export function writeLibraryTab(tab: LibraryTab) {
  try {
    localStorage.setItem(LIBRARY_TAB_KEY, tab)
  } catch {
    // 存不下就只在本次会话生效
  }
}

// ── 第 4b 期:小条窗口模式 ────────────────────────────────────
// 默认关(默认仍是完整面板)。读写都包 try/catch:隐私模式 / 存不下时
// 回到完整面板 —— 一个偏好不该让面板打不开,也不该让窗口缩成小条打不回来。
export const STRIP_MODE_KEY = "caliper.stripMode"

export function readStripMode(): boolean {
  try {
    return localStorage.getItem(STRIP_MODE_KEY) === "true"
  } catch {
    return false
  }
}

export function writeStripMode(on: boolean): void {
  try {
    localStorage.setItem(STRIP_MODE_KEY, on ? "true" : "false")
  } catch {
    // 存不下就只在本次会话生效
  }
}

// ── 算式 2.0 / 统一搜索框:首次失焦(点击外部)行为偏好 ──────────
export const BLUR_BEHAVIOR_KEY = "caliper.exprBlurBehavior"

export type BlurBehavior = "ask" | "commit" | "discard"

export function readBlurBehavior(): BlurBehavior {
  try {
    const v = localStorage.getItem(BLUR_BEHAVIOR_KEY)
    if (v === "commit" || v === "discard" || v === "ask") return v
    return "ask"
  } catch {
    return "ask"
  }
}

export function writeBlurBehavior(mode: BlurBehavior): void {
  try {
    localStorage.setItem(BLUR_BEHAVIOR_KEY, mode)
  } catch {
    // 存不下就只在本次会话生效
  }
}

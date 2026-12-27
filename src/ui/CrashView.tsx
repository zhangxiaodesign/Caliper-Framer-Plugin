/**
 * — 崩溃后显示的那一屏(`ErrorBoundary` 的 fallback)。
 *
 * 为什么和 `ErrorBoundary.tsx` 分两个文件:边界必须是**类组件**
 * (`getDerivedStateFromError` / `componentDidCatch` 只有类有),而类用不了 hooks,
 * 这一屏又要 `t()`。所以边界只管「接住」,这一屏只管「怎么显示」。
 * (顺带满足 `react-refresh/only-export-components`:一个文件只导出组件。)
 *
 * 这一屏只需要回答三件事:发生了什么 · 数据丢没丢 · 现在能点什么。
 */
import { readDiagReport } from "./prefs.ts"
import { useI18n } from "./useI18n.ts"

export function CrashView({ error }: { error: Error }) {
  const { t } = useI18n()
  // 检修模式(Settings 里那个开关,默认关)开着才给技术细节 —— 和
  // 「汇报和诊断分开」同一条口径:普通用户看结论,报 bug 的人抄细节。
  const diag = readDiagReport()
  return (
    <main className="panel crash">
      <div className="banner crash-banner">
        <strong className="crash-title">{t("crash.title")}</strong>
        <span>{t("crash.body")}</span>
        {diag && (
          <span className="crash-detail">
            {error.name}: {error.message}
          </span>
        )}
      </div>
      <button
        className="framer-button-primary btn-center"
        onClick={() => window.location.reload()}
      >
        {t("crash.reload")}
      </button>
    </main>
  )
}

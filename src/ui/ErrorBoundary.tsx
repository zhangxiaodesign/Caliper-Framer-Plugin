/**
 * — 顶层崩溃兜底。
 *
 * 为什么非有不可:插件跑在 Framer 的 iframe 里。React 渲染期一旦抛异常,
 * React 会**卸载整棵树** —— 用户看到的是一块纯白的面板,没有文字、没有按钮、
 * 没有任何可点的东西,而我们这边收不到任何信号(不联网、无崩溃上报)。
 * Framer 插件**没有审核也没有灰度**,第一批用户碰到的白屏就是最终印象。
 *
 * ⛔ **它管不着的**(别指望,也别在文案里暗示它全都管):
 * - 事件处理器里抛的错(onClick 里 throw)—— React 不走边界
 * - async / Promise 里抛的错
 * - `App.tsx` 顶层那句 `framer.showUI()` —— 那在 React 起来之前就跑了
 * 边界只接管「渲染 / 生命周期期间抛出」的那一类,而那一类正好是会白屏的那一类。
 *
 * 正常情况下它就是个透传:`render()` 直接返回 children,零行为差异。
 */
import { Component, type ErrorInfo, type ReactNode } from "react"

import { CrashView } from "./CrashView.tsx"

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 照常喊一声。加了边界之后开发时不再白屏,但也别让异常从此变得无声无息 ——
    // 控制台仍要看得见,不然边界会把 bug 藏起来。
    console.error("[Caliper] 渲染期异常,已被顶层边界接住:", error, info.componentStack)
  }

  render() {
    if (this.state.error) return <CrashView error={this.state.error} />
    return this.props.children
  }
}

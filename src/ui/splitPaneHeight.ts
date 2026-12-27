/**
 * / 拖拽手柄第一帧跳位的纯逻辑,单独拆出 .ts。
 *
 * 根因是两个坐标系差一个常量 —— 旧实现直接把「视口底到光标」的绝对高度当
 * 面板高度,而面板并不贴视口底(见 App.css .split-pane 的 bottom: 44px)。
 * 改成相对起点的位移(delta)算法,起点不动时高度必须不变。
 *
 * 为什么单独拆一个文件,而不是像 brief 写的那样直接放在 SplitPane.tsx 里:
 * 1) `npm test` 用 Node 原生 `--test` + 内置 TS type-stripping,只认
 * .ts/.mts/.cts,不支持 .tsx 里的 JSX —— 哪怕这个函数本身不含 JSX,
 * 模块顶层其它地方的 JSX 也会让整份文件解析失败,函数就测不到。
 * 2) 项目的 ESLint 开着 `react-refresh/only-export-components`
 * (`--max-warnings 0`),不许一个 .tsx 文件既导出组件又导出别的东西
 * (`CrashView.tsx` 头部注释里也点名了这条规则)。
 * 两条都是这个仓库既有的硬约束,不是这次新加的绕过 —— 纯逻辑拆成同名
 * 伴生 .ts 是仓库里已有的惯例(对照 autoFocusLayer.ts / presetRows.ts /
 * viewMemory.ts)。这里没叫 `splitPane.ts`,是因为在大小写不敏感的文件系统
 * (macOS 默认)上它和 `SplitPane.tsx`只差大小写,容易互相覆盖/难以区分。
 */

export const MIN_HEIGHT = 90
/** 上方至少给主内容留这么多,否则拖到最后主区完全没了 */
export const TOP_RESERVE = 160

export function nextSplitHeight(
  startHeight: number,
  startClientY: number,
  clientY: number,
  viewportHeight: number
): number {
  const next = startHeight - (clientY - startClientY)
  return Math.max(MIN_HEIGHT, Math.min(next, viewportHeight - TOP_RESERVE))
}

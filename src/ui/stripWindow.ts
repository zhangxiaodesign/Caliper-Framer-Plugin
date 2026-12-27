/**
 * 小条模式的窗口尺寸。
 *
 * 11-09 真机探针的事实:
 * · 内容区可小到 60×24,另有约 50px 标题栏(标题栏不算在 showUI 的 height 里)
 * · **用户手动拖过窗口尺寸之后,showUI 的尺寸不再生效**(关掉重开也不恢复)
 *
 * 所以尺寸只能「请求」,不能假定成功:调用后量一次实际内容区,
 * 用 sizeApplied 判定这次有没有生效应;没生效时布局仍按「小条只占一行、顶部对齐」
 * 兜底(见 App.css 的 .strip-panel),不在这里补救。
 */

/** 小条内容区:约 240×28 */
export const STRIP_WIDTH = 240
export const STRIP_HEIGHT = 28

/** 完整面板的默认尺寸 —— 第 4b 期不改 */
export const FULL_WIDTH = 300
export const FULL_HEIGHT = 520

/** 允许的误差:宿主可能按最小尺寸取整(最小档 60×24),差几像素仍算「按请求生效」 */
export const STRIP_SIZE_TOLERANCE = 8

export interface WindowSize {
  width: number
  height: number
}

/** showUI 改完尺寸后,实际内容区是不是我们要的那一档 */
export function sizeApplied(measured: WindowSize, target: WindowSize): boolean {
  return (
    Math.abs(measured.width - target.width) <= STRIP_SIZE_TOLERANCE &&
    Math.abs(measured.height - target.height) <= STRIP_SIZE_TOLERANCE
  )
}

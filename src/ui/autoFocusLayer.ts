/**
 * 自动切到 Layer 的 selection gate。
 *
 * 空 selection 仍然要被调用方记录为最新观测 key,但不能触发导航；同一
 * selection 也不应重复切换。其余 dialog/picker/input/audit/progress guards
 * 仍由 Shell 在 DOM/状态层执行。
 */
export function shouldAutoFocusLayerSelection(key: string, lastKey: string): boolean {
  return key !== "" && key !== lastKey
}

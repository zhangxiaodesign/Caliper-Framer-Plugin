/**
 * 第 3c 期:代码文件订阅回调的入口判定 —— 纯函数,可单测。
 *
 * 11-11 真机误报:面板刚打开、没人改文件,状态条就显示
 * `Variables updated outside this panel`。
 *
 * 根因有两条,都在入口:
 * 1. `subscribeToCodeFiles` 的回调可能在**首次加载完成前**到达 —— 此时
 * `base` / `local` 还是空文档,和文件一比就判成「外部改动」;
 * 2. reload 读到的原文没有记进 `inspectedDocumentContent`,于是加载完后
 * 同一份内容的回调又被当成一次新改动(内存里还并进了画布推导的断点,
 * 和文件内容不相等,`reload` 分支照旧走到状态条)。
 *
 * 判定只看「这份内容处理过没有」,不猜时间先后。
 */

export type ExternalDocumentAction =
  /** 首次加载还没完成 —— 先记下,加载完再决定 */
  | "defer"
  /** 自己写的回声 / 同一份内容 —— 什么都不做 */
  | "skip"
  /** 真的外部改动 —— 交给合并逻辑 */
  | "process"

export function gateExternalDocument(input: {
  /** 首次 reload 是否已完成 */
  initialLoadDone: boolean
  /** 内容是本插件最近一次写出去的原文 */
  writtenByUs: boolean
  /** 回调里的库文件原文(没有这个文件为 null) */
  content: string | null
  /** 上一次已经处理过的原文(reload 也算处理过) */
  inspected: string | null
}): ExternalDocumentAction {
  if (!input.initialLoadDone) return "defer"
  if (input.writtenByUs) return "skip"
  if (input.inspected !== null && input.content === input.inspected) return "skip"
  return "process"
}

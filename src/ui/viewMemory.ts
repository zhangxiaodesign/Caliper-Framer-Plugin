/**
 * 会话内(内存)视图记忆 —— 切 tab 回来还是离开前的样子。
 *
 * 用户原话:「需要记忆每次在每个页面离开前的位置与所有标题栏的展开态,
 * 这样切换页面后再点回来还是离开前的样子。」
 *
 * 为什么**不写 localStorage**(三条理由,写死在代码里):
 * 1. 用户描述的场景是**切页回来**,不是关掉插件再开
 * 2. 插件是**随用随开**的工具,每次打开回到一个可预期的默认状态,
 * 比恢复上一次的折叠更安全
 * 3. 不落盘就不用管跨版本 / 跨项目的失效
 *
 * 存哪:一处 `Map<tab, ViewState>`,挂在 App 层(tab 切换发生在那里)。
 * 折叠头的 key 必须稳定且唯一:Layer 用 property;Preset 用 preset.id /
 * preset.id + ":" + property;Library 用分组名 / category + ":" + namespace。
 *
 * 默认值优先级:记忆里有 → 用记忆;没有 → 各分区自己的默认(Layer 全展开)。
 */
import { useCallback, useRef, useState } from "react"

export interface ViewState {
  /** 折叠头展开态(只存**显式改过**的;没记过的 key 由各分区用默认值) */
  open: Record<string, boolean>
  /** .content 滚动容器的 scrollTop */
  scrollTop: number
}

const EMPTY: ViewState = { open: {}, scrollTop: 0 }

export function useViewMemory() {
  // useRef 存真值;setTick 只用来让读方在写入后重渲染(值本身住在 ref 里)
  const store = useRef(new Map<string, ViewState>())
  const [, setTick] = useState(0)

  const read = useCallback((tab: string): ViewState => store.current.get(tab) ?? EMPTY, [])

  const write = useCallback((tab: string, patch: Partial<ViewState>) => {
    const cur = store.current.get(tab) ?? { open: {}, scrollTop: 0 }
    store.current.set(tab, { ...cur, ...patch })
    setTick(t => t + 1)
  }, [])

  return { read, write }
}

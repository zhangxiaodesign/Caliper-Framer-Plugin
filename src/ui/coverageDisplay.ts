import type { CoverageReadResult } from "../services/coverageService.ts"
import type { MessageKey } from "./i18nDict.ts"

/**
 * Coverage 的呈现层投影。
 *
 * 关键约束:`unsupported-root` / `error` / 尚未得到结果时,`percent`、`bound`、
 * `total` 一律为 `null` —— 调用方不许再 `?? 0`,从而不可能把「不支持 / 失败」
 * 渲染成合法的 `0% · 0 of 0`。
 */
export type CoverageUnavailableKey = Extract<
  MessageKey,
  "coverage.unsupportedRoot" | "coverage.unavailable"
>

export interface CoverageDisplay {
  percent: number | null
  bound: number | null
  total: number | null
  /** 有值 = 显示该说明;null = 正常(ok)或还在读取 */
  unavailable: CoverageUnavailableKey | null
}

export function coverageDisplay(state: CoverageReadResult | null): CoverageDisplay {
  if (state?.status === "ok") {
    const { bound, total } = state.coverage
    return {
      percent: total > 0 ? Math.round((bound / total) * 100) : 0,
      bound,
      total,
      unavailable: null,
    }
  }
  if (state?.status === "unsupported-root") {
    return { percent: null, bound: null, total: null, unavailable: "coverage.unsupportedRoot" }
  }
  if (state?.status === "error") {
    return { percent: null, bound: null, total: null, unavailable: "coverage.unavailable" }
  }
  // 还没扫出结果 —— 同样不冒充 0/0
  return { percent: null, bound: null, total: null, unavailable: null }
}

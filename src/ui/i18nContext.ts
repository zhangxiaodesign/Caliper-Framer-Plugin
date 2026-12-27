/** i18n 的 Context 与类型。和 Provider 分开,便于 hook 单独成文件。 */

import { createContext } from "react"

import type { Lang, MessageKey } from "./i18nDict.ts"

export interface I18nValue {
  lang: Lang
  /** null = 跟随系统 */
  override: Lang | null
  setLang: (lang: Lang | null) => void
  t: (key: MessageKey, vars?: Record<string, string | number>) => string
}

export const I18nContext = createContext<I18nValue | null>(null)


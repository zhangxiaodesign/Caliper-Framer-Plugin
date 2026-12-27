/** 读取当前语言。单独成文件,避免和 Provider 组件同文件导出触发 Fast Refresh 警告。 */

import { useContext } from "react"

import { I18nContext, type I18nValue } from "./i18nContext.ts"

export function useI18n(): I18nValue {
  const value = useContext(I18nContext)
  if (!value) throw new Error("useI18n 必须在 I18nProvider 内使用")
  return value
}

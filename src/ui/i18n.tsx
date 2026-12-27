/**
 * 界面语言。
 *
 * ⚠️ **Framer 没有暴露编辑器界面语言的 API** —— `getLocaleLanguages` / `getLocaleRegions`
 * 是站点 CMS 的多语言,不是编辑器 UI 的语言。所以自动检测只能靠 `navigator.language`
 * (插件跑在 iframe 里,拿到的是浏览器/系统语言,通常和用户实际在读的语言一致)。
 *
 * 用户手动选过就以手动选择为准,存在 localStorage —— 这是**用户偏好**不是项目数据,
 * 不该写进项目的 plugin data(换个项目还得再选一次就烦了)。
 */

import { useCallback, useMemo, useState, type ReactNode } from "react"

import { DICT, ONE, STORAGE_KEY, detectLang, readStored, type Lang } from "./i18nDict.ts"
import { I18nContext, type I18nValue } from "./i18nContext.ts"

export function I18nProvider({ children }: { children: ReactNode }) {
  const [override, setOverride] = useState<Lang | null>(readStored)
  const lang = override ?? detectLang()

  const setLang = useCallback((next: Lang | null) => {
    setOverride(next)
    try {
      if (next === null) localStorage.removeItem(STORAGE_KEY)
      else localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // 存不下就只在本次会话生效,不报错
    }
  }, [])

  const value = useMemo<I18nValue>(
    () => ({
      lang,
      override,
      setLang,
      t: (key, vars) => {
        const table = DICT[lang] as Record<string, string>
        // n === 1 时优先取单数变体;没写就回落到默认串
        const one = vars?.n === 1 ? ONE[lang]?.[key] : undefined
        // 缺翻译时退回中文再退回 key 本身,绝不显示 undefined
        let text = one ?? table[key] ?? (DICT.zh as Record<string, string>)[key] ?? key
        if (vars) {
          for (const [name, replacement] of Object.entries(vars)) {
            text = text.replaceAll(`{${name}}`, String(replacement))
          }
        }
        return text
      },
    }),
    [lang, override, setLang]
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

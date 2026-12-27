/**
 * 超过名字上限时显示红字;没超长不渲染任何东西。
 */
import { NAME_MAX, isNameTooLong } from "./nameLimit.ts"
import { useI18n } from "./useI18n.ts"

export function NameLimitHint({ name }: { name: string }) {
  const { t } = useI18n()
  if (!isNameTooLong(name)) return null
  return (
    <span className="name-limit-hint" role="alert">
      {t("name.tooLong", { max: NAME_MAX })}
    </span>
  )
}

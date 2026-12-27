/**
 * 算式解析错误的用户文案 —— core 只给 code + detail(见 core/expression.ts),
 * 五语言文案在 UI 层组装。
 *
 * 面板里有两处要显示它:Library 的值输入框(CaliperPanel)与算式输入框
 * (SlotCell / BreakpointDetailBar)。抽出来一份,免得两套文案慢慢走散。
 */

import type { ExpressionError } from "../core/expression.ts"
import type { MessageKey } from "./i18nDict.ts"

export function expressionErrorText(
  t: (key: MessageKey, vars?: Record<string, string | number>) => string,
  error: ExpressionError
): string {
  if (error.code === "unknown-variable") return t("variable.exprUnknownName", { name: error.detail })
  if (error.code === "ambiguous-variable") {
    return t("variable.exprAmbiguousName", { name: error.detail })
  }
  if (error.code === "divide-by-zero") return t("variable.exprDivideByZero")
  if (error.code === "no-scale") return t("variable.exprNoScale")
  if (error.code === "empty") return t("variable.exprEmpty")
  return t("variable.exprSyntax")
}

/**
 * 第 3b 期:自动命名 —— 纯函数,不碰 framer / React。
 *
 * 规则:
 * - 名字 = 「分类.各断点值」,例 `spacing.24-20-16`,和审计建议名 `suggestedName` 同一格式;
 * - 值是刻度引用时用「分类.倍数」形式,spacing 分类前缀写 `space`(例 `space.6`),
 * 其余分类直接用分类名;
 * - 断点按 order 从宽到窄排,只列**明确写过值**的档;`"*"`(不分断点)排在最后;
 * - 名字仍是自动格式时跟着值变;用户 / Agent 改过名后不再变 —— 判断就是
 * `name === autoVariableName(...)`。
 *
 * 自动名不保证唯一,撞名由调用方决定保留旧名(见 cli/lib/batch.ts)。
 */

import { anchorNamePrefixOf } from "./anchor.ts"
import { gridNamePrefixOf } from "./grid.ts"
import { sizeNamePrefixOf, sizeValueToken } from "./size.ts"
import {
  ANY_BREAKPOINT,
  isExprValue,
  isScaleRef,
  type DesignVariable,
  type LogicalBreakpoint,
  type VariableCategory,
  type VariableValue,
} from "./types.ts"

/** 分类在名字里的前缀 —— 纯数字用分类名;整条都是刻度引用时 spacing 换成更短的 `space` */
export function autoNamePrefix(
  category: VariableCategory,
  valueStyle: "number" | "scale" = "number"
): string {
  if (category !== "spacing") return category
  return valueStyle === "scale" ? "space" : "spacing"
}

function valueToken(value: VariableValue): string {
  if (typeof value === "number") return String(value)
  if (value === "off") return "off"
  // 尺寸线:带单位的值在名字里保留单位(50% / 2fr / 100vh);fit / fill 用词
  if (typeof value === "object" && "unit" in value) return sizeValueToken(value)
  if (value === "fit" || value === "fill") return value
  if (isScaleRef(value)) return String(value.step)
  // 引用另一个 variable / 算式:没有语义名可推,用固定 token 保证名字仍是值的纯函数
  return isExprValue(value) ? "expr" : "var"
}

/**
 * 按当前值算出自动名。
 *
 * 断点表里查不到的旧键(断点被删了)按 id 字典序排在后面 —— 名字仍然只由值决定,
 * 不会因为断点表暂时读不到而变成另一个名字。
 */
export function autoVariableName(
  variable: Pick<DesignVariable, "category" | "values"> & { name?: string },
  breakpoints: readonly LogicalBreakpoint[]
): string {
  const values = Object.values(variable.values)
  const allScale =
    values.length > 0 &&
    values.every(value => isScaleRef(value))
  // BRIEF D:grid 的自动名带分量前缀(grid.cols / grid.width …),值变了仍跟着变。
  // 前缀从现有名字继承,只对 layout 分类生效 —— 别的分类不会被 grid.* 名字影响。
  const gridPrefix = variable.category === "layout" && variable.name ? gridNamePrefixOf(variable.name) : null
  // 尺寸线同理:size.max-width.800-640-100%,前缀从 size.* 名字继承(BRIEF C)。
  const sizePrefix = variable.category === "size" && variable.name ? sizeNamePrefixOf(variable.name) : null
  // 锚点同理:anchor.top.24-16-12(BRIEF D)。
  const anchorPrefix =
    variable.category === "position" && variable.name ? anchorNamePrefixOf(variable.name) : null
  const prefix =
    gridPrefix ?? sizePrefix ?? anchorPrefix ?? autoNamePrefix(variable.category, allScale ? "scale" : "number")
  const tokens: string[] = []
  const seen = new Set<string>()

  const sorted = [...breakpoints].sort((a, b) => b.order - a.order)
  for (const breakpoint of sorted) {
    const value = variable.values[breakpoint.id]
    if (value === undefined) continue
    tokens.push(valueToken(value))
    seen.add(breakpoint.id)
  }

  const leftover = Object.keys(variable.values)
    .filter(key => key !== ANY_BREAKPOINT && !seen.has(key))
    .sort()
  for (const key of leftover) tokens.push(valueToken(variable.values[key]))

  const star = variable.values[ANY_BREAKPOINT]
  if (star !== undefined) tokens.push(valueToken(star))

  return tokens.length === 0 ? prefix : `${prefix}.${tokens.join("-")}`
}

/** 当前名字是否仍是「按当前值算出来的自动名」—— 决定改值后要不要跟着改名 */
export function isAutoVariableName(
  name: string,
  variable: Pick<DesignVariable, "category" | "values">,
  breakpoints: readonly LogicalBreakpoint[]
): boolean {
  return name === autoVariableName({ ...variable, name }, breakpoints)
}

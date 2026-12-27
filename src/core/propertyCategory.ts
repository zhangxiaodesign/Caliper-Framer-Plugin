/**
 * 属性 → variable 分类的唯一映射。
 *
 * 面板的选值列表和 CLI 的 `bind` 都用这一份判断「这个 variable 能不能绑到这个分量」。
 * 放在 core 的理由和别的规则一样:UI 和 CLI 各自复制一份,迟早会算出两种结果。
 * ui/useCaliper.ts 继续 re-export,面板调用处不用改。
 */

import type { FusedProperty } from "./cssValue.ts"
import type { VariableCategory } from "./types.ts"

export const PROPERTY_CATEGORY: Record<FusedProperty, VariableCategory> = {
  padding: "spacing",
  gap: "spacing",
  borderRadius: "radius",
  sticky: "sticky",
  grid: "layout",
  size: "size",
  anchor: "position",
}

/** 这个 variable 的分类能不能绑到这个属性 */
export function categoryFitsProperty(
  property: FusedProperty,
  category: VariableCategory | undefined
): boolean {
  // 分类缺失 / 未知时放行(和 validate.ts 对未知分类的既有原则一致)
  if (category === undefined) return true
  return category === PROPERTY_CATEGORY[property]
}

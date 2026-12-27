/**
 * 属性值的「读法」格式 —— Layer 页摘要与 Preset 页摘要共用。
 *
 * 两边只是「数值来源」不同(Layer 读节点值,Preset 解析绑定),**读法必须一样**
 * (用户 2026-08-13:Presets 页直接引用 Layer 页结构,不各写一套)。
 *
 * `unified`(All/Sides)决定读法(用户 2026-08-13):
 * All 只讲一个值 → `all 24`
 * Sides 上下左右分别展示 → `↑T ↓B ←L →R` / `X · Y` / 逐角
 *
 * parts 顺序 = SLOTS 的书写顺序(padding: T R B L / gap: 纵 横 / radius: TL TR BR BL),
 * 内容已经是显示用的字符串(数字或「—」)。
 */

import type { FusedProperty } from "../core/cssValue.ts"

export function formatPropertyRead(
  property: FusedProperty,
  parts: readonly string[],
  unified = false
): string {
  if (unified) {
    const same = parts.every(p => p === parts[0])
    return `all ${same ? parts[0] : parts.join(" · ")}`
  }
  if (property === "gap") {
    // UI 上 X 在左 Y 在右;SLOTS.gap 是 [纵, 横]
    return `X ${parts[1]} · Y ${parts[0]}`
  }
  if (property === "borderRadius") {
    return parts.every(p => p === parts[0]) ? `${parts[0]} · all same` : parts.join(" · ")
  }
  // padding: T R B L → ↑T ↓B ←L →R
  return `↑${parts[0]} ↓${parts[2]} ←${parts[3]} →${parts[1]}`
}

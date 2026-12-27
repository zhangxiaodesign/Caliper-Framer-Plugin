/**
 * 预设某个属性的「读法」组装 —— 数值来源是 preset.bindings(解析绑定的 variable),
 * 读法与 Layer 页共用 formatPropertyRead。
 *
 * 与 presetSummary 的分工:presetSummary 是**一行摘要**(预设收起态右侧,只说覆盖了哪些属性);
 * 这里是把某个属性的绑定解析成显示用的字符串(属性节标题右侧的数值摘要)。
 */

import { SLOTS, type FusedProperty } from "../core/cssValue.ts"
import { isVariableBinding, type Binding, type DesignVariable, type LogicalBreakpoint } from "../core/types.ts"
import { resolveVariable, resolvedNumber, type ResolveContext } from "../core/valueModel.ts"
import { formatPropertyRead } from "./propertyRead.ts"

export function presetPropertyRead(
  property: FusedProperty,
  bindings: readonly Binding[],
  variables: readonly DesignVariable[],
  breakpoints: readonly LogicalBreakpoint[],
  breakpointId: string | null,
  /** All 模式只讲一个值;Sides 才上下左右分别展示(与 Layer 页同一约定) */
  unified: boolean,
  /** 第 3a 期:跟引用 / scale 用 */
  doc?: ResolveContext | null
): string {
  const context = doc ?? { variables, breakpoints }
  const resolve = (variableId: string): number | null => {
    const variable = variables.find(t => t.id === variableId)
    return variable ? resolvedNumber(resolveVariable(context, variable, breakpointId)) : null
  }
  const fmt = (n: number | null) => (n === null ? "—" : String(Math.round(n)))

  const parts = (SLOTS[property] as readonly string[]).map(slot => {
    const b = bindings.find(x => x.slot === slot)
    if (!b) return "—"
    // 字面量槽直接显示数字,不经过 variable 解析
    return isVariableBinding(b) ? fmt(resolve(b.variable)) : String(b.value)
  })

  return formatPropertyRead(property, parts, unified)
}

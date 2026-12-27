/**
 * 待同步清单 —— 自上次同步以来「会影响画布」的 variable 变化,纯函数,不碰 framer / React。
 *
 * 路线图 B3:底栏两个同步按钮各自有基线(页面 / 全站)。改了值、新建、删除、
 * 改分类都要重同步;只改名不影响画布,不算待同步。
 *
 * **比较的是「画布会读到什么」,不是文档字节**:breakpoints、presets、revision 的
 * 变化不进这份清单 —— 它们不改变任何一个已绑定图层的值,列出来只会吓人。
 *
 * 刻度基准一变,所有引用刻度的 variable 解析值都跟着变,所以它们整批算待同步;
 * 「谁用了刻度」只认 `scaleView.ts` 那一份判定(算式里的刻度项也算),不在这里重写。
 */

import { exprKey, variablesUsingScale } from "./expression.ts"
import {
  isExprValue,
  isScaleRef,
  isUnitValue,
  isVariableRef,
  type CaliperDocument,
  type DesignVariable,
  type VariableValue,
} from "./types.ts"

/** 待同步的一条 —— 名字取**当前**文档的(改过名的按新名字显示);已删除的只能取基线里的 */
export interface ChangedVariable {
  id: string
  name: string
}

/**
 * 单个值的比较键 —— 结构化比较,不靠对象引用。
 *
 * 从 code file / 导入 JSON 读进来的值字段顺序不保证一致,所以不能直接 JSON.stringify
 * (那会把 `{ref,step}` 和 `{step,ref}` 判成不同)。
 */
function valueKey(value: VariableValue): string {
  if (typeof value !== "object" || value === null) return `${typeof value}:${String(value)}`
  if (isScaleRef(value)) return `scale:${value.step}`
  if (isVariableRef(value)) return `var:${value.id}`
  if (isUnitValue(value)) return `unit:${value.value}${value.unit}`
  if (isExprValue(value)) {
    return `expr:${exprKey(value)}`
  }
  // 认不出的形状不许静默当成「没变」—— 用原样序列化兜底,宁可多报一次
  return `?:${JSON.stringify(value)}`
}

/** 整个 values 表的比较键(键按字典序,不依赖写入顺序) */
function valuesKey(values: Record<string, VariableValue>): string {
  return Object.keys(values)
    .sort()
    .map(key => `${key}=${valueKey(values[key] as VariableValue)}`)
    .join("|")
}

function sameValues(a: DesignVariable, b: DesignVariable): boolean {
  return valuesKey(a.values) === valuesKey(b.values)
}

/** 刻度基准 —— 缺失 / 非法一律当「没有基准」,和 scaleView 的读法一致 */
function scaleBase(doc: CaliperDocument): number | null {
  const base = doc.scale?.base
  return typeof base === "number" && Number.isFinite(base) ? base : null
}

/**
 * 自 `baseline` 以来会影响画布的 variable。
 *
 * - `baseline === null`(插件刚打开、这次会话还没同步过)→ 返回 `null`:
 * 界面照旧只显示状态点,不显示数字 —— 「不知道」和「0 个」必须能分开。
 * - 顺序:先按当前文档顺序(新建 / 改值 / 改分类 / 刻度基准受影响的),
 * 再按基线顺序补上已删除的。同一 id 只出现一次。
 */
export function changedVariables(
  baseline: CaliperDocument | null,
  current: CaliperDocument
): ChangedVariable[] | null {
  if (baseline === null) return null

  const before = new Map(baseline.variables.map(variable => [variable.id, variable]))
  const after = new Map(current.variables.map(variable => [variable.id, variable]))
  const base = scaleBase(baseline)
  const nextBase = scaleBase(current)
  const scaleMoved = base !== nextBase
  // 刻度基准一变,引用刻度的 variable 不管自己改没改都要重算
  const scaleUsers = scaleMoved
    ? new Set(variablesUsingScale(current.variables).map(variable => variable.id))
    : new Set<string>()

  const out: ChangedVariable[] = []
  const seen = new Set<string>()
  const push = (id: string, name: string) => {
    if (seen.has(id)) return
    seen.add(id)
    out.push({ id, name })
  }

  for (const variable of current.variables) {
    const old = before.get(variable.id)
    const changed =
      old === undefined || // 新建
      old.category !== variable.category || // 改分类 —— 绑定侧的表现会变
      !sameValues(old, variable) || // 改值(含加 / 删某个断点的值)
      scaleUsers.has(variable.id)
    if (changed) push(variable.id, variable.name)
  }

  // 删除的 variable 不在当前文档里,名字只能取基线里的那一个
  for (const variable of baseline.variables) {
    if (!after.has(variable.id)) push(variable.id, variable.name)
  }

  return out
}

/**
 * P3(同步性能):基线以来有没有「变量值以外、会影响画布」的文档改动。
 *
 * 预设 / 断点表 / 刻度基准的改动不走「变量 → 节点」那条定向路径:
 * 预设要整页重套,断点变了归属也变 —— 定向覆盖不了,一律全扫。
 * 比较用序列化键:对象键顺序不同会误报「变了」,误报的代价是多一次全扫,
 * 宁可慢不可漏。
 */
export function nonVariableDocChanges(
  baseline: CaliperDocument | null,
  current: CaliperDocument
): boolean {
  if (!baseline) return false
  return (
    JSON.stringify(baseline.presets) !== JSON.stringify(current.presets) ||
    JSON.stringify(baseline.breakpoints) !== JSON.stringify(current.breakpoints) ||
    JSON.stringify(baseline.scale) !== JSON.stringify(current.scale)
  )
}

/** 工具提示里最多列几个名字 —— 再多就折成「等 N 个」 */
export const PENDING_NAME_LIMIT = 10

/**
 * 工具提示要列的名字 + 还剩几个。
 *
 * 只切名字,不拼文案:连接词按语言走 `i18nDict.joinNames`,
 * 文案模板也归 i18n 管,这里只保证「最多 N 个 + 其余计数」这条规则只写一次。
 */
export function pendingChangeNames(
  changes: readonly ChangedVariable[],
  limit: number = PENDING_NAME_LIMIT
): { names: string[]; rest: number } {
  const names = changes.slice(0, Math.max(0, limit)).map(change => change.name)
  return { names, rest: Math.max(0, changes.length - names.length) }
}

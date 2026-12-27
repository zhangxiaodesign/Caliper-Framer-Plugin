/**
 * Caliper 数据模型。
 *
 * 这一版是**实测之后**定的,和最初的交接文档有几处刻意的分歧,每处都写了理由。
 * 依据见 ../FINDINGS.md。
 */

import type { ControlBinding } from "./controlBinding.ts"
import type { FusedProperty, Slot } from "./cssValue.ts"
import type { LinkGroups } from "./links.ts"
import type { ModeMap, ModeStash } from "./modeStash.ts"
import type { Preset } from "./presets.ts"

/** 存量数据的兼容基线。代码可以重写,存量数据缺字段补不回来。 */
export const SCHEMA_VERSION = 4

/**
 * 文档出现引用 / `"off"` / `scale` 时写出的 schema。
 *
 * 不能直接把 `SCHEMA_VERSION` 升到 5:节点 plugin data 也用这个常量当版本号
 * (见 core/nodeDataCodec.ts),升了会把所有存量节点数据读成「没有绑定」。
 * 所以文档版本单独一个常量,节点版本保持 4。
 */
export const SCHEMA_VERSION_VALUE_MODEL = 5

/**
 * 文档出现**带单位的尺寸值**(`50%` / `2fr` / `100vh`)或 `fit` / `fill` 时写出的 schema。
 *
 * 比 5 再高一档:这些形状是本版新增的,读到它们的旧插件应当走 newer-schema 只读保护,
 * 而不是把合法值(例如 "fit")当成坏数据判 corrupt。库里没有这些形状时仍是 4 / 5,
 * 旧文件逐字节不变。
 */
export const SCHEMA_VERSION_UNIT_VALUES = 6

/**
 * 文档出现**百分比圆角值**(radius 分类的 `{unit:"%"}`)时写出的 schema。
 *
 * 不能继续写 6:上一版(MAX = 6)读到 6 不触发 newer-schema,但它的值校验会把
 * radius + `%` 判成坏数据 → corrupt、空库,Reset 会真的把库清掉。
 * 独立一档 7 让旧版走 newer-schema 只读保护。没有 % 圆角的库仍是 4 / 5 / 6。
 */
export const SCHEMA_VERSION_RADIUS_PERCENT = 7

/**
 * 文档出现**算式值**(`{ expr: [...] }`)时写出的 schema。
 *
 * 再高一档 8:上一版(MAX = 7)读到 7 不触发 newer-schema,但它的值校验会把算式
 * 判成坏数据 → corrupt、空库,Reset 会真的把库清掉。独立一档让旧版走
 * newer-schema 只读保护。没有算式的库仍是 4–7,逐字节不变。
 */
export const SCHEMA_VERSION_EXPR = 8

/**
 * 文档出现**树形算式值**(`{ ast: ExprNode }`，支持括号与多变量乘除)时写出的 schema。
 *
 * 再高一档 9:上一版(MAX = 8)读到 8 不会触发 newer-schema,但它的值校验只认 `{ expr: [...] }`,
 * 会把 `{ ast: ... }` 判成 corrupt。独立一档 9 让旧版走 newer-schema 只读保护;
 * 仅含线性算式的库仍写 8,不含算式的库仍是 4–7,逐字节不变。
 */
export const SCHEMA_VERSION_EXPR_TREE = 9

/** 文档解析能认的最高版本 —— 更高的走 existing newer-schema 只读保护 */
export const SCHEMA_VERSION_MAX = SCHEMA_VERSION_EXPR_TREE

/**
 * variable / preset 名字的字符上限(中英文都算 1 个字符)。
 *
 * 改成随机短码 id 后,名字长度和节点存储无关,只影响库文件大小和界面显示,
 * 所以上限可以放宽。所有能输入名字的地方都按这个常量约束,不许各写各的数字。
 */
export const NAME_MAX = 64

// ─────────────────────────────────────────────────────────────
// 逻辑断点
// ─────────────────────────────────────────────────────────────

/**
 * 实测发现:断点是**每个页面各一套**的。一个 4 页的项目有 12 个断点节点,
 * 其中 4 个都叫 "Desktop"、4 个都是主断点。
 *
 * 所以 variable 的响应式值不能按断点**节点**存 —— 值只该有一份,节点却有四个。
 * 中间必须隔一层「逻辑断点」。
 */
export interface LogicalBreakpoint {
  /** 稳定 id,variable 的 values 用它作键 */
  id: string
  /**
   * 匹配物理断点节点用的名字。
   *
   * **只按名字匹配,不按宽度。** 同一个站里同名断点在不同页面宽度可能不一样
   * (比如某页的 Tablet 是 810,另一页是 834),按宽度匹配会错配。
   */
  name: string
  /**
   * 排序权重,**越大代表屏幕越宽**。只用于 UI 里的排列顺序,不参与匹配也不参与继承。
   *
   * 正因为同名断点宽度可能不同,这里存的是标称值,
   * 不要求和任何一个物理节点精确相等。
   */
  order: number
  /**
   * 是不是主断点(对应 Framer 的 Primary Breakpoint)。
   *
   * **缺值时所有其它断点都继承它**,而不是继承「更大一级」——
   * 这样 Desktop XL 继承 Desktop,而不是反过来,和 Framer 的语义一致。
   */
  isPrimary: boolean
}

// ─────────────────────────────────────────────────────────────
// Variable
// ─────────────────────────────────────────────────────────────

/**
 * 数字类分类 —— 能绑定到画布属性的那几种。
 *
 * `sticky` 不属于这里:它是第 3a 期新增的分类,由 sticky 属性按「开关 + 偏移」绑。
 * `position` 由锚点属性(anchor)绑,只接受像素。
 */
export type NumericCategory = "spacing" | "radius" | "layout" | "position"

/**
 * 尺寸分类(第 7 行)。和其它分类不同,它允许带单位的值与 fit / fill ——
 * 但仍然是「一个 variable 一条值」,和 `layout`(grid)一样没有像素之外的假设。
 */
export type SizeCategory = "size"

export type VariableCategory = NumericCategory | "sticky" | SizeCategory

/** 响应式值里表示「所有断点都用这个值」的保留键 */
export const ANY_BREAKPOINT = "*" as const

/**
 * 手动「把当前值存成 variable」时写的就是保留键 —— 所有断点都用这个值。
 *
 * bug 修法:之前写 `{ [breakpointId ?? "*"]: px }`,在 Tablet 下建的
 * variable 到 Desktop 解析成 null(回退链:当前档 → 主断点 → `*` → null)。
 * 静态 variable 和响应式 variable 本来就是这个形状,这里只是把这条路径也收进来。
 */
export function staticVariableValues(px: number): Record<string, VariableValue> {
  return { [ANY_BREAKPOINT]: px }
}

// ─────────────────────────────────────────────────────────────
// 值模型
// ─────────────────────────────────────────────────────────────

/**
 * 引用刻度倍数 —— 存「×6」不存 24,基准改了跟着变。
 * 解析结果 = `doc.scale.base × step`。
 */
export interface ScaleRef {
  ref: "scale"
  step: number
}

/** 引用另一个 variable(按被引用 variable 自己的断点继承规则解析) */
export interface VariableRef {
  ref: "variable"
  id: string
}

/**
 * 算式的一项:`coef × (ref 解析出的像素值)`;没有 `ref` 时 `ref` 的像素值算 1,
 * 所以 `{ coef: 4 }` 就是常数 4。
 *
 * 例:`A × 2` = `[{coef:2, ref:A}]`;`A + B` = `[{coef:1,ref:A},{coef:1,ref:B}]`;
 * `A / 2 + 4` = `[{coef:0.5,ref:A},{coef:4}]`;`A − B` = `[{coef:1,ref:A},{coef:-1,ref:B}]`。
 */
export interface ExprTerm {
  coef: number
  ref?: VariableRef | ScaleRef
}

/**
 * 线性算式(第 8 档 schema):`{ expr: ExprTerm[] }`。
 */
export interface LinearExprValue {
  expr: ExprTerm[]
}

/** 树形算式二元运算符(第 9 档 schema) */
export type ExprBinaryOp = "+" | "-" | "*" | "/"

/**
 * 算式 2.0 表达式树节点(第 9 档 schema):支持括号分组与多变量乘除。
 */
export type ExprNode =
  | { kind: "num"; value: number }
  | { kind: "ref"; ref: VariableRef | ScaleRef }
  | { kind: "neg"; operand: ExprNode }
  | { kind: "bin"; op: ExprBinaryOp; left: ExprNode; right: ExprNode }

/**
 * 树形算式(第 9 档 schema):`{ ast: ExprNode }`。
 * 仅在需要括号分组或非线性乘除时写出,纯线性算式仍保持 `{ expr: ExprTerm[] }`(schema 8)。
 */
export interface TreeExprValue {
  ast: ExprNode
}

/**
 * variable 的算式值:兼容第 8 档线性算式与第 9 档树形算式。
 *
 * 刻意存结构化数据、不存字符串:解析只发生在输入时,读盘 / 同步时不需要再猜文本。
 */
export type ExprValue = LinearExprValue | TreeExprValue

/** 一项线性算式的最大项数 —— 防手改坏库把面板拖死 */
export const MAX_EXPR_TERMS = 16

/** 树形算式的最大节点数与最大深度 —— 防手改坏库炸栈或拖死面板 */
export const MAX_EXPR_NODES = 64
export const MAX_EXPR_DEPTH = 16

/** 带单位的长度单位 —— px 仍是纯数字,不写单位 */
export type LengthUnit = "%" | "fr" | "vh"

/**
 * 带单位的尺寸值(第 7 行长线,2026-11-12 )。
 *
 * px 保持纯数字不变,只有 `%` / `fr` / `vh` 用这个形状:
 * 值是数字,单位单独一个字段,解析 / 校验都不用猜字符串。
 *
 * 路线图 4a(2026-11-12):`radius` 分类也用它,但**只允许 `%`** ——
 * Framer 的圆角接口只接受整体一个百分比(`"${n}%"`),四角分写只能是 px。
 * 口径见 core/radius.ts。
 */
export interface UnitValue {
  unit: LengthUnit
  value: number
}

/** 尺寸关键字:Fit 写 `fit-content`,Fill 按父级是 Stack 写 `1fr` 或 `100%` */
export type SizeKeyword = "fit" | "fill"

/**
 * 每个断点的值。数字是今天的形态;引用和关闭是第 3a 期加的数据层能力,
 * 带单位的尺寸值与 fit / fill 是尺寸线(第 7 行)新增的。
 *
 * `"off"` 只有 `sticky` 与 `size` 分类允许;`"off"` 和普通值一样参与断点继承。
 */
export type VariableValue =
  | number
  | ScaleRef
  | VariableRef
  | ExprValue
  | UnitValue
  | "off"
  | SizeKeyword

/** 一条线性刻度规则(基准 × 倍数),可选。第一版不生成任何 variable。 */
export interface ScaleRule {
  base: number
}

export function isScaleRef(value: unknown): value is ScaleRef {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as { ref?: unknown; step?: unknown }
  return record.ref === "scale" && typeof record.step === "number" && Number.isFinite(record.step)
}

export function isVariableRef(value: unknown): value is VariableRef {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as { ref?: unknown; id?: unknown }
  return record.ref === "variable" && typeof record.id === "string" && record.id.length > 0
}

/** 算式项 —— `coef` 必须有限;`ref` 可以缺省,出现时必须是合法的引用 */
export function isExprTerm(value: unknown): value is ExprTerm {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as { coef?: unknown; ref?: unknown }
  if (typeof record.coef !== "number" || !Number.isFinite(record.coef)) return false
  if (record.ref === undefined) return true
  return isVariableRef(record.ref) || isScaleRef(record.ref)
}

function isExprNodeInner(value: unknown, depth: number, counter: { count: number }): value is ExprNode {
  if (depth > MAX_EXPR_DEPTH) return false
  counter.count += 1
  if (counter.count > MAX_EXPR_NODES) return false
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  switch (record.kind) {
    case "num":
      return typeof record.value === "number" && Number.isFinite(record.value)
    case "ref":
      return isVariableRef(record.ref) || isScaleRef(record.ref)
    case "neg":
      return isExprNodeInner(record.operand, depth + 1, counter)
    case "bin":
      return (
        (record.op === "+" || record.op === "-" || record.op === "*" || record.op === "/") &&
        isExprNodeInner(record.left, depth + 1, counter) &&
        isExprNodeInner(record.right, depth + 1, counter)
      )
    default:
      return false
  }
}

export function isExprNode(value: unknown): value is ExprNode {
  return isExprNodeInner(value, 1, { count: 0 })
}

export function isLinearExprValue(value: unknown): value is LinearExprValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as { expr?: unknown; ast?: unknown }
  if (record.ast !== undefined) return false
  if (!Array.isArray(record.expr)) return false
  if (record.expr.length === 0 || record.expr.length > MAX_EXPR_TERMS) return false
  return record.expr.every(term => isExprTerm(term))
}

export function isTreeExprValue(value: unknown): value is TreeExprValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as { ast?: unknown; expr?: unknown }
  if (record.expr !== undefined) return false
  return isExprNode(record.ast)
}

/**
 * 算式值 —— 兼容线性算式(`{ expr }`)与树形算式(`{ ast }`)。
 *
 * 这一条同时是导入 / code file 解析 / 历史留底的结构闸门(`isVariableValue`),
 * 所以「手改坏的库」在读到时就整份拒绝,不会进到解析层。
 */
export function isExprValue(value: unknown): value is ExprValue {
  return isLinearExprValue(value) || isTreeExprValue(value)
}

/** 带单位的尺寸值 —— 单位必须是 % / fr / vh,值必须是有限数字 */
export function isUnitValue(value: unknown): value is UnitValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as { unit?: unknown; value?: unknown }
  return (
    (record.unit === "%" || record.unit === "fr" || record.unit === "vh") &&
    typeof record.value === "number" &&
    Number.isFinite(record.value)
  )
}

/** 百分比长度值 —— 目前 size 与 radius 两个分类共用这个形状 */
export function isPercentUnitValue(value: unknown): value is UnitValue & { unit: "%" } {
  return isUnitValue(value) && value.unit === "%"
}

/** 尺寸关键字 */
export function isSizeKeyword(value: unknown): value is SizeKeyword {
  return value === "fit" || value === "fill"
}

/** 新形状里唯一合法的引用 / 关闭 / 带单位值 / 关键字 + 数字;其它形状一律算坏数据 */
export function isVariableValue(value: unknown): value is VariableValue {
  return (
    (typeof value === "number" && Number.isFinite(value)) ||
    value === "off" ||
    isScaleRef(value) ||
    isVariableRef(value) ||
    isExprValue(value) ||
    isUnitValue(value) ||
    isSizeKeyword(value)
  )
}

/**
 * 这个值有没有引用某个 variable —— 删除保护 / 引用计数 / 删除后警告共用一份判断。
 *
 * `var:<id>` 和**算式里的项**都算引用(规格:B1 算式和引用同等对待)。
 */
function exprNodeReferencesVariable(node: ExprNode, id: string): boolean {
  switch (node.kind) {
    case "num":
      return false
    case "ref":
      return isVariableRef(node.ref) && node.ref.id === id
    case "neg":
      return exprNodeReferencesVariable(node.operand, id)
    case "bin":
      return (
        exprNodeReferencesVariable(node.left, id) || exprNodeReferencesVariable(node.right, id)
      )
  }
}

export function valueReferencesVariable(value: VariableValue, id: string): boolean {
  if (isVariableRef(value)) return value.id === id
  if (isLinearExprValue(value)) {
    return value.expr.some(
      term => term.ref !== undefined && isVariableRef(term.ref) && term.ref.id === id
    )
  }
  if (isTreeExprValue(value)) {
    return exprNodeReferencesVariable(value.ast, id)
  }
  return false
}

/** 已知分类的运行时名单 —— 用于把「未知分类」和「分类缺失」按同一条规则处理 */
const KNOWN_VARIABLE_CATEGORIES: readonly VariableCategory[] = [
  "spacing",
  "radius",
  "layout",
  "position",
  "sticky",
  "size",
]

/**
 * `"off"` 只有 sticky 与 size 能存;带单位的值和 fit / fill 只有 size 能存,
 * 例外是 `radius` 分类允许**百分比**(Framer 只接受整体一个百分比,见 core/radius.ts)。
 * 已知的其它分类出现这些形状是坏数据,解析 / 导入按现有坏数据规则整份拒绝,
 * 不静默改值。
 *
 * 分类缺失 / 未知时放行(未来的分类不该被这一版判坏,和 validate.ts 的既有原则一致)。
 * 未知分类按「不认识」处理,不能当成已知分类去套限制。
 */
export function isValueAllowedForCategory(
  value: VariableValue,
  category: string | undefined
): boolean {
  // 算式和纯数字同一档:解析结果是 px,所以数字能出现的分类都能存算式
  if (typeof value === "number" || isScaleRef(value) || isVariableRef(value) || isExprValue(value)) {
    return true
  }
  const known =
    category !== undefined &&
    (KNOWN_VARIABLE_CATEGORIES as readonly string[]).includes(category)
      ? (category as VariableCategory)
      : undefined
  if (known === undefined) return true
  if (value === "off") return known === "sticky" || known === "size"
  if (isUnitValue(value)) {
    if (known === "size") return true
    // 圆角只有整体百分比 —— fr / vh 不是 Framer 圆角接口接受的形状
    return known === "radius" && value.unit === "%"
  }
  return known === "size"
}

/** 值是不是「只有尺寸线才有的形状」—— 决定写 5 还是 6 */
export function isSizeOnlyValue(value: VariableValue): boolean {
  return isUnitValue(value) || isSizeKeyword(value)
}

/** 文档里有没有树形算式值 —— 决定要不要升到 9(旧版 MAX=8 读到 9 只会只读,不会判 corrupt) */
export function documentHasExprTreeValues(doc: Pick<CaliperDocument, "variables">): boolean {
  return (doc.variables ?? []).some(variable =>
    Object.values(variable.values ?? {}).some(value => isTreeExprValue(value))
  )
}

/** 文档里有没有算式值 —— 决定要不要升到 8(旧版读到 8 只会只读,不会判 corrupt) */
export function documentHasExprValues(doc: Pick<CaliperDocument, "variables">): boolean {
  return (doc.variables ?? []).some(variable =>
    Object.values(variable.values ?? {}).some(value => isExprValue(value))
  )
}

/**
 * 文档里有没有百分比圆角值 —— 和尺寸的带单位值同一档(schema 6):
 * 老插件认不出这个形状,保存时会把合法值当坏数据 / 丢掉,所以让它只读。
 * 纯 px 或纯数字的圆角库不受影响,逐字节不变。
 */
export function documentHasPercentRadiusValues(
  doc: Pick<CaliperDocument, "variables">
): boolean {
  return (doc.variables ?? []).some(
    variable =>
      variable.category === "radius" &&
      Object.values(variable.values ?? {}).some(value => isPercentUnitValue(value))
  )
}

export interface DesignVariable {
  /** 例:"spacing.page" */
  id: string
  name: string
  category: VariableCategory
  /**
   * 逻辑断点 id → 值。
   *
   * 用保留键 `"*"` 表示「不分断点,都用这个值」—— 这样静态 variable 和响应式 variable
   * 是同一个形状,不需要 `mode: "static" | "responsive"` 那种判别字段,
   * 解析逻辑也只有一条路径。
   *
   * 查找顺序:先精确匹配断点 id,再回退到 `"*"`。
   */
  values: Record<string, VariableValue>
}

/**
 * 解析一个 variable 在某个逻辑断点下的值。
 *
 * 回退链:
 *
 * 1. 当前断点上有值 → 用它
 * 2. 否则沿断点表**逐级**朝主断点方向走,找到第一个有值的档
 * 3. 主断点自己没值 / 当前档不在表里 → 直查主断点(旧语义兜底)
 * 4. 还没有 → 用保留键 `"*"`
 * 5. 都没有 → null
 *
 * 例:`Desktop XL > Desktop(primary) > Tablet > Phone`,写了 `Desktop=80`、
 * `Tablet=48`,Phone 没写 → Phone 解析成 **48**(继承 Tablet),不再是直接跳
 * primary 的 80 —— 你把 Tablet 调到 48 就是为了小屏更紧凑,Phone 跳回 80 反直觉。
 * 「比 primary 更宽的档」往 primary 方向逐级走,第一站就是 primary,
 * 所以 Desktop XL 继承 Desktop 这条设计语义在用户规则下仍然成立。
 */
export function resolveVariableValue(
  variable: DesignVariable,
  breakpointId: string | null,
  breakpoints: readonly LogicalBreakpoint[] = []
): number | null {
  const picked = pickVariableValueAt(variable, breakpointId, breakpoints)
  return typeof picked?.value === "number" ? picked.value : null
}

export function resolveVariableValueSource(
  variable: DesignVariable,
  breakpointId: string | null,
  breakpoints: readonly LogicalBreakpoint[] = []
): { value: number; breakpointId: string | null } | null {
  const picked = pickVariableValueAt(variable, breakpointId, breakpoints)
  return picked && typeof picked.value === "number"
    ? { value: picked.value, breakpointId: picked.breakpointId }
    : null
}

export interface PickedVariableValue {
  /** 命中的原始值 —— 可能是数字、引用或 `"off"`,还没跟引用 */
  value: VariableValue
  /** 这个原始值来自哪一档(继承时是上游断点 id;`"*"` 归主断点) */
  breakpointId: string | null
}

/**
 * 按现有逐级断点继承规则取出**原始值** —— 不跟引用。
 *
 * 引用解析见 core/valueModel.ts 的 `resolveVariable()`:那里需要整份文档
 * 才能跟进被引用的 variable 和 scale 规则。
 */
export function pickVariableValueAt(
  variable: DesignVariable,
  breakpointId: string | null,
  breakpoints: readonly LogicalBreakpoint[] = []
): PickedVariableValue | null {
  if (breakpointId !== null) {
    const exact = variable.values[breakpointId]
    if (exact !== undefined) return { value: exact, breakpointId }
  }

  // 逐级向 primary 方向找。断点表按 order 从宽到窄排,
  // 从当前档出发,沿 primary 方向一站一站走,先到先得。
  if (breakpointId !== null) {
    const sorted = [...breakpoints].sort((a, b) => b.order - a.order)
    const idx = sorted.findIndex(b => b.id === breakpointId)
    const primaryIdx = sorted.findIndex(b => b.isPrimary)
    if (idx >= 0 && primaryIdx >= 0 && idx !== primaryIdx) {
      const step = idx < primaryIdx ? 1 : -1
      for (let i = idx + step; i !== primaryIdx + step; i += step) {
        const v = variable.values[sorted[i].id]
        if (v !== undefined) return { value: v, breakpointId: sorted[i].id }
      }
    }
  }

  // 当前档不在表里(旧文档里的断点被删了)或没传断点 id 时,直查主断点再回退 `*`。
  const primary = breakpoints.find(b => b.isPrimary)
  if (primary && primary.id !== breakpointId) {
    const inherited = variable.values[primary.id]
    if (inherited !== undefined) return { value: inherited, breakpointId: primary.id }
  }

  const star = variable.values[ANY_BREAKPOINT]
  return star === undefined ? null : { value: star, breakpointId: primary?.id ?? null }
}

// ─────────────────────────────────────────────────────────────
// 绑定
// ─────────────────────────────────────────────────────────────

/**
 * 一条绑定 = variable 引用(活的绑定)或字面量(一次性写入),二选一,不能都有。
 *
 * - **variable 槽**:活的绑定,断点住在 variable 里(resolveVariableValue 解析)
 * - **数字槽**:一次性写入,就写在你套用的那一档上,没有断点轴
 *
 * ⚠️ **这里绝对不存 nodeId。** 实测:Cmd+D 复制图层时 plugin data 会**一起复制**。
 * 如果绑定里存了 nodeId,副本就会带着原节点的 id,索引里出现幽灵条目。
 *
 * 🔴 判别**只写这一个函数,全项目引用它** —— 不许各处写 `if (b.variable)`。
 */
export interface VariableBinding<P extends FusedProperty = FusedProperty> {
  property: P
  /**
   * 绑到哪个**具体**分量。
   *
   * ⚠️ **这里刻意没有「all」这种整体绑定。**
   *
   * 早先的版本把「统一」做成一条 `slot: "all"` 的绑定,和四条分量绑定并存,
   * 结果两者优先级打架:中间绑了 all、再点某条边绑别的,all 还在,
   * 表现就是「改一条边其它跟着变」「解绑一角连累中间」。
   *
   * 现在「统一」纯粹是 **UI 模式**:勾了就写四条相同的分量绑定。
   * 每条边都有自己明确的归属,不存在需要仲裁的重叠。
   */
  slot: Slot<P>
  /** DesignVariable.id */
  variable: string
}

/** 字面量绑定:槽位一次性写入一个数字,不跟随任何 variable。 */
export interface ValueBinding<P extends FusedProperty = FusedProperty> {
  property: P
  slot: Slot<P>
  /** 一次性写入的字面量(px) */
  value: number
}

export type Binding<P extends FusedProperty = FusedProperty> =
  | VariableBinding<P>
  | ValueBinding<P>

/** 唯一判别函数 —— 全项目从这里判断「这条绑定是不是 variable 引用」 */
export const isVariableBinding = (b: Binding): b is VariableBinding => "variable" in b

/**
 * 一个图层上 Caliper 的全部状态。
 *
 * 这是**内存里的形状**;写进 plugin data 的编码见 core/nodeDataCodec.ts。
 * 层的状态一次全写、一次全读,不会出现「绑定写成功、预设没写上」的半截状态。
 */
export interface NodeData {
  bindings: Binding[]
  /**
   * 组件实例控件绑定。
   *
   * 和固定属性 `bindings` **分开存储**：节点 plugin data 里是独立的
   * `caliper.controls` 键，旧插件不读也不写，因此旧插件重写不会丢控件绑定。
   * 缺省（存量数据 / 非组件实例）= 没有控件绑定。
   */
  controls?: ControlBinding[]
  /**
   * `caliper.controls` 键存在但读不懂（复核 F2）。
   *
   * 这种情况下 `controls` 只是给展示层的空数组；写节点数据时必须**原样保留**
   * 那把键，不能当成「没有控件绑定」删掉。
   */
  controlsUnreadable?: boolean
  /**
   * 分量之间的联动关系。**独立存储,不从绑定推导** —— 理由见 links.ts。
   *
   * 缺省(存量数据)= 没有任何联动,各分量独立。
   */
  links: LinkGroups
  /** 每个属性当前生效的是「统一」还是「分别」 */
  modes: ModeMap
  /**
   * 不生效的那一组的暂存,切回去时还原。见 modeStash.ts。
   *
   * 起**永不丢弃**:紧凑格式 + 短码 id 保证放得下,放不下则在动手前拒绝整个动作。
   */
  stash: ModeStash
  /** 这个图层套用的预设 id;没套过为 null */
  presetId: string | null
}

/**
 * 写进节点 plugin data 的内容(编码后的紧凑格式,)。
 *
 * 旧版本(本轮之前)的格式不做迁移、不做兼容读取:读到时按「没有绑定」处理。
 */
export interface NodeBindingData {
  schema: number
  /** 编码器不会产出旧字段;保留类型定义只为文档意义 */
  bindings?: Binding[]
  links?: LinkGroups
  modes?: ModeMap
  stash?: ModeStash
  preset?: string | null
}

// ─────────────────────────────────────────────────────────────
// 项目级文档
// ─────────────────────────────────────────────────────────────

/**
 * 整个 variable library。存在 **code file** 里,不是 plugin data。
 *
 * 实测:plugin data 每条上限 2048 B,存不下一个像样的 variable 库;
 * code file 写 6633 B 无压力,而且 getVersions() 白送版本历史。
 */
/**
 * / 删除过的对象,永不重新分配 id。
 *
 * 从 `string[]` 升级成带名字的记录 —— 随机短码 id 不再由名字推出,
 * 所以撞名对话要靠「同 category、同名」来匹配,孤儿格子的显示也要靠这里的原名字。
 * 追加字段 —— 旧文档读进来是 undefined,天然向后兼容(判断一律用 `?? []`)。
 */
export interface RetiredEntry {
  id: string
  name: string
  /** variable 的类别;preset 记 "preset" */
  category: VariableCategory | "preset"
}

export interface CaliperDocument {
  schema: number
  breakpoints: LogicalBreakpoint[]
  variables: DesignVariable[]
  /** 预设 —— variable 之上的一层,一整套命名的绑定。见 presets.ts */
  presets: Preset[]
  /** / 删除过的对象,永不重新分配 id。 */
  retired?: RetiredEntry[]
  /**
   * 第 3a 期:可选的线性刻度规则(基准 × 倍数)。不生成任何 variable。
   *
   * 出现它就说明文档里有新形状 → 写 schema 5;纯数字文档不带这个字段。
   */
  scale?: ScaleRule
  /**
   * 第 2 期并发保护:每次落盘 +1 的版本号。缺失 = 0。
   *
   * **只比较「相等 / 不相等」,不做大小比较** —— 旧版插件保存时会把整个字段丢掉,
   * 大小比较会把「丢了字段」误判成「更旧」,然后拒绝本该做的写。
   * 不进 Export / Import JSON(见 storage/portable.ts):它只对这台项目的这个文件有意义。
   */
  revision?: number
}

/** 文档的 revision —— 缺失 / 非法一律按 0(全项目唯一读法) */
export function documentRevision(doc: CaliperDocument | null | undefined): number {
  const value = doc?.revision
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0
}

export const STORAGE_KEYS = {
  /** node plugin data 的键 —— 起绑定 / 联动 / 模式 / 暂存 / 预设全在这一条里 */
  nodeBindings: "caliper.bindings",
  /**
   * 组件实例控件绑定的 node plugin data 键。
   *
   * 刻意独立于 `nodeBindings`：旧插件只读写自己认得的 `caliper.bindings`，
   * 不会碰这把键，所以旧插件重写既不会丢控件绑定，也不会丢既有固定绑定。
   * 两把键各自 2048 B 预算，见 docs 证据目录 STORAGE.md。
   */
  nodeControls: "caliper.controls",
  /** variable library 的 code file 名 */
  documentFile: "CaliperVariables.ts",
  /**
   * 组件实例控件绑定的派生账本。
   *
   * **独立 code file**：旧版 CLI / 面板只读写 `CaliperBindings.ts`，不会碰这个文件，
   * 所以旧版整份重写索引也不会丢控件条目。形状和 CaliperBindings.ts 相同
   * （`nodes` 里是 `control.<key>`，`pending` 里 `property:"control"`），
   * 复用同一套解析 / 合并 / 撤销规则。
   */
  controlLedgerFile: "CaliperControls.ts",
  /** 控件批次的撤销历史（独立文件，旧版不会重写它） */
  controlHistoryFile: "CaliperControlHistory.ts",
  /** 派生绑定索引的 code file 名(只写不读,节点 plugin data 仍是唯一真相) */
  bindingIndexFile: "CaliperBindings.ts",
  /** 第 3c 期:CLI 操作历史(项目内,保留最近若干批);面板本期不读 */
  historyFile: "CaliperHistory.ts",
} as const

export function emptyDocument(): CaliperDocument {
  return { schema: SCHEMA_VERSION, breakpoints: [], variables: [], presets: [], retired: [] }
}

/** 文档里有没有任何新形状(引用 / `"off"` / scale)—— 决定写 4 还是 5 */
export function documentHasValueModel(
  doc: Pick<CaliperDocument, "variables" | "scale">
): boolean {
  if (doc.scale !== undefined) return true
  return (doc.variables ?? []).some(variable =>
    Object.values(variable.values ?? {}).some(value => typeof value !== "number")
  )
}

/** 文档里有没有带单位的尺寸值或 fit / fill —— 决定要不要升到 6 */
export function documentHasSizeValues(doc: Pick<CaliperDocument, "variables">): boolean {
  return (doc.variables ?? []).some(variable =>
    Object.values(variable.values ?? {}).some(value => isSizeOnlyValue(value))
  )
}

/**
 * 文档里有没有 size 分类的数据(变量或墓碑)—— 同样决定升到 6。
 *
 * **不只看值形状**:一个全是 px 的 size 变量,旧版插件认不出这个分类
 * (分类列表不显示它),保存时还会丢掉 `retired` 里的 size 条目。
 * 所以只要出现 size 分类,就让旧版走 newer-schema 只读保护,不改写、不丢数据。
 */
export function documentHasSizeCategory(
  doc: Pick<CaliperDocument, "variables" | "retired">
): boolean {
  return (
    (doc.variables ?? []).some(variable => variable.category === "size") ||
    (doc.retired ?? []).some(entry => entry.category === "size")
  )
}

/**
 * 写文件时该用的 schema。
 *
 * 纯数字文档(没有引用 / `"off"` / scale)仍写 4 —— 文件内容和第 3a 期之前逐字节相同。
 * 出现引用 / `"off"` / scale(但没有 size / % 圆角数据)写 5;出现 size 分类的变量 / 墓碑、
 * 带单位的值 / fit / fill 写 6,radius 分类的百分比值写 7。
 * 旧版插件读到时走 existing newer-schema 只读保护,不把合法值判成坏数据。
 */
export function documentSchema(
  doc: Pick<CaliperDocument, "variables" | "scale" | "retired">
): number {
  // 树形算式是最高一档 9:上一版 MAX = 8,读到 8 不会走 newer-schema
  if (documentHasExprTreeValues(doc)) return SCHEMA_VERSION_EXPR_TREE
  // 线性算式是第 8 档:上一版 MAX = 7,读到 7 不会走 newer-schema
  if (documentHasExprValues(doc)) return SCHEMA_VERSION_EXPR
  // % 圆角优先于 6 判定:上一版的 MAX 就是 6,再写 6 旧版不会走 newer-schema
  if (documentHasPercentRadiusValues(doc)) return SCHEMA_VERSION_RADIUS_PERCENT
  if (documentHasSizeValues(doc) || documentHasSizeCategory(doc)) {
    return SCHEMA_VERSION_UNIT_VALUES
  }
  return documentHasValueModel(doc) ? SCHEMA_VERSION_VALUE_MODEL : SCHEMA_VERSION
}

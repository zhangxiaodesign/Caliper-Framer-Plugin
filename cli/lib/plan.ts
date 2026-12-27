/**
 * 第 3b 期写命令的「意图」层:值写法、断点写法、计划文件 —— 全是纯函数。
 *
 * 值写法:
 * `24` → 数字(px)
 * `50%` / `2fr` / `100vh` → 带单位的尺寸值(只有 size 分类能存)
 * `fit` / `fill` → 尺寸关键字(只有 size 分类能存)
 * `scale:6` → 引用刻度倍数(解析值 = base × 6)
 * `var:<id>` → 引用另一个 variable
 * `= ...` → 线性算式(`= spacing.md * 2`、`= header.height + 4`、`= scale:6 + 2`)
 * `off` → 关闭(sticky 与 size 能存;尺寸里表示「不限制」)
 * `inherit` → 删掉该断点的值,回继承(只对 `--bp` 有意义)
 *
 * 断点可以用 id、名字或 `*`(所有断点)。解析成 id 的工作放在这里,
 * 因为 `apply` 计划和命令行两条入口必须用同一套规则。
 */

import {
  ANY_BREAKPOINT,
  type DesignVariable,
  type LogicalBreakpoint,
  type ScaleRule,
  type VariableCategory,
  type VariableValue,
} from "../../src/core/types.ts"
import { nearestScaleStep, parseExpression } from "../../src/core/expression.ts"
import { CliError } from "./errors.ts"

export const CATEGORIES: readonly VariableCategory[] = [
  "spacing",
  "radius",
  "layout",
  "position",
  "sticky",
  "size",
]

export type ParsedValue = { kind: "value"; value: VariableValue } | { kind: "inherit" }

export type ValueAssignment =
  | { breakpointId: string; value: VariableValue }
  | { breakpointId: string; inherit: true }

/** 命令行 / 计划文件里的一条原始值写法,还没解析成断点 id */
export interface RawValueInput {
  breakpoint: string
  valueText: string
}

export type WriteOp =
  | {
      op: "variables.create"
      name: string | null
      category: VariableCategory
      assignments: ValueAssignment[]
    }
  | { op: "variables.set"; id: string; assignments: ValueAssignment[] }
  | { op: "variables.rename"; id: string; name: string }
  | { op: "variables.delete"; id: string; force: boolean }
  | { op: "scale.set"; base: number }
  | { op: "scale.off" }
  | { op: "scale.convert"; to: "refs" | "numbers" }
  /** 第 3c 期:绑定 / 解绑(和独立命令同一套校验与执行) */
  | { op: "bind"; nodeId: string; target: string; variableId: string }
  | { op: "unbind"; nodeId: string; target: string }
  /** 第 4a 期:按库同步画布(同一批里排在变量与绑定之后) */
  | { op: "sync"; vars: string[] }

export function parseCategory(token: string): VariableCategory {
  const match = CATEGORIES.find(category => category === token)
  if (match === undefined) {
    throw new CliError(
      "CATEGORY_NOT_FOUND",
      `Unknown category: ${token}`,
      `Use one of: ${CATEGORIES.join(", ")}`
    )
  }
  return match
}

const NUMBER_RE = /^-?\d+(\.\d+)?$/

export function parseValueToken(
  text: string,
  variables: readonly DesignVariable[] = [],
  scale?: ScaleRule
): ParsedValue {
  const trimmed = text.trim()
  if (trimmed === "") {
    throw new CliError(
      "INVALID_VALUE",
      "Empty value",
      "Use 24, 50%, 2fr, 100vh, fit, fill, scale:6, #24, var:<id>, = <expression>, off or inherit."
    )
  }
  if (trimmed === "inherit") return { kind: "inherit" }
  // 算式:解析成结构化项再存,库里永远不出现字符串形态(同时接受全角 ＝)
  if (trimmed.startsWith("=") || trimmed.startsWith("＝")) {
    const parsed = scale
      ? parseExpression(trimmed, variables, { scale })
      : parseExpression(trimmed, variables)
    if (!parsed.ok) {
      throw new CliError(
        "INVALID_VALUE",
        `Invalid expression: ${trimmed}`,
        `${parsed.message}. Use = spacing.md * 2, = (width - padding * 2) / 3, = #24 + 2 or = scale:6 + 2.`
      )
    }
    return { kind: "value", value: parsed.value }
  }
  // `#<px>` 标尺像素直写 → 按最接近档位索引存 ScaleRef
  if (trimmed.startsWith("#")) {
    const px = Number(trimmed.slice(1).trim())
    if (trimmed.length === 1 || !Number.isFinite(px) || px < 0) {
      throw new CliError(
        "INVALID_VALUE",
        `Invalid scale shorthand: ${trimmed}`,
        "Use #<px>, for example #16."
      )
    }
    if (!scale || !Number.isFinite(scale.base) || scale.base <= 0) {
      throw new CliError(
        "INVALID_VALUE",
        `Scale shorthand ${trimmed} requires a scale rule`,
        "Set a scale base first with scale set <base>."
      )
    }
    return { kind: "value", value: { ref: "scale", step: nearestScaleStep(px, scale).step } }
  }
  if (trimmed === "off") return { kind: "value", value: "off" }
  if (trimmed === "fit") return { kind: "value", value: "fit" }
  if (trimmed === "fill") return { kind: "value", value: "fill" }
  if (trimmed.startsWith("scale:")) {
    const raw = trimmed.slice("scale:".length).trim()
    const step = Number(raw)
    if (raw === "" || !Number.isFinite(step)) {
      throw new CliError(
        "INVALID_VALUE",
        `Invalid scale reference: ${trimmed}`,
        "Use scale:<number>, for example scale:6."
      )
    }
    return { kind: "value", value: { ref: "scale", step } }
  }
  if (trimmed.startsWith("var:")) {
    const id = trimmed.slice("var:".length).trim()
    if (id === "") {
      throw new CliError("INVALID_VALUE", "Variable reference needs an id", "Use var:<variable id>.")
    }
    return { kind: "value", value: { ref: "variable", id } }
  }
  // 带单位的尺寸值:50% / 2fr / 100vh(px 仍写纯数字)
  const unitMatch = /^(-?\d+(?:\.\d+)?)(%|fr|vh)$/.exec(trimmed)
  if (unitMatch !== null) {
    return { kind: "value", value: { unit: unitMatch[2] as "%" | "fr" | "vh", value: Number(unitMatch[1]) } }
  }
  if (!NUMBER_RE.test(trimmed)) {
    throw new CliError(
      "INVALID_VALUE",
      `Invalid value: ${trimmed}`,
      "Use 24, 50%, 2fr, 100vh, fit, fill, scale:6, var:<id>, = <expression>, off or inherit."
    )
  }
  return { kind: "value", value: Number(trimmed) }
}

/** id、名字或 `*` → 稳定的逻辑断点 id */
export function resolveBreakpointToken(
  token: string,
  breakpoints: readonly LogicalBreakpoint[]
): string {
  const trimmed = token.trim()
  if (trimmed === ANY_BREAKPOINT) return ANY_BREAKPOINT
  const byId = breakpoints.find(breakpoint => breakpoint.id === trimmed)
  if (byId) return byId.id
  const byName = breakpoints.find(breakpoint => breakpoint.name === trimmed)
  if (byName) return byName.id
  throw new CliError(
    "BREAKPOINT_NOT_FOUND",
    `Unknown breakpoint: ${token}`,
    breakpoints.length === 0
      ? "This project has no breakpoints yet; use --bp *=<value> or --value."
      : `Use a breakpoint id or name, or *: ${breakpoints.map(b => `${b.name} (${b.id})`).join(", ")}`
  )
}

export function toAssignments(
  inputs: readonly RawValueInput[],
  breakpoints: readonly LogicalBreakpoint[],
  /** 算式里的 variable 名按这份库解析;没有算式时可以省略 */
  variables: readonly DesignVariable[] = [],
  scale?: ScaleRule
): ValueAssignment[] {
  return inputs.map(input => {
    const breakpointId = resolveBreakpointToken(input.breakpoint, breakpoints)
    const parsed = parseValueToken(input.valueText, variables, scale)
    return parsed.kind === "inherit"
      ? { breakpointId, inherit: true as const }
      : { breakpointId, value: parsed.value }
  })
}

// ─────────────────────────────────────────────────────────────
// apply <plan.json>
// ─────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function planError(index: number, detail: string): CliError {
  return new CliError(
    "PLAN_INVALID",
    `Operation ${index + 1}: ${detail}`,
    "See caliper/cli/SKILL.md for the plan format."
  )
}

function readString(record: Record<string, unknown>, key: string, index: number): string {
  const value = record[key]
  if (typeof value !== "string" || value.length === 0) {
    throw planError(index, `"${key}" must be a non-empty string`)
  }
  return value
}

/**
 * 计划里的值有两种等价写法:
 * { "value": "24", "breakpoints": { "tablet": "16" } }
 * { "values": { "*": "24", "Tablet": "16" } }
 * 两种都给时合并,后者优先。
 */
function readValueInputs(record: Record<string, unknown>, index: number): RawValueInput[] {
  const out: RawValueInput[] = []
  const addValue = (value: unknown): void => {
    if (value === undefined) return
    if (typeof value !== "string" && typeof value !== "number") {
      throw planError(index, `"value" must be a string`)
    }
    out.push({ breakpoint: ANY_BREAKPOINT, valueText: String(value) })
  }
  const addMap = (value: unknown, key: string): void => {
    if (value === undefined) return
    if (!isRecord(value)) throw planError(index, `"${key}" must be an object of breakpoint → value`)
    for (const [breakpoint, raw] of Object.entries(value)) {
      if (typeof raw !== "string" && typeof raw !== "number") {
        throw planError(index, `"${key}.${breakpoint}" must be a string`)
      }
      out.push({ breakpoint, valueText: String(raw) })
    }
  }
  addValue(record.value)
  addMap(record.breakpoints, "breakpoints")
  addMap(record.values, "values")
  return out
}

function requireAssignments(
  inputs: readonly RawValueInput[],
  breakpoints: readonly LogicalBreakpoint[],
  variables: readonly DesignVariable[],
  index: number,
  scale?: ScaleRule
): ValueAssignment[] {
  if (inputs.length === 0) {
    throw planError(index, `needs "value" or "values"`)
  }
  try {
    return toAssignments(inputs, breakpoints, variables, scale)
  } catch (error) {
    if (error instanceof CliError) throw planError(index, error.message)
    throw error
  }
}

function parseOp(
  raw: unknown,
  breakpoints: readonly LogicalBreakpoint[],
  variables: readonly DesignVariable[],
  index: number,
  scale?: ScaleRule
): WriteOp {
  if (!isRecord(raw)) throw planError(index, "must be an object")
  const op = typeof raw.op === "string" ? raw.op : ""
  switch (op) {
    case "variables.create":
    case "create": {
      const categoryToken = readString(raw, "category", index)
      let category: VariableCategory
      try {
        category = parseCategory(categoryToken)
      } catch {
        throw planError(index, `unknown category ${categoryToken}`)
      }
      const name = raw.name === undefined || raw.name === null ? null : readString(raw, "name", index)
      return {
        op: "variables.create",
        name,
        category,
        assignments: requireAssignments(readValueInputs(raw, index), breakpoints, variables, index, scale),
      }
    }
    case "variables.set":
    case "set": {
      return {
        op: "variables.set",
        id: readString(raw, "id", index),
        assignments: requireAssignments(readValueInputs(raw, index), breakpoints, variables, index, scale),
      }
    }
    case "variables.rename":
    case "rename":
      return { op: "variables.rename", id: readString(raw, "id", index), name: readString(raw, "name", index) }
    case "variables.delete":
    case "delete":
      return { op: "variables.delete", id: readString(raw, "id", index), force: raw.force === true }
    case "scale.set":
    case "scale-set": {
      const base = typeof raw.base === "number" ? raw.base : Number(raw.base)
      if (!Number.isFinite(base) || base === 0) {
        throw planError(index, `"base" must be a non-zero finite number`)
      }
      return { op: "scale.set", base }
    }
    case "scale.off":
    case "scale-off":
      return { op: "scale.off" }
    case "scale.convert":
    case "scale-convert": {
      const to = raw.to
      if (to !== "refs" && to !== "numbers") {
        throw planError(index, `"to" must be "refs" or "numbers"`)
      }
      return { op: "scale.convert", to }
    }
    case "bind":
      return {
        op: "bind",
        nodeId: readString(raw, "node", index),
        target: readString(raw, "target", index),
        variableId: readString(raw, "variable", index),
      }
    case "unbind":
      return {
        op: "unbind",
        nodeId: readString(raw, "node", index),
        target: readString(raw, "target", index),
      }
    case "sync": {
      const rawVars = raw.vars
      if (rawVars !== undefined && !Array.isArray(rawVars)) {
        throw planError(index, `"vars" must be an array of variable ids`)
      }
      const vars: string[] = []
      for (const value of Array.isArray(rawVars) ? rawVars : []) {
        if (typeof value !== "string" || value.length === 0) {
          throw planError(index, `"vars" must contain non-empty variable ids`)
        }
        vars.push(value)
      }
      return { op: "sync", vars }
    }
    default:
      throw planError(index, `unknown op ${JSON.stringify(op)}`)
  }
}

export function parsePlan(
  text: string,
  breakpoints: readonly LogicalBreakpoint[],
  /** 算式里的 variable 名按这份库解析 */
  variables: readonly DesignVariable[] = [],
  scale?: ScaleRule
): WriteOp[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new CliError(
      "PLAN_INVALID",
      `Plan is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const operations = Array.isArray(raw) ? raw : isRecord(raw) ? raw.operations : undefined
  if (!Array.isArray(operations)) {
    throw new CliError("PLAN_INVALID", `A plan needs an "operations" array`, "See caliper/cli/SKILL.md.")
  }
  if (operations.length === 0) {
    throw new CliError("PLAN_INVALID", "The plan has no operations")
  }
  return operations.map((operation, index) => parseOp(operation, breakpoints, variables, index, scale))
}

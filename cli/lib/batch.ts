/**
 * 第 3b 期:一批写在内存里算完 —— 纯函数,不碰 framer、不落盘。
 *
 * 硬规则(BRIEF 第 3 条):一批的所有操作依次算完,任何一步失败整批不写,
 * 并报出失败的是第几步。调用方拿到 `ok: false` 时不许调用写入脚本。
 *
 * 自动命名也在这里收口:改值后名字仍是自动格式才跟着变;改过名的不动;
 * 撞名保留旧名并写进 notes(不报错)。
 */

import { autoVariableName, isAutoVariableName } from "../../src/core/autoName.ts"
import { newVariableId } from "../../src/core/idgen.ts"
import {
  NAME_MAX,
  isExprValue,
  isValueAllowedForCategory,
  type CaliperDocument,
  type DesignVariable,
  type VariableValue,
} from "../../src/core/types.ts"
import { sameExprValue, variablesReferencing } from "../../src/core/expression.ts"
import { freezeScaleRule, numbersToScaleRefs, refsToNumbers } from "../../src/core/valueModel.ts"
import type { BatchSkip, RenameChange, ValueChange } from "../../src/core/undoPlan.ts"
import { CliError } from "./errors.ts"
import type { ValueAssignment, WriteOp } from "./plan.ts"
import { storedValueText } from "./report.ts"
import { usageSummary, type UsageIndex } from "./usage.ts"

// 第 6 期:这三个形状和面板共用,正本在 src/core/undoPlan.ts;这里原样再导出。
export type { BatchSkip, RenameChange, ValueChange }

export interface BatchSuccess {
  ok: true
  doc: CaliperDocument
  changes: ValueChange[]
  renames: RenameChange[]
  skipped: BatchSkip[]
  notes: string[]
  created: { id: string; name: string }[]
  deleted: { id: string; name: string }[]
}

export interface BatchFailure {
  ok: false
  /** 0-based 操作序号 */
  step: number
  op: string
  code: string
  message: string
  hint?: string
}

export type BatchOutcome = BatchSuccess | BatchFailure

export interface BatchContext {
  usage: UsageIndex
  breakpoints: CaliperDocument["breakpoints"]
  /** 测试注入,默认 Math.random */
  rand?: () => number
}

function sameValue(a: VariableValue, b: VariableValue): boolean {
  if (typeof a === "number" || typeof b === "number") return a === b
  if (typeof a === "string" || typeof b === "string") return a === b
  if ("ref" in a && "ref" in b) {
    if (a.ref === "scale" && b.ref === "scale") return a.step === b.step
    if (a.ref === "variable" && b.ref === "variable") return a.id === b.id
    return false
  }
  if ("unit" in a && "unit" in b) return a.unit === b.unit && a.value === b.value
  if (isExprValue(a) && isExprValue(b)) return sameExprValue(a, b)
  return false
}

function cloneDoc(doc: CaliperDocument): CaliperDocument {
  return {
    ...doc,
    breakpoints: [...doc.breakpoints],
    variables: doc.variables.map(variable => ({ ...variable, values: { ...variable.values } })),
    presets: [...doc.presets],
    ...(doc.retired ? { retired: doc.retired.map(entry => ({ ...entry })) } : {}),
    ...(doc.scale ? { scale: { ...doc.scale } } : {}),
  }
}

function replaceVariables(doc: CaliperDocument, variables: DesignVariable[]): CaliperDocument {
  return { ...doc, variables }
}

/**
 * 消息里的值文字 —— 和 `variables list` 的 display 是**同一个函数**
 * (`report.storedValueText`),用真实库的名字,不在这里退化成 id。
 */
function describeValue(value: VariableValue, variables: readonly DesignVariable[]): string {
  return storedValueText(value, variables)
}

/**
 * 值形状和分类的合法性(命令行早失败,错误信息点名是哪一种)。
 *
 * 判定和 parse / 面板共用 `isValueAllowedForCategory`:分类缺失或未知时放行,
 * CLI 不再比它们更严。
 */
function assertValueFitsCategory(
  category: DesignVariable["category"] | undefined,
  value: VariableValue,
  step: number,
  op: string,
  variables: readonly DesignVariable[]
): void {
  if (isValueAllowedForCategory(value, category)) return
  if (value === "off") {
    throw new CliError(
      "INVALID_VALUE",
      `Operation ${step + 1} (${op}): "off" is only allowed for the sticky and size categories`,
      "Use a number, scale:<n>, var:<id> or = <expression> for numeric categories."
    )
  }
  throw new CliError(
    "INVALID_VALUE",
    `Operation ${step + 1} (${op}): ${describeValue(value, variables)} is not allowed for the ${category} category`,
    "Radius values may be percentages; size values may be % / fr / vh / fit / fill; other categories take a number, scale:<n>, var:<id> or = <expression>."
  )
}

function findVariable(
  step: number,
  op: string,
  doc: CaliperDocument,
  id: string
): DesignVariable {
  const variable = doc.variables.find(candidate => candidate.id === id)
  if (!variable) {
    throw new CliError(
      "VARIABLE_NOT_FOUND",
      `Operation ${step + 1} (${op}): no variable with id ${id}`,
      "Run `caliper variables list` to see ids."
    )
  }
  return variable
}

function validateName(step: number, op: string, name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) {
    throw new CliError("INVALID_VALUE", `Operation ${step + 1} (${op}): name must not be empty`)
  }
  if (trimmed.length > NAME_MAX) {
    throw new CliError(
      "INVALID_VALUE",
      `Operation ${step + 1} (${op}): name is longer than ${NAME_MAX} characters`
    )
  }
  return trimmed
}

function assignmentChanges(
  op: string,
  variable: DesignVariable,
  assignments: readonly ValueAssignment[],
  step: number,
  variables: readonly DesignVariable[]
): { values: Record<string, VariableValue>; changes: ValueChange[]; skipped: BatchSkip[] } {
  const values = { ...variable.values }
  const changes: ValueChange[] = []
  const skipped: BatchSkip[] = []

  for (const assignment of assignments) {
    const breakpoint = assignment.breakpointId
    const existing = values[breakpoint]
    if ("inherit" in assignment) {
      if (existing === undefined) {
        skipped.push({
          op,
          variableId: variable.id,
          breakpoint,
          reason: "no value on this breakpoint to inherit",
        })
        continue
      }
      delete values[breakpoint]
      changes.push({
        op,
        variableId: variable.id,
        variableName: variable.name,
        breakpoint,
        from: existing,
        to: null,
      })
      continue
    }

    assertValueFitsCategory(variable.category, assignment.value, step, op, variables)

    if (existing !== undefined && sameValue(existing, assignment.value)) {
      skipped.push({ op, variableId: variable.id, breakpoint, reason: "value unchanged" })
      continue
    }
    values[breakpoint] = assignment.value
    changes.push({
      op,
      variableId: variable.id,
      variableName: variable.name,
      breakpoint,
      from: existing ?? null,
      to: assignment.value,
    })
  }

  return { values, changes, skipped }
}

function usageLines(
  usage: UsageIndex,
  doc: CaliperDocument,
  variable: DesignVariable
): { lines: string[]; inUse: boolean } {
  const lines: string[] = []
  const summary = usageSummary(usage, variable.id)
  if (summary.bindings > 0) {
    const nodes = new Set((usage.uses.get(variable.id) ?? []).map(use => use.nodeId))
    const slots = (usage.uses.get(variable.id) ?? []).map(use => `${use.nodeId}:${use.property}.${use.slot}`)
    lines.push(`${summary.bindings} binding(s) on ${nodes.size} layer(s): ${slots.slice(0, 8).join(", ")}${slots.length > 8 ? " …" : ""}`)
  }
  const referrers = variablesReferencing(doc.variables, variable.id)
  if (referrers.length > 0) {
    lines.push(`referenced by ${referrers.map(candidate => `${candidate.name} (${candidate.id})`).join(", ")}`)
  }
  return { lines, inUse: lines.length > 0 }
}

function convert(
  op: string,
  result: ReturnType<typeof numbersToScaleRefs>,
  variables: readonly DesignVariable[]
): { doc: CaliperDocument; changes: ValueChange[]; skipped: BatchSkip[] } {
  return {
    doc: result.doc,
    changes: result.changes.map(change => ({
      op,
      variableId: change.variableId,
      variableName: change.variableName,
      breakpoint: change.breakpointId,
      from: change.from,
      to: change.to,
    })),
    skipped: result.skipped.map(skip => ({
      op,
      variableId: skip.variableId,
      breakpoint: skip.breakpointId,
      reason: `not converted (${skip.reason}): ${describeValue(skip.value, variables)}`,
    })),
  }
}

export function buildBatch(
  input: CaliperDocument,
  ops: readonly WriteOp[],
  context: BatchContext
): BatchOutcome {
  let doc = cloneDoc(input)
  const changes: ValueChange[] = []
  const renames: RenameChange[] = []
  const skipped: BatchSkip[] = []
  const notes: string[] = []
  const created: { id: string; name: string }[] = []
  const deleted: { id: string; name: string }[] = []
  /** 名字要跟着值走的 variable —— 建库时自动命名,或原来就是自动名 */
  const autoNamed = new Set<string>()
  const before = new Map(input.variables.map(variable => [variable.id, variable]))
  for (const variable of input.variables) {
    if (isAutoVariableName(variable.name, variable, context.breakpoints)) autoNamed.add(variable.id)
  }

  for (const [step, op] of ops.entries()) {
    const opName = op.op
    try {
      switch (op.op) {
        case "variables.create": {
          const id = newVariableId(doc, context.rand)
          const name =
            op.name === null
              ? autoVariableName({ category: op.category, values: {} }, context.breakpoints)
              : validateName(step, opName, op.name)
          if (op.name === null) autoNamed.add(id)
          const values: Record<string, VariableValue> = {}
          const createdChanges: ValueChange[] = []
          for (const assignment of op.assignments) {
            if ("inherit" in assignment) {
              throw new CliError(
                "INVALID_VALUE",
                `Operation ${step + 1} (variables.create): "inherit" needs an existing value`
              )
            }
            assertValueFitsCategory(op.category, assignment.value, step, "variables.create", doc.variables)
            values[assignment.breakpointId] = assignment.value
            createdChanges.push({
              op: opName,
              variableId: id,
              variableName: name,
              breakpoint: assignment.breakpointId,
              from: null,
              to: assignment.value,
            })
          }
          const variable: DesignVariable = { id, name, category: op.category, values }
          if (op.name === null) variable.name = autoVariableName(variable, context.breakpoints)
          doc = replaceVariables(doc, [...doc.variables, variable])
          for (const change of createdChanges) change.variableName = variable.name
          changes.push(...createdChanges)
          created.push({ id, name: variable.name })
          break
        }

        case "variables.set": {
          const variable = findVariable(step, opName, doc, op.id)
          const result = assignmentChanges(opName, variable, op.assignments, step, doc.variables)
          skipped.push(...result.skipped)
          changes.push(...result.changes)
          const next = { ...variable, values: result.values }
          doc = replaceVariables(doc, doc.variables.map(candidate => (candidate.id === variable.id ? next : candidate)))
          break
        }

        case "variables.rename": {
          const variable = findVariable(step, opName, doc, op.id)
          const name = validateName(step, opName, op.name)
          if (name === variable.name) {
            skipped.push({ op: opName, variableId: variable.id, breakpoint: null, reason: "name unchanged" })
            break
          }
          autoNamed.delete(variable.id)
          renames.push({ variableId: variable.id, from: variable.name, to: name, reason: "requested" })
          doc = replaceVariables(
            doc,
            doc.variables.map(candidate => (candidate.id === variable.id ? { ...candidate, name } : candidate))
          )
          break
        }

        case "variables.delete": {
          const variable = findVariable(step, opName, doc, op.id)
          const usage = usageLines(context.usage, doc, variable)
          if (usage.inUse && !op.force) {
            throw new CliError(
              "DELETE_IN_USE",
              `Operation ${step + 1} (variables.delete): ${variable.name} (${variable.id}) is still in use — ${usage.lines.join("; ")}`,
              "Re-run with --force (or \"force\": true in the plan) to delete it anyway."
            )
          }
          if (usage.inUse) {
            notes.push(`Deleted ${variable.name} (${variable.id}) with --force; still in use — ${usage.lines.join("; ")}`)
          }
          doc = replaceVariables(doc, doc.variables.filter(candidate => candidate.id !== variable.id))
          doc = { ...doc, retired: [...(doc.retired ?? []), { id: variable.id, name: variable.name, category: variable.category }] }
          autoNamed.delete(variable.id)
          deleted.push({ id: variable.id, name: variable.name })
          break
        }

        case "scale.set": {
          const from = doc.scale?.base ?? null
          if (from === op.base) {
            skipped.push({ op: opName, variableId: null, breakpoint: null, reason: "scale base unchanged" })
            break
          }
          doc = { ...doc, scale: { base: op.base } }
          notes.push(`Scale base ${from === null ? "(none)" : from} → ${op.base}`)
          break
        }

        case "scale.off": {
          if (doc.scale === undefined) {
            skipped.push({ op: opName, variableId: null, breakpoint: null, reason: "no scale rule" })
            break
          }
          const converted = convert(opName, freezeScaleRule(doc), doc.variables)
          doc = converted.doc
          changes.push(...converted.changes)
          skipped.push(...converted.skipped)
          break
        }

        case "scale.convert": {
          if (op.to === "refs") {
            if (doc.scale === undefined) {
              throw new CliError(
                "INVALID_VALUE",
                `Operation ${step + 1} (scale.convert): no scale rule is set`,
                "Run `caliper scale set --base <n>` first."
              )
            }
            const converted = convert(opName, numbersToScaleRefs(doc), doc.variables)
            doc = converted.doc
            changes.push(...converted.changes)
            skipped.push(...converted.skipped)
          } else {
            const converted = convert(opName, refsToNumbers(doc), doc.variables)
            doc = converted.doc
            changes.push(...converted.changes)
            skipped.push(...converted.skipped)
          }
          break
        }
      }
    } catch (error) {
      const cliError = error instanceof CliError ? error : null
      return {
        ok: false,
        step,
        op: opName,
        code: cliError?.code ?? "BATCH_FAILED",
        message: cliError?.message ?? (error instanceof Error ? error.message : String(error)),
        ...(cliError?.hint ? { hint: cliError.hint } : {}),
      }
    }
  }

  // 自动名跟随值变 —— 只对「建库时自动命名」或「原来就是自动名」的 variable;
  // 撞名保留旧名,不报错。
  for (const variable of doc.variables) {
    if (!autoNamed.has(variable.id)) continue
    const previous = before.get(variable.id)
    if (previous && !isAutoVariableName(previous.name, previous, context.breakpoints)) continue
    const target = autoVariableName(variable, context.breakpoints)
    if (target === variable.name) continue
    if (doc.variables.some(candidate => candidate.id !== variable.id && candidate.name === target)) {
      notes.push(`Kept "${variable.name}" for ${variable.id}: auto name "${target}" is already taken.`)
      continue
    }
    renames.push({ variableId: variable.id, from: variable.name, to: target, reason: "auto" })
    variable.name = target
  }

  return { ok: true, doc, changes, renames, skipped, notes, created, deleted }
}

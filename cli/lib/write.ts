/**
 * 第 3b 期:写库的执行层 —— 冲突描述、断线后读回判定、给 agent 的输出形状。
 *
 * 真正碰 Framer 的只有一个写脚本(buildWriteScript);这里不直接碰 framer,
 * 只通过 CliDeps.exec 跑它,所以单测能用假 exec 模拟冲突 / 断线 / 读回滞后。
 */

import { parse as parseDocument } from "../../src/storage/serialize.ts"
import {
  documentRevision,
  isExprValue,
  isScaleRef,
  isUnitValue,
  type CaliperDocument,
  type VariableValue,
} from "../../src/core/types.ts"
import { exprKey } from "../../src/core/expression.ts"
import type { BatchSkip, RenameChange, ValueChange } from "./batch.ts"
import { CliError } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import {
  buildReadbackScript,
  buildWriteScript,
  parseReadback,
  parseWriteResult,
} from "./writeScripts.ts"

export interface ConflictVariable {
  id: string
  name: string
  fields: string[]
}

export interface ConflictSummary {
  expectedPresent: boolean
  currentPresent: boolean
  added: { id: string; name: string }[]
  removed: { id: string; name: string }[]
  changed: ConflictVariable[]
  breakpointsChanged: boolean
  scaleChanged: boolean
  presetsChanged: boolean
  note: string
}

function valueKey(value: VariableValue): string {
  if (typeof value === "number") return `n:${value}`
  if (value === "off" || value === "fit" || value === "fill") return value
  if (isUnitValue(value)) return `u:${value.value}${value.unit}`
  // 算式:用结构化键比较,不看字段顺序(导入 / 写前冲突判断都走这里)
  if (isExprValue(value)) return `e:${exprKey(value)}`
  return isScaleRef(value) ? `s:${value.step}` : `v:${value.id}`
}

function valuesKey(values: Record<string, VariableValue>): string {
  return Object.keys(values)
    .sort()
    .map(key => `${key}=${valueKey(values[key])}`)
    .join("|")
}

function documentOrEmpty(content: string | null): CaliperDocument {
  return content === null ? parseDocument("").doc : parseDocument(content).doc
}

/**
 * 第 4d 期 C:一份库文件原文里的 revision(读不懂 / 没有按 0)。
 *
 * 写库前的硬闸用它:新 revision 必须**大于**这个值,否则整批不写 ——
 * 版本号倒退会让「比较后写入」把别人的改动误判成没改。
 */
export function revisionOf(content: string | null): number {
  return documentRevision(documentOrEmpty(content))
}

/**
 * 冲突时说清楚**对方改了什么** —— 不自动合并,让 agent 重新试运行。
 * 读不懂的一方(坏文件)也照样给结论:文件在,但解析不出。
 */
export function describeConflict(expected: string | null, current: string | null): ConflictSummary {
  const before = documentOrEmpty(expected)
  const after = documentOrEmpty(current)
  const beforeById = new Map(before.variables.map(variable => [variable.id, variable]))
  const afterById = new Map(after.variables.map(variable => [variable.id, variable]))

  const added = after.variables
    .filter(variable => !beforeById.has(variable.id))
    .map(variable => ({ id: variable.id, name: variable.name }))
  const removed = before.variables
    .filter(variable => !afterById.has(variable.id))
    .map(variable => ({ id: variable.id, name: variable.name }))

  const changed: ConflictVariable[] = []
  for (const [id, variable] of beforeById) {
    const other = afterById.get(id)
    if (!other) continue
    const fields: string[] = []
    if (variable.name !== other.name) fields.push("name")
    if (variable.category !== other.category) fields.push("category")
    if (valuesKey(variable.values) !== valuesKey(other.values)) fields.push("values")
    if (fields.length > 0) changed.push({ id, name: other.name, fields })
  }

  const breakpointsChanged = JSON.stringify(before.breakpoints) !== JSON.stringify(after.breakpoints)
  const scaleChanged = JSON.stringify(before.scale ?? null) !== JSON.stringify(after.scale ?? null)
  const presetsChanged = JSON.stringify(before.presets) !== JSON.stringify(after.presets)

  return {
    expectedPresent: expected !== null,
    currentPresent: current !== null,
    added,
    removed,
    changed,
    breakpointsChanged,
    scaleChanged,
    presetsChanged,
    note:
      added.length + removed.length + changed.length + (breakpointsChanged ? 1 : 0) + (scaleChanged ? 1 : 0) + (presetsChanged ? 1 : 0) === 0
        ? "The file content changed but the variable library looks the same (formatting or revision only)."
        : "Someone else changed the library after the dry run. Re-run the same command to see the new state; nothing was written.",
  }
}

export interface WriteOutcome {
  status: "ok" | "conflict" | "unknown" | "permission" | "error"
  detail: string | null
  /** 写脚本失败后靠只读读回确认「其实已经写成」 */
  recovered: boolean
  /** conflict 时对方写的原文 */
  current: string | null
  readback: string | null
}

async function readBack(input: {
  deps: CliDeps
  sessionId: string
  fileName: string
}): Promise<{ content: string | null; error: string | null } | null> {
  try {
    const result = parseReadback(await input.deps.exec(input.sessionId, buildReadbackScript(input.fileName)))
    return { content: result.content, error: result.error }
  } catch (error) {
    return { content: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 读 → 比对 → 写 → 读回,全在一次 exec 里;失败只读回、不重写。
 */
export async function writeDocument(input: {
  deps: CliDeps
  sessionId: string
  fileName: string
  expected: string | null
  next: string
}): Promise<WriteOutcome> {
  let firstError: string | null = null
  try {
    const result = parseWriteResult(
      await input.deps.exec(
        input.sessionId,
        buildWriteScript({ fileName: input.fileName, expected: input.expected, next: input.next })
      )
    )
    if (result.status === "ok") {
      return { status: "ok", detail: null, recovered: false, current: result.current, readback: result.readback }
    }
    if (result.status === "conflict") {
      return {
        status: "conflict",
        detail: "the library changed between the dry run and the write",
        recovered: false,
        current: result.current,
        readback: null,
      }
    }
    if (result.status === "permission") {
      return {
        status: "permission",
        detail: `Framer denied ${result.detail ?? "the code file write"}`,
        recovered: false,
        current: result.current,
        readback: null,
      }
    }
    firstError = `${result.status}: ${result.detail ?? "readback did not match"}`
  } catch (error) {
    firstError = error instanceof Error ? error.message : String(error)
  }

  // 连接断开 / 超时 / 读回不一致:绝不重写,只读回确认。
  const readback = await readBack(input)
  if (readback && readback.content === input.next) {
    return {
      status: "ok",
      detail: firstError,
      recovered: true,
      current: null,
      readback: readback.content,
    }
  }
  return {
    status: "unknown",
    detail: [firstError, readback?.error].filter((part): part is string => typeof part === "string" && part.length > 0).join("; ") || "unknown write state",
    recovered: false,
    current: null,
    readback: readback?.content ?? null,
  }
}

export interface WriteReport {
  ok: true
  tool: "caliper"
  mode: "dry-run" | "applied" | "no-changes"
  batchId: string | null
  operations: string[]
  changes: ValueChange[]
  renames: RenameChange[]
  skipped: BatchSkip[]
  notes: string[]
  created: { id: string; name: string }[]
  deleted: { id: string; name: string }[]
  warnings: string[]
  document: {
    present: boolean
    status: string
    revisionBefore: number
    revisionAfter: number
  }
  canvasHint?: string
  undoHint?: string
  historyFile?: string
  recovered?: boolean
}

export interface WriteReportInput {
  mode: WriteReport["mode"]
  batchId: string | null
  operations: string[]
  changes: ValueChange[]
  renames: RenameChange[]
  skipped: BatchSkip[]
  notes: string[]
  created: { id: string; name: string }[]
  deleted: { id: string; name: string }[]
  warnings?: string[]
  document: WriteReport["document"]
  historyFile?: string
  recovered?: boolean
}

export function buildWriteReport(input: WriteReportInput): WriteReport {
  const valueChanged = input.changes.length > 0
  return {
    ok: true,
    tool: "caliper",
    mode: input.mode,
    batchId: input.batchId,
    operations: input.operations,
    changes: input.changes,
    renames: input.renames,
    skipped: input.skipped,
    notes: input.notes,
    created: input.created,
    deleted: input.deleted,
    warnings: input.warnings ?? [],
    document: input.document,
    ...(valueChanged
      ? {
          canvasHint:
            input.mode === "applied"
              ? "Canvas values are not synced yet. Open the Caliper panel and run Sync to update the canvas."
              : "Applying this will not update the canvas; open the Caliper panel and run Sync afterwards.",
        }
      : {}),
    ...(input.mode === "applied" && input.batchId ? { undoHint: `caliper undo ${input.batchId} --apply` } : {}),
    ...(input.historyFile ? { historyFile: input.historyFile } : {}),
    ...(input.recovered ? { recovered: true } : {}),
  }
}

/** 读不懂的库不写 —— 与 Import JSON 同一条底线 */
export function assertWritable(status: string): void {
  if (status === "ok" || status === "empty") return
  if (status === "missing") return
  throw new CliError(
    "LIBRARY_UNREADABLE",
    `CaliperVariables.ts is ${status}; refusing to write over it`,
    status === "corrupt"
      ? "Open the project's CaliperVariables.ts and fix or restore it from Framer version history first."
      : "This file was written by a newer Caliper version. Update the plugin or use Export / Import."
  )
}

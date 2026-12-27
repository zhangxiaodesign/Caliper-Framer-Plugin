/**
 * 第 5 期:普通 JSON 文件交换 —— `caliper export` / `caliper import`。
 *
 * 文件和面板是**同一套格式、同一套规则**:`storage/portable.ts` 的信封、
 * `planBindingImport` 的绑定校验、`storage/serialize.ts` 的库解析。
 *
 * 写库的底线和 Import JSON 一样:解析不出 / 坏数据就拒绝整份;
 * 写前比对期望原文,写后由 `write.ts` 读回确认。
 * 绑定只写成待合流条目(和 `bind` 同一个入口),`--sync` 才接着写画布。
 */

import { readFile } from "node:fs/promises"

import {
  documentRevision,
  isExprValue,
  isScaleRef,
  isUnitValue,
  type CaliperDocument,
  type DesignVariable,
  type VariableValue,
} from "../../src/core/types.ts"
import { exprKey } from "../../src/core/expression.ts"
import {
  parseBindingIndex,
  pendingEntryKey,
  serializeBindingIndex,
  setPendingBindings,
  type BindingIndex,
} from "../../src/core/bindingIndex.ts"
import { serialize } from "../../src/storage/serialize.ts"
import {
  bindingsFromIndex,
  exportToJson,
  mergeDocument,
  planBindingImport,
  type BindingImportPlan,
  type ImportedBindings,
  type MergeStrategy,
  type PortableBindingEntry,
} from "../../src/storage/portable.ts"
import { APP_VERSION } from "../../src/version.ts"
import { buildCanvasWriteScript, parseCanvasWrite } from "./bindScripts.ts"
import { readCodeFile } from "./bindFlow.ts"
import { appendHistorySafely, writeLedger } from "./ledgerWrite.ts"
import { CliError } from "./errors.ts"
import { DOCUMENT_FILE } from "./scripts.ts"
import { revisionOf } from "./write.ts"
import type { CliDeps, SessionInfo } from "./framer.ts"
import {
  HISTORY_FILE,
  diffSnapshots,
  newBatchId,
  type BatchRecord,
  type BindingSnapshot,
} from "./history.ts"
import type { Library } from "./report.ts"
import { buildSnapshotScript, parseSnapshot, type RawSnapshot } from "./scripts.ts"
import { buildSyncPlan, syncBindingSnapshots, syncNodeIds, type SyncPlan } from "./sync.ts"
import { writeDocument } from "./write.ts"

// ─────────────────────────────────────────────────────────────
// 项目 id
// ─────────────────────────────────────────────────────────────

/** exec 脚本输出前的固定标记 —— 和快照脚本分开,互不抢解析 */
export const PROJECT_MARKER = "CALIPER_PROJECT:"

/**
 * 第 5b 期:在会话里读项目信息 id。
 *
 * 面板用 `framer.getProjectInfo().id`;CLI 以前写的是 `--project` 的网址 id,
 * 两边永远对不上,同一个项目导回来也被当成别的项目。这里走同一来源。
 */
export function buildProjectInfoScript(): string {
  return `const out = { id: null, error: null }
try {
  const info = await framer.getProjectInfo()
  if (info && typeof info.id === "string" && info.id.length > 0) out.id = info.id
  else out.error = "getProjectInfo() returned no id"
} catch (e) {
  out.error = e && typeof e.message === "string" ? e.message : String(e)
}
console.log(${JSON.stringify(PROJECT_MARKER)} + JSON.stringify(out))
`
}

export function parseProjectInfo(stdout: string): { id: string | null; error: string | null } {
  const line = stdout
    .split(/\r?\n/)
    .filter(candidate => candidate.startsWith(PROJECT_MARKER))
    .pop()
  if (line === undefined) {
    throw new CliError(
      "BAD_EXEC_OUTPUT",
      "Could not read the Framer project id: the CALIPER_PROJECT marker is missing",
      "Run `caliper export` again; if it repeats, check the Framer session with `npx @framer/agent@latest session list`."
    )
  }
  let raw: unknown
  try {
    raw = JSON.parse(line.slice(PROJECT_MARKER.length))
  } catch {
    throw new CliError("BAD_EXEC_OUTPUT", "Could not read the Framer project id: the marked payload is not valid JSON")
  }
  if (typeof raw !== "object" || raw === null) {
    throw new CliError("BAD_EXEC_OUTPUT", "Could not read the Framer project id: the marked payload is not an object")
  }
  const record = raw as { id?: unknown; error?: unknown }
  return {
    id: typeof record.id === "string" && record.id.length > 0 ? record.id : null,
    error: typeof record.error === "string" ? record.error : null,
  }
}

export interface ProjectIdentity {
  /** `getProjectInfo().id` —— 写进文件、判同项目的正本 */
  projectId: string | null
  /** `--project` 的网址 id —— 只作辅助 / 认旧文件 */
  projectUrlId: string | null
  /** 取不到项目 id 时的说明(写进输出 warnings) */
  warnings: string[]
}

/** 读当前项目的两个 id;读不到项目信息 id 不抛错 —— 导出照常,只是不写 projectId */
export async function readProjectIdentity(
  deps: CliDeps,
  session: SessionInfo,
  projectUrlId: string | null
): Promise<ProjectIdentity> {
  let projectId: string | null = null
  let detail = "the Framer CLI returned no project info"
  try {
    const parsed = parseProjectInfo(await deps.exec(session.id, buildProjectInfoScript()))
    projectId = parsed.id
    if (projectId === null) detail = parsed.error ?? detail
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error)
  }
  return {
    projectId,
    projectUrlId,
    warnings:
      projectId === null
        ? [
            `Could not read the Framer project id (${detail}). The file has no projectId, so its bindings will be treated as another project's.`,
          ]
        : [],
  }
}

// ─────────────────────────────────────────────────────────────
// export
// ─────────────────────────────────────────────────────────────

export interface ExportSummary {
  schema: number
  exportedAt: string
  variables: number
  presets: number
  bindings: { indexComplete: boolean; entries: number } | null
  /** 写进文件的 `projectId`.id`;取不到为 null) */
  projectId: string | null
  /** 写进文件的 `projectUrlId`(`--project` 的网址 id;只作辅助) */
  projectUrlId: string | null
  /** 取项目 id 失败等要告诉调用方的事 */
  warnings: string[]
}

/** 读出库和账本 → 文件内容(和面板同一个信封) */
export function buildExportFile(input: {
  library: Library
  indexText: string | null
  /** `getProjectInfo().id`;取不到传 null(文件不写 projectId) */
  projectId: string | null
  /** `--project` 的网址 id;只作辅助,不作判断依据 */
  projectUrlId?: string | null
  warnings?: string[]
  withBindings: boolean
  now?: Date
}): { text: string; summary: ExportSummary } {
  if (input.library.status !== "ok" && input.library.status !== "empty" && input.library.status !== "missing") {
    throw new CliError(
      "LIBRARY_UNREADABLE",
      `CaliperVariables.ts is ${input.library.status}; refusing to export a file that cannot be re-imported`,
      "Fix or restore CaliperVariables.ts first, or export the raw file from the Caliper panel."
    )
  }
  const index = parseBindingIndex(input.indexText, APP_VERSION)
  const bindings = input.withBindings ? bindingsFromIndex(index) : undefined
  const exportedAt = (input.now ?? new Date()).toISOString()
  const text = exportToJson(input.library.doc, exportedAt, {
    projectId: input.projectId,
    projectUrlId: input.projectUrlId ?? null,
    ...(bindings ? { bindings } : {}),
  })
  return {
    text,
    summary: {
      schema: input.library.doc.schema,
      exportedAt,
      variables: input.library.doc.variables.length,
      presets: input.library.doc.presets.length,
      bindings: bindings ? { indexComplete: bindings.indexComplete, entries: bindings.entries.length } : null,
      projectId: input.projectId,
      projectUrlId: input.projectUrlId ?? null,
      warnings: input.warnings ?? [],
    },
  }
}

// ─────────────────────────────────────────────────────────────
// import —— 计划(纯函数)
// ─────────────────────────────────────────────────────────────

export interface LibraryChange {
  id: string
  name: string
}

export interface ImportPlan {
  strategy: MergeStrategy
  merged: CaliperDocument
  added: LibraryChange[]
  updated: LibraryChange[]
  removed: LibraryChange[]
  /** 库内容真的变了(断点 / 预设 / 刻度 / 退休名单也算) */
  libraryChanged: boolean
  bindings: BindingImportPlan | null
  /** 绑定分区在文件里的形状问题(坏条目数) */
  malformedBindings: number
}

function valueKey(value: VariableValue): string {
  if (typeof value === "number") return `n:${value}`
  if (value === "off" || value === "fit" || value === "fill") return value
  if (isUnitValue(value)) return `u:${value.value}${value.unit}`
  // 算式:用结构化键比较,不看字段顺序(导入 / 写前冲突判断都走这里)
  if (isExprValue(value)) return `e:${exprKey(value)}`
  return isScaleRef(value) ? `s:${value.step}` : `v:${value.id}`
}

function variableKey(variable: DesignVariable): string {
  const values = Object.keys(variable.values)
    .sort()
    .map(key => `${key}=${valueKey(variable.values[key])}`)
    .join("|")
  return `${variable.name}\u0000${variable.category}\u0000${values}`
}

/** 算一次导入:库的差异 + 绑定的计划。不写任何东西。 */
export function planImport(input: {
  current: CaliperDocument
  imported: CaliperDocument
  bindings: ImportedBindings | null
  index: BindingIndex
  strategy: MergeStrategy
  /** 当前项目 id(`getProjectInfo().id`) */
  projectId: string | null
  /** 当前网址 id;认第 5 期 CLI 旧文件用 */
  projectUrlId?: string | null
  batchId: string
  at: string
}): ImportPlan {
  const merged = mergeDocument(input.current, input.imported, input.strategy).doc
  const before = new Map(input.current.variables.map(variable => [variable.id, variable]))
  const after = new Map(input.imported.variables.map(variable => [variable.id, variable]))

  const added: LibraryChange[] = []
  const updated: LibraryChange[] = []
  const removed: LibraryChange[] = []

  for (const [id, variable] of after) {
    const existing = before.get(id)
    if (!existing) added.push({ id, name: variable.name })
    else if (variableKey(existing) !== variableKey(variable)) updated.push({ id, name: variable.name })
  }
  if (input.strategy === "replace") {
    for (const [id, variable] of before) {
      if (!after.has(id)) removed.push({ id, name: variable.name })
    }
  }
  added.sort((a, b) => a.id.localeCompare(b.id))
  updated.sort((a, b) => a.id.localeCompare(b.id))
  removed.sort((a, b) => a.id.localeCompare(b.id))

  const libraryChanged =
    serialize({ ...merged, revision: input.current.revision }) !== serialize(input.current)

  const bindings = input.bindings
    ? planBindingImport({
        imported: input.bindings,
        projectId: input.projectId,
        projectUrlId: input.projectUrlId ?? null,
        doc: merged,
        index: input.index,
        batchId: input.batchId,
        at: input.at,
      })
    : null

  return {
    strategy: input.strategy,
    merged,
    added,
    updated,
    removed,
    libraryChanged,
    bindings,
    malformedBindings: input.bindings?.malformed ?? 0,
  }
}

/** 试运行 / 报告里的绑定段落 */
export interface BindingsReport {
  project: "same" | "other" | "missing"
  indexComplete: boolean
  added: PortableBindingEntry[]
  changed: PortableBindingEntry[]
  unchanged: number
  skipped: { nodeId: string; property: string; slot: string; variableId: string; reason: string }[]
  malformed: number
}

export function describeBindings(
  plan: ImportPlan,
  imported: ImportedBindings | null
): BindingsReport | null {
  if (!plan.bindings || !imported) return null
  return {
    project: imported.projectId === null ? "missing" : plan.bindings.otherProject ? "other" : "same",
    indexComplete: imported.indexComplete,
    added: plan.bindings.added,
    changed: plan.bindings.changed,
    unchanged: plan.bindings.unchanged,
    skipped: plan.bindings.skipped,
    malformed: plan.malformedBindings,
  }
}

// ─────────────────────────────────────────────────────────────
// sync(--sync)
// ─────────────────────────────────────────────────────────────

async function snapshotFor(deps: CliDeps, session: SessionInfo, nodeIds: readonly string[]): Promise<RawSnapshot> {
  return parseSnapshot(await deps.exec(session.id, buildSnapshotScript(nodeIds)))
}

/** 导入后的账本 + 库 → 画布同步计划 */
export async function planImportSync(input: {
  deps: CliDeps
  session: SessionInfo
  doc: CaliperDocument
  index: BindingIndex
}): Promise<SyncPlan> {
  const ids = syncNodeIds(input.index)
  const nodes = ids.length === 0 ? {} : (await snapshotFor(input.deps, input.session, ids)).nodes
  return buildSyncPlan({ doc: input.doc, index: input.index, nodes, vars: [] })
}

// ─────────────────────────────────────────────────────────────
// import —— 落盘
// ─────────────────────────────────────────────────────────────

export interface ApplyImportInput {
  deps: CliDeps
  session: SessionInfo
  projectId: string
  /** 写前读到的原文 —— 所有写都按它比对 */
  snapshot: RawSnapshot
  library: Library
  plan: ImportPlan
  batchId: string
  at: string
  index: BindingIndex
  sync: SyncPlan | null
  /** 覆盖历史里记的操作名(库恢复等复用 import 落盘路径的调用方) */
  operations?: string[]
}

export interface ApplyImportResult {
  batchId: string
  historyFile: string
  /** 账本里新增的待合流条目数 */
  pendingWritten: number
  /** 画布写入失败 / 没写的 */
  canvasFailures: { nodeId: string; property: string; status: string; detail: string | null }[]
  /** 库写成功但账本失败时:库已回滚回原文 */
  rolledBack: boolean
}

function writeFailure(outcome: { status: string; detail: string | null }, file: string): CliError {
  if (outcome.status === "conflict") {
    return new CliError(
      "CONFLICT",
      `${file} changed after the dry run; nothing was written.`,
      "Run the same command again to see the current state."
    )
  }
  if (outcome.status === "permission") {
    return new CliError(
      "PERMISSION",
      outcome.detail ?? `Framer denied writing ${file}`,
      "Grant the Framer agent code-file permissions, then retry the same command."
    )
  }
  return new CliError(
    "UNKNOWN_WRITE_STATE",
    `The write to ${file} could not be confirmed: ${outcome.detail ?? "no readback match"}`,
    "Run `caliper variables list` to check the current library before retrying."
  )
}

/** 这一批的绑定留底:待合流条目 + 画布值(撤销用) */
function bindingSnapshots(plan: ImportPlan, index: BindingIndex, sync: SyncPlan | null): BindingSnapshot[] {
  if (!plan.bindings || plan.bindings.entries.length === 0) return []
  const existing = new Map((index.pending ?? []).map(entry => [pendingEntryKey(entry), entry]))
  return plan.bindings.entries.map(entry => ({
    nodeId: entry.nodeId,
    property: entry.property,
    slot: entry.slot,
    beforeVariable: entry.baseline ?? null,
    afterVariable: entry.variable,
    beforePending: existing.get(pendingEntryKey(entry)) ?? null,
    afterPending: entry,
    canvasBefore:
      sync?.canvas.find(
        item =>
          item.nodeId === entry.nodeId &&
          item.property === entry.property &&
          (entry.property === "grid" || entry.property === "size" || entry.property === "anchor"
            ? item.slot === entry.slot
            : true)
      )?.expected ?? null,
    canvasAfter:
      sync?.canvas.find(
        item =>
          item.nodeId === entry.nodeId &&
          item.property === entry.property &&
          (entry.property === "grid" || entry.property === "size" || entry.property === "anchor"
            ? item.slot === entry.slot
            : true)
      )?.next ?? null,
  }))
}

/** 落盘:留底 → 库 → 账本 →(--sync)画布。任何一步失败,整批不生效。 */
export async function applyImport(input: ApplyImportInput): Promise<ApplyImportResult> {
  const { deps, session, snapshot, library, plan } = input
  const revisionBefore = documentRevision(library.doc)
  const hasBindingWork = (plan.bindings?.entries.length ?? 0) > 0
  /** null = 库内容没变,不写这个文件 */
  const nextLibraryContent: string | null = plan.libraryChanged
    ? // 和面板 Import 一样:内容变了就递增 revision(写前比对的版本号)
      serialize({ ...plan.merged, revision: revisionBefore + 1 })
    : null
  const indexContent = snapshot.index
  const nextIndexContent = hasBindingWork
    ? serializeBindingIndex(setPendingBindings(input.index, plan.bindings?.entries ?? [], input.at))
    : indexContent

  // 0. 第 4d 期 C:写库前的 revision 硬闸 —— 重读文件,新版本号必须大于文件现值
  if (nextLibraryContent !== null) {
    const freshRevision = revisionOf(await readCodeFile(deps, session, DOCUMENT_FILE))
    if (revisionOf(nextLibraryContent) <= freshRevision) {
      throw new CliError(
        "CONFLICT",
        `${DOCUMENT_FILE} is already at revision ${freshRevision}; this import would write revision ${revisionOf(nextLibraryContent)}. The revision must move forward, so nothing was written.`,
        "Run the same command again to see the current state."
      )
    }
  }

  // 1. 留底
  const changed = [...new Set([...plan.added, ...plan.updated, ...plan.removed].map(item => item.id))]
  const diff = diffSnapshots(library.doc, plan.merged, changed)
  const scaleBefore = library.doc.scale ?? null
  const scaleAfter = plan.merged.scale ?? null
  const scaleTouched = JSON.stringify(scaleBefore) !== JSON.stringify(scaleAfter)
  const recordBindings = [
    ...bindingSnapshots(plan, input.index, input.sync),
    ...(input.sync ? syncBindingSnapshots(input.sync, input.batchId, input.at) : []),
  ]
  const record: BatchRecord = {
    version: 1,
    batchId: input.batchId,
    projectId: input.projectId,
    createdAt: input.at,
    kind: "apply",
    undoes: null,
    revisionBefore,
    revisionAfter: plan.libraryChanged ? revisionBefore + 1 : revisionBefore,
    before: diff.before,
    after: diff.after,
    operations: input.operations ?? [
      `import ${plan.strategy}${input.sync ? " --sync" : ""}`,
      ...(plan.added.length > 0 ? [`add ${plan.added.map(item => item.id).join(" ")}`] : []),
      ...(plan.removed.length > 0 ? [`remove ${plan.removed.map(item => item.id).join(" ")}`] : []),
      ...(hasBindingWork ? [`bindings ${plan.bindings?.entries.length ?? 0}`] : []),
    ],
    ...(scaleTouched ? { scaleBefore, scaleAfter } : {}),
    ...(recordBindings.length > 0 ? { bindings: recordBindings } : {}),
  }
  // 第 8 期:重读 → 追加到最新 → 写 → 读回;两条 CLI 线同时记两批不丢
  try {
    await appendHistorySafely({ deps, sessionId: session.id, record })
  } catch (error) {
    throw error instanceof CliError
      ? error
      : new CliError("UNKNOWN_WRITE_STATE", `The history write could not be confirmed: ${String(error)}`)
  }

  // 2. 库
  if (nextLibraryContent !== null) {
    const outcome = await writeDocument({
      deps,
      sessionId: session.id,
      fileName: "CaliperVariables.ts",
      expected: snapshot.document,
      next: nextLibraryContent,
    })
    if (outcome.status !== "ok") throw writeFailure(outcome, "CaliperVariables.ts")
  }

  // 3. 账本 —— 失败时把库回滚回原文(BRIEF D:写入失败整批不写)
  if (hasBindingWork && nextIndexContent !== indexContent) {
    // 第 8 期:重读 + 条目级三方合并,不整份覆盖别的进程刚写的条目
    let ledgerError: CliError | null = null
    try {
      await writeLedger({ deps, sessionId: session.id, base: indexContent, next: nextIndexContent ?? "" })
    } catch (error) {
      ledgerError =
        error instanceof CliError
          ? error
          : new CliError("UNKNOWN_WRITE_STATE", error instanceof Error ? error.message : String(error))
    }
    if (ledgerError !== null) {
      let rolledBack = false
      if (nextLibraryContent !== null) {
        const rollback = await writeDocument({
          deps,
          sessionId: session.id,
          fileName: "CaliperVariables.ts",
          expected: nextLibraryContent,
          next: snapshot.document ?? "",
        }).catch(() => null)
        rolledBack = rollback?.status === "ok"
      }
      throw new CliError(
        ledgerError.code,
        rolledBack
          ? `${ledgerError.message} The library was rolled back; nothing is left half-written.`
          : `${ledgerError.message} The library may have been written; check CaliperVariables.ts before retrying.`,
        ledgerError.hint ?? null
      )
    }
  }

  // 4. 画布(--sync)
  const canvasFailures: ApplyImportResult["canvasFailures"] = []
  if (input.sync && input.sync.canvas.length > 0) {
    const results = parseCanvasWrite(
      await deps.exec(session.id, buildCanvasWriteScript({ items: input.sync.canvas }))
    )
    for (const result of results) {
      // written = sticky 显式写成功(现值已等于目标也写了一次),不算失败
      if (result.status === "ok" || result.status === "written") continue
      canvasFailures.push({
        nodeId: result.nodeId,
        property: result.property,
        status: result.status,
        detail: result.detail,
      })
    }
  }

  return {
    batchId: input.batchId,
    historyFile: HISTORY_FILE,
    pendingWritten: plan.bindings?.entries.length ?? 0,
    canvasFailures,
    rolledBack: false,
  }
}

export { newBatchId }

// ─────────────────────────────────────────────────────────────
// 文件读取
// ─────────────────────────────────────────────────────────────

/** 读导入文件 —— 路径错误 / 不是 UTF-8 文本都报清楚,不写任何东西 */
export async function readImportFile(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    throw new CliError(
      "PLAN_INVALID",
      `Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** 把库 / 索引 / 节点快照放一起 —— cli.ts 组装计划时的输入 */
export function indexFromSnapshot(snapshot: RawSnapshot): BindingIndex {
  return parseBindingIndex(snapshot.index, APP_VERSION)
}

/**
 * 命令编排:解析参数 → 按项目匹配 session → 跑脚本 → 用共用纯函数算结果。
 *
 * 读命令只跑只读脚本;写命令默认只试运行,加 --apply 才落盘:
 * 内存里算完一整批 → 留底 → 一次 exec 里读 / 比对 / 写 / 读回。
 *
 * 依赖注入(openSession / exec)只为一件事:单测可以模拟 Framer 而不联网。
 */

import { readFile, writeFile } from "node:fs/promises"

import { parseBindingIndex, serializeBindingIndex, setPendingBindings, type BindingIndex } from "../../src/core/bindingIndex.ts"
import { planGroupRename } from "../../src/core/groupRename.ts"
import { documentRevision, STORAGE_KEYS, valueReferencesVariable, type CaliperDocument } from "../../src/core/types.ts"
import { isHardReadOnly, serialize, type ParseStatus } from "../../src/storage/serialize.ts"
import { APP_VERSION } from "../../src/version.ts"
import { parseArgs } from "./args.ts"
import { buildBatch, type BatchOutcome, type BatchSkip, type RenameChange, type ValueChange } from "./batch.ts"
import {
  applyBind,
  applyBindingUndoToIndex,
  buildBindReport,
  collectLayerCopies,
  planBindingUndo,
  prepareBind,
  readCodeFile,
  type BindRequest,
  type BindWork,
  type BindingUndoPlan,
} from "./bindFlow.ts"
import { buildSpecCheck, type CheckLayerInput } from "./check.ts"
import { buildCanvasWriteScript, parseCanvasWrite } from "./bindScripts.ts"
import {
  buildControlReadScript,
  buildControlWriteScript,
  parseControlRead,
  parseControlWrite,
  type ControlNodeRecord,
  type ControlWriteItem,
} from "./controlScripts.ts"
import { presetBindingOps } from "./bind.ts"
import { CliError, toErrorBody, type ErrorCode } from "./errors.ts"
import { type CliDeps, type SessionInfo } from "./framer.ts"
import {
  CONTROL_HISTORY_FILE,
  HISTORY_FILE,
  diffSnapshots,
  emptyHistory,
  findBatch,
  newBatchId,
  parseHistory,
  serializeHistory,
  type BatchRecord,
  type BindingSnapshot,
} from "./history.ts"
import {
  buildOffpageSnapshotProgram,
  buildOffpageWriteProgram,
  offpageNodeIds,
  offpageRawNodes,
  parseOffpageResult,
  parseOffpageSnapshot,
  type OffpageSnapshot,
} from "./offpage.ts"
import { parseCategory, parsePlan, toAssignments, type WriteOp } from "./plan.ts"
import {
  buildAudit,
  buildBindingsGet,
  buildScaleSuggest,
  buildStatus,
  buildVariablesList,
  readLibrary,
  type Library,
} from "./report.ts"
import { buildSnapshotScript, parseSnapshot, buildPageScanScript, parsePageScan, type RawSnapshot, DOCUMENT_FILE } from "./scripts.ts"
import { buildPageScan, writeDraftPlanFile } from "./scan.ts"
import { buildSyncPlan, syncBindingSnapshots, syncNodeIds, type SyncPlan } from "./sync.ts"
import { applyUndo } from "./undo.ts"
import { buildUsageIndex, buildVariablesUsage } from "./usage.ts"
import {
  buildVersionList,
  buildVersionsScript,
  parseVersions,
  planRestore,
  readRestorableVersion,
} from "./versions.ts"
import { assertWritable, buildWriteReport, describeConflict, revisionOf, writeDocument, type WriteOutcome, type WriteReport } from "./write.ts"
import { appendHistorySafely, completeHistoryBatch, writeLedger } from "./ledgerWrite.ts"
import { importFromJson } from "../../src/storage/portable.ts"
import {
  applyImport,
  buildExportFile,
  describeBindings,
  indexFromSnapshot,
  planImport,
  planImportSync,
  readImportFile,
  readProjectIdentity,
} from "./exchange.ts"

export interface ExecuteResult {
  body: unknown
  exitCode: number
}

const HELP = {
  ok: true,
  tool: "caliper",
  readOnly: false,
  commands: [
    { name: "status", usage: "caliper status --project <projectId>", summary: "Variable library, breakpoints, binding index status and logical-layer coverage." },
    { name: "variables list", usage: "caliper variables list --project <projectId>", summary: "Every variable with its value per breakpoint." },
    { name: "variables usage", usage: "caliper variables usage [--id <id>] --project <projectId>", summary: "Which layers, properties and breakpoints use each variable, and which variables reference it." },
    { name: "bindings get", usage: "caliper bindings get <nodeId> --project <projectId>", summary: "Which variable each property slot is bound to, plus the canvas value." },
    { name: "bind", usage: "caliper bind <nodeId> <property.slot> <variableId> --apply --project <projectId>", summary: "Bind every breakpoint copy of this layer and write each copy's canvas value. Property slots include size.width, size.height, size.maxWidth, size.minWidth, size.maxHeight and size.minHeight, plus anchor.top, anchor.right, anchor.bottom and anchor.left. On a component instance, control.<key> binds one number or padding control. Defaults to a dry run." },
    { name: "unbind", usage: "caliper unbind <nodeId> <property.slot> --apply --project <projectId>", summary: "Unbind a property slot on every breakpoint copy of this layer. On a component instance, control.<key> removes the control binding. Defaults to a dry run." },
    { name: "sync", usage: "caliper sync [--var <id> ...] [--apply] --project <projectId>", summary: "Write every bound layer's canvas value from the library. Defaults to a dry run." },
    { name: "preset apply", usage: "caliper preset apply <nodeId> <presetId> [--apply] --project <projectId>", summary: "Bind every variable component of a preset as one batch. Defaults to a dry run." },
    { name: "audit", usage: "caliper audit --project <projectId>", summary: "Orphan bindings, canvas drift and stale index entries." },
    { name: "check", usage: "caliper check <nodeId> [<nodeId> ...] [--offpage-snapshot <file>] --project <projectId>", summary: "Spec check for these layers: each component's value per breakpoint, an existing variable to bind (exact or within 2px), missed padding / gap changes, and copy-ready bind commands. Read-only." },
    { name: "scan", usage: "caliper scan --page <path> [--out <plan.json>] [--include-near] [--all-layers] --project <projectId>", summary: "Spec-check every logical layer on one page and print (or write with --out) a plan.json draft that `caliper apply --plan` can run. Read-only: nothing is written to the library, the ledger or the canvas." },
    { name: "variables create", usage: "caliper variables create --category <category> --value <value> [--name <name>] [--bp <breakpoint>=<value> ...] --apply --project <projectId>", summary: "Create a variable. Without --name it uses the automatic category.value name." },
    { name: "variables set", usage: "caliper variables set <id> --value <value> | --bp <breakpoint>=<value> ... --apply --project <projectId>", summary: "Set values. Accepts 24, 50%, 2fr, 100vh, fit, fill, scale:6, var:<id>, = <expression>, off and inherit." },
    { name: "variables rename", usage: "caliper variables rename <id> <newName> --apply --project <projectId>", summary: "Rename a variable. Bindings keep working because they use ids." },
    { name: "variables rename-group", usage: "caliper variables rename-group <from> <to> [--category <category>] [--apply] --project <projectId>", summary: "Rename a whole name prefix in one batch (spacing.md → space.md). Bindings keep working because they use ids." },
    { name: "variables delete", usage: "caliper variables delete <id> [--force] --apply --project <projectId>", summary: "Delete a variable. Refuses while it is bound or referenced unless --force." },
    { name: "scale set", usage: "caliper scale set --base <number> --apply --project <projectId>", summary: "Set the linear scale rule (base × step)." },
    { name: "scale off", usage: "caliper scale off --apply --project <projectId>", summary: "Freeze every scale reference into a number and remove the rule." },
    { name: "scale convert", usage: "caliper scale convert --to refs|numbers --apply --project <projectId>", summary: "Convert numbers to scale references, or references to numbers." },
    { name: "scale suggest", usage: "caliper scale suggest --project <projectId>", summary: "Suggest a scale base from the plain pixel values already in spacing / radius variables. Read-only: adopt it with scale set, or keep plain numbers." },
    { name: "apply", usage: "caliper apply <plan.json> --apply --project <projectId>", summary: "Run several write operations as one all-or-nothing batch." },
    { name: "undo", usage: "caliper undo <batchId> --apply --project <projectId>", summary: "Restore the variables a batch changed, skipping any that changed afterwards." },
    { name: "export", usage: "caliper export [--out <file>] [--no-bindings] --project <projectId>", summary: "Write the library (and this project's bindings) as one plain JSON file. Without --out it prints the file to stdout." },
    { name: "import", usage: "caliper import <file> [--strategy merge|replace] [--sync] [--apply] --project <projectId>", summary: "Read a plain JSON file: the library always, bindings only back into the same project. Defaults to a dry run." },
    { name: "offpage snapshot", usage: "caliper offpage snapshot <nodeId> [<nodeId> ...] --project <projectId>", summary: "Print a program for the Framer MCP that reads layers inside components, templates and other pages." },
    { name: "offpage confirm", usage: "caliper offpage confirm <result-file> --project <projectId>", summary: "Record the MCP program's result in the batch history." },
    { name: "library versions", usage: "caliper library versions [--limit <n>] --project <projectId>", summary: "List the versions Framer keeps for CaliperVariables.ts with their variable count and schema. Read-only." },
    { name: "library restore", usage: "caliper library restore <versionId> [--force] [--apply] --project <projectId>", summary: "Show how the library would change if version <versionId> were restored, then write it back as one batch with --apply. Defaults to a dry run." },
  ],
  notes: [
    "Write commands are dry runs unless --apply is passed. Dry runs print the exact changes and write nothing.",
    "A batch is all-or-nothing: every operation is computed in memory first; one failure means nothing is written.",
    "Writes compare the library content first and are read back afterwards. Conflicts and unknown states are reported, never overwritten or retried.",
    "bind / unbind write pending entries to CaliperBindings.ts and then the canvas values. The Caliper panel merges the entries into the layers the next time it opens.",
"`caliper undo` covers the recent batches kept in CaliperHistory.ts. To go further back (or when the library was broken elsewhere), use `caliper library versions` and `caliper library restore`: a restore is itself a batch, so undo takes you back to the pre-restore library.",
"A restore refuses a corrupt or newer-schema version. If it would leave bindings pointing at variables the version does not have, it lists them and needs --force. It never syncs the canvas: run `caliper sync` or press Sync site in the panel afterwards.",
    "sync writes canvas values straight from the binding index and pending entries; it does not change the library or the ledger.",
    "Add --sync to variables set / create / scale changes to sync the canvas in the same batch (one batch id, one undo).",
    "Operation history lives in the project file CaliperHistory.ts (last 50 batches or 300 KB). `caliper undo` reads it.",
    "Size variables take px, percentages, fr units and viewport heights, plus fit and fill; max / min width and height also take off (no limit).",
    "The CLI connects through Framer MCP (npx -y mcp-remote https://mcp.framer.com/mcp), reusing the account's existing sign-in; if it asks for login, the owner signs in first.",
    "Results are JSON on stdout; failures use { ok: false, code, message } and a non-zero exit code.",
    "Layers inside components, page templates or other pages need --offpage-snapshot: run `caliper offpage snapshot`, run its program in the Framer MCP, then pass the saved result.",
    "export / import use the same plain JSON file as the Caliper panel's Import / Export JSON. Bindings are restored only into the project the file came from.",
  ],
}

async function snapshotFor(deps: CliDeps, session: SessionInfo, nodeIds: readonly string[]): Promise<RawSnapshot> {
  return parseSnapshot(await deps.exec(session.id, buildSnapshotScript(nodeIds)))
}

interface WriteContext {
  deps: CliDeps
  session: SessionInfo
  projectId: string
  snapshot: RawSnapshot
  library: Library
  apply: boolean
}

async function writeContext(
  deps: CliDeps,
  session: SessionInfo,
  projectId: string,
  apply: boolean
): Promise<WriteContext> {
  const snapshot = await snapshotFor(deps, session, [])
  const library = readLibrary(snapshot.document)
  assertWritable(library.status)
  return { deps, session, projectId, snapshot, library, apply }
}

/** 第 4c 期:读 --offpage-snapshot 指向的文件;没有就是 null */
async function loadOffpageSnapshot(path: string | null): Promise<OffpageSnapshot | null> {
  if (path === null) return null
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    throw new CliError(
      "SNAPSHOT_INVALID",
      `Could not read the off-page snapshot ${path}: ${error instanceof Error ? error.message : String(error)}`,
      "Save the MCP program's result as a JSON file and pass its path with --offpage-snapshot."
    )
  }
  return parseOffpageSnapshot(text)
}

interface PreparedBatch {
  doc: CaliperDocument
  changes: ValueChange[]
  renames: RenameChange[]
  skipped: BatchSkip[]
  notes: string[]
  created: { id: string; name: string }[]
  deleted: { id: string; name: string }[]
  operations: string[]
  kind: "apply" | "undo"
  undoes: string | null
  /** 写进历史文件的绑定改动(撤销批次直接沿用原批次的记录,便于排查) */
  historyBindings?: BindingSnapshot[]
}

interface BindingUndoInput {
  plan: BindingUndoPlan
  indexContent: string | null
  nextIndexContent: string
  controlIndexContent?: string | null
  nextControlIndexContent?: string | null
}

/** 绑定写步骤(前进 / 撤销共用):账本 + 画布 */
interface BindingWritesInput {
  indexContent: string | null
  nextIndexContent: string | null
  /** 控件账本 CaliperControls.ts；没有控件改动时为 undefined/null */
  controlIndexContent?: string | null
  nextControlIndexContent?: string | null
  canvas: {
    nodeId: string
    property: string
    /** grid / size / anchor / control 专用:写的是哪一个分量或控件 key */
    slot?: string
    expected: string | null
    next: string
    /** 控件专用：计划时读到的类型（写时改型就拒绝） */
    controlType?: string
    /** 第 4c 期:这一笔由 MCP 程序写,不是插件 API */
    offpage?: boolean
    /** sticky 副本专用:同组主图层 id(副本继承它的值,见 cli/lib/bindScripts.ts) */
    mainNodeId?: string | null
  }[]
  skipped: string[]
  /** 第 4d 期:撤销时被点名、没有写的分量(后来被人或别的批次改过) */
  conflicts?: string[]
  /** 报告里 `pending` 的数字:sync 没有待合流条目,写 0 而不是画布条目数 */
  pendingCount?: number
}

function label(op: WriteOp): string {
  switch (op.op) {
    case "variables.create":
      return `variables.create${op.name ? ` ${op.name}` : ""} (${op.category})`
    case "variables.set":
      return `variables.set ${op.id}`
    case "variables.rename":
      return `variables.rename ${op.id} → ${op.name}`
    case "variables.delete":
      return `variables.delete ${op.id}${op.force ? " --force" : ""}`
    case "scale.set":
      return `scale.set ${op.base}`
    case "scale.off":
      return "scale.off"
    case "scale.convert":
      return `scale.convert ${op.to}`
    case "bind":
      return `bind ${op.nodeId} ${op.target} ${op.variableId}`
    case "unbind":
      return `unbind ${op.nodeId} ${op.target}`
    case "sync":
      return op.vars.length === 0 ? "sync" : `sync ${op.vars.join(" ")}`
  }
}

function preparedFrom(outcome: BatchOutcome, operations: string[]): PreparedBatch {
  if (!outcome.ok) {
    throw new CliError(outcome.code as ErrorCode, outcome.message, outcome.hint ?? null)
  }
  return {
    doc: outcome.doc,
    changes: outcome.changes,
    renames: outcome.renames,
    skipped: outcome.skipped,
    notes: outcome.notes,
    created: outcome.created,
    deleted: outcome.deleted,
    operations,
    kind: "apply",
    undoes: null,
  }
}

/** 两个文档之间真正变过的 variable id —— 撤销 / 留底都按这个集合拍快照 */
function changedVariableIds(before: CaliperDocument, after: CaliperDocument): string[] {
  const beforeById = new Map(before.variables.map(variable => [variable.id, variable]))
  const afterById = new Map(after.variables.map(variable => [variable.id, variable]))
  const ids = new Set([...beforeById.keys(), ...afterById.keys()])
  const changed: string[] = []
  for (const id of ids) {
    const a = beforeById.get(id)
    const b = afterById.get(id)
    if (!a || !b) {
      changed.push(id)
      continue
    }
    if (a.name !== b.name || a.category !== b.category) {
      changed.push(id)
      continue
    }
    const keys = new Set([...Object.keys(a.values), ...Object.keys(b.values)])
    let different = false
    for (const key of keys) {
      if (JSON.stringify(a.values[key]) !== JSON.stringify(b.values[key])) {
        different = true
        break
      }
    }
    if (different) changed.push(id)
  }
  return changed
}

function hasReferences(doc: CaliperDocument, variableId: string): boolean {
  return doc.variables.some(variable =>
    Object.values(variable.values).some(value => valueReferencesVariable(value, variableId))
  )
}

/** 把一批记进项目里的 `CaliperHistory.ts`(写前比对、写后读回)。失败 = 这一批不写。 */
async function appendToProjectHistory(
  deps: CliDeps,
  session: SessionInfo,
  record: BatchRecord,
  fileName?: string
): Promise<{ ok: true } | { ok: false; code: ErrorCode; message: string }> {
  // 第 8 期:重读 → 追加到**最新**内容 → 写 → 读回;两条 CLI 线同时记两批不丢
  try {
    await appendHistorySafely({
      deps,
      sessionId: session.id,
      record,
      ...(fileName ? { fileName } : {}),
    })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      code: error instanceof CliError ? (error.code as ErrorCode) : "UNKNOWN_WRITE_STATE",
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function warningsFor(prepared: PreparedBatch, doc: CaliperDocument): string[] {
  const warnings: string[] = []
  for (const item of prepared.deleted) {
    if (hasReferences(doc, item.id)) {
      warnings.push(`${item.name} (${item.id}) was deleted but other variables still reference it.`)
    }
  }
  return warnings
}

/** 绑定的写步骤:先账本(待合流条目),再画布(逐节点比对,不覆盖后改的) */
async function applyBindingWrites(
  context: WriteContext,
  input: BindingWritesInput,
  batchId: string
): Promise<{
  skipped: string[]
  conflicts: string[]
  canvasFailures: { nodeId: string; property: string; status: string; detail: string | null }[]
  framerVariables: { nodeId: string; property: string }[]
  /** 第 4c 期:off-page 副本的写入程序;没有这类项时为 null */
  mcpProgram: string | null
  error: string | null
}> {
  const canvasFailures: { nodeId: string; property: string; status: string; detail: string | null }[] = []
  const framerVariables: { nodeId: string; property: string }[] = []
  /** 复核 F9:账本合并时输给对方的键 —— 对应画布项不得再写 */
  const lostKeys = new Set<string>()
  // 复核 F9:账本条目总是带 slot(gap.vertical),画布项对不分量的属性没有 slot。
  // 只对 grid / size / anchor / control 把 slot 算进身份，否则 gap/padding 永远对不上。
  const perComponentLostKey = (property: string): boolean =>
    property === "grid" || property === "size" || property === "anchor" || property === "control"
  const lostKey = (nodeId: string, property: string, slot: string | undefined): string =>
    `${nodeId}\u0000${property}${perComponentLostKey(property) ? `\u0000${slot ?? ""}` : ""}`
  const rememberLosses = (conflicts: readonly { nodeId: string; property: string; slot: string; winner: "mine" | "theirs" }[]) => {
    for (const conflict of conflicts) {
      if (conflict.winner === "theirs") lostKeys.add(lostKey(conflict.nodeId, conflict.property, conflict.slot))
    }
  }
  if (input.nextIndexContent !== input.indexContent) {
    // 第 8 期:重读 + 条目级三方合并 —— 另一条 CLI 线 / 面板同时写的条目不被整份盖掉
    try {
      const ledger = await writeLedger({
        deps: context.deps,
        sessionId: context.session.id,
        base: input.indexContent,
        next: input.nextIndexContent ?? "",
      })
      rememberLosses(ledger.report.conflicts)
    } catch (error) {
      return {
        skipped: input.skipped,
        conflicts: input.conflicts ?? [],
        canvasFailures,
        framerVariables,
        mcpProgram: null,
        error: `The binding ledger could not be written: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  const controlLedgerTouched =
    input.controlIndexContent !== undefined &&
    input.nextControlIndexContent !== undefined &&
    input.nextControlIndexContent !== input.controlIndexContent &&
    (input.controlIndexContent !== null || ledgerHasEntries(input.nextControlIndexContent))
  if (controlLedgerTouched) {
    try {
      const ledger = await writeLedger({
        deps: context.deps,
        sessionId: context.session.id,
        base: input.controlIndexContent ?? null,
        next: input.nextControlIndexContent ?? "",
        fileName: STORAGE_KEYS.controlLedgerFile,
      })
      rememberLosses(ledger.report.conflicts)
    } catch (error) {
      return {
        skipped: input.skipped,
        conflicts: input.conflicts ?? [],
        canvasFailures,
        framerVariables,
        mcpProgram: null,
        error: `The control binding ledger could not be written: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  const writable = input.canvas.filter(
    item => item.next !== null && !lostKeys.has(lostKey(item.nodeId, item.property, item.slot))
  )
  const controlItems: ControlWriteItem[] = writable
    .filter(item => item.property === "control" && item.offpage !== true)
    .map(item => ({
      nodeId: item.nodeId,
      controlKey: item.slot ?? "",
      expected: item.expected,
      next: item.next as string,
      controlType: item.controlType ?? "",
    }))
  const items = writable
    .filter(item => item.property !== "control" && item.offpage !== true)
    .map(item => ({
      nodeId: item.nodeId,
      property: item.property,
      ...(item.slot !== undefined ? { slot: item.slot } : {}),
      expected: item.expected,
      next: item.next,
      ...(item.mainNodeId ? { mainNodeId: item.mainNodeId } : {}),
    }))
  const mcpProgram =
    writable.some(item => item.offpage === true)
      ? buildOffpageWriteProgram({
          batchId,
          items: writable
            .filter(item => item.offpage === true)
            .map(item => ({
              nodeId: item.nodeId,
              property: item.property,
              ...(item.slot !== undefined ? { slot: item.slot } : {}),
              expected: item.expected,
              next: item.next,
              ...(item.mainNodeId ? { mainNodeId: item.mainNodeId } : {}),
            })),
        })
      : null
  if (controlItems.length > 0) {
    const results = parseControlWrite(
      await context.deps.exec(context.session.id, buildControlWriteScript({ items: controlItems }))
    )
    for (const result of results) {
      if (result.status === "ok" || result.status === "written") continue
      if (result.status === "framer-variable") {
        framerVariables.push({ nodeId: result.nodeId, property: "control" })
        continue
      }
      canvasFailures.push({
        nodeId: result.nodeId,
        property: `control.${result.controlKey}`,
        status: result.status,
        detail: result.detail,
      })
    }
    const missing = controlItems.length - results.length
    if (missing > 0) {
      canvasFailures.push({
        nodeId: "",
        property: "control",
        status: "missing-report",
        detail: `${missing} control write(s) were not reported by Framer`,
      })
    }
  }
  if (items.length > 0) {
    const results = parseCanvasWrite(
      await context.deps.exec(context.session.id, buildCanvasWriteScript({ items }))
    )
    for (const result of results) {
      // written = sticky 显式写成功(现值已等于目标也写了一次),不算失败
      if (result.status === "ok" || result.status === "written") continue
      if (result.status === "framer-variable") {
        framerVariables.push({ nodeId: result.nodeId, property: result.property })
        continue
      }
      canvasFailures.push({
        nodeId: result.nodeId,
        property: result.property,
        status: result.status,
        detail: result.detail,
      })
    }
  }

  return { skipped: input.skipped, conflicts: input.conflicts ?? [], canvasFailures, framerVariables, mcpProgram, error: null }
}

function syncBody(plan: SyncPlan) {
  return { items: plan.items, canvas: plan.canvas, skipped: plan.skipped, notes: plan.notes }
}

async function commit(
  context: WriteContext,
  prepared: PreparedBatch,
  options: {
    bindingUndo?: BindingUndoInput
    bindingApply?: BindingWritesInput
    /** 第 4a 期:本批的绑定留底(纯画布条目也走这里) */
    historyBindings?: BindingSnapshot[]
    /** 第 4a 期:同批 sync 的计划,报告用 */
    sync?: SyncPlan
    /** 第 4d 期:撤销的批次号由调用方先生成 —— 反向待合流条目要带它 */
    batchId?: string
    createdAt?: string
  } = {}
): Promise<ExecuteResult> {
  const bindingUndo = options.bindingUndo
  const bindingApply = options.bindingApply
  const revisionBefore = documentRevision(context.library.doc)
  const revisionAfter = revisionBefore + 1
  const currentContent = context.snapshot.document
  // 只在文档内容真的变了时才递增 revision —— 纯绑定批次(或全部跳过的撤销)
  // 不该顺手改写 CaliperVariables.ts
  const docContentChanged =
    serialize({ ...prepared.doc, revision: revisionBefore }) !==
    serialize({ ...context.library.doc, revision: revisionBefore })
  const next = { ...prepared.doc, revision: docContentChanged ? revisionAfter : revisionBefore }
  const nextContent = docContentChanged ? serialize(next) : currentContent
  const recordedRevisionAfter = docContentChanged ? revisionAfter : revisionBefore
  // 复核 S6:控件类型只认留底里的字段。旧历史缺类型时不按值猜（1e+21 / 1e-7 会猜错），
  // 画布项直接不写，并在报告里点名。
  const legacyControlSkips: string[] = []
  const undoCanvas: BindingWritesInput["canvas"] = bindingUndo
    ? [
        ...bindingUndo.plan.canvas.map(item => ({
          nodeId: item.nodeId,
          property: item.property,
          ...(item.slot !== undefined ? { slot: item.slot } : {}),
          expected: item.expected,
          next: item.next,
          ...(item.property === "control" && item.controlType !== undefined
            ? { controlType: item.controlType }
            : {}),
        })),
        ...bindingUndo.plan.offpage.map(item => ({
          nodeId: item.nodeId,
          property: item.property,
          ...(item.slot !== undefined ? { slot: item.slot } : {}),
          expected: item.expected,
          next: item.next,
          offpage: true,
          ...(item.property === "control" && item.controlType !== undefined
            ? { controlType: item.controlType }
            : {}),
        })),
      ].filter(item => {
        if (item.property !== "control" || item.controlType !== undefined) return true
        legacyControlSkips.push(
          `${item.nodeId} control.${item.slot ?? ""}: this history record has no control type, so the canvas value was left alone; run bind or sync again to restore it`
        )
        return false
      })
    : []
  const bindingWrites: BindingWritesInput | undefined = bindingUndo
    ? {
        indexContent: bindingUndo.indexContent,
        nextIndexContent: bindingUndo.nextIndexContent,
        ...(bindingUndo.controlIndexContent !== undefined
          ? {
              controlIndexContent: bindingUndo.controlIndexContent,
              nextControlIndexContent: bindingUndo.nextControlIndexContent ?? "",
            }
          : {}),
        canvas: undoCanvas,
        skipped: [...bindingUndo.plan.skipped, ...legacyControlSkips],
        conflicts: bindingUndo.plan.conflicts,
      }
    : bindingApply
  const hasBindingWork =
    bindingWrites !== undefined &&
    (bindingWrites.nextIndexContent !== bindingWrites.indexContent ||
      (bindingWrites.nextControlIndexContent ?? null) !== (bindingWrites.controlIndexContent ?? null) &&
        ((bindingWrites.controlIndexContent ?? null) !== null ||
          ledgerHasEntries(bindingWrites.nextControlIndexContent ?? null)) ||

      bindingWrites.canvas.length > 0)
  const historyBindings = prepared.historyBindings ?? options.historyBindings

  const reportBase = {
    operations: prepared.operations,
    changes: prepared.changes,
    renames: prepared.renames,
    skipped: prepared.skipped,
    notes: prepared.notes,
    created: prepared.created,
    deleted: prepared.deleted,
    warnings: warningsFor(prepared, prepared.doc),
    document: {
      present: context.library.present,
      status: context.library.status,
      revisionBefore,
      revisionAfter: recordedRevisionAfter,
    },
  }

  if (nextContent === currentContent && !hasBindingWork) {
    const body: WriteReport = buildWriteReport({ mode: "no-changes", batchId: null, ...reportBase })
    return { body, exitCode: 0 }
  }

  if (!context.apply) {
    const body = buildWriteReport({ mode: "dry-run", batchId: null, ...reportBase })
    return {
      body: {
        ...body,
        ...(bindingWrites
          ? {
              bindings: {
                pending: bindingWrites.pendingCount ?? bindingWrites.canvas.length,
                canvas: bindingWrites.canvas,
                skipped: bindingWrites.skipped,
              },
            }
          : {}),
        ...(options.sync ? { sync: syncBody(options.sync) } : {}),
      },
      exitCode: 0,
    }
  }

  const batchId = options.batchId ?? newBatchId()
  const createdAt = options.createdAt ?? new Date().toISOString()
  const changed = changedVariableIds(context.library.doc, prepared.doc)
  const diff = diffSnapshots(context.library.doc, prepared.doc, changed)
  const scaleBefore = context.library.doc.scale ?? null
  const scaleAfter = prepared.doc.scale ?? null
  const scaleTouched = JSON.stringify(scaleBefore) !== JSON.stringify(scaleAfter)
  const syncSnapshots = options.sync ? syncBindingSnapshots(options.sync, batchId, createdAt) : []
  const recordBindings = [...(historyBindings ?? []), ...syncSnapshots]
  const fixedRecordBindings = recordBindings.filter(item => item.property !== "control")
  const controlRecordBindings = recordBindings.filter(item => item.property === "control")
  const record: BatchRecord = {
    version: 1,
    batchId,
    projectId: context.projectId,
    createdAt,
    kind: prepared.kind,
    undoes: prepared.undoes,
    revisionBefore,
    revisionAfter: recordedRevisionAfter,
    before: diff.before,
    after: diff.after,
    operations: prepared.operations,
    ...(scaleTouched ? { scaleBefore, scaleAfter } : {}),
    ...(fixedRecordBindings.length > 0 ? { bindings: fixedRecordBindings } : {}),
  }
  // 第 4d 期 C:写库前的 revision 硬闸 —— 重读文件,新版本号必须大于文件现值。
  // 不满足就按冲突整批不写:留底、账本、画布都不动。
  if (docContentChanged) {
    const freshRevision = revisionOf(await readCodeFile(context.deps, context.session, DOCUMENT_FILE))
    if (revisionAfter <= freshRevision) {
      return {
        body: {
          ok: false,
          code: "CONFLICT",
          message: `CaliperVariables.ts is already at revision ${freshRevision}; this batch would write revision ${revisionAfter}. The revision must move forward, so nothing was written.`,
          hint: "Run the same command again to see the current state.",
          historyFile: HISTORY_FILE,
        },
        exitCode: 1,
      }
    }
  }

  const mainHasContent =
    fixedRecordBindings.length > 0 ||
    Object.keys(diff.before).length > 0 ||
    Object.keys(diff.after).length > 0 ||
    scaleTouched
  const controlHasContent = controlRecordBindings.length > 0
  // 复核 F7:两份历史不是原子写。两边都要写时先标 incomplete，全部动作成功后再标完整；
  // 中途失败的那半边不会成为可被 Undo 发现的「幽灵批次」。
  const dualHistory = mainHasContent && controlHasContent
  if (mainHasContent) {
    const mainRecord: BatchRecord = dualHistory ? { ...record, incomplete: true } : record
    const historySaved = await appendToProjectHistory(context.deps, context.session, mainRecord)
    if (!historySaved.ok) {
      throw new CliError(historySaved.code, historySaved.message)
    }
  }
  if (controlHasContent) {
    // 控件批次单独记在 CaliperControlHistory.ts：旧版历史解析不认识 control pending，
    // 写进主历史会让旧版把整份历史判坏；独立文件旧版不会碰。
    const controlRecord: BatchRecord = {
      ...record,
      before: {},
      after: {},
      bindings: controlRecordBindings,
      ...(dualHistory ? { incomplete: true as const } : {}),
    }
    const controlHistorySaved = await appendToProjectHistory(
      context.deps,
      context.session,
      controlRecord,
      CONTROL_HISTORY_FILE
    )
    if (!controlHistorySaved.ok) {
      throw new CliError(controlHistorySaved.code, controlHistorySaved.message)
    }
  }
  const historyFile = HISTORY_FILE

  /** 两份历史都写成功后才落完整标记；失败则保持 incomplete，Undo 会跳过。 */
  const finalizeHistory = async (): Promise<boolean> => {
    if (!dualHistory) return true
    const [mainDone, controlDone] = await Promise.all([
      completeHistoryBatch({ deps: context.deps, sessionId: context.session.id, batchId }),
      completeHistoryBatch({
        deps: context.deps,
        sessionId: context.session.id,
        batchId,
        fileName: CONTROL_HISTORY_FILE,
      }),
    ])
    return mainDone && controlDone
  }

  const outcome = docContentChanged
    ? await writeDocument({
        deps: context.deps,
        sessionId: context.session.id,
        fileName: DOCUMENT_FILE,
        expected: currentContent,
        next: serialize(next),
      })
    : ({ status: "ok", detail: null, recovered: false, current: null, readback: null } as WriteOutcome)

  if (outcome.status === "ok") {
    const base: WriteReport = buildWriteReport({
      mode: "applied",
      batchId,
      historyFile,
      recovered: outcome.recovered,
      ...reportBase,
    })
    const body = options.sync ? { ...base, sync: syncBody(options.sync) } : base
    if (!bindingWrites || !hasBindingWork) {
      if (!(await finalizeHistory())) {
        return {
          body: {
            ...body,
            warnings: [...(body.warnings ?? []), "The cross-file history could not be marked complete; undo will skip this batch."],
          },
          exitCode: 0,
        }
      }
      return { body, exitCode: 0 }
    }

    // 第 3c 期:库写成功后再写账本条目和画布
    const { mcpProgram, ...restored } = await applyBindingWrites(context, bindingWrites, batchId)
    // 复核 F6:账本写失败不能报 applied / exitCode 0；固定账本成功、控件账本失败时尤其危险。
    if (restored.error !== null) {
      return {
        body: {
          ok: false,
          code: "UNKNOWN_WRITE_STATE",
          message: restored.error,
          hint: "Some steps may already be written. Run `caliper undo --list` and check the ledger / canvas before retrying.",
          batchId,
          historyFile,
          bindings: restored,
        },
        exitCode: 1,
      }
    }
    if (!(await finalizeHistory())) {
      return {
        body: {
          ...body,
          bindings: restored,
          warnings: [
            ...(body.warnings ?? []),
            "The cross-file history could not be marked complete; undo will skip this batch.",
          ],
        },
        exitCode: 0,
      }
    }
    return {
      body: {
        ...body,
        bindings: restored,
        ...(mcpProgram
          ? {
              mcpProgram,
              mcpProgramHint:
                "Run this in the Framer MCP exec, save the returned object, then run `caliper offpage confirm <file>`.",
            }
          : {}),
      },
      exitCode: 0,
    }
  }

  if (outcome.status === "conflict") {
    return {
      body: {
        ok: false,
        code: "CONFLICT",
        message: "CaliperVariables.ts changed after the dry run; nothing was written.",
        hint: "Run the same command again to see the new state.",
        conflict: describeConflict(currentContent, outcome.current),
        historyFile,
      },
      exitCode: 1,
    }
  }

  if (outcome.status === "permission") {
    throw new CliError(
      "PERMISSION",
      outcome.detail ?? "Framer denied the code file write",
      "Grant the Framer agent code-file permissions, then retry the same command."
    )
  }

  return {
    body: {
      ok: false,
      code: "UNKNOWN_WRITE_STATE",
      message: `The write could not be confirmed: ${outcome.detail ?? "no readback match"}`,
      hint: `Run \`caliper variables list --project ${context.projectId}\` to check the current library. If this batch was written, \`caliper undo ${batchId} --apply\` restores it.`,
      batchId,
      historyFile,
      readbackMatches: false,
    },
    exitCode: 1,
  }
}

function batchContext(context: WriteContext) {
  return {
    usage: buildUsageIndex(context.library.doc, parseBindingIndex(context.snapshot.index, APP_VERSION)),
    breakpoints: context.library.doc.breakpoints,
  }
}

/** 这份账本文本里有没有节点 / 待合流条目（空账本不创建一个新文件） */
function ledgerHasEntries(content: string | null): boolean {
  if (content === null || content.trim() === "") return false
  const index = parseBindingIndex(content, "0")
  return Object.keys(index.nodes).length > 0 || (index.pending ?? []).length > 0
}

/** 固定属性账本 + 控件账本 → 一份合并索引（撤销计划要同时看见两边） */
function combineIndexes(fixed: BindingIndex, control: BindingIndex): BindingIndex {
  const nodes = { ...fixed.nodes }
  for (const [nodeId, entry] of Object.entries(control.nodes)) {
    nodes[nodeId] = { ...(nodes[nodeId] ?? {}), ...entry }
  }
  return {
    ...fixed,
    nodes,
    pending: [...(fixed.pending ?? []), ...(control.pending ?? [])],
  }
}

/** 合并索引 → 两份账本文本（固定 / 控件各写各的文件） */
function splitIndex(index: BindingIndex): { fixed: BindingIndex; control: BindingIndex } {
  const fixedNodes: BindingIndex["nodes"] = {}
  const controlNodes: BindingIndex["nodes"] = {}
  for (const [nodeId, entry] of Object.entries(index.nodes)) {
    const fixedEntry: BindingIndex["nodes"][string] = {}
    const controlEntry: BindingIndex["nodes"][string] = {}
    for (const [property, values] of Object.entries(entry)) {
      if (property.startsWith("control.")) controlEntry[property] = values
      else fixedEntry[property] = values
    }
    if (Object.keys(fixedEntry).length > 0) fixedNodes[nodeId] = fixedEntry
    if (Object.keys(controlEntry).length > 0) controlNodes[nodeId] = controlEntry
  }
  const pending = index.pending ?? []
  return {
    fixed: { ...index, nodes: fixedNodes, pending: pending.filter(entry => entry.property !== "control") },
    control: { ...index, nodes: controlNodes, pending: pending.filter(entry => entry.property === "control") },
  }
}

/** 只带绑定/画布改动、库不变的一批(sync / preset apply) */
function bindingOnlyBatch(doc: CaliperDocument, operations: string[]): PreparedBatch {
  return {
    doc,
    changes: [],
    renames: [],
    skipped: [],
    notes: [],
    created: [],
    deleted: [],
    operations,
    kind: "apply",
    undoes: null,
  }
}

async function syncPlanFor(input: {
  deps: CliDeps
  session: SessionInfo
  doc: CaliperDocument
  index: ReturnType<typeof parseBindingIndex>
  vars: readonly string[]
  /** 第 4c 期:组件 / 模板 / 其它页的副本值来自这份快照 */
  offpage?: OffpageSnapshot | null
  /** 同批刚写入的控件账本；省略 = 从 CaliperControls.ts 现读 */
  controlIndex?: BindingIndex
}): Promise<SyncPlan> {
  const ids = syncNodeIds(input.index)
  const nodes = ids.length === 0 ? {} : (await snapshotFor(input.deps, input.session, ids)).nodes
  const merged = input.offpage ? { ...nodes, ...offpageRawNodes(input.offpage) } : nodes
  const controlIndex =
    input.controlIndex ??
    parseBindingIndex(
      await readCodeFile(input.deps, input.session, STORAGE_KEYS.controlLedgerFile),
      APP_VERSION
    )
  const controlNodes = await controlRecordsFor(input.deps, input.session, controlIndex)
  const plan = buildSyncPlan({
    doc: input.doc,
    index: input.index,
    controlIndex,
    nodes: merged,
    vars: input.vars,
    ...(controlNodes ? { controlNodes } : {}),
  })
  if (!input.offpage) return plan
  const offpage = offpageNodeIds(input.offpage)
  return {
    ...plan,
    items: plan.items.map(item => (offpage.has(item.nodeId) ? { ...item, offpage: true } : item)),
    canvas: plan.canvas.map(item => (offpage.has(item.nodeId) ? { ...item, offpage: true } : item)),
  }
}

/**
 * 索引里有控件绑定时，读一次全部组件实例。
 *
 * 控件能跨页直接写（探针），不需要 MCP；这里只是把 typedControls 读回来。
 */
async function controlRecordsFor(
  deps: CliDeps,
  session: SessionInfo,
  controlIndex: ReturnType<typeof parseBindingIndex>
): Promise<ControlNodeRecord[] | null> {
  const hasBoundControl = (controlIndex.pending ?? []).some(entry => entry.property === "control")
  const hasIndexedControl = Object.values(controlIndex.nodes).some(entry =>
    Object.keys(entry).some(property => property.startsWith("control."))
  )
  if (!hasBoundControl && !hasIndexedControl) return null
  const read = parseControlRead(await deps.exec(session.id, buildControlReadScript()))
  if (read.errors.length > 0) {
    throw new CliError(
      "EXEC_FAILED",
      `Could not read component instances for sync: ${read.errors.join("; ")}`,
      "This is a read failure, not an empty result. Run the same command again."
    )
  }
  return Object.values(read.instances)
}

/**
 * 库改动落盘;带 `--sync` 时在同一批里接着按新库同步画布(规格 )。
 *
 * 同步计划按 `prepared.doc`(改后的库)算,画布写和历史留底都在 commit 里,
 * 所以整件事仍是「一批、一套留底、一个批次 ID、能 undo」。
 */
async function commitWithSync(
  context: WriteContext,
  prepared: PreparedBatch,
  withSync: boolean,
  offpage?: OffpageSnapshot | null
): Promise<ExecuteResult> {
  if (!withSync) return commit(context, prepared)
  const index = parseBindingIndex(context.snapshot.index, APP_VERSION)
  const plan = await syncPlanFor({
    deps: context.deps,
    session: context.session,
    doc: prepared.doc,
    index,
    vars: [],
    ...(offpage ? { offpage } : {}),
  })
  return commit(context, prepared, syncCommitOptions(context, plan))
}

/** 同批 sync:把计划挂到一次 commit 上(账本不变,只写画布 + 留底) */
function syncCommitOptions(
  context: WriteContext,
  plan: SyncPlan
): {
  bindingApply: BindingWritesInput
  sync: SyncPlan
} {
  return {
    bindingApply: {
      indexContent: context.snapshot.index,
      nextIndexContent: context.snapshot.index,
      canvas: plan.canvas,
      skipped: plan.skipped,
      pendingCount: 0,
    },
    sync: plan,
  }
}

export async function execute(argv: readonly string[], deps: CliDeps): Promise<ExecuteResult> {
  try {
    const parsed = parseArgs(argv)
    if (parsed.command.kind === "help") return { body: HELP, exitCode: 0 }

    const projectId = parsed.projectId
    if (projectId === null) {
      throw new CliError("USAGE", "Missing required --project <projectId>")
    }

    const session = await deps.openSession(projectId)

    switch (parsed.command.kind) {
      case "status": {
        const snapshot = await snapshotFor(deps, session, [])
        // 覆盖率要按逻辑图层算 → 需要索引节点的配对字段。索引不完整时不多跑一趟。
        const index = parseBindingIndex(snapshot.index, APP_VERSION)
        const nodeIds = Object.keys(index.nodes)
        const nodeSnapshot =
          index.fullScanAt !== null && nodeIds.length > 0
            ? await snapshotFor(deps, session, nodeIds)
            : snapshot
        return {
          body: buildStatus({ projectId, sessionId: session.id, snapshot, nodeSnapshot }),
          exitCode: 0,
        }
      }

      case "variables-list": {
        const snapshot = await snapshotFor(deps, session, [])
        return { body: buildVariablesList({ snapshot }), exitCode: 0 }
      }

      case "variables-usage": {
        const first = await snapshotFor(deps, session, [])
        const index = parseBindingIndex(first.index, APP_VERSION)
        const nodeIds = Object.keys(index.nodes)
        const snapshot = nodeIds.length === 0 ? first : await snapshotFor(deps, session, nodeIds)
        const body = buildVariablesUsage({ snapshot, variableId: parsed.command.id })
        if (parsed.command.id !== null && body.variables.length === 0) {
          throw new CliError(
            "VARIABLE_NOT_FOUND",
            `No variable with id ${parsed.command.id}`,
            "Run `caliper variables list` to see ids."
          )
        }
        return { body: { ...body, projectId, sessionId: session.id }, exitCode: 0 }
      }

      case "bindings-get": {
        const snapshot = await snapshotFor(deps, session, [parsed.command.nodeId])
        return {
          body: buildBindingsGet({ snapshot, nodeId: parsed.command.nodeId }),
          exitCode: 0,
        }
      }

      case "check": {
        // 只读:和 bind 同一套读法收集断点副本,推荐 / 漏改全部走 core/specCheck.ts
        const first = await snapshotFor(deps, session, [])
        const library = readLibrary(first.document)
        if (isHardReadOnly(library.status as ParseStatus)) {
          throw new CliError(
            "LIBRARY_UNREADABLE",
            `CaliperVariables.ts is ${library.status}, so variables cannot be recommended`,
            "Fix or restore CaliperVariables.ts first; check reads the library but never writes it."
          )
        }
        const offpageSnapshot = await loadOffpageSnapshot(parsed.offpageSnapshot)
        const index = parseBindingIndex(first.index, APP_VERSION)
        const layers: CheckLayerInput[] = []
        for (const nodeId of parsed.command.nodeIds) {
          const collected = await collectLayerCopies({
            deps,
            session,
            projectId,
            nodeId,
            offpageSnapshot,
            offpageSnapshotPath: parsed.offpageSnapshot,
          })
          layers.push({
            target: collected.target,
            copies: collected.copies,
            offpage: collected.offpageNodeIds.size > 0,
            unreadableCopies: collected.unreadable.map(item => item.id),
          })
        }
        return {
          body: buildSpecCheck({
            projectId,
            sessionId: session.id,
            doc: library.doc,
            index,
            indexPresent: first.index !== null,
            layers,
            offpageSnapshot: parsed.offpageSnapshot,
          }),
          exitCode: 0,
        }
      }

      case "scan": {
        // 只读:一次 exec 扫整页(库文件 + 索引 + 页内图层),规则全部复用 check / core
        const raw = parsePageScan(
          await deps.exec(session.id, buildPageScanScript(parsed.command.page))
        )
        // 读取失败不许冒充「没有这一页 / 库是空的」(预审 12-02)
        if (raw.scanError !== null) {
          return {
            body: {
              ok: false,
              code: "EXEC_FAILED",
              message: `Could not scan page ${parsed.command.page}: ${raw.scanError}`,
              hint: "This is a read failure, not an empty page. Check that Framer has the project open, then run the same command again.",
            },
            exitCode: 1,
          }
        }
        const libraryReadError = raw.codeFileErrors.find(
          error => error.name === "*" || error.name === DOCUMENT_FILE
        )
        if (raw.document === null && libraryReadError !== undefined) {
          return {
            body: {
              ok: false,
              code: "EXEC_FAILED",
              message: `CaliperVariables.ts could not be read: ${libraryReadError.message}`,
              hint: "The library read failed; this is not an empty library. Run the same command again, or fix CaliperVariables.ts first.",
            },
            exitCode: 1,
          }
        }
        if (raw.page === null) {
          const available = raw.availablePages.map(page => `${page.path} (${page.id})`).join(", ")
          return {
            body: {
              ok: false,
              code: "PAGE_NOT_FOUND",
              message: `Page ${parsed.command.page} was not found in this project.`,
              hint:
                raw.availablePages.length === 0
                  ? "This project has no pages yet."
                  : `Available pages: ${available}`,
            },
            exitCode: 1,
          }
        }
        const library = readLibrary(raw.document)
        if (isHardReadOnly(library.status as ParseStatus)) {
          throw new CliError(
            "LIBRARY_UNREADABLE",
            `CaliperVariables.ts is ${library.status}, so variables cannot be recommended`,
            "Fix or restore CaliperVariables.ts first; scan reads the library but never writes it."
          )
        }
        const index = parseBindingIndex(raw.index, APP_VERSION)
        const body = buildPageScan({
          projectId,
          sessionId: session.id,
          doc: library.doc,
          index,
          indexPresent: raw.index !== null,
          scan: raw,
          page: raw.page,
          includeNear: parsed.command.includeNear,
          allLayers: parsed.command.allLayers,
          planFile: parsed.command.out,
        })
        if (parsed.command.out !== null) {
          await writeDraftPlanFile(parsed.command.out, body.draftPlan)
        }
        return { body, exitCode: 0 }
      }

      case "bind":
      case "unbind": {
        const request: BindRequest = {
          action: parsed.command.kind,
          nodeId: parsed.command.nodeId,
          target: parsed.command.target,
          variableId: parsed.command.kind === "bind" ? parsed.command.variableId : null,
        }
        const offpageSnapshot = await loadOffpageSnapshot(parsed.offpageSnapshot)
        const work: BindWork = await prepareBind({
          deps,
          session,
          projectId,
          request,
          offpageSnapshot,
          offpageSnapshotPath: parsed.offpageSnapshot,
        })
        const mode =
          work.effectivePending === 0 && work.effectiveCanvas === 0
            ? ("no-changes" as const)
            : parsed.command.apply
              ? ("applied" as const)
              : ("dry-run" as const)
        if (mode !== "applied") {
          return { body: buildBindReport(work, mode), exitCode: 0 }
        }
        const applied = await applyBind({ deps, session, work })
        if (applied.error !== null) {
          return {
            body: {
              ok: false,
              code: applied.code ?? "UNKNOWN_WRITE_STATE",
              message: applied.error,
              hint: "Nothing further was written. Re-run the same command to see the current state.",
            },
            exitCode: 1,
          }
        }
        return {
          body: buildBindReport(work, "applied", {
            canvasFailures: applied.canvasFailures,
            warnings: [
              ...(applied.canvasFailures.length > 0
                ? ["Some canvas values were not written. The pending entries are in CaliperBindings.ts; open Caliper to merge and sync."]
                : []),
              // 第 8 期:账本并发写被合并时说清楚(同键冲突取较新的那条)
              ...applied.mergeWarnings,
            ],
            mcpProgram: applied.mcpProgram,
          }),
          exitCode: 0,
        }
      }

      case "sync": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const offpageSnapshot = await loadOffpageSnapshot(parsed.offpageSnapshot)
        const index = parseBindingIndex(context.snapshot.index, APP_VERSION)
        const plan = await syncPlanFor({
          deps,
          session,
          doc: context.library.doc,
          index,
          vars: parsed.command.vars,
          ...(offpageSnapshot ? { offpage: offpageSnapshot } : {}),
        })
        if (plan.canvas.length === 0) {
          return {
            body: {
              ok: true,
              tool: "caliper",
              mode: "no-changes",
              batchId: null,
              projectId,
              sessionId: session.id,
              ...syncBody(plan),
            },
            exitCode: 0,
          }
        }
        const prepared = bindingOnlyBatch(
          context.library.doc,
          [parsed.command.vars.length === 0 ? "sync" : `sync ${parsed.command.vars.join(" ")}`]
        )
        return commit(context, prepared, syncCommitOptions(context, plan))
      }

      case "preset-apply": {
        const { nodeId, presetId } = parsed.command
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const preset = context.library.doc.presets.find(candidate => candidate.id === presetId)
        const ops = presetBindingOps(context.library.doc, presetId)

        // 整批预先算完:任何一步失败都不写
        const batchId = newBatchId()
        const at = new Date().toISOString()
        let index = parseBindingIndex(context.snapshot.index, APP_VERSION)
        const canvas: BindingWritesInput["canvas"] = []
        const skipped: string[] = []
        const bindings: BindingSnapshot[] = []
        const overrides = new Map<string, string>()
        const offpageSnapshot = await loadOffpageSnapshot(parsed.offpageSnapshot)
        for (const op of ops) {
          const work = await prepareBind({
            deps,
            session,
            projectId,
            batchId,
            at,
            withHistory: false,
            doc: context.library.doc,
            canvasOverrides: overrides,
            ...(offpageSnapshot ? { offpageSnapshot, offpageSnapshotPath: parsed.offpageSnapshot } : {}),
            request: {
              action: "bind",
              nodeId: parsed.command.nodeId,
              target: op.target,
              variableId: op.variableId,
            },
          })
          index = setPendingBindings(index, work.plan.pending, at)
          bindings.push(...(work.history.bindings ?? []))
          skipped.push(...work.plan.skipped.map(item => `${item.nodeId} ${item.name}: ${item.reason}`))
          const offpage = new Set(work.offpage?.nodeIds ?? [])
          for (const item of work.plan.canvas) {
            if (item.next === null) continue
            canvas.push({
              nodeId: item.nodeId,
              property: item.property,
              ...(item.slot !== undefined ? { slot: item.slot } : {}),
              expected: item.current,
              next: item.next,
              ...(item.mainNodeId ? { mainNodeId: item.mainNodeId } : {}),
              ...(item.controlType ? { controlType: item.controlType } : {}),
              ...(offpage.has(item.nodeId) ? { offpage: true } : {}),
            })
            overrides.set(
              `${item.nodeId}\u0000${item.property}${item.property === "grid" || item.property === "size" || item.property === "anchor" || item.property === "control" ? `\u0000${item.slot}` : ""}`,
              item.next
            )
          }
        }

        const prepared = bindingOnlyBatch(context.library.doc, [
          `preset apply ${presetId} ${nodeId}`,
          ...ops.map(op => `bind ${nodeId} ${op.target} ${op.variableId}`),
        ])
        prepared.notes = [
          `Preset ${preset?.name ?? presetId}: ${ops.length} component(s) bound on every breakpoint copy of ${nodeId}.`,
        ]

        return commit(context, prepared, {
          bindingApply: {
            indexContent: context.snapshot.index,
            nextIndexContent: serializeBindingIndex(index),
            canvas,
            skipped,
          },
          historyBindings: bindings,
        })
      }

      case "audit": {
        // 索引里的节点是审计对象;先读文件,再按索引里的 id 取画布值(两次只读 exec)
        const first = await snapshotFor(deps, session, [])
        const index = parseBindingIndex(first.index, APP_VERSION)
        const nodeIds = Object.keys(index.nodes)
        const snapshot = nodeIds.length === 0 ? first : await snapshotFor(deps, session, nodeIds)
        return { body: buildAudit({ projectId, sessionId: session.id, snapshot }), exitCode: 0 }
      }

      case "variables-create": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops: WriteOp[] = [
          {
            op: "variables.create",
            name: parsed.command.name,
            category: parseCategory(parsed.command.category),
            assignments: toAssignments(
              parsed.command.values,
              context.library.doc.breakpoints,
              context.library.doc.variables,
              context.library.doc.scale
            ),
          },
        ]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commitWithSync(context, prepared, parsed.command.sync, await loadOffpageSnapshot(parsed.offpageSnapshot))
      }

      case "variables-set": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops: WriteOp[] = [
          {
            op: "variables.set",
            id: parsed.command.id,
            assignments: toAssignments(
              parsed.command.values,
              context.library.doc.breakpoints,
              context.library.doc.variables,
              context.library.doc.scale
            ),
          },
        ]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commitWithSync(context, prepared, parsed.command.sync, await loadOffpageSnapshot(parsed.offpageSnapshot))
      }

      case "variables-rename": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops: WriteOp[] = [
          { op: "variables.rename", id: parsed.command.id, name: parsed.command.name },
        ]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commit(context, prepared)
      }

      case "variables-rename-group": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        // 计划是 core 的纯函数:任何一条不合法 / 撞组外名字整批不改,一个字节都不写
        const plan = planGroupRename(context.library.doc.variables, {
          from: parsed.command.from,
          to: parsed.command.to,
          ...(parsed.command.category === null
            ? {}
            : { category: parseCategory(parsed.command.category) }),
        })
        if (!plan.ok) {
          throw new CliError(
            "INVALID_VALUE",
            `variables rename-group: ${plan.message}`,
            plan.code === "NAME_COLLISION"
              ? "Rename the existing names first, or pick a different group name. Nothing was written."
              : null
          )
        }
        // 一条 op 一个 variable —— buildBatch 的 variables.rename 原样复用:
        // 名字留底记 requested、同一批一个 batch id、caliper undo 能整批撤回
        const ops: WriteOp[] = plan.changes.map(change => ({
          op: "variables.rename",
          id: change.id,
          name: change.to,
        }))
        const prepared = preparedFrom(
          buildBatch(context.library.doc, ops, batchContext(context)),
          ops.map(label)
        )
        return commit(context, prepared)
      }

      case "variables-delete": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops: WriteOp[] = [
          { op: "variables.delete", id: parsed.command.id, force: parsed.command.force },
        ]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commit(context, prepared)
      }

      case "scale-set": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const base = Number(parsed.command.base)
        if (!Number.isFinite(base) || base === 0) {
          throw new CliError("INVALID_VALUE", "--base must be a non-zero finite number", "Example: caliper scale set --base 4")
        }
        const ops: WriteOp[] = [{ op: "scale.set", base }]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commitWithSync(context, prepared, parsed.command.sync, await loadOffpageSnapshot(parsed.offpageSnapshot))
      }

      case "scale-off": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops: WriteOp[] = [{ op: "scale.off" }]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commitWithSync(context, prepared, parsed.command.sync, await loadOffpageSnapshot(parsed.offpageSnapshot))
      }

      case "scale-convert": {
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops: WriteOp[] = [{ op: "scale.convert", to: parsed.command.to === "refs" ? "refs" : "numbers" }]
        const prepared = preparedFrom(buildBatch(context.library.doc, ops, batchContext(context)), ops.map(label))
        return commitWithSync(context, prepared, parsed.command.sync, await loadOffpageSnapshot(parsed.offpageSnapshot))
      }

      case "scale-suggest": {
        // 只读:库 + 现成的 core 算法,一步都不写
        const snapshot = await snapshotFor(deps, session, [])
        return {
          body: buildScaleSuggest({ projectId, sessionId: session.id, snapshot }),
          exitCode: 0,
        }
      }

      case "apply-plan": {
        let text: string
        try {
          text = await readFile(parsed.command.path, "utf8")
        } catch (error) {
          throw new CliError(
            "PLAN_INVALID",
            `Could not read plan file ${parsed.command.path}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const ops = parsePlan(
          text,
          context.library.doc.breakpoints,
          context.library.doc.variables,
          context.library.doc.scale
        )
        const variableOps = ops.filter(
          (op): op is WriteOp => op.op !== "bind" && op.op !== "unbind" && op.op !== "sync"
        )
        const bindOps = ops.filter(op => op.op === "bind" || op.op === "unbind")
        const syncOps = ops.filter((op): op is Extract<WriteOp, { op: "sync" }> => op.op === "sync")

        const prepared = preparedFrom(
          buildBatch(context.library.doc, variableOps, batchContext(context)),
          variableOps.map(label)
        )
        if (bindOps.length === 0 && syncOps.length === 0) return commit(context, prepared)

        // 第 3c 期:绑定操作也在同一批里 —— 先把全部计划和留底算完,任何一步失败整批不写
        const batchId = newBatchId()
        const at = new Date().toISOString()
        let index = parseBindingIndex(context.snapshot.index, APP_VERSION)
        const controlIndexContent = await readCodeFile(deps, session, STORAGE_KEYS.controlLedgerFile)
        let controlIndex = parseBindingIndex(controlIndexContent, APP_VERSION)
        const canvas: BindingWritesInput["canvas"] = []
        const skipped: string[] = []
        const bindings: BindingSnapshot[] = []
        /** 第 4a 期 E.3:同批先写的画布值,按「节点 + 属性」传给下一笔 */
        const overrides = new Map<string, string>()
        const offpageSnapshot = await loadOffpageSnapshot(parsed.offpageSnapshot)
        for (const op of bindOps) {
          const work = await prepareBind({
            deps,
            session,
            projectId,
            batchId,
            at,
            withHistory: false,
            doc: prepared.doc,
            canvasOverrides: overrides,
            ...(offpageSnapshot ? { offpageSnapshot, offpageSnapshotPath: parsed.offpageSnapshot } : {}),
            request: {
              action: op.op === "bind" ? "bind" : "unbind",
              nodeId: op.nodeId,
              target: op.target,
              variableId: op.op === "bind" ? op.variableId : null,
            },
          })
          if (work.controlBatch) {
            controlIndex = setPendingBindings(controlIndex, work.plan.pending, at)
          } else {
            index = setPendingBindings(index, work.plan.pending, at)
          }
          bindings.push(...(work.history.bindings ?? []))
          skipped.push(...work.plan.skipped.map(item => `${item.nodeId} ${item.name}: ${item.reason}`))
          const offpage = new Set(work.offpage?.nodeIds ?? [])
          for (const item of work.plan.canvas) {
            if (item.next === null) continue
            canvas.push({
              nodeId: item.nodeId,
              property: item.property,
              ...(item.slot !== undefined ? { slot: item.slot } : {}),
              expected: item.current,
              next: item.next,
              ...(item.mainNodeId ? { mainNodeId: item.mainNodeId } : {}),
              ...(item.controlType ? { controlType: item.controlType } : {}),
              ...(offpage.has(item.nodeId) ? { offpage: true } : {}),
            })
            overrides.set(
              `${item.nodeId}\u0000${item.property}${item.property === "grid" || item.property === "size" || item.property === "anchor" || item.property === "control" ? `\u0000${item.slot}` : ""}`,
              item.next
            )
          }
        }

        // 第 4a 期:同批 sync —— 按改后的库算;和上面已经写过的画布去重
        let syncPlan: SyncPlan | undefined
        if (syncOps.length > 0) {
          const planned = await syncPlanFor({
            deps,
            session,
            doc: prepared.doc,
            index,
            controlIndex,
            vars: syncOps.flatMap(op => op.vars),
            ...(offpageSnapshot ? { offpage: offpageSnapshot } : {}),
          })
          const covered = new Set(
            canvas.map(
              item =>
                `${item.nodeId}\u0000${item.property}${item.property === "grid" || item.property === "size" || item.property === "anchor" || item.property === "control" ? `\u0000${item.slot ?? ""}` : ""}`
            )
          )
          syncPlan = {
            ...planned,
            canvas: planned.canvas.filter(
              item =>
                !covered.has(
                  `${item.nodeId}\u0000${item.property}${item.property === "grid" || item.property === "size" || item.property === "anchor" || item.property === "control" ? `\u0000${item.slot ?? ""}` : ""}`
                )
            ),
          }
        }

        const bindingApply: BindingWritesInput = {
          indexContent: context.snapshot.index,
          nextIndexContent: serializeBindingIndex(index),
          controlIndexContent,
          nextControlIndexContent: serializeBindingIndex(controlIndex),
          canvas: [...canvas, ...(syncPlan?.canvas ?? [])],
          skipped,
          ...(bindOps.length === 0 ? { pendingCount: 0 } : {}),
        }

        return commit(
          context,
          { ...prepared, operations: [...prepared.operations, ...ops.filter(op => op.op === "bind" || op.op === "unbind" || op.op === "sync").map(label)], historyBindings: bindings },
          { bindingApply, ...(syncPlan ? { sync: syncPlan } : {}) }
        )
      }

      case "offpage-snapshot": {
        const snapshot = await snapshotFor(deps, session, [])
        const library = readLibrary(snapshot.document)
        const mcpProgram = buildOffpageSnapshotProgram({
          nodeIds: parsed.command.nodeIds,
          primaryBreakpointNames: library.doc.breakpoints
            .filter(breakpoint => breakpoint.isPrimary)
            .map(breakpoint => breakpoint.name),
        })
        return {
          body: {
            ok: true,
            tool: "caliper",
            mode: "snapshot",
            projectId,
            sessionId: session.id,
            nodeIds: parsed.command.nodeIds,
            mcpProgram,
            instructions:
              "Run mcpProgram in the Framer MCP exec, save the returned object as a JSON file, then pass it with --offpage-snapshot <file>.",
          },
          exitCode: 0,
        }
      }

      case "offpage-confirm": {
        let text: string
        try {
          text = await readFile(parsed.command.path, "utf8")
        } catch (error) {
          throw new CliError(
            "SNAPSHOT_INVALID",
            `Could not read the off-page result ${parsed.command.path}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
        const result = parseOffpageResult(text)
        const historyContent = await readCodeFile(deps, session, HISTORY_FILE)
        const history = historyContent === null ? emptyHistory() : parseHistory(historyContent)
        if (!findBatch(history, result.batchId)) {
          throw new CliError(
            "HISTORY_NOT_FOUND",
            `No batch ${result.batchId} in ${HISTORY_FILE}`,
            `Read ${HISTORY_FILE} in the project to see batch ids.`
          )
        }
        const confirmedAt = new Date().toISOString()
        const nextHistory = {
          ...history,
          updatedAt: confirmedAt,
          batches: history.batches.map(batch =>
            batch.batchId === result.batchId
              ? { ...batch, offpage: { confirmedAt, items: result.items } }
              : batch
          ),
        }
        const outcome = await writeDocument({
          deps,
          sessionId: session.id,
          fileName: HISTORY_FILE,
          expected: historyContent,
          next: serializeHistory(nextHistory),
        })
        if (outcome.status === "conflict") {
          throw new CliError("CONFLICT", `${HISTORY_FILE} changed after it was read; nothing was written.`)
        }
        if (outcome.status === "permission") {
          throw new CliError("PERMISSION", outcome.detail ?? `Framer denied writing ${HISTORY_FILE}`)
        }
        if (outcome.status !== "ok") {
          throw new CliError(
            "UNKNOWN_WRITE_STATE",
            `The history write could not be confirmed: ${outcome.detail ?? "no readback match"}`
          )
        }
        const count = (status: string) => result.items.filter(item => item.status === status).length
        const conflicts = result.items
          .filter(item => item.status === "conflict" || item.status === "error" || item.status === "missing")
          .map(item => `${item.id} ${item.property}: ${item.status}`)
        return {
          body: {
            ok: true,
            tool: "caliper",
            mode: "confirmed",
            projectId,
            sessionId: session.id,
            batchId: result.batchId,
            historyFile: HISTORY_FILE,
            summary: {
              written: count("written"),
              unchanged: count("unchanged"),
              conflict: count("conflict"),
              framerVariable: count("framer-variable"),
              missing: count("missing"),
              error: count("error"),
            },
            items: result.items,
            conflicts,
            warnings:
              count("conflict") > 0
                ? ["Conflicts were not retried. Run caliper offpage snapshot again, then the same command."]
                : [],
          },
          exitCode: 0,
        }
      }

      case "undo": {
        const historyContent = await readCodeFile(deps, session, HISTORY_FILE)
        const controlHistoryContent = await readCodeFile(deps, session, CONTROL_HISTORY_FILE)
        const mainRecord = historyContent === null ? null : findBatch(parseHistory(historyContent), parsed.command.batchId)
        const controlRecord =
          controlHistoryContent === null ? null : findBatch(parseHistory(controlHistoryContent), parsed.command.batchId)
        if (mainRecord === null && controlRecord === null) {
          throw new CliError(
            "HISTORY_NOT_FOUND",
            `No batch ${parsed.command.batchId} in ${HISTORY_FILE} or ${CONTROL_HISTORY_FILE}`,
            "Read the history files in the project to see batch ids."
          )
        }
        const baseRecord = mainRecord ?? controlRecord
        if (baseRecord === null) throw new CliError("HISTORY_NOT_FOUND", "history batch is missing")
        // 复核 F7:半成功 / 跨文件未完成的批次不能按完整批撤销，避免撤到没发生的改动。
        if (mainRecord?.incomplete === true || controlRecord?.incomplete === true) {
          throw new CliError(
            "CONFLICT",
            `Batch ${parsed.command.batchId} was not fully recorded (one of its history files is incomplete); it cannot be undone as a whole.`,
            "Check the ledger and canvas, fix the incomplete step, then record the change again."
          )
        }
        const record = {
          ...baseRecord,
          bindings: [...(mainRecord?.bindings ?? []), ...(controlRecord?.bindings ?? [])],
        }
        const snapshot = await snapshotFor(deps, session, [])
        const library = readLibrary(snapshot.document)
        assertWritable(library.status)
        const context: WriteContext = { deps, session, projectId, snapshot, library, apply: parsed.command.apply }
        const outcome = applyUndo(library.doc, record)

        // 第 3c / 4d 期:绑定部分 —— 未合流的删条目,已合流的写反向条目,别人改过的点名
        const controlIndexContent = await readCodeFile(deps, session, STORAGE_KEYS.controlLedgerFile)
        const fixedIndex = parseBindingIndex(snapshot.index, APP_VERSION)
        const controlIndex = parseBindingIndex(controlIndexContent, APP_VERSION)
        const index = combineIndexes(fixedIndex, controlIndex)
        const batchId = newBatchId()
        const createdAt = new Date().toISOString()
        const plan = planBindingUndo(record, index, { batchId, at: createdAt })
        // 第 7 期:整批拒绝 —— 同一分量上已经有更新的待合流条目,这一批撤不完整。
        // 计划阶段就判完了,这里直接返回:库、账本、画布一个字都不写,只报点名的原因。
        if (plan.blocked.length > 0) {
          return {
            body: {
              ok: false,
              code: "CONFLICT",
              mode: "rejected",
              projectId,
              sessionId: session.id,
              batchId: null,
              historyFile: HISTORY_FILE,
              message: `Batch ${record.batchId} cannot be undone as a whole: a newer batch replaced its pending binding change. Nothing was written — the library, the binding index and the canvas are unchanged.`,
              reasons: plan.blocked,
              hint: "Undo the newer batch first, then run the same undo again.",
            },
            exitCode: 1,
          }
        }
        const restore = applyBindingUndoToIndex(index, plan, createdAt)
        const split = splitIndex(restore.index)
        const bindingUndo =
          plan.remove.size === 0 && plan.restore.length === 0 && plan.canvas.length === 0 && plan.offpage.length === 0
            ? undefined
            : {
                plan,
                indexContent: snapshot.index,
                nextIndexContent: serializeBindingIndex(split.fixed),
                controlIndexContent,
                nextControlIndexContent: serializeBindingIndex(split.control),
              }

        return commit(
          context,
          {
            doc: outcome.doc,
            changes: outcome.changes,
            renames: outcome.renames,
            skipped: [
              ...outcome.skipped,
              ...plan.skipped.map(reason => ({ op: "undo", variableId: null, breakpoint: null, reason })),
              ...plan.conflicts.map(reason => ({ op: "undo", variableId: null, breakpoint: null, reason })),
            ],
            notes: [...outcome.notes, ...plan.notes],
            created: [],
            deleted: [],
            operations: [`undo ${parsed.command.batchId}`],
            kind: "undo",
            undoes: parsed.command.batchId,
            // 第 4d 期:撤销自己也留底(前 / 后对调),undo 的 undo 才有东西可撤
            ...(plan.undoBindings.length > 0 ? { historyBindings: plan.undoBindings } : {}),
          },
          { ...(bindingUndo ? { bindingUndo } : {}), batchId, createdAt }
        )
      }

      case "export": {
        const snapshot = await snapshotFor(deps, session, [])
        const library = readLibrary(snapshot.document)
        // 第 5b 期:文件里的 projectId 用 Framer 的项目信息 id(和面板同一个来源)
        const identity = await readProjectIdentity(deps, session, projectId)
        const { text: content, summary } = buildExportFile({
          library,
          indexText: snapshot.index,
          projectId: identity.projectId,
          projectUrlId: identity.projectUrlId,
          warnings: identity.warnings,
          withBindings: parsed.command.withBindings,
        })
        if (parsed.command.out === null) {
          // 不给 --out:把文件本身打到标准输出(和面板导出的内容逐字节相同)
          // 提示走 stderr,stdout 保持可逐字节重定向
          if (summary.warnings.length > 0) process.stderr.write(`${summary.warnings.join("\n")}\n`)
          return { body: JSON.parse(content) as unknown, exitCode: 0 }
        }
        try {
          await writeFile(parsed.command.out, content, "utf8")
        } catch (error) {
          throw new CliError(
            "PLAN_INVALID",
            `Could not write ${parsed.command.out}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
        return {
          body: {
            ok: true,
            tool: "caliper",
            command: "export",
            mode: "written",
            sessionId: session.id,
            file: parsed.command.out,
            ...summary,
          },
          exitCode: 0,
        }
      }

      case "import": {
        const content = await readImportFile(parsed.command.path)
        const file = importFromJson(content)
        if (!file.doc) {
          throw new CliError(
            "PLAN_INVALID",
            `Not a usable Caliper file: ${file.error ? file.error.code : "unknown error"}`,
            "Export again with `caliper export --out <file>` or from the Caliper panel, then retry."
          )
        }
        const context = await writeContext(deps, session, projectId, parsed.command.apply)
        const batchId = newBatchId()
        const at = new Date().toISOString()
        const index = indexFromSnapshot(context.snapshot)
        // 第 5b 期:同一个项目按 `getProjectInfo().id` 判;网址 id 只认第 5 期 CLI 旧文件
        const identity = await readProjectIdentity(deps, session, projectId)
        const plan = planImport({
          current: context.library.doc,
          imported: file.doc,
          bindings: file.bindings ?? null,
          index,
          strategy: parsed.command.strategy,
          projectId: identity.projectId,
          projectUrlId: identity.projectUrlId,
          batchId,
          at,
        })
        const nextIndex =
          plan.bindings && plan.bindings.entries.length > 0
            ? setPendingBindings(index, plan.bindings.entries, at)
            : index
        const sync = parsed.command.sync
          ? await planImportSync({ deps, session, doc: plan.merged, index: nextIndex })
          : null
        const bindings = describeBindings(plan, file.bindings ?? null)
        const revisionBefore = documentRevision(context.library.doc)
        const changed =
          plan.libraryChanged ||
          (plan.bindings?.entries.length ?? 0) > 0 ||
          (sync?.canvas.length ?? 0) > 0

        const base = {
          ok: true,
          tool: "caliper",
          command: "import",
          projectId: identity.projectId,
          projectUrlId: identity.projectUrlId,
          sessionId: session.id,
          file: parsed.command.path,
          strategy: plan.strategy,
          library: {
            present: context.library.present,
            status: context.library.status,
            revisionBefore,
            revisionAfter: plan.libraryChanged ? revisionBefore + 1 : revisionBefore,
            added: plan.added,
            updated: plan.updated,
            removed: plan.removed,
          },
          bindings,
          warnings: [...file.warnings.map(issue => issue.code), ...identity.warnings],
          notes: [
            plan.bindings?.otherProject
              ? "Bindings were skipped: the file is from another project (or has no projectId). Only the library was imported."
              : "Bindings are written as pending entries; the Caliper panel merges them into the layers the next time it opens.",
            ...(parsed.command.sync ? ["--sync wrote canvas values for the layers the binding index can see."] : []),
          ],
          ...(sync ? { sync: syncBody(sync) } : {}),
        }

        if (!parsed.command.apply) {
          return { body: { ...base, mode: changed ? "dry-run" : "no-changes", batchId: null }, exitCode: 0 }
        }
        if (!changed) {
          return { body: { ...base, mode: "no-changes", batchId: null }, exitCode: 0 }
        }
        const applied = await applyImport({
          deps,
          session,
          projectId,
          snapshot: context.snapshot,
          library: context.library,
          plan,
          batchId,
          at,
          index,
          sync,
        })
        return {
          body: {
            ...base,
            mode: "applied",
            batchId: applied.batchId,
            historyFile: applied.historyFile,
            pendingWritten: applied.pendingWritten,
            ...(applied.canvasFailures.length > 0 ? { canvasFailures: applied.canvasFailures } : {}),
            undoHint: `caliper undo ${applied.batchId} --apply`,
          },
          exitCode: 0,
        }
      }

      case "library-versions": {
        const payload = parseVersions(
          await deps.exec(session.id, buildVersionsScript({ versionId: null, limit: parsed.command.limit }))
        )
        if (payload.file === null) {
          throw new CliError(
            "LIBRARY_UNREADABLE",
            payload.errors[0] ?? "CaliperVariables.ts is not among the project's code files",
            "Create the library first (open the Caliper panel once or run `caliper status`), then retry the same command."
          )
        }
        return {
          body: {
            ok: true,
            tool: "caliper",
            command: "library versions",
            projectId,
            sessionId: session.id,
            file: payload.file,
            currentVersionId: payload.currentVersionId,
            totalVersions: payload.total,
            returned: payload.versions.length,
            versions: buildVersionList({
              versions: payload.versions,
              currentVersionId: payload.currentVersionId,
            }),
            warnings: payload.errors,
          },
          exitCode: 0,
        }
      }

      case "library-restore": {
        const snapshot = await snapshotFor(deps, session, [])
        const library = readLibrary(snapshot.document)
        assertWritable(library.status)
        const versionId = parsed.command.versionId
        const payload = parseVersions(await deps.exec(session.id, buildVersionsScript({ versionId, limit: 1 })))
        const raw = payload.versions.find(version => version.versionId === versionId)
        if (raw === undefined) {
          return {
            body: {
              ok: false,
              code: "VERSION_NOT_FOUND",
              message: `CaliperVariables.ts has no version ${versionId} (${payload.total} version(s) in this project).`,
              hint: "Run `caliper library versions` to see the ids.",
            },
            exitCode: 1,
          }
        }
        const restored = readRestorableVersion(raw.content, versionId)
        const index = parseBindingIndex(snapshot.index, APP_VERSION)
        const diff = planRestore({ current: library.doc, restored, index })
        const batchId = newBatchId()
        const at = new Date().toISOString()
        const plan = planImport({
          current: library.doc,
          imported: restored,
          bindings: null,
          index,
          strategy: "replace",
          projectId,
          projectUrlId: projectId,
          batchId,
          at,
        })
        const base = {
          ok: true,
          tool: "caliper",
          command: "library restore",
          projectId,
          sessionId: session.id,
          file: DOCUMENT_FILE,
          version: {
            versionId,
            createdAt: raw.createdAt,
            createdBy: raw.createdBy,
            variableCount: restored.variables.length,
            schema: restored.schema,
          },
          current: {
            revision: documentRevision(library.doc),
            variableCount: library.doc.variables.length,
            schema: library.doc.schema,
          },
          diff,
          requiresForce: diff.dangling.length > 0,
          warnings: payload.errors,
          canvasHint: "Canvas values are not synced. Run `caliper sync` or press Sync site in the Caliper panel.",
        }

        if (!parsed.command.apply) {
          return {
            body: { ...base, mode: plan.libraryChanged ? "dry-run" : "no-changes", batchId: null },
            exitCode: 0,
          }
        }
        if (!plan.libraryChanged) {
          return { body: { ...base, mode: "no-changes", batchId: null }, exitCode: 0 }
        }
        if (diff.dangling.length > 0 && !parsed.command.force) {
          return {
            body: {
              ...base,
              ok: false,
              code: "RESTORE_NEEDS_FORCE",
              mode: "rejected",
              batchId: null,
              message: `Restoring version ${versionId} would leave ${diff.dangling.length} variable(s) bound on the canvas but gone from the library: ${diff.dangling
                .map(item => `${item.name} (${item.variableId})`)
                .join(", ")}. Nothing was written.`,
              hint: "Re-run with --force if those bindings may dangle, or restore a version that still has them.",
            },
            exitCode: 1,
          }
        }

        const applied = await applyImport({
          deps,
          session,
          projectId,
          snapshot,
          library,
          plan,
          batchId,
          at,
          index,
          sync: null,
          operations: [
            `library restore ${versionId}`,
            ...(diff.removed.length > 0 ? [`remove ${diff.removed.map(item => item.id).join(" ")}`] : []),
            ...(diff.added.length > 0 ? [`add ${diff.added.map(item => item.id).join(" ")}`] : []),
          ],
        })
        return {
          body: {
            ...base,
            mode: "applied",
            batchId: applied.batchId,
            historyFile: applied.historyFile,
            undoHint: `caliper undo ${applied.batchId} --apply`,
          },
          exitCode: 0,
        }
      }
    }
  } catch (error) {
    return { body: toErrorBody(error), exitCode: 1 }
  }
}

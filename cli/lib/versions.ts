/**
 * B5:恢复库的旧版本 —— 读 Framer 代码文件自带的版本历史。
 *
 * 数据来源是 `CodeFile.getVersions()`(`@framer/plugin` 的 `CodeFileVersion`:
 * `id` / `name` / `createdAt` / `createdBy` / `getContent()`)。Caliper 自己的
 * 批次撤销只覆盖最近若干批;超出窗口、或库被别处改坏时,用这一条回到某版。
 *
 * 这一支只做三件事:
 * 1. `library versions` —— 只读列出历史;
 * 2. `library restore <versionId>` —— 试运行与当前库的差异(含悬空绑定);
 * 3. `--apply` 时不在这里自己造写入路径,交给 `import --strategy replace`
 * 的同一套(`planImport` + `applyImport`),所以恢复本身也是一个 Caliper
 * 批次,`caliper undo <batchId>` 能撤回。
 *
 * 版本内容是别人(包括过去的插件)写下的原文,一律按「不可信输入」处理:
 * 解析失败标 unreadable,不抛错、不中断列表。
 */

import type { BindingIndex } from "../../src/core/bindingIndex.ts"
import { changedVariables, type ChangedVariable } from "../../src/core/pendingChanges.ts"
import { valueReferencesVariable, type CaliperDocument } from "../../src/core/types.ts"
import { parse } from "../../src/storage/serialize.ts"
import { CliError } from "./errors.ts"
import { buildUsageIndex } from "./usage.ts"

/** 版本列表脚本输出前的固定标记 —— 和快照 / 项目信息的标记互不抢解析 */
export const VERSIONS_MARKER = "CALIPER_VERSIONS:"

/** 默认列多少版:`library versions` 不带 --limit 时 */
export const DEFAULT_VERSION_LIMIT = 20
/** 一次最多列多少版(每版都要 getContent,给个上限,免得一口气拉几百版) */
export const MAX_VERSION_LIMIT = 200

export interface RawVersion {
  versionId: string
  name: string | null
  createdAt: string
  /** 只要名字;邮箱不解析、不输出 */
  createdBy: string | null
  content: string | null
  error: string | null
}

export interface VersionsPayload {
  /** 找到的文件名;null = 项目里没有 CaliperVariables.ts */
  file: string | null
  /** 当前版本的 id(`CodeFile.versionId`),用来标出「这一版就是现役」 */
  currentVersionId: string | null
  /** 历史里一共几版(不受 --limit 影响) */
  total: number
  versions: RawVersion[]
  errors: string[]
}

export interface VersionsScriptInput {
  /** null = 取最新的 limit 版;非 null = 只取这一版 */
  versionId: string | null
  limit: number
}

/**
 * 生成一段只读脚本:找 `CaliperVariables.ts` → `getVersions()` → 按需 `getContent()`。
 *
 * `createdBy` 只取 `name`:邮箱等其它字段既不读出来,也不进 JSON ——
 * 报告的每一行都会被贴进对话和文档。
 */
export function buildVersionsScript(input: VersionsScriptInput): string {
  return `const targetId = ${JSON.stringify(input.versionId)}
const limit = ${input.limit}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
const out = { file: null, currentVersionId: null, total: 0, versions: [], errors: [] }
try {
  const files = await framer.getCodeFiles()
  const file = files.find(function (candidate) { return candidate.name === "CaliperVariables.ts" }) || null
  if (file === null) {
    out.errors.push("CaliperVariables.ts is not among the code files")
  } else {
    out.file = file.name
    out.currentVersionId = typeof file.versionId === "string" ? file.versionId : null
    let versions = []
    try {
      versions = await file.getVersions()
    } catch (e) {
      out.errors.push("getVersions failed: " + describeError(e))
    }
    out.total = Array.isArray(versions) ? versions.length : 0
    const selected = targetId === null
      ? versions.slice(0, limit)
      : versions.filter(function (version) { return version.id === targetId })
    for (const version of selected) {
      const record = { versionId: version.id, name: null, createdAt: null, createdBy: null, content: null, error: null }
      try {
        record.name = typeof version.name === "string" ? version.name : null
        record.createdAt = typeof version.createdAt === "string" ? version.createdAt : null
        const user = version.createdBy
        record.createdBy = user && typeof user.name === "string" ? user.name : null
      } catch (e) {
        record.error = describeError(e)
      }
      try {
        const content = await version.getContent()
        record.content = typeof content === "string" ? content : null
        if (record.content === null) record.error = record.error || "getContent returned no text"
      } catch (e) {
        record.error = record.error || describeError(e)
      }
      out.versions.push(record)
    }
  }
} catch (e) {
  out.errors.push(describeError(e))
}
console.log(${JSON.stringify(VERSIONS_MARKER)} + JSON.stringify(out))
`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function badOutput(detail: string, stdout: string): CliError {
  const preview = stdout.trim().slice(-400)
  return new CliError(
    "BAD_EXEC_OUTPUT",
    `Unexpected Framer exec output while reading code file versions: ${detail}`,
    preview.length > 0 ? `Last output was: ${preview}` : "The Framer exec call returned nothing."
  )
}

/** 从 exec 的 stdout 里取出最后一个标记行并校验形状 */
export function parseVersions(stdout: string): VersionsPayload {
  const line = stdout
    .split(/\r?\n/)
    .filter(candidate => candidate.startsWith(VERSIONS_MARKER))
    .pop()
  if (line === undefined) throw badOutput("the CALIPER_VERSIONS marker is missing", stdout)

  let raw: unknown
  try {
    raw = JSON.parse(line.slice(VERSIONS_MARKER.length))
  } catch {
    throw badOutput("the marked payload is not valid JSON", stdout)
  }
  if (!isRecord(raw)) throw badOutput("the marked payload is not an object", stdout)

  const file = raw.file
  if (file !== null && typeof file !== "string") throw badOutput("file is neither a string nor null", stdout)
  const currentVersionId = raw.currentVersionId
  if (currentVersionId !== null && typeof currentVersionId !== "string") {
    throw badOutput("currentVersionId is neither a string nor null", stdout)
  }
  const total = typeof raw.total === "number" && Number.isFinite(raw.total) ? raw.total : 0
  if (!Array.isArray(raw.versions)) throw badOutput("versions is not an array", stdout)

  const versions: RawVersion[] = []
  for (const entry of raw.versions) {
    if (!isRecord(entry)) continue
    if (typeof entry.versionId !== "string" || entry.versionId.length === 0) continue
    versions.push({
      versionId: entry.versionId,
      name: typeof entry.name === "string" ? entry.name : null,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
      createdBy: typeof entry.createdBy === "string" ? entry.createdBy : null,
      content: typeof entry.content === "string" ? entry.content : null,
      error: typeof entry.error === "string" ? entry.error : null,
    })
  }

  const errors = Array.isArray(raw.errors)
    ? raw.errors.filter((message): message is string => typeof message === "string")
    : []

  return { file, currentVersionId, total, versions, errors }
}

// ─────────────────────────────────────────────────────────────
// 列表
// ─────────────────────────────────────────────────────────────

export interface LibraryVersionEntry {
  versionId: string
  createdAt: string
  createdBy: string | null
  /** 解析不出这一版就是 null(以及 status = unreadable),列表照样返回 */
  variableCount: number | null
  schema: number | null
  status: "ok" | "unreadable"
  /** 这一版就是现役版本(和 `CodeFile.versionId` 相同) */
  current: boolean
}

/**
 * 把 exec 回来的每一版内容解析成摘要。
 *
 * `parse()` 不抛错,所以一版坏内容只影响它自己那一行 —— 剩下的照常列出。
 */
export function buildVersionList(input: {
  versions: readonly RawVersion[]
  currentVersionId: string | null
}): LibraryVersionEntry[] {
  return input.versions.map(version => {
    const parsed = version.content === null ? null : parse(version.content)
    const readable = parsed !== null && parsed.status !== "corrupt" && parsed.status !== "empty"
    return {
      versionId: version.versionId,
      createdAt: version.createdAt,
      createdBy: version.createdBy,
      variableCount: readable ? parsed.doc.variables.length : null,
      schema: readable ? parsed.doc.schema : null,
      status: readable ? "ok" : "unreadable",
      current: input.currentVersionId !== null && version.versionId === input.currentVersionId,
    }
  })
}

// ─────────────────────────────────────────────────────────────
// 恢复:校验与差异
// ─────────────────────────────────────────────────────────────

export interface VersionSummary {
  versionId: string
  createdAt: string
  createdBy: string | null
  variableCount: number
  schema: number
}

export interface LibraryChangeEntry {
  id: string
  name: string
}

export interface RestoreRename {
  id: string
  from: string
  to: string
}

/** 恢复后仍然指着「已不存在的 variable」的绑定 —— 和 variables delete 同一口径 */
export interface DanglingVariable {
  variableId: string
  name: string
  /** 绑定索引里还指着它的图层槽位 */
  bindings: { nodeId: string; property: string; slot: string }[]
  /** 恢复后的库里仍引用它的 variable */
  referencedBy: { id: string; name: string }[]
}

export interface RestoreDiff {
  /** 值 / 分类变了 —— 与面板「待同步」同一份 `changedVariables` */
  changed: ChangedVariable[]
  added: LibraryChangeEntry[]
  removed: LibraryChangeEntry[]
  renamed: RestoreRename[]
  dangling: DanglingVariable[]
}

/**
 * 读一版内容并按恢复规则校验:能恢复就返回文档,不能就抛 LIBRARY_UNREADABLE。
 *
 * 列表和恢复都从这里过一道 —— 拒绝的理由只写一次,输出和写入不会各判一套。
 */
export function readRestorableVersion(content: string | null, versionId: string): CaliperDocument {
  const parsed = parse(content ?? "")
  assertRestorable({ status: parsed.status, versionId })
  return parsed.doc
}

function referrersOf(doc: CaliperDocument, variableId: string): { id: string; name: string }[] {
  return doc.variables
    .filter(
      variable =>
        variable.id !== variableId &&
        Object.values(variable.values).some(value => valueReferencesVariable(value, variableId))
    )
    .map(variable => ({ id: variable.id, name: variable.name }))
}

/**
 * 试运行:这一版和当前库差在哪、哪些绑定会悬空。
 *
 * 悬空的判定和 `variables delete` 的引用检查同一口径:
 * 绑定索引里还在用的槽位 + 恢复后的库里仍引用它的 variable。
 */
export function planRestore(input: {
  current: CaliperDocument
  restored: CaliperDocument
  index: BindingIndex
}): RestoreDiff {
  const currentById = new Map(input.current.variables.map(variable => [variable.id, variable]))
  const restoredById = new Map(input.restored.variables.map(variable => [variable.id, variable]))

  const added = input.restored.variables
    .filter(variable => !currentById.has(variable.id))
    .map(variable => ({ id: variable.id, name: variable.name }))
    .sort((a, b) => a.id.localeCompare(b.id))
  const removed = input.current.variables
    .filter(variable => !restoredById.has(variable.id))
    .map(variable => ({ id: variable.id, name: variable.name }))
    .sort((a, b) => a.id.localeCompare(b.id))
  const renamed: RestoreRename[] = []
  for (const variable of input.restored.variables) {
    const existing = currentById.get(variable.id)
    if (existing === undefined || existing.name === variable.name) continue
    renamed.push({ id: variable.id, from: existing.name, to: variable.name })
  }
  renamed.sort((a, b) => a.id.localeCompare(b.id))

  // 绑定索引不随恢复变动 —— 用恢复后的库算「谁还被引用」,用索引算「谁还被绑着」
  const usage = buildUsageIndex(input.restored, input.index)
  const dangling: DanglingVariable[] = []
  for (const variable of input.current.variables) {
    if (restoredById.has(variable.id)) continue
    const bindings = usage.uses.get(variable.id) ?? []
    const referencedBy = referrersOf(input.restored, variable.id)
    if (bindings.length === 0 && referencedBy.length === 0) continue
    dangling.push({ variableId: variable.id, name: variable.name, bindings, referencedBy })
  }
  dangling.sort((a, b) => a.variableId.localeCompare(b.variableId))

  return {
    changed: changedVariables(input.current, input.restored) ?? [],
    added,
    removed,
    renamed,
    dangling,
  }
}

/**
 * 这一版能不能恢复。
 *
 * 拒绝 corrupt / empty(内容读不出或为空 —— 恢复等于把库清空)和
 * newer-schema(比当前代码新 —— 写回去会擦掉读不懂的字段)。
 * older-schema 允许:老文件没有需要保护的新字段,写回时按内容重算 schema。
 */
export function assertRestorable(parsed: { status: string; versionId: string }): void {
  if (parsed.status === "ok" || parsed.status === "older-schema") return
  const reason =
    parsed.status === "newer-schema"
      ? "it was written by a newer Caliper schema, so restoring it would drop fields this build does not understand"
      : parsed.status === "empty"
        ? "it has no readable content, so restoring it would empty the library"
        : "it does not parse as a Caliper library"
  throw new CliError(
    "LIBRARY_UNREADABLE",
    `Version ${parsed.versionId} of CaliperVariables.ts cannot be restored: ${reason}. Nothing was written.`,
    parsed.status === "newer-schema"
      ? "Update Caliper (or export / import by hand) instead of restoring this version."
      : "Pick another version with `caliper library versions`, or copy the file content out of Framer's version history by hand."
  )
}

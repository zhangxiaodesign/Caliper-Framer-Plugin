/**
 * 导入 / 导出。
 *
 * 导出的是**项目级文档**(断点 + variable + 预设),第 5 期起再加一个绑定分区 ——
 * 绑定是「这个图层用哪个 variable」,只在**同一个项目**里有意义(节点 id 不同),
 * 所以文件里记下导出时的 projectId,导入到别的项目时只还原库。
 *
 * 纯函数,不碰 framer —— 格式兼容性是最容易出「存量文件打不开」的地方,必须能测。
 */

import {
  NAME_MAX,
  SCHEMA_VERSION,
  SCHEMA_VERSION_MAX,
  documentSchema,
  emptyDocument,
  isVariableBinding,
  type CaliperDocument,
  type RetiredEntry,
  type ScaleRule,
} from "../core/types.ts"
import {
  overlayPendingBindings,
  pendingForNode,
  type BindingIndex,
  type PendingBinding,
} from "../core/bindingIndex.ts"
import { SLOTS, type FusedProperty } from "../core/cssValue.ts"
import { isValidPresetId, isValidVariableId } from "../core/idgen.ts"
import { decodeBindingsCompact } from "../core/nodeDataCodec.ts"
import type { StorageIssue } from "./serialize.ts"
import { isRecord, isScaleRule, isVariableList } from "./validate.ts"

/** 文件里的一个绑定:哪个图层的哪个属性分量用哪个 variable */
export interface PortableBindingEntry {
  nodeId: string
  property: string
  slot: string
  variableId: string
}

/** 绑定分区 —— 和库分区并列,导入方可以整段忽略 */
export interface PortableBindings {
  /** 导出时账本是否来自一次全站扫描(fullScanAt 有值);false = 可能不全 */
  indexComplete: boolean
  entries: PortableBindingEntry[]
}

/** 导出文件的外层信封 —— 比裸文档多带来源信息,便于排查 */
export interface PortableFile {
  format: "caliper"
  schema: number
  exportedAt: string
  document: CaliperDocument
  /**
   * 导出时所在项目 —— 第 5b 期统一用 `framer.getProjectInfo().id`;
   * 缺省 = 旧版本文件或调用方没给
   */
  projectId?: string
  /**
   * 导出时网址里的项目 id。
   * 第 5b 期起只作辅助:判断「同一个项目」时会认它,但新文件一律写上面的 projectId。
   */
  projectUrlId?: string
  /** 第 5 期:绑定分区。旧版本插件按未知字段忽略它,照样能打开文件 */
  bindings?: PortableBindings
}

export const FILE_FORMAT = "caliper" as const

/**
 * 改名前(TokenFlow 时期)导出的文件用的 format 标记。
 *
 * 导出的 JSON 会被用户存到项目外面,改名不能让它们变成打不开的废文件 ——
 * 读的时候一并认,写的时候只写新的。
 */
const LEGACY_FILE_FORMATS = ["TokenFlow"] as const

function isKnownFormat(format: unknown): boolean {
  return format === FILE_FORMAT || (LEGACY_FILE_FORMATS as readonly unknown[]).includes(format)
}

export interface ExportExtras {
  /** 导出时所在项目(面板 / CLI 都传;拿不到就传 null) */
  projectId?: string | null
  /** 导出时网址里的项目 id(只有 CLI 有;面板传 null / 不传) */
  projectUrlId?: string | null
  /** 绑定分区;undefined = 这次不导出绑定(--no-bindings / 只读恢复) */
  bindings?: PortableBindings
}

export function exportToJson(doc: CaliperDocument, now: string, extras: ExportExtras = {}): string {
  const file: PortableFile = {
    format: FILE_FORMAT,
    // 第 3a 期:按内容定版本 —— 纯数字文档导出的文件仍是 4
    schema: documentSchema(doc),
    exportedAt: now,
    document: { ...withoutRevision(doc), schema: documentSchema(doc) },
    ...(typeof extras.projectId === "string" && extras.projectId.length > 0
      ? { projectId: extras.projectId }
      : {}),
    ...(typeof extras.projectUrlId === "string" && extras.projectUrlId.length > 0
      ? { projectUrlId: extras.projectUrlId }
      : {}),
    ...(extras.bindings ? { bindings: extras.bindings } : {}),
  }
  return JSON.stringify(file, null, 2)
}

/**
 * 账本 → 文件里的绑定分区。
 *
 * 只取派生索引的节点条目,**不含待合流条目**(它们还没合进图层,不是当前状态)。
 * 只收 variable 绑定 —— 数值字面量不是「哪个图层用哪个 variable」。
 * 节点按 id 排序,文件内容才稳定、可逐字节比较。
 */
export function bindingsFromIndex(index: BindingIndex): PortableBindings {
  const entries: PortableBindingEntry[] = []
  for (const nodeId of Object.keys(index.nodes).sort()) {
    for (const binding of decodeBindingsCompact(index.nodes[nodeId])) {
      if (!isVariableBinding(binding)) continue
      entries.push({
        nodeId,
        property: binding.property,
        slot: binding.slot as string,
        variableId: binding.variable,
      })
    }
  }
  return { indexComplete: index.fullScanAt !== null, entries }
}

/** 文件里的绑定分区(校验过形状的) */
export interface ImportedBindings {
  /** 导出时所在项目;null = 文件没带 */
  projectId: string | null
  indexComplete: boolean
  entries: PortableBindingEntry[]
  /** 形状不合格(缺 id / 属性或分量不存在)被跳过的条数 */
  malformed: number
}

function validPropertySlot(property: unknown, slot: unknown): boolean {
  if (typeof property !== "string" || !(property in SLOTS)) return false
  if (typeof slot !== "string") return false
  return (SLOTS[property as FusedProperty] as readonly string[]).includes(slot)
}

/** 逐条校验绑定分区;坏的跳过并计数,不让整份文件失败 */
function readBindings(raw: unknown, projectId: string | null): ImportedBindings | null {
  if (raw === undefined) return null
  if (raw === null) return null
  const envelope = isRecord(raw) ? raw : {}
  const entries: PortableBindingEntry[] = []
  let malformed = isRecord(raw) ? 0 : 1
  const rawEntries = isRecord(raw) && Array.isArray(raw.entries) ? raw.entries : []
  if (isRecord(raw) && !Array.isArray(raw.entries) && raw.entries !== undefined) malformed++
  const seen = new Set<string>()
  for (const item of rawEntries) {
    if (
      !isRecord(item) ||
      typeof item.nodeId !== "string" ||
      item.nodeId.length === 0 ||
      !validPropertySlot(item.property, item.slot) ||
      !isValidVariableId(item.variableId)
    ) {
      malformed++
      continue
    }
    const key = `${item.nodeId}\u0000${item.property}\u0000${item.slot}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({
      nodeId: item.nodeId,
      property: item.property as string,
      slot: item.slot as string,
      variableId: item.variableId,
    })
  }
  return {
    projectId,
    indexComplete: envelope.indexComplete === true,
    entries,
    malformed,
  }
}

/**
 * 第 2 期:并发版本号不跟着 Export / Import 走。
 *
 * 它描述的是「这个项目里这个文件被写过几次」,搬到别的项目 / 从别的项目导入
 * 都没有比较基础 —— 带上只会让导入方误以为自己的文件被外部改过。
 */
function withoutRevision(doc: CaliperDocument): CaliperDocument {
  const portable: CaliperDocument = { ...doc }
  delete portable.revision
  return portable
}

export interface ImportResult {
  doc: CaliperDocument | null
  /** 读不出来时给人看的原因 */
  error: StorageIssue | null
  warnings: StorageIssue[]
  /** 文件里的绑定分区;没有 / 读不出来为 null(旧文件不会有) */
  bindings?: ImportedBindings | null
}

/**
 * 解析导入的文件。
 *
 * 宽进严出:能认的都认(包括直接丢一个裸 document 进来),认不出就明确报错,
 * **绝不返回半个文档** —— 半个文档合并进去会悄悄毁掉现有的库。
 */
export function importFromJson(text: string): ImportResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return {
      doc: null,
      error: { code: "err.badJson", vars: { detail: e instanceof Error ? e.message : String(e) } },
      warnings: [],
    }
  }

  if (typeof raw !== "object" || raw === null) {
    return { doc: null, error: { code: "err.notObject" }, warnings: [] }
  }

  const warnings: StorageIssue[] = []
  const envelope = raw as Partial<PortableFile>

  // 也接受直接丢进来的裸文档
  const source =
    isKnownFormat(envelope.format) && envelope.document
      ? envelope.document
      : (raw as Partial<CaliperDocument>)

  if (envelope.format !== undefined && !isKnownFormat(envelope.format)) {
    return {
      doc: null,
      error: { code: "err.notCaliperFile", vars: { format: String(envelope.format) } },
      warnings,
    }
  }

  if (!Array.isArray(source.variables)) {
    return { doc: null, error: { code: "err.noVariables" }, warnings }
  }

  // fail closed:逐项校验。malformed entry(如 [null] / 缺 values 的壳)会让
  // mergeDocument 读 `t.id` 抛 TypeError、或把坏数据 Replace 落盘。宁可整份拒绝。
  if (!isVariableList(source.variables)) {
    return { doc: null, error: { code: "err.malformedVariables" }, warnings }
  }

  // 导入照常携带 id,但必须校验格式 —— 不是短码 id 的文件不是当前版本
  // Caliper 导出的,整份拒绝,不要把它的一半合并进现有库。
  const invalidId =
    source.variables.some(v => !isValidVariableId(v.id)) ||
    (Array.isArray(source.presets) &&
      source.presets.some(p => !isRecord(p) || !isValidPresetId(p.id)))
  if (invalidId) {
    return { doc: null, error: { code: "err.badIdFormat" }, warnings }
  }

  // 名字超长(> NAME_MAX 字符)的条目整份拒绝,和手动输入同一上限。
  const tooLong =
    source.variables.some(v => v.name.length > NAME_MAX) ||
    (Array.isArray(source.presets) &&
      source.presets.some(p => isRecord(p) && typeof p.name === "string" && p.name.length > NAME_MAX))
  if (tooLong) {
    return { doc: null, error: { code: "err.nameTooLong", vars: { max: NAME_MAX } }, warnings }
  }

  const schema = typeof envelope.schema === "number" ? envelope.schema : SCHEMA_VERSION
  if (schema > SCHEMA_VERSION_MAX) {
    warnings.push({
      code: "err.newerSchema",
      vars: { found: schema, known: SCHEMA_VERSION_MAX },
    })
  }

  const doc: CaliperDocument = {
    ...emptyDocument(),
    breakpoints: Array.isArray(source.breakpoints) ? source.breakpoints : [],
    variables: source.variables,
    presets: Array.isArray(source.presets) ? source.presets : [],
    // / 退休名单跟着导入走 —— 防「导出清空后在同项目里重建同名」的暗雷
    ...readRetired(source.retired),
    // 第 3a 期:刻度规则跟着导入走;形状不对时当没有并明确警告
    ...readScale(source.scale, warnings),
    // 第 2 期:revision 刻意不读 —— 导入的是一份词汇表,不是这个文件的写入历史。
  }
  // 导入的内容里有新形状 → 内存里也按 5 记;全是数字 → 4
  doc.schema = documentSchema(doc)

  if (!Array.isArray(source.breakpoints)) warnings.push({ code: "err.noBreakpointsInFile" })
  if (!Array.isArray(source.presets)) warnings.push({ code: "err.noPresetsInFile" })

  // 第 5 期:绑定分区只校验形状;variable 在不在导入后的库里,要等合并完才知道
  const projectId =
    typeof envelope.projectId === "string" && envelope.projectId.length > 0
      ? envelope.projectId
      : null

  return { doc, error: null, warnings, bindings: readBindings(envelope.bindings, projectId) }
}

const RETIRED_CATEGORIES = ["spacing", "radius", "layout", "position", "sticky", "size", "preset"]

/** 刻度规则形状不对时当没有,并明确警告(和 serialize.readScale 同一语义) */
function readScale(raw: unknown, warnings: StorageIssue[]): { scale?: ScaleRule } {
  if (raw === undefined) return {}
  if (isScaleRule(raw)) return { scale: raw }
  warnings.push({ code: "err.missingField", vars: { field: "scale" } })
  return {}
}

function readRetired(raw: unknown): { retired: RetiredEntry[] } {
  if (!Array.isArray(raw)) return { retired: [] }
  const retired = raw.filter(
    (entry): entry is RetiredEntry =>
      isRecord(entry) &&
      typeof entry.id === "string" &&
      entry.id.length > 0 &&
      typeof entry.name === "string" &&
      typeof entry.category === "string" &&
      RETIRED_CATEGORIES.includes(entry.category)
  )
  return { retired }
}

export type MergeStrategy = "replace" | "merge"

export interface MergeResult {
  doc: CaliperDocument
  added: number
  updated: number
  skipped: number
}

/**
 * 把导入的文档并进现有文档。
 *
 * `replace` 整个换掉;`merge` 按 id 对齐 —— 同 id 覆盖,新 id 追加,
 * 现有库里有而文件里没有的**保留**(导入不该删东西)。
 */
export function mergeDocument(
  current: CaliperDocument,
  incoming: CaliperDocument,
  strategy: MergeStrategy
): MergeResult {
  if (strategy === "replace") {
    // 第 2 期:导入不带 revision —— 落盘时由写前比对重新编号。
    // 第 3a 期:schema 按合并后的内容定,纯数字导入仍是 4。
    const replaced = withoutRevision(incoming)
    return {
      doc: { ...replaced, schema: documentSchema(replaced) },
      added: incoming.variables.length,
      updated: 0,
      skipped: 0,
    }
  }

  const variables = [...current.variables]
  let added = 0
  let updated = 0

  for (const variable of incoming.variables) {
    const index = variables.findIndex(t => t.id === variable.id)
    if (index >= 0) {
      variables[index] = variable
      updated++
    } else {
      variables.push(variable)
      added++
    }
  }

  const presets = [...current.presets]
  for (const preset of incoming.presets) {
    const index = presets.findIndex(p => p.id === preset.id)
    if (index >= 0) presets[index] = preset
    else presets.push(preset)
  }

  // 断点只在当前项目还没有时才采用 —— 断点是跟着项目走的,
  // 拿别的项目的断点覆盖掉本项目的,绑定会大面积解析不出值
  const breakpoints = current.breakpoints.length > 0 ? current.breakpoints : incoming.breakpoints
  const skipped = current.breakpoints.length > 0 ? incoming.breakpoints.length : 0

  // / 退休名单并集(按 id 去重)—— 任何一边删过的 id 都不许在新合并结果里复活
  const retiredById = new Map<string, RetiredEntry>()
  for (const entry of [...(current.retired ?? []), ...(incoming.retired ?? [])]) {
    retiredById.set(entry.id, entry)
  }
  const retired = [...retiredById.values()]

  // 第 3a 期:scale 是普通字段 —— 导入带规则、现有也带规则时,以导入的为准
  // (和 variables 的「同 id 覆盖」一致);任一边有就算有。
  const scale = incoming.scale ?? current.scale
  const merged: CaliperDocument = {
    schema: SCHEMA_VERSION,
    breakpoints,
    variables,
    presets,
    retired,
    ...(scale === undefined ? {} : { scale }),
  }
  merged.schema = documentSchema(merged)

  return {
    doc: merged,
    added,
    updated,
    skipped,
  }
}

// ─────────────────────────────────────────────────────────────
// 绑定分区的导入计划
// ─────────────────────────────────────────────────────────────

export type BindingSkipReason = "other-project" | "variable-not-in-library"

export interface BindingSkip {
  nodeId: string
  property: string
  slot: string
  variableId: string
  reason: BindingSkipReason
}

export interface BindingImportPlan {
  /** 要写成待合流条目的(和当前不同、variable 在库里) */
  entries: PendingBinding[]
  /** 列出供试运行 / 报告:新增(当前位置没有绑定)与改变(换了一个 variable) */
  added: PortableBindingEntry[]
  changed: PortableBindingEntry[]
  /** 和当前完全相同,不写 */
  unchanged: number
  skipped: BindingSkip[]
  /** 文件里的绑定来自别的项目(或文件没带 projectId)—— 一条都不写 */
  otherProject: boolean
}

/** 索引里这个分量**当前**指向的 variable:待合流 > 节点条目(规格规则 1) */
function currentVariableAt(index: BindingIndex, nodeId: string, property: string, slot: string): string | null {
  const overlaid = overlayPendingBindings(
    decodeBindingsCompact(index.nodes[nodeId]),
    pendingForNode(index, nodeId)
  ).bindings
  const found = overlaid.find(binding => binding.property === property && binding.slot === slot)
  return found && isVariableBinding(found) ? found.variable : null
}

/**
 * 绑定分区 → 待合流条目。
 *
 * 规则:
 * · 文件里的 projectId 等于当前 `getProjectInfo().id` → 同一个项目;
 * · 否则等于当前网址 id→ 同一个项目;
 * · 都不等 / 缺失 → 全部跳过,库照常导入;
 * · variable 不在导入后的库里 → 跳过并计数;
 * · 和当前相同的条目不写;
 * · 其余写成待合流条目,baseline 取索引里该分量原来的 variable。
 * 纯函数:面板和 CLI 走同一份规则。
 */
export function planBindingImport(input: {
  imported: ImportedBindings
  /** 当前项目 id(`getProjectInfo().id`);拿不到传 null(按不同项目处理) */
  projectId: string | null
  /** 当前网址 id */
  projectUrlId?: string | null
  /** 合并后的库 —— variable 存在性按它判断 */
  doc: CaliperDocument
  index: BindingIndex
  batchId: string
  at: string
}): BindingImportPlan {
  const { imported, index } = input
  const currentIds = [input.projectId, input.projectUrlId ?? null].filter(
    (id): id is string => typeof id === "string" && id.length > 0
  )
  const otherProject =
    imported.projectId === null || currentIds.length === 0 || !currentIds.includes(imported.projectId)

  const plan: BindingImportPlan = {
    entries: [],
    added: [],
    changed: [],
    unchanged: 0,
    skipped: [],
    otherProject,
  }

  for (const entry of imported.entries) {
    if (otherProject) {
      plan.skipped.push({ ...entry, reason: "other-project" })
      continue
    }
    if (!input.doc.variables.some(variable => variable.id === entry.variableId)) {
      plan.skipped.push({ ...entry, reason: "variable-not-in-library" })
      continue
    }
    const current = currentVariableAt(index, entry.nodeId, entry.property, entry.slot)
    if (current === entry.variableId) {
      plan.unchanged++
      continue
    }
    if (current === null) plan.added.push(entry)
    else plan.changed.push(entry)
    plan.entries.push({
      nodeId: entry.nodeId,
      property: entry.property as FusedProperty,
      slot: entry.slot,
      variable: entry.variableId,
      batchId: input.batchId,
      at: input.at,
      // 4a 的基线:写之前索引里这个分量绑的是什么
      baseline: indexVariableAt(index, entry.nodeId, entry.property, entry.slot),
    })
  }

  return plan
}

/** 索引节点条目里这个分量原本绑的 variable(基线)—— 和 CLI bind 同一口径 */
export function indexVariableAt(
  index: BindingIndex,
  nodeId: string,
  property: string,
  slot: string
): string | null {
  const found = decodeBindingsCompact(index.nodes[nodeId]).find(
    binding => binding.property === property && binding.slot === slot
  )
  return found && isVariableBinding(found) ? found.variable : null
}

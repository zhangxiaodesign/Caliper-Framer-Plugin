/**
 * 第 6 期:批次留底 —— 面板与 CLI 共用的纯函数模块。
 *
 * 第 3b / 3c 期的格式原来只在 `cli/lib/history.ts`;面板也要写同一份历史
 * (`CaliperHistory.ts`,规格-Agent接口 之三 第 3 条),所以挪到 `src/core/`,
 * CLI 改为引用这里,行为与测试不变。
 *
 * 记录只覆盖这一批真正改过的 variable / 绑定,不是整库快照 ——
 * 撤销只恢复这些,之后被别人改过的跳过(见 undoPlan.ts)。
 */

import type { BindingIndex, PendingBinding } from "./bindingIndex.ts"
import {
  CONTROL_PROPERTY,
  decodeControlBindingsCompact,
} from "./controlBinding.ts"
import { decodeBindingsCompact } from "./nodeDataCodec.ts"
import { readOffpageConfirmation, type OffpageConfirmation } from "./offpageHistory.ts"
import type {
  CaliperDocument,
  DesignVariable,
  ScaleRule,
  VariableCategory,
  VariableValue,
} from "./types.ts"
import { STORAGE_KEYS, isExprValue, isVariableBinding, isVariableValue } from "./types.ts"
import { sameExprValue } from "./expression.ts"

export const HISTORY_VERSION = 1

/** 项目里代码文件的名字 —— CLI 和插件写的是同一个文件 */
export const HISTORY_FILE = "CaliperHistory.ts"
/** 控件批次的撤销历史 —— 独立文件，旧版 CLI / 面板不会重写它 */
export const CONTROL_HISTORY_FILE = STORAGE_KEYS.controlHistoryFile

/**
 * 历史文件读不懂时的错误。
 *
 * core 不能依赖 CLI 的 CliError,所以这里只带一个 `code`;CLI 的
 * `history.ts` 会把它包成 CliError(保留原来的错误码与测试)。
 */
export class HistoryError extends Error {
  readonly code = "HISTORY_INVALID"
  constructor(message: string) {
    super(message)
    this.name = "HistoryError"
  }
}

export interface VariableSnapshot {
  name: string
  category: VariableCategory
  values: Record<string, VariableValue>
}

/**
 * 一条绑定改动。
 *
 * `beforePending` 是这条改动**盖掉的**上一条待合流条目(可能来自更早的 CLI 批次)——
 * 撤销时原样恢复它,而不是简单删掉自己的条目。
 */
export interface BindingSnapshot {
  nodeId: string
  property: string
  slot: string
  /** 写这一批之前,节点/索引里的 variable(没有为 null) */
  beforeVariable: string | null
  /** 这一批写入的 variable(墓碑为 null) */
  afterVariable: string | null
  /** 被盖掉的上一条待合流条目(没有为 null) */
  beforePending: PendingBinding | null
  /** 这一批写入的待合流条目(撤销时按它认领);画布专用条目(如 sync)为 null */
  afterPending: PendingBinding | null
  /**
   * 第 4a 期:这一条只有画布改动,没有待合流条目(如 `caliper sync`)。
   * 撤销时直接按画布值比较恢复,不碰账本。
   */
  canvasOnly?: boolean
  /**
   * 第 4c 期:这一条写的是组件 / 模板 / 其它页里的图层,画布要走 MCP 程序,
   * 不能由 CLI 直接 exec 插件 API。撤销时据此生成反向程序。
   */
  offpage?: boolean
  /**
   * 第 6 期:面板直接写节点 / 画布记下的条目(没有待合流条目)。
   * 撤销时按现值比较后直接写回,不依赖账本。
   */
  panel?: boolean
  /**
   * 控件专用：写这一条时实际读到的控件类型。
   *
   * 复核 S6：撤销不能靠字符串猜 number / padding（科学计数法会猜错）；旧历史没有
   * 这个字段时，调用方应按「信息不足」处理，不猜。
   */
  controlType?: "number" | "padding"
  /** 写之前的画布原值(融合属性整串) */
  canvasBefore: string | null
  /** 写之后的画布原值;null = 这一批没写画布 */
  canvasAfter: string | null
  /**
   * 锚点专用:这条边写之前是**继承主图层**的(副本自己没有覆盖值)。
   * 撤销时写回继承,而不是把继承来的数字写成显式 pin(BRIEF 4)。
   */
  anchorInherited?: boolean
  /**
   * 组件实例控件副本专用：写之前这个副本的控件值与主图层相同。
   * **同值不能证明继承** —— 只是用来提示「撤销恢复同值后，副本可能仍带显式覆盖」；
   * Framer API 不能删除副本覆盖（见 STORAGE.md）。
   */
  controlSameAsMain?: boolean
}

export interface BatchRecord {
  version: number
  batchId: string
  projectId: string
  createdAt: string
  kind: "apply" | "undo"
  /** undo 批次:还原的是哪一批 */
  undoes: string | null
  revisionBefore: number
  revisionAfter: number
  /** 改动前;null = 这一批新建的 variable */
  before: Record<string, VariableSnapshot | null>
  /** 改动后;null = 这一批删掉的 variable */
  after: Record<string, VariableSnapshot | null>
  operations: string[]
  /** 刻度规则:undefined = 这一批没动它;null = 这一批之前/之后没有规则 */
  scaleBefore?: ScaleRule | null
  scaleAfter?: ScaleRule | null
  /** 第 3c 期:这一批改过的绑定(没有绑定操作时不写这个键) */
  bindings?: BindingSnapshot[]
  /** 第 4c 期:MCP 程序跑完后的回报(未 confirm 的批次没有这个键) */
  offpage?: OffpageConfirmation
  /** 第 6 期:这一批是谁写的;旧文件没有这个键,按 CLI 处理 */
  source?: "panel" | "cli"
  /**
   * 复核 F7:跨文件批次在两份历史都写成功、全部动作完成后才标完整。
   * 缺省 = 完整（旧历史 / 单文件批次）；true = 只有半边或中途失败，Undo 必须跳过。
   */
  incomplete?: boolean
}

/** `CaliperHistory.ts` 的形状 */
export interface ProjectHistory {
  schemaVersion: number
  updatedAt: string | null
  /** 旧的在前;读取一律用 findBatch,不依赖顺序 */
  batches: BatchRecord[]
}

/** 保留上限:最近 50 批,或 300 KB 以内 —— 超出先删最旧的 */
export const HISTORY_MAX_BATCHES = 50
export const HISTORY_MAX_BYTES = 300 * 1024

const BATCH_ID_RE = /^\d{8}T\d{6}-[0-9a-z]{4,8}$/

export function isBatchId(value: string): boolean {
  return BATCH_ID_RE.test(value)
}

/** UTC 时间戳 + 4 位随机后缀;可注入时间/随机源便于测试 */
export function newBatchId(now: number = Date.now(), rand: () => number = Math.random): string {
  const date = new Date(now)
  const pad = (value: number) => String(value).padStart(2, "0")
  const stamp =
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
  let suffix = ""
  for (let index = 0; index < 4; index++) {
    suffix += alphabet[Math.floor(rand() * alphabet.length)]
  }
  return `${stamp}-${suffix}`
}

export function emptyHistory(updatedAt: string | null = null): ProjectHistory {
  return { schemaVersion: HISTORY_VERSION, updatedAt, batches: [] }
}

/** 文件顶部说明 —— 写进用户项目,文案用英文(和绑定索引同一做法) */
const HEADER =
  "// Caliper operation history. Written by the Caliper CLI and panel; used by undo. Do not edit by hand."

export function serializeHistory(history: ProjectHistory): string {
  return `${HEADER}\nexport const caliperHistory = ${JSON.stringify(history)} as const\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function historyBytes(history: ProjectHistory): number {
  return new TextEncoder().encode(serializeHistory(history)).length
}

/**
 * 追加一批并裁剪:最多 50 批 / 300 KB,超出删最旧的。
 *
 * 至少保留最新一批 —— 单批就超限时宁可能看到它,也不把这一批静默丢掉;
 * 这时 `dropped` 会等于之前的批数,调用方可以照实报告。
 */
export function appendBatch(
  history: ProjectHistory,
  record: BatchRecord,
  options: { maxBatches?: number; maxBytes?: number; updatedAt?: string } = {}
): { history: ProjectHistory; dropped: number } {
  const maxBatches = options.maxBatches ?? HISTORY_MAX_BATCHES
  const maxBytes = options.maxBytes ?? HISTORY_MAX_BYTES
  let batches = [...history.batches, record]
  let dropped = 0

  while (batches.length > maxBatches) {
    batches.shift()
    dropped++
  }
  let next: ProjectHistory = {
    schemaVersion: HISTORY_VERSION,
    updatedAt: options.updatedAt ?? new Date().toISOString(),
    batches,
  }
  while (batches.length > 1 && historyBytes(next) > maxBytes) {
    batches = batches.slice(1)
    dropped++
    next = { ...next, batches }
  }
  return { history: next, dropped }
}

export function findBatch(history: ProjectHistory, batchId: string): BatchRecord | null {
  return history.batches.find(batch => batch.batchId === batchId) ?? null
}

/**
 * 两份历史按批次合并成一张清单(面板 undo 选目标用)。
 *
 * 同一批次两边都有时:bindings 求并,库 before/after 与 scale 以主历史为准 ——
 * 和 CLI `caliper undo` 同一口径(cli.ts 的 undo 分支)。纯控件批只有控件侧记录,
 * 合并后就能被撤(复核 E2/E3)。顺序按 createdAt 稳定排序,同秒保持各自文件内顺序。
 */
export function mergeHistoryBatches(
  main: ProjectHistory,
  control: ProjectHistory
): BatchRecord[] {
  const byId = new Map<string, BatchRecord>()
  const times = new Map<string, string>()
  const order: string[] = []
  const mergeInto = (batch: BatchRecord, fromMain: boolean): void => {
    const existing = byId.get(batch.batchId)
    if (existing === undefined) {
      byId.set(batch.batchId, batch)
      times.set(batch.batchId, batch.createdAt)
      order.push(batch.batchId)
      return
    }
    byId.set(
      batch.batchId,
      fromMain
        ? {
            ...batch,
            bindings: [...(batch.bindings ?? []), ...(existing.bindings ?? [])],
            ...(existing.incomplete === true || batch.incomplete === true ? { incomplete: true as const } : {}),
          }
        : {
            ...existing,
            bindings: [...(existing.bindings ?? []), ...(batch.bindings ?? [])],
            ...(existing.incomplete === true || batch.incomplete === true ? { incomplete: true as const } : {}),
          }
    )
  }
  for (const batch of main.batches) mergeInto(batch, true)
  for (const batch of control.batches) mergeInto(batch, false)
  return [...order].sort((a, b) => (times.get(a) ?? "").localeCompare(times.get(b) ?? ""))
    .map(id => byId.get(id))
    .filter((batch): batch is BatchRecord => batch !== undefined)
}

export function snapshotOf(variable: DesignVariable): VariableSnapshot {
  return { name: variable.name, category: variable.category, values: { ...variable.values } }
}

export function sameSnapshot(variable: DesignVariable, snapshot: VariableSnapshot): boolean {
  if (variable.name !== snapshot.name) return false
  const keys = new Set([...Object.keys(variable.values), ...Object.keys(snapshot.values)])
  for (const key of keys) {
    if (!sameValue(variable.values[key], snapshot.values[key])) return false
  }
  return true
}

export function sameValue(a: VariableValue | undefined, b: VariableValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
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

function readValue(raw: unknown): VariableValue {
  // 第 7 行:留底里也会出现带单位的尺寸值 / fit / fill —— 和库用同一个形状校验
  if (isVariableValue(raw)) return raw
  throw new HistoryError("CaliperHistory.ts has a malformed variable value")
}

function readSnapshot(value: unknown): VariableSnapshot | null {
  if (value === null) return null
  if (!isRecord(value)) throw new HistoryError("CaliperHistory.ts has a malformed variable snapshot")
  if (typeof value.name !== "string" || typeof value.category !== "string" || !isRecord(value.values)) {
    throw new HistoryError("CaliperHistory.ts has a malformed variable snapshot")
  }
  const values: Record<string, VariableValue> = {}
  for (const [key, raw] of Object.entries(value.values)) values[key] = readValue(raw)
  return { name: value.name, category: value.category as VariableCategory, values }
}

function readScaleRule(value: unknown): ScaleRule | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (isRecord(value) && typeof value.base === "number" && Number.isFinite(value.base)) {
    return { base: value.base }
  }
  throw new HistoryError("CaliperHistory.ts has a malformed scale rule")
}

function readPending(value: unknown): PendingBinding | null {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) throw new HistoryError("CaliperHistory.ts has a malformed pending entry")
  if (
    typeof value.nodeId !== "string" ||
    typeof value.property !== "string" ||
    typeof value.slot !== "string" ||
    (value.variable !== null && typeof value.variable !== "string") ||
    typeof value.batchId !== "string" ||
    typeof value.at !== "string"
  ) {
    throw new HistoryError("CaliperHistory.ts has a malformed pending entry")
  }
  return {
    nodeId: value.nodeId,
    property: value.property as PendingBinding["property"],
    // 复核 S2:控件 slot 的身份口径和账本一致（去首尾空白），否则 Undo 认不上同一条。
    slot: value.property === "control" ? value.slot.trim() : value.slot,
    variable: value.variable as string | null,
    batchId: value.batchId,
    at: value.at,
    // C2:基线随条目往返 —— 撤销恢复的条目不丢 4a 期「人也改过」的判据
    ...(value.baseline !== undefined
      ? {
          baseline:
            typeof value.baseline === "string" && value.baseline.length > 0 ? value.baseline : null,
        }
      : {}),
  }
}

function readBindingSnapshot(value: unknown): BindingSnapshot {
  if (!isRecord(value)) throw new HistoryError("CaliperHistory.ts has a malformed binding record")
  if (typeof value.nodeId !== "string" || typeof value.property !== "string" || typeof value.slot !== "string") {
    throw new HistoryError("CaliperHistory.ts has a malformed binding record")
  }
  // 第 4a 期:纯画布条目(sync)没有待合流条目;其它条目必须有。
  // 第 4d 期:撤销批次的留底可能没有自己的新条目(只删掉上一批的一条),
  // 这时 `afterPending` 为 null 仍然合法 —— 只要 `beforePending` 在。
  // 第 6 期:面板直接写节点的条目两端都没有待合流条目,靠 `panel: true` 认。
  const canvasOnly = value.canvasOnly === true
  const panel = value.panel === true
  const beforePending = readPending(value.beforePending)
  const afterPending = readPending(value.afterPending)
  if (afterPending === null && !canvasOnly && !panel && beforePending === null) {
    throw new HistoryError("CaliperHistory.ts has a malformed binding record")
  }
  return {
    nodeId: value.nodeId,
    property: value.property,
    slot: value.property === "control" ? value.slot.trim() : value.slot,
    beforeVariable: typeof value.beforeVariable === "string" ? value.beforeVariable : null,
    afterVariable: typeof value.afterVariable === "string" ? value.afterVariable : null,
    beforePending,
    afterPending,
    canvasBefore: typeof value.canvasBefore === "string" ? value.canvasBefore : null,
    canvasAfter: typeof value.canvasAfter === "string" ? value.canvasAfter : null,
    ...(value.anchorInherited === true ? { anchorInherited: true as const } : {}),
    ...(value.offpage === true ? { offpage: true as const } : {}),
    ...(canvasOnly ? { canvasOnly: true as const } : {}),
    ...(panel ? { panel: true as const } : {}),
    // C1:控件副本「写前同值」标记必须随历史往返,否则撤销后的继承提示永远丢失
    ...(value.controlSameAsMain === true ? { controlSameAsMain: true as const } : {}),
    ...(value.controlType === "number" || value.controlType === "padding"
      ? { controlType: value.controlType }
      : {}),
  }
}

function readBatch(value: unknown): BatchRecord {
  if (!isRecord(value)) throw new HistoryError("CaliperHistory.ts has a malformed batch")
  const beforeRaw = value.before
  const afterRaw = value.after
  if (!isRecord(beforeRaw) || !isRecord(afterRaw)) {
    throw new HistoryError("CaliperHistory.ts is missing before/after")
  }
  const before: Record<string, VariableSnapshot | null> = {}
  const after: Record<string, VariableSnapshot | null> = {}
  for (const [id, item] of Object.entries(beforeRaw)) before[id] = readSnapshot(item)
  for (const [id, item] of Object.entries(afterRaw)) after[id] = readSnapshot(item)
  if (typeof value.batchId !== "string" || !isBatchId(value.batchId)) {
    throw new HistoryError("CaliperHistory.ts has a malformed batch id")
  }

  return {
    version: HISTORY_VERSION,
    batchId: value.batchId,
    projectId: typeof value.projectId === "string" ? value.projectId : "",
    createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    kind: value.kind === "undo" ? "undo" : "apply",
    undoes: typeof value.undoes === "string" ? value.undoes : null,
    revisionBefore: typeof value.revisionBefore === "number" ? value.revisionBefore : 0,
    revisionAfter: typeof value.revisionAfter === "number" ? value.revisionAfter : 0,
    before,
    after,
    operations: Array.isArray(value.operations)
      ? value.operations.filter((item): item is string => typeof item === "string")
      : [],
    ...(readScaleRule(value.scaleBefore) !== undefined ? { scaleBefore: readScaleRule(value.scaleBefore) } : {}),
    ...(readScaleRule(value.scaleAfter) !== undefined ? { scaleAfter: readScaleRule(value.scaleAfter) } : {}),
    ...(Array.isArray(value.bindings) ? { bindings: value.bindings.map(readBindingSnapshot) } : {}),
    ...(() => {
      const offpage = readOffpageConfirmation(value.offpage)
      return offpage ? { offpage } : {}
    })(),
    ...(value.source === "panel" || value.source === "cli" ? { source: value.source } : {}),
    ...(value.incomplete === true ? { incomplete: true as const } : {}),
  }
}

/**
 * 从 `CaliperHistory.ts` 原文解出历史。
 *
 * 坏文件**报错**,不静默当空:撤销读不懂历史时,说「找不到这批」比
 * 「悄悄重建一份空历史」安全得多(后者会让下一次写入覆盖掉旧批次)。
 */
export function parseHistory(content: string | null | undefined): ProjectHistory {
  if (content === null || content === undefined) return emptyHistory()
  if (content.trim().length === 0) return emptyHistory()

  const start = content.indexOf("{")
  const end = content.lastIndexOf("}")
  if (start === -1 || end === -1 || end <= start) {
    throw new HistoryError("CaliperHistory.ts has no readable object")
  }
  let raw: unknown
  try {
    raw = JSON.parse(content.slice(start, end + 1))
  } catch {
    throw new HistoryError("CaliperHistory.ts is not valid JSON")
  }
  if (!isRecord(raw) || raw.schemaVersion !== HISTORY_VERSION) {
    throw new HistoryError("CaliperHistory.ts has an unknown version")
  }
  const batches = Array.isArray(raw.batches) ? raw.batches.map(readBatch) : []
  return {
    schemaVersion: HISTORY_VERSION,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    batches,
  }
}

/**
 * 为一批改动拍下 before/after —— 只收真正变了的 variable。
 *
 * `before` 里没有 = 这批新建;`after` 里没有 = 这批删除。
 */
export function diffSnapshots(
  original: CaliperDocument,
  next: CaliperDocument,
  touched: readonly string[]
): { before: Record<string, VariableSnapshot | null>; after: Record<string, VariableSnapshot | null> } {
  const beforeById = new Map(original.variables.map(variable => [variable.id, variable]))
  const afterById = new Map(next.variables.map(variable => [variable.id, variable]))
  const before: Record<string, VariableSnapshot | null> = {}
  const after: Record<string, VariableSnapshot | null> = {}

  for (const id of [...new Set(touched)].sort()) {
    const originalVariable = beforeById.get(id)
    const nextVariable = afterById.get(id)
    const beforeSnapshot = originalVariable ? snapshotOf(originalVariable) : null
    const afterSnapshot = nextVariable ? snapshotOf(nextVariable) : null
    const same =
      (beforeSnapshot === null && afterSnapshot === null) ||
      (beforeSnapshot !== null &&
        afterSnapshot !== null &&
        nextVariable !== undefined &&
        sameSnapshot(nextVariable, beforeSnapshot))
    if (same) continue
    before[id] = beforeSnapshot
    after[id] = afterSnapshot
  }

  return { before, after }
}

/** 两个文档之间真正变过的 variable id —— 撤销 / 留底都按这个集合拍快照 */
export function changedVariableIds(before: CaliperDocument, after: CaliperDocument): string[] {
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
    if (!sameSnapshot(a, snapshotOf(b))) changed.push(id)
  }
  return changed
}

/** 索引里某个分量当前指向的 variable(没有为 null)—— 绑定改动留底用 */
export function indexVariableAt(index: BindingIndex, nodeId: string, property: string, slot: string): string | null {
  if (property === CONTROL_PROPERTY) {
    return decodeControlBindingsCompact(index.nodes[nodeId]).find(binding => binding.controlKey === slot)?.variable ?? null
  }
  const bindings = decodeBindingsCompact(index.nodes[nodeId])
  const found = bindings.find(binding => binding.property === property && binding.slot === slot)
  return found && isVariableBinding(found) ? found.variable : null
}

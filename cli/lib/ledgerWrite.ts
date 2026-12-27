/**
 * 第 8 期:账本(`CaliperBindings.ts`)与历史(`CaliperHistory.ts`)的并发安全写入。
 *
 * 原问题:两条 CLI 线 / CLI + 面板合流同时写账本时,各写各的「整份文件」,
 * 后写的把先写的整份盖掉 —— 索引里刚出现的待合流条目消失(丢数据)。
 *
 * 本模块是 CLI 侧**唯一**的账本落盘入口:
 * 写前重读 → 与基线不同就按条目三方合并(`mergeBindingIndexes`) →
 * 写 → 读回确认 → 再等一会儿复读,又被改了就拿新内容合并重试(有上限)。
 * 超过上限就报 CONFLICT,不静默丢条目。
 *
 * 历史文件同一个套路:重读 → 追加到最新 → 写 → 读回确认 → 重试。
 */

import {
  mergeBindingIndexes,
  nextLedgerRevision,
  parseBindingIndex,
  serializeBindingIndex,
  type LedgerMergeReport,
} from "../../src/core/bindingIndex.ts"
import { emptyHistory } from "../../src/core/caliperHistory.ts"
import { APP_VERSION } from "../../src/version.ts"
import { HISTORY_FILE, appendBatch, findBatch, parseHistory, serializeHistory, type BatchRecord } from "./history.ts"
import { CliError } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import { writeDocument } from "./write.ts"
import { buildReadbackScript, parseReadback } from "./writeScripts.ts"

/** 读一个项目代码文件的原文;出错返回 null(soft:调用方把读不到当「没有这份文件」) */
export async function readProjectFile(
  deps: CliDeps,
  sessionId: string,
  fileName: string
): Promise<string | null> {
  try {
    return (await readProjectFileStrict(deps, sessionId, fileName)).content
  } catch {
    return null
  }
}

/**
 * 严格读:区分「文件不存在」和「这次读失败」。
 *
 * 写账本必须用这个 —— 把读失败当成空文件再合并,会把别人的条目当成
 * 「对方清掉了」整份删掉,正是本线要治的丢数据。
 */
export async function readProjectFileStrict(
  deps: CliDeps,
  sessionId: string,
  fileName: string
): Promise<{ content: string | null; exists: boolean }> {
  const result = parseReadback(await deps.exec(sessionId, buildReadbackScript(fileName)))
  if (result.error !== null) throw new Error(result.error)
  return { content: result.content, exists: result.exists }
}

const LEDGER_FILE = "CaliperBindings.ts"

const emptyReport = (): LedgerMergeReport => ({ keptFromTheirs: 0, keptFromMine: 0, conflicts: [], cleared: 0 })

export interface LedgerWriteResult {
  /** 真正落盘的原文 */
  content: string
  /** 这次写入过程中合并都发生了什么(没合并过就是空报告) */
  report: LedgerMergeReport
  /** 写了几轮(1 = 没遇到并发) */
  attempts: number
}

export interface LedgerWriteInput {
  deps: CliDeps
  sessionId: string
  /** 算 next 时读到的基线原文 */
  base: string | null
  /** 准备写进去的原文 */
  next: string
  /** 要写的文件；省略 = 固定属性账本 CaliperBindings.ts */
  fileName?: string
  /** 最大尝试次数,默认 3 */
  maxAttempts?: number
}

/**
 * 写账本:重读 → 三方合并 → 写 → 读回 → 复读确认,冲突重试(有上限)。
 *
 * 只有权限问题直接抛 PERMISSION;重试用尽抛 CONFLICT(附最后一次观察到的
 * 版本号),绝不「最后一次覆盖」了事。
 */
export async function writeLedger(input: LedgerWriteInput): Promise<LedgerWriteResult> {
  const maxAttempts = input.maxAttempts ?? 3
  const fileName = input.fileName ?? LEDGER_FILE

  // 基线 / 我方意图固定不变,每次冲突都从这两个 + 磁盘现值重新合并
  const baseIndex = parseBindingIndex(input.base, APP_VERSION)
  const myIndex = parseBindingIndex(input.next, APP_VERSION)
  // 每次写入都把版本号往前推(旧文件第一次写入时补上字段)
  let intent =
    input.next.trim().length === 0
      ? input.next
      : serializeBindingIndex({ ...myIndex, ledgerRevision: nextLedgerRevision(baseIndex, myIndex) })
  let expected = input.base
  const report = emptyReport()
  let lastRevision: number | null = null
  let readFailure: string | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // 写脚本内部就是「读 → 比对基线 → 写 → 读回」,所以第一轮不需要额外的只读 exec
    const outcome = await writeDocument({
      deps: input.deps,
      sessionId: input.sessionId,
      fileName,
      expected,
      next: intent,
    })

    if (outcome.status === "permission") {
      throw new CliError(
        "PERMISSION",
        outcome.detail ?? `Framer denied writing ${fileName}`,
        "Grant the Framer agent code-file permissions, then retry the same command."
      )
    }

    const wrote =
      outcome.status === "ok" ||
      (outcome.status === "unknown" && outcome.readback !== null && outcome.readback === intent)
    if (wrote) return { content: intent, report, attempts: attempt }

    // 冲突 / 读回不一致:拿磁盘现值,按条目三方合并再写
    let current: string | null
    try {
      const read = await readProjectFileStrict(input.deps, input.sessionId, fileName)
      current = read.content
      readFailure = null
    } catch (error) {
      // 读失败 = 状态不明:这一轮不写(写下去可能盖掉看不见的条目)
      readFailure = error instanceof Error ? error.message : String(error)
      continue
    }
    if (outcome.status === "conflict" && outcome.current !== null) current = outcome.current

    const merged = mergeBindingIndexes(baseIndex, myIndex, parseBindingIndex(current, APP_VERSION))
    intent = serializeBindingIndex(merged.index)
    mergeReportInto(report, merged.report)
    lastRevision = merged.index.ledgerRevision ?? null
    expected = current
  }

  throw new CliError(
    readFailure !== null ? "UNKNOWN_WRITE_STATE" : "CONFLICT",
    readFailure !== null
      ? `${fileName} could not be read back while writing (${maxAttempts} attempts): ${readFailure}`
      : `${fileName} kept changing while it was being written (${maxAttempts} attempts, last ledger revision ${
          lastRevision ?? "unknown"
        }); nothing was silently overwritten.`,
    "Run the same command again to see the current state."
  )
}

function mergeReportInto(target: LedgerMergeReport, source: LedgerMergeReport): void {
  target.keptFromTheirs += source.keptFromTheirs
  target.keptFromMine += source.keptFromMine
  target.cleared += source.cleared
  target.conflicts.push(...source.conflicts)
  // 第 9 期:整份选一份的告警,重试多轮时保留最后一次(最接近落盘结果)
  if (source.nodes) target.nodes = source.nodes
}

export interface HistoryAppendResult {
  content: string
  attempts: number
  /** 这一批本来就在文件里(重试时对方已经写过) */
  alreadyPresent: boolean
  /** 超出保留上限被删掉的旧批次数 */
  dropped: number
}

/**
 * 追加一批历史:重读 → 追加到**最新**内容 → 写 → 读回,冲突重试(有上限)。
 *
 * 两条 CLI 线同时记两批时,后写的一方必须把先写的那批留在文件里;
 * 批号已经在文件里就不再重复追加(重试幂等)。
 */
/**
 * 复核 F7:把一份历史里的批次标成完整。
 *
 * 跨文件批次先以 `incomplete: true` 写进两份历史；只有库 / 账本 / 画布都走完后才
 * 调这里。最终标记失败时批次保持 incomplete —— Undo 会跳过它，不会撤到没发生的改动。
 */
export async function completeHistoryBatch(input: {
  deps: CliDeps
  sessionId: string
  batchId: string
  fileName?: string
  maxAttempts?: number
}): Promise<boolean> {
  const maxAttempts = input.maxAttempts ?? 3
  const fileName = input.fileName ?? HISTORY_FILE
  let expected = await readProjectFile(input.deps, input.sessionId, fileName)
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const history = expected === null ? null : parseHistory(expected)
    const batch = history ? findBatch(history, input.batchId) : null
    if (!batch) return false
    if (batch.incomplete !== true) return true
    const nextHistory = {
      ...history!,
      batches: history!.batches.map(candidate =>
        candidate.batchId === input.batchId ? { ...candidate, incomplete: false } : candidate
      ),
    }
    const next = serializeHistory(nextHistory)
    const outcome = await writeDocument({
      deps: input.deps,
      sessionId: input.sessionId,
      fileName,
      expected,
      next,
    })
    if (outcome.status === "permission") {
      throw new CliError(
        "PERMISSION",
        outcome.detail ?? `Framer denied writing ${fileName}`,
        "Grant the Framer agent code-file permissions, then retry the same command."
      )
    }
    if (outcome.status === "ok") return true
    if (outcome.status === "unknown" && outcome.readback === next) return true
    expected =
      outcome.status === "conflict" && outcome.current !== null
        ? outcome.current
        : await readProjectFile(input.deps, input.sessionId, fileName)
  }
  return false
}

export async function appendHistorySafely(input: {
  deps: CliDeps
  sessionId: string
  record: BatchRecord
  /** 要写的历史文件；省略 = CaliperHistory.ts */
  fileName?: string
  /**
   * 调用方已经读到的历史原文。
   * 省略 = 本函数先读一次;传 null = 确认文件不存在(两者语义不同,不能混)。
   */
  base?: string | null
  maxAttempts?: number
}): Promise<HistoryAppendResult> {
  const maxAttempts = input.maxAttempts ?? 3
  const fileName = input.fileName ?? HISTORY_FILE
  let dropped = 0
  let expected = input.base
  if (expected === undefined) expected = await readProjectFile(input.deps, input.sessionId, fileName)

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const history = expected === null ? null : parseHistory(expected)
    if (history && findBatch(history, input.record.batchId)) {
      return { content: expected ?? "", attempts: attempt, alreadyPresent: true, dropped }
    }
    const appended = appendBatch(history ?? emptyHistory(), input.record, {
      updatedAt: input.record.createdAt,
    })
    dropped = appended.dropped
    const next = serializeHistory(appended.history)
    const outcome = await writeDocument({
      deps: input.deps,
      sessionId: input.sessionId,
      fileName,
      expected,
      next,
    })
    if (outcome.status === "permission") {
      throw new CliError(
        "PERMISSION",
        outcome.detail ?? `Framer denied writing ${fileName}`,
        "Grant the Framer agent code-file permissions, then retry the same command."
      )
    }
    // 写脚本内部已经做过「写 → 读回」确认,不再多读一次
    if (outcome.status === "ok") {
      return { content: next, attempts: attempt, alreadyPresent: false, dropped }
    }
    if (outcome.status === "unknown" && outcome.readback !== null && outcome.readback === next) {
      return { content: next, attempts: attempt, alreadyPresent: false, dropped }
    }
    // 冲突 / 读回不一致:别人刚追加过 —— 重读最新内容,把这一批追加进去再写
    if (outcome.status === "conflict" && outcome.current !== null) expected = outcome.current
    else expected = await readProjectFile(input.deps, input.sessionId, fileName)
  }

  throw new CliError(
    "CONFLICT",
    `${fileName} kept changing while the batch was being appended (${maxAttempts} attempts); batch ${input.record.batchId} was not silently dropped or duplicated.`,
    "Run `caliper undo --list` to check the current history; retry the same command if the batch is missing."
  )
}

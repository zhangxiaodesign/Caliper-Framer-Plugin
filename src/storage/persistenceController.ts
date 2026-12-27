/**
 * 持久化队列。
 *
 * 从 React 里拆出来的纯逻辑 —— 不碰 framer / React,用假 adapter 就能测。
 * useCaliper 只负责:调 submit 塞最新文档、调 flush 落盘、把 state 同步成 React state。
 *
 * 目标状态机(规格 ):
 *
 * loading
 * ├─ 文件不存在 + 有 create 权限 → editable / unsaved
 * ├─ 文件存在 + 有 set 权限 → editable / saved
 * ├─ 权限不足 → read-only
 * ├─ 解析失败(corrupt) → read-only(保护原文件)
 * └─ schema 比插件新 → read-only(不擦掉读不懂的字段)
 *
 * editable
 * ├─ 提交 → unsaved
 * ├─ 写盘成功 → saved
 * └─ 写盘失败 → unsaved / error(保留快照,可重试)
 *
 * read-only(逃生出口)
 * └─ Reset(用户明确要求覆盖)→ forceWrite → saved
 */

import type { CaliperDocument } from "../core/types.ts"
import type { MergeConflict } from "../core/mergeDocuments.ts"
import {
  prepareDocumentWrite,
  withForwardRevision,
  type RemoteDocument,
  type RemoteFailureReason,
} from "./reconcile.ts"

export type PersistState = "saved" | "unsaved" | "error" | "read-only"

/**
 * 写盘函数的返回值 —— 不许再静默 resolve。
 * written = 这一份真的落盘了(或队列已空且处于 saved)
 * skipped-busy = 有写盘在飞,没轮到 / 没写完(调用方要重试或等)
 * no-permission = 没有权限,状态已置 read-only(保留快照)
 * locked = 硬只读(corrupt / newer-schema),禁止任何 commit 落盘
 * error = 写盘抛错,快照保留、状态置 error(可 Retry)
 */
export type FlushResult = "written" | "skipped-busy" | "no-permission" | "locked" | "error"

export interface PersistEnv {
  /** code file 是否已存在 —— 决定走 create 还是 set 权限分支(两个权限分开查) */
  docExists: () => boolean
  canCreateCodeFile: () => boolean
  canSetFileContent: () => boolean
  saveDocument(doc: CaliperDocument): Promise<void>
  /**
   * 第 2 期:写盘前重读文件(并发保护)。不提供 = 旧行为(直接写)。
   *
   * 用了它以后,每次落盘都会先比较 revision:
   * - 相等 → 写本地,revision + 1
   * - 不等 → 三方合并后写 remote.revision + 1
   * - 读不回来(损坏 / 新版本 / 文件没了)→ **不写**,按只读处理
   */
  readRemoteDocument?: () => Promise<RemoteDocument>
  /** 合并结果回写内存(React state)—— 只在真的发生合并时调用 */
  applyMergedDocument?: (doc: CaliperDocument, conflicts: MergeConflict[]) => void
  /** 写前重读失败时的通知文案(调用方负责翻译) */
  remoteFailureMessage?: (reason: RemoteFailureReason) => string
  /** 写盘失败 / 权限不足时的通知 */
  notify(message: string, variant: "error" | "info"): Promise<void>
  /** 权限不足时的通知文案(调用方负责翻译,用函数保证语言切换后仍新鲜) */
  noPermissionMessage: () => string
  /** 把写盘异常翻成人话(调用方负责翻译) */
  errorMessage: (e: unknown) => string
}

export interface PersistenceController {
  /** 当前对外状态 */
  readonly state: PersistState
  /** 上次和文件同步时的文档 —— 三方合并的 base */
  readonly base: CaliperDocument | null
  /** 还有没落盘的改动(排队 / 在飞 / 本轮有跳过) */
  readonly pending: boolean
  /** 最近一次写前重读失败的原因 —— UI 据此显示只读原因 */
  readonly remoteFailureReason: RemoteFailureReason | null
  /** 加载完成后的初始化 */
  init(opts: { docExists: boolean; locked: boolean; doc?: CaliperDocument }): void
  /** 文件出现 / 消失时同步「走 create 还是 set 权限分支」 */
  setDocExists(exists: boolean): void
  /** 订阅收到能解析的文件 → 解除因 corrupt / newer-schema 加的只读锁 */
  clearReadOnly(): void
  /** 外部已经更新了文件 / 内存换成合并结果时,重置比较基线 */
  setBase(doc: CaliperDocument | null): void
  /** 提交一个待保存文档(内存态立刻更新,落盘交给 flush) */
  submit(doc: CaliperDocument): void
  /**
   * Reset 逃生出口 —— 用户明确要求覆盖时,解锁并立即落盘。
   *
   * 只解除「我们自己加的只读保护」(corrupt / newer-schema);
   * Framer 权限不足仍然走 flush 的通知分支,不许假装成功。
   */
  forceWrite(doc: CaliperDocument): Promise<FlushResult>
  /** 尝试把最新快照写盘(不做防抖 —— 防抖归 useCaliper 的 timer) */
  flush(): Promise<FlushResult>
  /** 手动重试上次失败的写盘 */
  retry(): Promise<FlushResult>
  /** 面板卸载:尽力把还没落盘的写出去;失败要通知,不许吞 */
  dispose(): Promise<void>
}

interface Queue {
  /** 最新的待保存文档;没写成功之前不丢 */
  latest: CaliperDocument | null
  /** 正在写的文档 —— 写成功才丢弃 */
  inFlight: CaliperDocument | null
  writing: boolean
  dirty: boolean
  docExists: boolean
  /** 硬只读(corrupt / newer-schema,见 serialize.isHardReadOnly)—— 一旦置位,任何 commit 都不落盘 */
  locked: boolean
  state: PersistState
  /** 权限只读的通知只弹一次(状态从可写变不可写时) */
  notifiedReadOnly: boolean
  /** 三方合并的基线;null = 还没和文件同步过 */
  base: CaliperDocument | null
  /** Reset 的 forceWrite 正在走 —— 不做合并,但 revision 仍在文件现值上 +1 */
  force: boolean
  /** 最近一次写前重读失败的原因(UI 只读原因用) */
  remoteFailureReason: RemoteFailureReason | null
}

export function createPersistenceController(env: PersistEnv): PersistenceController {
  const q: Queue = {
    latest: null,
    inFlight: null,
    writing: false,
    dirty: false,
    docExists: env.docExists(),
    locked: false,
    state: "saved",
    notifiedReadOnly: false,
    base: null,
    force: false,
    remoteFailureReason: null,
  }

  const canPersist = (): boolean =>
    q.docExists ? env.canSetFileContent() : env.canCreateCodeFile()

  /**
   * 写前重读 + 比较。没注入 readRemoteDocument 时保持旧行为。
   *
   * 读不回来:unreadable(一般是读 API 抛错)按可重试的 error 处理;
   * corrupt / newer-schema 按硬只读处理 —— 都是**不写**,交给现有的只读/坏文件路径。
   */
  async function prepareForWrite(
    doc: CaliperDocument
  ): Promise<
    | { ok: true; doc: CaliperDocument; merged: boolean; conflicts: MergeConflict[] }
    | { ok: false; result: FlushResult }
  > {
    if (!env.readRemoteDocument) {
      return { ok: true, doc, merged: false, conflicts: [] }
    }

    let remote: RemoteDocument
    try {
      remote = await env.readRemoteDocument()
    } catch {
      remote = { ok: false, reason: "unreadable" }
    }

    if (!remote.ok) {
      // P1-4:Reset 是逃生出口 —— 写前重读失败也必须照写。
      // 读得出 revision(older-schema)就 +1,读不出(corrupt / newer-schema / unreadable)从 1 开始。
      if (q.force) {
        q.remoteFailureReason = null
        const revision = remote.reason === "older-schema" ? remote.revision + 1 : 1
        return { ok: true, doc: { ...doc, revision }, merged: false, conflicts: [] }
      }

      q.remoteFailureReason = remote.reason
      await env.notify(
        env.remoteFailureMessage?.(remote.reason) ?? env.errorMessage(new Error(remote.reason)),
        "error"
      )
      if (remote.reason === "corrupt" || remote.reason === "newer-schema") {
        q.locked = true
        q.state = "read-only"
        return { ok: false, result: "locked" }
      }
      // older-schema 不进合并,也不锁死插件(Reset / 现有提示仍可用)
      return { ok: false, result: "error" }
    }

    q.remoteFailureReason = null

    // Reset:不合并,但 revision 仍在文件现值上 +1(别把别人的版本号倒退)
    if (q.force) {
      return {
        ok: true,
        doc: withForwardRevision(remote.doc, doc),
        merged: false,
        conflicts: [],
      }
    }

    const prepared = prepareDocumentWrite(q.base, doc, remote.doc)
    // 第 4d 期:除「读不回文件时的 Reset」外,写出去的 revision 必须大于写前重读到的现值
    return {
      ok: true,
      doc: withForwardRevision(remote.doc, prepared.doc),
      merged: prepared.merged,
      conflicts: prepared.conflicts,
    }
  }

  const controller: PersistenceController = {
    get state() {
      return q.state
    },
    get base() {
      return q.base
    },
    get pending() {
      return q.latest !== null || q.inFlight !== null || q.dirty
    },
    get remoteFailureReason() {
      return q.remoteFailureReason
    },

    init({ docExists, locked, doc }) {
      q.docExists = docExists
      q.locked = locked
      q.state = locked ? "read-only" : "saved"
      q.notifiedReadOnly = false
      q.base = doc ?? null
      q.remoteFailureReason = null
    },

    setDocExists(exists) {
      q.docExists = exists
    },

    clearReadOnly() {
      q.remoteFailureReason = null
      if (!q.locked) return
      // 文件已经被别人修好 —— 解除我们自己加的只读保护,不碰权限只读
      q.locked = false
      q.notifiedReadOnly = false
      q.state = q.latest !== null || q.inFlight !== null || q.dirty ? "unsaved" : "saved"
    },

    setBase(doc) {
      q.base = doc
    },

    submit(doc) {
      q.latest = doc
      // read-only 时不假装「待保存」—— 状态维持 read-only(内存态仍更新,界面能用)
      if (q.state !== "read-only") q.state = "unsaved"
    },

    async forceWrite(doc) {
      // 逃生出口:Reset 是用户对「清空重来」的明确确认,覆盖只读保护是它的本意。
      q.locked = false
      q.latest = doc
      q.state = "unsaved"
      q.force = true
      try {
        // 「有别的写在飞」不是跳过 Reset 的理由 ——
        // 在飞的那次写完会接着写 q.latest(本份),这里等到真的落盘为止。
        for (let i = 0; i < 400; i++) {
          const result = await controller.flush()
          if (result !== "skipped-busy") return result
          await new Promise<void>(resolve => setTimeout(resolve, 25))
        }
        return "skipped-busy"
      } finally {
        q.force = false
      }
    },

    async flush(): Promise<FlushResult> {
      if (q.writing) {
        q.dirty = true
        return "skipped-busy"
      }
      q.writing = true
      let mergeRetries = 0
      try {
        for (;;) {
          const doc = q.latest
          if (!doc) {
            // 队列已空 = 没有待写的东西;saved 才说明最近一次真的写成了
            return q.state === "saved" ? "written" : "skipped-busy"
          }

          if (q.locked) {
            // corrupt / newer-schema:禁止任何 commit 落盘(规格 )
            q.state = "read-only"
            return "locked"
          }

          if (!canPersist()) {
            // 没权限不是成功:不清快照、置 read-only,只在状态从可写变不可写时通知一次
            const wasEditable = q.state !== "read-only"
            q.state = "read-only"
            if (wasEditable && !q.notifiedReadOnly) {
              q.notifiedReadOnly = true
              await env.notify(env.noPermissionMessage(), "error")
            }
            return "no-permission"
          }

          // 先摘队列再 await(写前重读是异步的)—— 否则等待期间的新编辑会被一起丢掉
          q.latest = null
          const prepared = await prepareForWrite(doc)
          if (!prepared.ok) {
            // 没写成:保留最新的快照(期间来了新编辑就以新的为准)
            q.latest = q.latest ?? doc
            q.inFlight = null
            if (prepared.result !== "locked") q.state = "error"
            return prepared.result
          }

          if (prepared.merged && q.latest !== null) {
            // 合并期间又来了新编辑:这份合并结果已经过时 —— 写出去会把「新编辑 + 外部改动」
            // 的并集丢掉一半(新编辑基于合并前的内存)。丢掉它,拿最新的本地状态重来一次。
            q.dirty = true
            if (++mergeRetries > 3) {
              q.state = "unsaved"
              // 别把未保存改动晾在那儿:过一会儿自己再试(用户停下了就能合并写出去)
              setTimeout(() => {
                void controller.flush()
              }, 120)
              return "skipped-busy"
            }
            continue
          }

          if (prepared.merged) {
            // 合并结果立即回写内存,不然界面还显示旧库,下一次编辑又会基于旧值
            env.applyMergedDocument?.(prepared.doc, prepared.conflicts)
          }

          const writing = prepared.doc
          q.inFlight = writing
          try {
            await env.saveDocument(writing)
            q.inFlight = null
            // 写成功的就是文件现状 —— 下一次比较的基线
            q.base = writing
            q.force = false
            q.remoteFailureReason = null
            q.docExists = true // 写成功(哪怕是 create 分支),文件已经在了
            q.notifiedReadOnly = false
            if (!q.latest) {
              // 队列排空 = 已保存;飞行期间来的新编辑会留在 q.latest,循环再写一次
              q.dirty = false
              q.state = "saved"
              return "written"
            }
          } catch (e) {
            // 失败保留快照:期间若有新编辑,以新的为准,不要覆盖回旧的
            q.latest = q.latest ?? writing
            q.inFlight = null
            q.state = "error"
            await env.notify(env.errorMessage(e), "error")
            return "error"
          }
        }
      } finally {
        q.writing = false
      }
    },

    async retry() {
      return controller.flush()
    },

    async dispose() {
      // 卸载清理不许吞:能写就写,写失败必须通知
      if (q.latest && !q.writing && !q.locked && canPersist()) {
        const last = q.latest
        // 关闭前最后一次写也要先比对 —— 别人在这期间改过就合并,不拿旧内存覆盖
        const prepared = await prepareForWrite(last)
        if (!prepared.ok) return
        q.latest = null
        try {
          await env.saveDocument(prepared.doc)
          q.base = prepared.doc
        } catch (e) {
          await env.notify(env.errorMessage(e), "error")
        }
      }
    },
  }

  return controller
}

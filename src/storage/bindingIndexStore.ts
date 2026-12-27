/**
 * 派生绑定索引的写入器(BRIEF 第 1a 期 / )。
 *
 * 职责只有三件:
 * 1. 内存索引 + 防抖 —— 连续绑定只写一次代码文件(约 1 秒);
 * 2. 首次使用先读现有文件合并,没有就创建;
 * 3. **任何失败都吞掉并记日志** —— 索引只是派生副本,绝不能影响绑定本身。
 *
 * 不碰 framer:文件读写由 adapters/framerAdapter.ts 注入(那边的 writeCodeFile
 * 负责创建锁和 isAllowedTo 权限判断)。这样防抖 / 合并 / 失败隔离都能单测。
 */

import {
  emptyBindingIndex,
  mergeBindingIndexes,
  nextLedgerRevision,
  parseBindingIndex,
  removePendingBindings,
  replaceAllBindings,
  setPendingBindings,
  samePendingEntry,
  serializeBindingIndex,
  setNodeBindings,
  setNodeState,
  type BindingIndex,
  type PendingBinding,
} from "../core/bindingIndex.ts"
import type { ControlBinding } from "../core/controlBinding.ts"
import type { Binding } from "../core/types.ts"
import { LIBRARY_REJECT_BYTES } from "./librarySize.ts"

export interface BindingIndexFileIO {
  /** 读现有索引文件;文件不存在返回 null */
  read(): Promise<string | null>
  /** 写索引文件(条件不满足时由实现抛错,这里会吞掉) */
  write(content: string): Promise<void>
}

/** 索引日志 —— 只给事件名和数字,由适配层决定落到哪里(DEV console / 现有 dev 日志) */
export type BindingIndexLog = (event: string, detail?: Record<string, unknown>) => void

/** 一次想写的内容在写后又被别人改了:最多重合并写几轮 */
const MAX_WRITE_ATTEMPTS = 3

export interface BindingIndexStoreOptions {
  io: BindingIndexFileIO
  /** 写入索引的插件版本(取 version.ts 的 APP_VERSION,由适配层传入) */
  pluginVersion: string
  /** 防抖窗口,默认 1000ms */
  debounceMs?: number
  /** 超过它就不写(沿用现有代码文件体积上限) */
  maxBytes?: number
  now?: () => Date
  log?: BindingIndexLog
}

export interface BindingIndexStore {
  /** 节点写成功后记一条;绑定为空 = 删掉该节点条目。永不抛错、永不 reject */
  recordNode(nodeId: string, bindings: readonly Binding[], controls?: readonly ControlBinding[]): void
  /** 全站同步完成:整体替换并写 fullScanAt;pages = 本次的 nodeId→pageId 归属(P4) */
  replaceAll(
    nodes: ReadonlyMap<string, readonly Binding[]>,
    controls?: ReadonlyMap<string, readonly ControlBinding[]>,
    pages?: ReadonlyMap<string, string>
  ): void
  /** 把防抖里的写入立刻落盘(测试 / 面板关闭前用) */
  flush(): Promise<void>
  /**
   * 第 3c 期:现读一次文件里的索引(含待合流条目)。
   *
   * 每次都重读 —— CLI 可能刚写过账本,缓存的 index 在这里不算数。
   * 读不懂 / 文件不存在返回空索引,永不抛错。
   */
  readIndex(): Promise<BindingIndex>
  /**
   * 第 3c 期:清掉已确认合流的条目。
   *
   * 入队后**重新读文件**再删 —— 清条目前后 CLI 可能又写了新条目,
   * 拿旧缓存覆盖会把别人的改动弄丢。参数是条目本身(不是 key):
   * 只删身份完全相同的条目,同分量上的新条目留着。
   */
  clearPending(entries: readonly PendingBinding[]): void
  /**
   * 复核 F5:一次事务式替换待合流条目 —— 清掉本批条目、把被它盖掉的上一批放回去。
   *
   * 现读文件 → 删 + 加 → 立刻落盘；返回 false = 没写成（调用方按读写出错处理）。
   * 和 `clearPending` 的区别是「删和加」看的是同一份最新原文，不会在中间覆盖别人的条目。
   */
  replacePending(
    remove: readonly PendingBinding[],
    add: readonly PendingBinding[]
  ): Promise<boolean>
  /**
   * 第 5 期:把导入的绑定写成待合流条目(和 CLI 写账本同一个入口)。
   *
   * 现读文件 → 合并条目 → 立刻落盘并读回由调用方验证。返回 false = 没写成
   * (文件读不到 / 超过体积上限 / 写失败);调用方据此决定要不要报「没导入绑定」。
   */
  addPending(entries: readonly PendingBinding[]): Promise<boolean>
}

export function createBindingIndexStore(options: BindingIndexStoreOptions): BindingIndexStore {
  const { io, pluginVersion } = options
  const debounceMs = options.debounceMs ?? 1000
  const maxBytes = options.maxBytes ?? LIBRARY_REJECT_BYTES
  const now = options.now ?? (() => new Date())
  const log: BindingIndexLog = options.log ?? (() => {})

  let index: BindingIndex | null = null
  let loaded = false
  let pendingWrite = false
  /** 内存里改过的节点 —— 吸收外部文件时以它为准(包括删除) */
  const touchedNodes = new Set<string>()
  /**
   * 面板确认清掉的条目身份。
   *
   * `clearPending` 只改内存,还没落盘;落盘前 `flush` 会重读文件,
   * 文件里仍留着这些条目 —— 必须按身份再扣一次,否则刚清掉的条目会复活。
   * 只装条目本身,不装 key:同分量上的新条目(新批次 / 新 variable)不能被连坐。
   */
  const clearedEntries: PendingBinding[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  /**
   * 串行链:读写同一份内存索引,任何时刻只有一条在执行。
   * 挂在链尾的 `.catch` 保证链永远是 resolved —— 一次失败不会毒化后续写入。
   */
  let chain: Promise<void> = Promise.resolve()

  const stamp = () => now().toISOString()

  /**
   * 第 8 期:写账本 → 读回确认 → 又被别人改了(CLI 整份写 / 另一处面板写入)
   * 就按条目三方合并再写,最多 `MAX_WRITE_ATTEMPTS` 轮。
   *
   * 面板这边不整份覆盖别人的待合流条目 —— 原来的 flush 也会先重读,
   * 但写完不再看:CLI 恰好在写盘后整份盖掉时,面板这边的条目就没了。
   * 返回是否写成功(失败仍然只记日志,索引只是派生副本)。
   */
  async function writeMerged(base: BindingIndex, next: BindingIndex, baseText: string | null): Promise<boolean> {
    let theirs = base
    let theirsText = baseText
    let candidate: BindingIndex = { ...next, ledgerRevision: nextLedgerRevision(base, next) }

    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
      const written = serializeBindingIndex(candidate)
      const bytes = new TextEncoder().encode(written).length
      if (bytes > maxBytes) {
        // 超出代码文件体积上限 → 跳过这次写入,绑定照常()
        log("too-large", { bytes, limit: maxBytes })
        return false
      }
      try {
        await io.write(written)
      } catch (e) {
        log("write-failed", detail(e))
        return false
      }

      let readback: string | null = null
      try {
        readback = await io.read()
      } catch (e) {
        // 读不到就当作写成了:索引只是派生副本,下一次写入会再合并
        log("read-failed", detail(e))
        return true
      }
      // 还是自己写的 / 还是写之前的原文(读回滞后)→ 都算成功
      if (readback === written || readback === theirsText) return true

      const fresh = parseBindingIndex(readback, pluginVersion)
      const merged = mergeBindingIndexes(theirs, candidate, fresh)
      log("merge-retry", {
        attempt,
        keptFromTheirs: merged.report.keptFromTheirs,
        conflicts: merged.report.conflicts.length,
        nodesWinner: merged.report.nodes?.winner ?? null,
      })
      theirs = fresh
      theirsText = readback
      candidate = merged.index
    }
    log("merge-conflict", { attempts: MAX_WRITE_ATTEMPTS })
    return false
  }

  /**
   * 第 3c 期:把刚从文件读到的新鲜索引并进内存索引。
   *
   * 待合流条目以文件为准(CLI 刚写的要看见);节点条目以内存为准 ——
   * 内存里可能有刚绑定、还没到防抖写盘的节点。
   *
   * ⚠️ 内存里**删掉**的节点(解绑后 recordNode 空绑定)必须一并从新鲜数据里删掉:
   * 只做对象合并会让磁盘上的旧节点复活,派生索引就会留一条幽灵绑定。
   */
  function absorb(fresh: BindingIndex): BindingIndex {
    if (!index) return fresh
    const nodes = { ...fresh.nodes }
    for (const nodeId of touchedNodes) delete nodes[nodeId]
    return { ...fresh, nodes: { ...nodes, ...index.nodes } }
  }

  function detail(error: unknown): Record<string, unknown> {
    return { detail: error instanceof Error ? error.message : String(error) }
  }

  async function load(): Promise<void> {
    if (loaded) return
    loaded = true
    let content: string | null = null
    try {
      content = await io.read()
    } catch (e) {
      // 读不到按「没有索引」处理,下一次写入重建
      log("read-failed", detail(e))
    }
    index = parseBindingIndex(content, pluginVersion)
  }

  function schedule(): void {
    pendingWrite = true
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, debounceMs)
  }

  /** 入队一条内存变更;同步异常也在这里吞掉,调用方(绑定写入)完全不受影响 */
  function enqueue(task: () => Promise<void>): void {
    try {
      chain = chain.then(task).catch(e => log("update-failed", detail(e)))
    } catch (e) {
      log("update-failed", detail(e))
    }
  }

  function recordNode(
    nodeId: string,
    bindings: readonly Binding[],
    controls?: readonly ControlBinding[]
  ): void {
    if (!nodeId) return
    enqueue(async () => {
      await load()
      if (!index) return
      touchedNodes.add(nodeId)
      index =
        controls === undefined
          ? setNodeBindings(index, nodeId, bindings, stamp())
          : setNodeState(index, nodeId, bindings, controls, stamp())
      schedule()
    })
  }

  function replaceAll(
    nodes: ReadonlyMap<string, readonly Binding[]>,
    controls?: ReadonlyMap<string, readonly ControlBinding[]>,
    pages?: ReadonlyMap<string, string>
  ): void {
    enqueue(async () => {
      await load()
      const base = index ?? emptyBindingIndex(pluginVersion)
      const at = stamp()
      // 全站扫描是权威列表 —— 之前的逐节点改动不再需要保护
      touchedNodes.clear()
      index = replaceAllBindings(base, nodes, at, at, controls, pages)
      schedule()
    })
  }

  /** 现读文件 → 内存索引(链上执行,和写入串行) */
  function readIndex(): Promise<BindingIndex> {
    const run = chain.then(async () => {
      let content: string | null = null
      try {
        content = await io.read()
      } catch (e) {
        log("read-failed", detail(e))
      }
      index = absorb(parseBindingIndex(content, pluginVersion))
      loaded = true
      return index
    })
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  function clearPending(entries: readonly PendingBinding[]): void {
    if (entries.length === 0) return
    enqueue(async () => {
      // 重新读文件拿最新的待合流列表(清条目前后 CLI 可能又写了新的)
      let content: string | null = null
      try {
        content = await io.read()
      } catch (e) {
        log("read-failed", detail(e))
      }
      index = absorb(parseBindingIndex(content, pluginVersion))
      loaded = true
      // 记下确认过的身份:flush 重读文件时还要再扣一次(文件里还是旧副本)
      for (const entry of entries) {
        if (!clearedEntries.some(cleared => samePendingEntry(cleared, entry))) clearedEntries.push(entry)
      }
      index = removePendingBindings(index, entries, stamp())
      schedule()
    })
  }

  /**
   * 第 5 期:追加待合流条目并立刻落盘。
   *
   * 和 flush 一样挂在串行链上;写盘前重读文件,把 CLI 刚写的条目一起留住。
   * 待合流条目以文件为准,所以这里不能只改内存就返回 —— 读者(面板合流 / CLI)
   * 都直接读文件。
   */
  function addPending(entries: readonly PendingBinding[]): Promise<boolean> {
    if (entries.length === 0) return Promise.resolve(true)
    const run = chain.then(async () => {
      let content: string | null = null
      try {
        content = await io.read()
      } catch (e) {
        log("read-failed", detail(e))
        return false
      }
      loaded = true
      const base = absorb(parseBindingIndex(content, pluginVersion))
      const next = setPendingBindings(base, entries, stamp())
      const written = await writeMerged(base, next, content)
      if (written) {
        // 写成功后重新读一遍:以磁盘上的合并结果为准(可能含 CLI 的条目)
        try {
          index = absorb(parseBindingIndex(await io.read(), pluginVersion))
        } catch {
          index = next
        }
      }
      return written
    })
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /**
   * 复核 F5:清掉本批条目 + 恢复被盖掉的上一批，一次读、一次写。
   *
   * 面板撤销未合流批次时用。和 `clearPending` 不同，这里必须拿到写成功的结果：
   * 删 / 加是撤销语义的一部分，失败不能当成功。
   */
  function replacePending(
    remove: readonly PendingBinding[],
    add: readonly PendingBinding[]
  ): Promise<boolean> {
    if (remove.length === 0 && add.length === 0) return Promise.resolve(true)
    const run = chain.then(async () => {
      let content: string | null = null
      try {
        content = await io.read()
      } catch (e) {
        log("read-failed", detail(e))
        return false
      }
      loaded = true
      const base = absorb(parseBindingIndex(content, pluginVersion))
      let next = removePendingBindings(base, remove, stamp())
      next = setPendingBindings(next, add, stamp())
      const written = await writeMerged(base, next, content)
      if (written) {
        try {
          index = absorb(parseBindingIndex(await io.read(), pluginVersion))
        } catch {
          index = next
        }
      }
      return written
    })
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  function flush(): Promise<void> {
    const run = chain
      .then(async () => {
        if (!pendingWrite || !index) return
        // 第 3c-fix 期:待合流条目归 CLI 所有 —— 写盘前重读文件,
        // 不能拿内存里的旧 pending 整份覆盖(防抖窗口里 CLI 刚写的条目会消失)。
        let content: string | null
        try {
          content = await io.read()
        } catch (e) {
          // 读不到就不能判断哪些 pending 是别人的 → 这次不写,留到下次。
          // pendingWrite 保持 true;调用方下次 recordNode / flush 时再试。
          log("read-failed", detail(e))
          return
        }
        pendingWrite = false
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        const fresh = parseBindingIndex(content, pluginVersion)
        // 节点仍以内存为准(absorb);pending 以文件现值为准,只扣掉面板确认清掉的
        const pending = (fresh.pending ?? []).filter(
          entry => !clearedEntries.some(cleared => samePendingEntry(cleared, entry))
        )
        // 全站扫描时间 / 写入时间是面板自己的元数据,不能被文件里的旧值盖回去
        const fullScanAt =
          index.fullScanAt !== null && (fresh.fullScanAt === null || index.fullScanAt > fresh.fullScanAt)
            ? index.fullScanAt
            : fresh.fullScanAt
        index = {
          ...absorb(fresh),
          pending,
          fullScanAt,
          updatedAt: index.updatedAt ?? fresh.updatedAt,
        }
        // 复核 D5:项目本来没有这个账本文件、又没有任何条目时,不凭空造一份空文件
        // (面板每次合流都会记节点,无控件的项目不该因此多出空的 CaliperControls.ts)
        if (
          content === null &&
          Object.keys(index.nodes).length === 0 &&
          (index.pending ?? []).length === 0
        ) {
          return
        }
        // 第 8 期:写 + 读回 + 被改了就三方合并重写(不再整份盖掉 CLI 刚写的条目)
        const ok = await writeMerged(fresh, index, content)
        if (ok) {
          // 写成功后磁盘跟上了 —— 之后的吸收不需要再保护这些节点
          touchedNodes.clear()
          // 已经落盘的清除标记不再需要(文件里的旧副本已被覆盖)
          clearedEntries.length = 0
          // 以磁盘上的合并结果为准(可能含 CLI 的条目)
          try {
            index = absorb(parseBindingIndex(await io.read(), pluginVersion))
          } catch {
            // 读不到就保留内存值;下一次写入会再合并
          }
        } else {
          // 复核 S4:写失败不能把 dirty 清掉 —— 下一次 flush / recordNode 要重试。
          pendingWrite = true
        }
      })
      .catch(e => log("flush-failed", detail(e)))
    chain = run
    return run
  }

  return { recordNode, replaceAll, flush, readIndex, clearPending, addPending, replacePending }
}

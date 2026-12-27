/**
 * Caliper 的状态层。
 *
 * UI 组件只跟这个 hook 打交道,不直接碰 adapter,更不碰 framer。
 */

import { framer, type CanvasNode, type FrameNode } from "@framer/plugin"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { mergeBreakpoints } from "../core/breakpoints.ts"
import { resyncBreakpoints } from "../core/breakpointResync.ts"
import { countLogicalLayers, createLogicalIndex } from "../core/logicalCount.ts"
import { LIBRARY_REJECT_BYTES, checkLibrarySize, commitWithSizeGate } from "../storage/librarySize.ts"
import {
  ALL_SLOTS,
  SLOTS,
  applyPatch,
  collapse,
  expand,
  type FusedProperty,
  type Slot,
  type SlotRef,
} from "../core/cssValue.ts"
/**
 * FrameNode 上某个融合属性的字符串值。
 *
 * size 的六个分量是独立原生字段,不走「一条字符串」这条路径(面板 / 联动 / 统一
 * 分别都不含 size),所以这里返回 null。
 */
function fusedText(node: FrameNode, property: FusedProperty): string | null {
  if (property === "size") return null
  return (node as unknown as Record<string, string | null>)[property] ?? null
}

import {
  commonLinks,
  expandThroughLinks,
  link as linkSlots,
  unlink as unlinkSlots,
  type LinkGroups,
} from "../core/links.ts"
import {
  applyPreset,
  presetFromBindings,
  updatePresetFromLayer,
  type Preset,
} from "../core/presets.ts"
import {
  currentMode,
  replacePropertyBindings,
  restore,
  stashCurrent,
  type BoxMode,
} from "../core/modeStash.ts"
import { parseSlotPx, type SelectedNode } from "../core/slotView.ts"
import {
  anchorBindableAt,
  anchorWriteValue,
  isAnchorSlot,
  type AnchorSlot,
} from "../core/anchor.ts"
import { PROPERTY_CATEGORY as PROPERTY_CATEGORY_CORE } from "../core/propertyCategory.ts"
import { pairedNodeIds } from "../core/breakpointOriginalPairing.ts"
import {
  bindingsFromIndex,
  exportToJson,
  importFromJson,
  mergeDocument,
  planBindingImport,
  type MergeStrategy,
} from "../storage/portable.ts"
import { isHardReadOnly, parse, type StorageIssue } from "../storage/serialize.ts"
import type { ParseStatus } from "../storage/serialize.ts"
import {
  baseAfterExternalChange,
  decideExternalChange,
  interpretRemoteContent,
  isOwnWriteEcho,
  replayLatest,
} from "../storage/reconcile.ts"
import {
  createPersistenceController,
  type PersistState,
  type PersistenceController,
} from "../storage/persistenceController.ts"
import type { FlushResult } from "../storage/persistenceController.ts"
import { boundStatus } from "./boundStatus.ts"
import { variablesUsingScale } from "./scaleView.ts"
import { gateExternalDocument } from "./externalChangeGate.ts"
import { importRollbackIsCurrent, type ImportRollbackRecord } from "./importRollbackGate.ts"
import { samePendingEntry } from "../core/bindingIndex.ts"
import { pendingMergeDecision } from "./pendingMergeGate.ts"
import { decodeBindingsCompact } from "../core/nodeDataCodec.ts"
import { createIdleGate } from "./mergeIdleGate.ts"
import { APP_VERSION } from "../version.ts"
import type { MessageKey } from "./i18nDict.ts"
import { joinNames } from "./i18nDict.ts"
import type { ReadOnlyReason } from "./readOnlyTitle.ts"
import { importFlushOutcome, importParseFeedback } from "./importFeedback.ts"
import {
  emptyDocument,
  ANY_BREAKPOINT,
  isValueAllowedForCategory,
  isVariableBinding,
  staticVariableValues,
  STORAGE_KEYS,
  type Binding,
  type DesignVariable,
  type ExprValue,
  type VariableCategory,
  type CaliperDocument,
  type VariableValue,
} from "../core/types.ts"
import { withValueAt } from "../core/valueModel.ts"
import { expressionValues } from "../core/exprInput.ts"
import { planGroupRename, type GroupRenameChange, type GroupRenameErrorCode } from "../core/groupRename.ts"
import { stickyAttributes, stickyBindableAt, stickyValueFromPx } from "../core/sticky.ts"
import { isGridSlot, isPositiveInteger } from "../core/grid.ts"
import {
  RADIUS_SLOTS,
  parseRadiusInput,
  radiusIndividualBlocked,
  radiusTargetText,
  radiusTargetToVariableValue,
  radiusWriteFor,
  type RadiusTarget,
} from "../core/radius.ts"
import {
  parseSizeInput,
  sizeAllows,
  sizeAllowsOff,
  sizeRawWrite,
  sizeTargetText,
  sizeTargetToVariableValue,
  type SizeSlot,
} from "../core/size.ts"
import {
  findRetired,
  newPresetId,
  newVariableId,
} from "../core/idgen.ts"
import * as framerAdapter from "../adapters/framerAdapter.ts"
import type { NodeData } from "../adapters/framerAdapter.ts"
import {
  applyNodeBindings,
  countOrphansForVariableOnPage,
  countPresetUsageOnOtherPages,
  countPresetUsageOnPage,
  runSync,
  type SyncProgress,
} from "../services/syncEngine.ts"
import { backfillMissingLayers, mergePendingBindings, realBackfillDeps, realPendingMergeDeps } from "../services/pendingBindingService.ts"
import { useI18n } from "./useI18n.ts"
import { makePermissionApi, usePermissionChecks } from "./usePermissions.ts"
import { requiredProtected, type ActionId } from "../core/permissions.ts"
import {
  appendBatch,
  diffSnapshots,
  findBatch,
  mergeHistoryBatches,
  newBatchId,
  parseHistory,
  serializeHistory,
  type BatchRecord,
  type BindingSnapshot,
  type ProjectHistory,
} from "../core/caliperHistory.ts"
import { applyUndo, latestRedoBatch, latestUndoBatch, planPanelRestore } from "../core/undoPlan.ts"
import { buildPanelBatchRecord, collectBindingChanges } from "./panelHistory.ts"

/** 把异常翻成人话 —— CaliperError 有 code 就查字典,其它的原样显示 */
export function errorText(
  e: unknown,
  t: (k: MessageKey, v?: Record<string, string | number>) => string
): string {
  if (e instanceof framerAdapter.CaliperError) return t(e.code as MessageKey, e.vars)
  return e instanceof Error ? e.message : String(e)
}

/** 每个属性该用哪一类 variable —— 建 variable 时据此自动推断 category */
/** 状态消息 —— 只带 key 和参数,渲染时才翻译 */
export interface StatusMessage {
  key: MessageKey
  vars?: Record<string, string | number>
}

/**
 * 撞名待决 —— 新建 variable / preset 时名字推出的 id 已退休、
 * 且当前页还有孤儿绑定(或图层)指向它,挂起创建等用户选。
 *
 * `Create as new` 是安全默认拿焦点;`Reconnect them` 会重写画布值(破坏性)。
 * cancel = 放弃这次创建。
 */
export interface CollisionPrompt {
  kind: "variable" | "preset"
  name: string
  /** 当前页孤儿绑定数 / 仍套着该预设的图层数 */
  layers: number
  resolve: (choice: "as-new" | "reconnect" | "cancel") => void
}

export const PROPERTY_CATEGORY: Record<FusedProperty, VariableCategory> = PROPERTY_CATEGORY_CORE

export interface SelectionState {
  /** 支持绑定的选中节点 */
  nodes: FrameNode[]
  snapshots: framerAdapter.NodeSnapshot[]
  /** 算格子显示用的精简形式 */
  selected: SelectedNode[]
  /** 各节点共有的联动关系(多选时不一致就按未联动处理) */
  links: LinkGroups
  /** 各节点共用的预设 id;不一致或没套过为 null */
  presetId: string | null
  /** 每个属性当前生效的是统一还是分别 */
  modes: Partial<Record<FusedProperty, BoxMode>>
  /** 选中了东西,但没有一个支持 padding / gap / radius */
  unsupported: boolean
  /** 选中的**逻辑图层**数(跨断点副本算 1)—— 提示数字统一用它 */
  logicalCount: number
  /** 没开布局的**逻辑图层**数 */
  logicalNoLayout: number
}

const EMPTY_SELECTION: SelectionState = {
  nodes: [],
  snapshots: [],
  selected: [],
  links: {},
  presetId: null,
  modes: {},
  unsupported: false,
  logicalCount: 0,
  logicalNoLayout: 0,
}

export function useCaliper() {
  const { t, lang } = useI18n()
  // 四个受保护权限集中订阅(权限变化时界面实时更新)
  const permissionChecks = usePermissionChecks()
  const [docExists, setDocExists] = useState(true)
  const permissionApi = useMemo(
    () => makePermissionApi(permissionChecks, docExists),
    [permissionChecks, docExists]
  )
  const [doc, setDoc] = useState<CaliperDocument>(emptyDocument)
  const [loading, setLoading] = useState(true)
  const [warnings, setWarnings] = useState<StorageIssue[]>([])
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION)
  const [busy, setBusy] = useState(false)
  /**
   * 瞬时反馈。
   *
   * ⚠️ 存的是**消息 key + 参数**,不是拼好的字符串 ——
   * 状态层不该知道界面是什么语言。之前这里直接拼中文,
   * 结果切到英文时整片状态提示都还是中文(而且人肉排查一定会漏)。
   */
  const [status, setStatusRaw] = useState<StatusMessage | null>(null)
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * 撞名待决 —— 名字推出的 id 已退休、且当前页还有孤儿绑定(或图层)
   * 指向它时,挂起创建等用户选。App 层渲染 ConfirmDialog。
   *
   * 🔴 `Create as new` 是安全默认拿焦点(Reconnect 会重写画布值,是破坏性的);
   * 两条路都要有便利出口 —— as-new 后孤儿保持琥珀、Library 顶部 banner 出现。
   */
  const [pendingCollision, setPendingCollision] = useState<CollisionPrompt | null>(null)

  /**
   * D5 / :最近一次成功导入的回退信息 —— 导入前文档快照 +
   * merged.doc 的身份 + 策略 + 是否应用了绑定。用户可一键撤销恢复到导入前状态。
   *
   * 🔴 `importedDoc` 存的是导入后库文档的对象引用:库文档只整体换对象、
   * 从不原地改,「当前文档还是它」严格等价于「导入后没人动过库」。
   * 回退是否暴露 / 是否执行都过 importRollbackGate 的同一判据。
   */
  const [lastImportRollback, setLastImportRollback] = useState<ImportRollbackRecord | null>(null)

  // 通知时长 +2000ms(2600 → 4600)。改这一处常量,不要散落写死。
  const STATUS_DURATION_MS = 4600

  const setStatus = useCallback(
    (key: MessageKey | null, vars?: Record<string, string | number>) => {
      if (statusTimer.current) clearTimeout(statusTimer.current)
      setStatusRaw(key === null ? null : { key, vars })
      if (key !== null) {
        statusTimer.current = setTimeout(() => setStatusRaw(null), STATUS_DURATION_MS)
      }
    },
    []
  )

  useEffect(() => () => {
    if (statusTimer.current) clearTimeout(statusTimer.current)
    if (importFollowUpTimer.current) clearTimeout(importFollowUpTimer.current)
  }, [])

  // 写入后要用最新的 doc 重新解析绑定,但回调是闭包捕获的 —— 用 ref 拿最新值
  const docRef = useRef(doc)
  docRef.current = doc
  // reload 未完成前不许 refreshBreakpoints 落盘 —— 否则会把只归纳出断点的
  // 半成品文档写回 code file,variable 库直接清空。
  const loadingRef = useRef(true)

  // ── 落盘节流+ 持久化状态机──────────────
  // 内存态(setDoc / docRef)每次改动立刻更新,但写盘要节流:
  // 1. 防抖 200ms —— 拖数值时停下来才写
  // 2. 单飞 + 合并写 —— 任何时刻只有一个写盘在飞;写入途中来了新改动,
  // 只记最新 doc,这次写完用它再写一次
  // 不加这个,连续拖动 variable 数值会多个写盘重叠飞行、落到同一个 code file,
  // Framer 保存队列找不到 save id → 弹 `Caliper Assertion Error: No save id found`。
  //
  // 队列抽成可注入的 persistenceController(规格 要求可单测),
  // 状态机:写成功才算保存 · 失败保留快照可重试 · 没权限/损坏/新 schema 只读。
  const persistControllerRef = useRef<PersistenceController | null>(null)
  const tRef = useRef(t)
  tRef.current = t
  const langRef = useRef(lang)
  langRef.current = lang
  const permsRef = useRef({
    create: permissionChecks.createCodeFile,
    set: permissionChecks.setFileContent,
  })
  permsRef.current = {
    create: permissionChecks.createCodeFile,
    set: permissionChecks.setFileContent,
  }
  const docExistsRef = useRef(true)

  /**
   * 第 2 期:本插件最近一次写出去的文档。
   *
   * P0-3:在 `setFileContent` 的 await **之前**记下待写文档 —— 回调可能比写盘的
   * promise 先到;写失败时清掉。回声判定只认「解析后的文档和它深度相等(含 revision)」,
   * 不能只比 revision(同版本号的并发写入会被误吞),也不能只比原文(Framer 可能改写格式)。
   */
  const selfWriteDocument = useRef<CaliperDocument | null>(null)

  /**
   * 第 3 条:执行时再查一次 —— 权限可能在点击之后才变。
   *
   * 不通过就 notify + 直接返回,**绝不先改内存文档再等写盘失败**
   * (那正是审核员说的 "relying on the API call to fail")。
   */
  const ensureAllowed = useCallback(
    (action: ActionId): boolean => {
      const needed = requiredProtected(action, docExistsRef.current)
      if (!needed.every(method => framer.isAllowedTo(method))) {
        void framerAdapter.notify(tRef.current("perm.denied"), "error")
        setStatus("perm.denied")
        return false
      }
      return true
    },
    [setStatus]
  )

  if (!persistControllerRef.current) {
    persistControllerRef.current = createPersistenceController({
      docExists: () => docExistsRef.current,
      canCreateCodeFile: () => permsRef.current.create,
      canSetFileContent: () => permsRef.current.set,
      saveDocument: async doc => {
        // 在 await 之前记下待写文档(回声判定用);写失败就清掉,失败的内容不算「自己写的」
        selfWriteDocument.current = doc
        try {
          await framerAdapter.saveDocument(doc)
        } catch (e) {
          if (selfWriteDocument.current === doc) selfWriteDocument.current = null
          throw e
        }
      },
      // 第 2 期:写之前重读文件,内容变了就合并,不拿内存里的旧库覆盖别人
      readRemoteDocument: async () => {
        const content = await framerAdapter.readDocumentContent()
        return interpretRemoteContent(content, {
          docExists: docExistsRef.current,
          base: persistControllerRef.current?.base ?? null,
        })
      },
      applyMergedDocument: (merged, conflicts) => {
        // 合并结果立刻回写内存 —— 否则界面还显示旧库,下一次编辑又基于旧值
        setDoc(merged)
        docRef.current = merged
        if (conflicts.length > 0) {
          setStatus("status.libraryConflictKeptOutside", {
            names: joinNames(langRef.current, conflicts.map(c => c.name)),
          })
        } else {
          setStatus("status.libraryChangedOutside")
        }
      },
      remoteFailureMessage: reason =>
        tRef.current(
          reason === "corrupt"
            ? "persist.readOnlyCorrupt"
            : reason === "newer-schema"
              ? "persist.readOnlyNewer"
              : reason === "older-schema"
                ? "err.olderSchema"
                : "persist.writeFailed"
        ),
      notify: (message, variant) => framerAdapter.notify(message, variant),
      noPermissionMessage: () => tRef.current("persist.noPermission"),
      errorMessage: e => errorText(e, tRef.current),
    })
  }
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 对外暴露的持久化状态 + 只读原因 + 原始文件内容(恢复路径)
  const [persistState, setPersistState] = useState<PersistState>("saved")
  const [readOnlyReason, setReadOnlyReason] = useState<ReadOnlyReason>(null)
  const [rawContent, setRawContent] = useState<string | null>(null)
  // 附二:库体积闸门 —— 超过 700 KB 提示、超过 900 KB 拒绝(拒绝时内存不动,见 commit)
  const [libraryNearFull, setLibraryNearFull] = useState<number | null>(null)

  const flushPersist = useCallback(async () => {
    const c = persistControllerRef.current
    if (!c) return
    const result = await c.flush()
    setPersistState(c.state)
    // 第 2 期:写前重读失败(corrupt / 新版文件)→ 只读,原因和只读标题同一份判定
    const failure = c.remoteFailureReason
    if (failure === "corrupt" || failure === "newer-schema") setReadOnlyReason(failure)
    else if (result === "locked") setReadOnlyReason(prev => prev ?? "corrupt")
  }, [])

  // ── 第 6 期:撤销历史(面板和 Agent 共用一份 `CaliperHistory.ts`) ────────
  //
  // 一次「操作」= 一批:动手前后各拍一次库 + 受影响图层,收进同一份历史。
  // 嵌套操作(建 variable 并顺手绑定)合成一批 —— 一个 Cmd+Z 整步回去。
  const projectIdRef = useRef("")
  useEffect(() => {
    let alive = true
    void framerAdapter
      .getProjectId()
      .then(id => {
        if (alive) projectIdRef.current = id
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const openBatchRef = useRef<{
    operations: string[]
    doc: CaliperDocument
    nodeIds: string[]
    frames: Map<string, framerAdapter.CapturedFrameState> | null
  } | null>(null)
  /** 历史文件读写串行 —— 连续两批不能互相覆盖 */
  const historyChainRef = useRef<Promise<void>>(Promise.resolve())
  /** 历史写失败只报一次(状态条文案 undo.historyFailed) */
  const historyFailureNotified = useRef(false)
  /** 撤销自己写库时不重复记一批 */
  const skipRecordRef = useRef(false)

  const enqueueHistory = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = historyChainRef.current.then(task)
    historyChainRef.current = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }, [])

  const reportHistoryFailure = useCallback(() => {
    if (historyFailureNotified.current) return
    historyFailureNotified.current = true
    // 写历史失败不阻止操作本身,只报一次
    setStatus("undo.historyFailed")
  }, [setStatus])

  const appendHistory = useCallback(async (record: BatchRecord) => {
    // 控件留底拆去 CaliperControlHistory.ts(和 CLI commit 同口径):
    // control 快照进主历史会被旧版 undo 读成缺 slot 的恢复项(复核 E2 的语义隔离)
    const controlBindings = (record.bindings ?? []).filter(binding => binding.property === "control")
    const fixedBindings = (record.bindings ?? []).filter(binding => binding.property !== "control")
    const mainRecord: BatchRecord = { ...record }
    delete (mainRecord as { bindings?: BatchRecord["bindings"] }).bindings
    if (fixedBindings.length > 0) mainRecord.bindings = fixedBindings
    const mainHasContent =
      fixedBindings.length > 0 ||
      Object.keys(record.before ?? {}).length > 0 ||
      Object.keys(record.after ?? {}).length > 0 ||
      record.scaleBefore !== undefined ||
      record.scaleAfter !== undefined
    const controlHasContent = controlBindings.length > 0
    if (!mainHasContent && !controlHasContent) return
    // 复核 F7:两份历史不是原子写。两边都写时先标 incomplete，两份都写成功后再标完整；
    // 第二份失败时第一份不会变成可被 Cmd+Z 发现的「幽灵批次」。
    const dual = mainHasContent && controlHasContent

    const appendTo = async (
      target: BatchRecord,
      read: () => Promise<string | null>,
      save: (content: string) => Promise<void>
    ): Promise<void> => {
      // 第 8 期:重读 → 追加到**最新**内容 → 写 → 读回确认;CLI 同时在追加时重试,
      // 不拿刚才读到的旧副本把对方那一批盖掉(最多 3 轮)。
      for (let attempt = 1; attempt <= 3; attempt++) {
        const content = await read()
        const history = parseHistory(content)
        if (findBatch(history, target.batchId)) return
        const appended = appendBatch(history, target, { updatedAt: target.createdAt })
        await save(serializeHistory(appended.history))
        const readback = await read()
        if (readback !== null && findBatch(parseHistory(readback), target.batchId)) return
      }
      throw new Error("history kept changing; the batch was not recorded")
    }

    const complete = async (
      batchId: string,
      read: () => Promise<string | null>,
      save: (content: string) => Promise<void>
    ): Promise<void> => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const content = await read()
        const history = parseHistory(content)
        const batch = findBatch(history, batchId)
        if (!batch) throw new Error("the batch disappeared before it could be marked complete")
        if (batch.incomplete !== true) return
        const next = {
          ...history,
          batches: history.batches.map(candidate =>
            candidate.batchId === batchId ? { ...candidate, incomplete: false } : candidate
          ),
        }
        await save(serializeHistory(next))
        const readback = await read()
        const saved = readback === null ? null : findBatch(parseHistory(readback), batchId)
        if (saved !== null && saved.incomplete !== true) return
      }
      throw new Error("history could not be marked complete")
    }

    const writes: {
      target: BatchRecord
      read: () => Promise<string | null>
      save: (content: string) => Promise<void>
    }[] = []
    if (mainHasContent) {
      writes.push({
        target: dual ? { ...mainRecord, incomplete: true } : mainRecord,
        read: framerAdapter.readHistoryContent,
        save: framerAdapter.saveHistoryContent,
      })
    }
    if (controlHasContent) {
      writes.push({
        target: {
          ...record,
          before: {},
          after: {},
          bindings: controlBindings,
          ...(dual ? { incomplete: true as const } : {}),
        },
        read: framerAdapter.readControlHistoryContent,
        save: framerAdapter.saveControlHistoryContent,
      })
    }
    for (const write of writes) await appendTo(write.target, write.read, write.save)
    if (dual) {
      for (const write of writes) await complete(write.target.batchId, write.read, write.save)
    }
  }, [])

  const recordBatch = useCallback(
    (record: BatchRecord): Promise<boolean> =>
      enqueueHistory(async () => {
        try {
          await appendHistory(record)
          historyFailureNotified.current = false
          return true
        } catch {
          reportHistoryFailure()
          return false
        }
      }),
    [appendHistory, enqueueHistory, reportHistoryFailure]
  )

  /**
   * 库改动的待记批次。
   *
   * 拖数值 / 连改几格会连着 commit 好几次 —— 500ms 内的连续改动合成一批,
   * 一个 Cmd+Z 退回这一串,而不是每次抖动一条历史(50 批上限很快被挤掉)。
   */
  const pendingDocRecordRef = useRef<{
    before: CaliperDocument
    after: CaliperDocument
    timer: ReturnType<typeof setTimeout> | null
  } | null>(null)
  /** 卸载时补写(尽力而为)—— 定时器回调里用 ref 拿最新实现 */
  const flushDocRef = useRef<() => void>(() => {})

  /** 库改动自动记一批(所有走 commit 的库操作都覆盖,含将来加刻度基准的那条线) */
  const recordDocChange = useCallback(
    (before: CaliperDocument, after: CaliperDocument) => {
      const pending = pendingDocRecordRef.current
      if (pending) {
        pending.after = after
        if (pending.timer) clearTimeout(pending.timer)
        pending.timer = setTimeout(() => {
          if (pendingDocRecordRef.current === pending) flushDocRef.current()
        }, 500)
        return
      }
      const entry = {
        before,
        after,
        timer: null as ReturnType<typeof setTimeout> | null,
      }
      entry.timer = setTimeout(() => {
        if (pendingDocRecordRef.current === entry) flushDocRef.current()
      }, 500)
      pendingDocRecordRef.current = entry
    },
    []
  )

  /** 把待记的库改动立刻写进历史(撤销 / 画布批次开始前先清掉) */
  const flushPendingDocRecord = useCallback(() => {
    const pending = pendingDocRecordRef.current
    if (!pending) return
    pendingDocRecordRef.current = null
    if (pending.timer) clearTimeout(pending.timer)
    const record = buildPanelBatchRecord({
      batchId: newBatchId(),
      projectId: projectIdRef.current,
      createdAt: new Date().toISOString(),
      operations: ["library.change"],
      beforeDoc: pending.before,
      afterDoc: pending.after,
      bindings: [],
    })
    if (record) void recordBatch(record)
  }, [recordBatch])
  flushDocRef.current = flushPendingDocRecord

  /** 选中图层 + 跨断点配对的一组 id —— 绑定 / 预设会写到整组 */
  const captureIdsForSelection = useCallback(async (): Promise<string[]> => {
    const nodes = selection.nodes
    if (nodes.length === 0) return []
    const ids = new Set<string>(nodes.map(node => node.id))
    try {
      const pairing = await framerAdapter.getPairingMap()
      for (const node of nodes) {
        for (const peer of pairedNodeIds(framerAdapter.describeNodePairing(node), pairing.map)) ids.add(peer)
      }
    } catch {
      // 配不上就只拍选中的那几个;撤销时读不到的自然跳过
    }
    return [...ids]
  }, [selection.nodes])

  /**
   * 一批收尾:拍「改后」、和「改前」比出绑定留底、写进历史。
   * 什么都没变就不写空批次。
   */
  const closePanelBatch = useCallback(
    async (batch: {
      operations: string[]
      doc: CaliperDocument
      nodeIds: string[]
      frames: Map<string, framerAdapter.CapturedFrameState> | null
    }) => {
      try {
        const afterDoc = docRef.current
        const afterFrames =
          batch.nodeIds.length > 0 ? await framerAdapter.captureNodeStates(batch.nodeIds) : null
        const bindings = batch.frames && afterFrames ? collectBindingChanges(batch.frames, afterFrames) : []
        const record = buildPanelBatchRecord({
          batchId: newBatchId(),
          projectId: projectIdRef.current,
          createdAt: new Date().toISOString(),
          operations: batch.operations,
          beforeDoc: batch.doc,
          afterDoc,
          bindings,
        })
        if (record) recordBatch(record)
      } catch {
        reportHistoryFailure()
      }
    },
    [recordBatch, reportHistoryFailure]
  )

  /**
   * 包一次面板操作;嵌套时并进同一批(只加操作名,不重拍前后)。
   *
   * 历史写失败只报一次,操作本身照常完成 —— 和规格「写历史失败不阻止操作」一致。
   */
  type OpenPanelBatch = {
    operations: string[]
    doc: CaliperDocument
    nodeIds: string[]
    frames: Map<string, framerAdapter.CapturedFrameState> | null
  }

  /** 开一批(嵌套时并进外层,返回 null 表示不需要自己收尾) */
  const beginPanelBatch = useCallback((
    operation: string,
    nodeIds: readonly string[],
    frames: Map<string, framerAdapter.CapturedFrameState> | null
  ): OpenPanelBatch | null => {
    const open = openBatchRef.current
    if (open) {
      open.operations.push(operation)
      return null
    }
    const batch: OpenPanelBatch = {
      operations: [operation],
      doc: docRef.current,
      nodeIds: [...new Set(nodeIds)],
      frames,
    }
    openBatchRef.current = batch
    return batch
  }, [])

  /** 收尾:拍「改后」、写历史(嵌套的 batch 为 null,什么都不做) */
  const endPanelBatch = useCallback((batch: OpenPanelBatch | null): void => {
    if (!batch) return
    if (openBatchRef.current !== batch) return
    openBatchRef.current = null
    void closePanelBatch(batch)
  }, [closePanelBatch])

  /** 动手前拍一批的「改前」:受影响图层的 id + 当前样子 */
  const preparePanelBatch = useCallback(
    async (operation: string, nodeIds: readonly string[]): Promise<OpenPanelBatch | null> => {
      // 先把待记的库改动落成一批,批次顺序和操作顺序一致
      flushPendingDocRecord()
      const frames = nodeIds.length > 0 ? await framerAdapter.captureNodeStates(nodeIds) : null
      return beginPanelBatch(operation, nodeIds, frames)
    },
    [beginPanelBatch, flushPendingDocRecord]
  )

  /**
   * 同步(单页 / 全站)记一批:同步只写画布,这里只收画布前后值。
   * 条目用 `canvasOnly` —— 撤销时只比画布,不碰账本。
   */
  const recordSyncBatch = useCallback(
    (
      operation: string,
      items: readonly {
        nodeId: string
        property: FusedProperty
        slot?: string
        before: string | null
        after: string
      }[]
    ) => {
      if (items.length === 0) return
      const bindings: BindingSnapshot[] = []
      const seen = new Set<string>()
      for (const item of items) {
        // grid 每个分量一条;其余属性按整条属性记一次
        const slot = item.slot ?? (SLOTS[item.property] as readonly string[])[0] ?? ""
        const key = `${item.nodeId}\u0000${item.property}${
          item.property === "grid" || item.property === "size" || item.property === "anchor"
            ? `\u0000${slot}`
            : ""
        }`
        if (seen.has(key)) continue
        seen.add(key)
        bindings.push({
          nodeId: item.nodeId,
          property: item.property,
          slot,
          beforeVariable: null,
          afterVariable: null,
          beforePending: null,
          afterPending: null,
          canvasBefore: item.before,
          canvasAfter: item.after,
          panel: true,
          canvasOnly: true,
        })
      }
      const record = buildPanelBatchRecord({
        batchId: newBatchId(),
        projectId: projectIdRef.current,
        createdAt: new Date().toISOString(),
        operations: [operation],
        beforeDoc: docRef.current,
        afterDoc: docRef.current,
        bindings,
      })
      if (record) recordBatch(record)
    },
    [recordBatch]
  )

  useEffect(() => () => {
    if (persistTimer.current) {
      clearTimeout(persistTimer.current)
      persistTimer.current = null
    }
    // 第 4b 期:还没到空闲点的合流直接取消 —— 面板都关了,没有下一次重试的意义
    mergeGateRef.current?.cancel()
    // 面板关闭前,把还没落盘的改动写出去(尽力而为 —— 有写盘在飞就不插队,
    // 避免两个写盘重叠又把保存队列搅乱)。卸载清理不许吞:失败必须通知。
    void persistControllerRef.current?.dispose()
    // 第 6 期:还在 500ms 合并窗口里的库改动先记进历史,别随面板关闭丢掉
    flushDocRef.current()
    // 派生绑定索引同样在防抖里等着,关闭前尽力落盘一次(失败照常吞掉,不影响绑定)
    void framerAdapter.flushBindingIndex()
    // 复核 S4:控件账本也有防抖写入，卸载时一起 flush
    void framerAdapter.flushControlIndex()
  }, [])

  // ── 第 3c 期:待合流(Agent 写的绑定)────────────────────
  // 首次加载未完成前不判外部改动(修 11-11 打开面板的误报)
  const initialLoadDoneRef = useRef(false)
  /** 首次加载期间到达的订阅回调 —— 加载完再按内容决定是否处理 */
  const pendingInitialFiles = useRef<readonly framerAdapter.CodeFileSnapshot[] | null>(null)
  /** reload 定义在 applyExternalCodeFiles 之前 —— 用 ref 调最新实现,避免循环依赖 */
  const applyExternalRef = useRef<(files: readonly framerAdapter.CodeFileSnapshot[]) => void>(() => {})

  // ── 第 4b 期:择闲合流 + 小条状态 ─────────────────────────
  // 账本一变不再固定等 2 秒,而是等人连续 3 秒没有操作(选区变化 / 画布改动)再写 ——
  // 插件写节点 plugin data 会进人的撤销历史,挑空闲写才不打断 Cmd+Z。
  // 完整面板和小条用的是这一份,没有第二套合流。
  const mergeGateRef = useRef<ReturnType<typeof createIdleGate> | null>(null)
  if (!mergeGateRef.current) mergeGateRef.current = createIdleGate()
  const mergeGate = mergeGateRef.current
  /** 账本里还有多少条没写进去(小条显示「{n} 处待写入」) */
  const [mergeWaiting, setMergeWaiting] = useState(0)
  /** 最近一次真写进去的条数与时间(小条显示 4 秒「已应用」) */
  const [mergeApplied, setMergeApplied] = useState<{ n: number; at: number } | null>(null)
  const lastIndexContent = useRef<string | null>(null)
  /** 复核 F1:控件账本是独立文件，必须单独比较内容，否则纯控件变更叫不醒合流 */
  const lastControlIndexContent = useRef<string | null>(null)
  const mergingPending = useRef(false)
  /** 合流的串行队列 —— 账本连变时排队跑,不并发写同一份节点数据 */
  const mergeChain = useRef<Promise<void>>(Promise.resolve())

  const noteHumanActivity = useCallback(() => {
    mergeGate.touch()
  }, [mergeGate])

  /**
   * 把账本里的待合流条目合进节点。
   *
   * 规则:写后读回确认,确认的条目才清;
   * 节点已不存在的清掉并计数;其余留着下次重试。合流失败不打扰用户 ——
   * 条目还在账本里,下次打开面板会再试。
   */
  const syncPendingBindings = useCallback(async () => {
    if (mergingPending.current) return
    mergingPending.current = true
    try {
      const result = await mergePendingBindings(realPendingMergeDeps())
      if (result.applied > 0) {
        setStatus("status.agentBindingsApplied", { n: result.applied })
        setMergeApplied({ n: result.applied, at: Date.now() })
      }
      // 同一分量人和 Agent 都改过:待合流先赢,状态条点名(覆盖上一条计数)
      if (result.kept.length > 0) {
        setStatus("status.agentBindingsKept", {
          names: joinNames(langRef.current, result.kept.map(item => item.name)),
        })
      }
      // 没确认 / 读不出来的条目还留在账本里,继续显示「待写入」等下一次
      setMergeWaiting(Math.max(0, result.attempted - result.applied - result.dropped))
    } catch {
      // 失败保持沉默:条目没清,下次重试。面板不该因为账本读写出错而报错。
    } finally {
      mergingPending.current = false
    }
  }, [setStatus])

  const schedulePendingMerge = useCallback(() => {
    mergeGate.schedule(() => {
      // 串行化:上一批还在写(清条目也会改账本)时,排到它后面,不丢这次请求,
      // 否则小条会一直停在「待写入」
      mergeChain.current = mergeChain.current
        .then(() => syncPendingBindings())
        .catch(() => {})
    })
  }, [mergeGate, syncPendingBindings])

  // 选区变化 = 人动了:重新数 3 秒。首次加载那次不算(打开面板不该被当成编辑)。
  const selectionKey = selection.nodes.map(node => node.id).join("|")
  const lastActivitySelection = useRef(selectionKey)
  useEffect(() => {
    if (selectionKey === lastActivitySelection.current) return
    lastActivitySelection.current = selectionKey
    if (!initialLoadDoneRef.current) return
    mergeGate.touch()
  }, [selectionKey, mergeGate])

  // ── 加载文档 ───────────────────────────────────────────────

  const reload = useCallback(async (): Promise<ParseStatus | null> => {
    setLoading(true)
    loadingRef.current = true
    try {
      const loaded = await framerAdapter.loadDocument()
      let next = loaded.doc

      // 每次 reload 都重新归纳断点,但**按名字合并** —— 不能整表替换,
      // 否则 variable 的 values 按旧 id 作键的部分全部变成孤儿。
      const physical = await framerAdapter.readPhysicalBreakpoints()
      if (physical.length > 0) {
        next = { ...next, breakpoints: mergeBreakpoints(next.breakpoints, physical) }
      }

      // 文件不存在 = empty(正常首次使用,不是 corrupt);
      // corrupt / newer-schema = 硬只读,禁止任何 commit 落盘;
      // older-schema **不进 locked** —— 老文件不锁死插件(本轮修的核心)。
      docExistsRef.current = !loaded.isNew
      setDocExists(!loaded.isNew)
      setRawContent(loaded.rawContent)
      const locked = isHardReadOnly(loaded.status)
      // 第 2 期:base = 文件里读到的原样(不是合并了画布断点后的 next)——
      // 三方合并要和「文件当时写的什么」比,否则画布推导出的断点会被当成外部改动。
      persistControllerRef.current?.init({ docExists: !loaded.isNew, locked, doc: loaded.doc })
      setPersistState(persistControllerRef.current?.state ?? "saved")
      setReadOnlyReason(
        loaded.status === "corrupt"
          ? "corrupt"
          : loaded.status === "newer-schema"
            ? "newer-schema"
            : null
      )

      setDoc(next)
      docRef.current = next
      // 加载进来的库本身就可能快满了 —— 提示不能只在下一次编辑后才出现
      const loadedSize = checkLibrarySize(next)
      setLibraryNearFull(loadedSize.level === "ok" ? null : loadedSize.bytes)
      setWarnings(loaded.warnings)
      // 第 3c 期:reload 读到的原文也算「已处理」—— 同一份内容的订阅回调
      // 不该再被当成外部改动(11-11 打开面板的误报,见 externalChangeGate.ts)
      inspectedDocumentContent.current = loaded.rawContent
      if (!initialLoadDoneRef.current) {
        initialLoadDoneRef.current = true
        const pendingFiles = pendingInitialFiles.current
        pendingInitialFiles.current = null
        // 加载期间真有外部改动(内容和刚读到的不同)才补跑一次
        const pendingDocument = pendingFiles?.find(file => file.name === STORAGE_KEYS.documentFile)
        if (pendingFiles && (pendingDocument?.content ?? null) !== loaded.rawContent) {
          applyExternalRef.current(pendingFiles)
        }
        // 面板打开时先合一次账本(Agent 不开面板写的绑定),再回填复制图层
        void (async () => {
          await syncPendingBindings()
          // 规则 5:复制图层(节点数据有、账本没有)补进索引;后台跑,失败不影响面板
          await backfillMissingLayers(realBackfillDeps()).catch(() => {})
        })()
      }
      // 返回重读后的 ParseStatus —— Reset 自检要拿它指认根因
      // (older-schema = 读写不是同一个文件 / ok = 库清了但 UI 没重渲染)。
      return loaded.status
    } catch (e) {
      setWarnings([
        { code: "err.importFailed", vars: { detail: e instanceof Error ? e.message : String(e) } },
      ])
      return null
    } finally {
      setLoading(false)
      loadingRef.current = false
    }
  }, [syncPendingBindings])

  useEffect(() => {
    void reload()
  }, [reload])

  /**
   * 改文档 —— 内存态立刻更新(UI 不等),落盘防抖 + 单飞合并写。
   * 见上面「落盘节流」的注释:每次改动 setDoc / docRef 即时生效,
   * 只有 `setFileContent` 被节流,用户不该感觉到延迟。
   */
  const commit = useCallback(
    (next: CaliperDocument): boolean =>
      // 体积闸门只在 commitWithSizeGate 里实现一次。拒绝 = 不采纳这次改动,
      // 内存和持久化控制器都不动;返回 false,调用方必须立即停下、不碰画布。
      commitWithSizeGate(next, {
        reject: bytes => {
          const vars = {
            bytes: Math.round(bytes / 1024),
            limit: Math.round(LIBRARY_REJECT_BYTES / 1024),
          }
          setStatus("err.libraryTooLarge", vars)
          void framerAdapter.notify(tRef.current("err.libraryTooLarge", vars), "error")
        },
        nearFull: setLibraryNearFull,
        apply: accepted => {
          const previous = docRef.current
          setDoc(accepted)
          docRef.current = accepted
          persistControllerRef.current?.submit(accepted)
          setPersistState(persistControllerRef.current?.state ?? "unsaved")
          if (persistTimer.current) clearTimeout(persistTimer.current)
          persistTimer.current = setTimeout(() => void flushPersist(), 200)
          // 第 6 期:库改动自动记一批;在外层批次里 / 撤销自己写库时不重复记
          if (!skipRecordRef.current && !openBatchRef.current) recordDocChange(previous, accepted)
        },
      }),
    [flushPersist, setStatus, recordDocChange]
  )

  // ── 第 2 期:订阅外部对 CaliperVariables.ts 的改动 ─────────────
  //
  // 规则(派活单 ,第 2a 期改为按内容判定):
  // · 自己刚写出去的回声(解析后含 revision 深度相等)→ 忽略;
  // · 内容等于 local,或有未保存改动时等于 base → 忽略;
  // · 内存没有未保存改动 → 直接换成文件里的版本;
  // · 有未保存改动 → 三方合并后落盘(冲突点名,保留已落盘的一方)。
  const applyingExternal = useRef(false)
  /** 处理期间又到的回调 —— 只记最新一份,这一轮结束补跑一次 */
  const pendingExternalFiles = useRef<readonly framerAdapter.CodeFileSnapshot[] | null>(null)
  /** 上次已经处理过的文件原文 —— 同一份内容重复回调时不重解析(绑定索引也在同一批回调里) */
  const inspectedDocumentContent = useRef<string | null>(null)


  const applyExternalCodeFiles = useCallback(
    async (files: readonly framerAdapter.CodeFileSnapshot[]) => {
      // 第 3c 期:首次加载没完成 / 同一份内容 → 不处理(修打开面板时的误报)
      const documentFile = files.find(candidate => candidate.name === STORAGE_KEYS.documentFile)
      const action = gateExternalDocument({
        initialLoadDone: initialLoadDoneRef.current,
        writtenByUs: documentFile ? framerAdapter.wasWrittenByUs(documentFile.content) : false,
        content: documentFile ? documentFile.content : null,
        inspected: inspectedDocumentContent.current,
      })
      if (action === "defer") {
        pendingInitialFiles.current = files
        return
      }

      // 账本(CaliperBindings.ts)变化 → 挑人空闲时合流;库文件的变化走下面原有逻辑
      const indexFile = files.find(candidate => candidate.name === STORAGE_KEYS.bindingIndexFile)
      const indexContent = indexFile ? indexFile.content : null
      const controlIndexFile = files.find(candidate => candidate.name === STORAGE_KEYS.controlLedgerFile)
      const controlIndexContent = controlIndexFile ? controlIndexFile.content : null
      // 复核 F1:两本账任一变化都要重算待合流条数并调度同一串行合流。
      // 只比较固定账本时，CLI 纯控件变更会让 pending 一直躺着直到重开面板。
      const decision = pendingMergeDecision(
        { index: lastIndexContent.current, controlIndex: lastControlIndexContent.current },
        { index: indexContent, controlIndex: controlIndexContent },
        APP_VERSION
      )
      if (decision.changed) {
        lastIndexContent.current = indexContent
        lastControlIndexContent.current = controlIndexContent
        setMergeWaiting(decision.waiting)
        // 没有待合流条目的账本改动(只是派生索引刷新)不用排队
        if (decision.shouldMerge) schedulePendingMerge()
      }

      if (action === "skip") return
      if (applyingExternal.current) {
        // P2-9:处理期间又来了新回调 —— 不能直接丢,记下最新一份等这一轮结束补跑
        pendingExternalFiles.current = files
        return
      }
      applyingExternal.current = true

      const applyOnce = async (list: readonly framerAdapter.CodeFileSnapshot[]) => {
        const file = list.find(candidate => candidate.name === STORAGE_KEYS.documentFile)
        if (!file) {
          // P2-8:文件被删了 —— 没有原文件要保护,解锁 corrupt / newer-schema;
          // 以后保存要能走 create 分支;没有文件也就没有比较基线
          if (docExistsRef.current) {
            docExistsRef.current = false
            setDocExists(false)
            persistControllerRef.current?.setDocExists(false)
            persistControllerRef.current?.setBase(null)
            persistControllerRef.current?.clearReadOnly()
          }
          return
        }
        if (framerAdapter.wasWrittenByUs(file.content)) {
          inspectedDocumentContent.current = file.content
          return
        }
        if (inspectedDocumentContent.current === file.content) return

        const parsed = parse(file.content)
        // 读不懂的文件不碰:corrupt / newer-schema / 空文件保持现有只读或现状
        if (parsed.status !== "ok" && parsed.status !== "older-schema") {
          inspectedDocumentContent.current = file.content
          return
        }

        const controller = persistControllerRef.current
        // P2-8:能解析 = 文件已经被修好 —— 解除 corrupt / newer-schema 的只读锁
        controller?.clearReadOnly()
        setReadOnlyReason(null)
        // 能订阅到文件 = 文件存在(可能是别人刚建的)
        if (!docExistsRef.current) {
          docExistsRef.current = true
          setDocExists(true)
          controller?.setDocExists(true)
        }

        // P2-7:旧版文件不进合并、不覆盖内存(现有 older-schema 提示 / Reset 仍在)
        if (parsed.status === "older-schema") {
          inspectedDocumentContent.current = file.content
          return
        }

        // P0-3:自己刚写出去的回声 —— 解析后的文档(含 revision)和最近一次写出的深度相等
        if (isOwnWriteEcho(parsed.doc, selfWriteDocument.current)) {
          inspectedDocumentContent.current = file.content
          return
        }

        const decision = decideExternalChange({
          base: controller?.base ?? docRef.current,
          local: docRef.current,
          remote: parsed.doc,
          hasUnsavedChanges: controller?.pending ?? false,
        })
        if (decision.kind === "ignore") {
          inspectedDocumentContent.current = file.content
          return
        }

        setRawContent(file.content)
        setWarnings(parsed.warnings)

        if (decision.kind === "reload") {
          let next = decision.doc
          try {
            // 和 reload 同一条规则:画布上的断点按名字并进来(不整表替换)
            const physical = await framerAdapter.readPhysicalBreakpoints()
            if (physical.length > 0) {
              next = { ...next, breakpoints: mergeBreakpoints(next.breakpoints, physical) }
            }
          } catch {
            // 读不到画布就按文件里的断点显示
          }
          setDoc(next)
          docRef.current = next
          // 直接加载路径:base 设为文件里读到的版本(画布断点是派生的,不算本地改动)
          controller?.setBase(baseAfterExternalChange(decision, { memory: next, canWrite: true }))
          const size = checkLibrarySize(next)
          setLibraryNearFull(size.level === "ok" ? null : size.bytes)
          setStatus("status.libraryChangedOutside")
          inspectedDocumentContent.current = file.content
          return
        }

        if (permissionApi.can("library.updateVariable")) {
          // P1-5:base 不在写盘成功前推进 —— commit 被体积闸门拒绝时 base 必须不动;
          // 真正落盘成功后 controller 会把 base 设为实际写出的文档。
          // 体积闸门拒绝时已经给过反馈,不要再说「已更新」
          if (!commit(decision.doc)) return
        } else {
          // 没有写库权限:只更新内存,不落盘(和 refreshBreakpoints 的 memoryOnly 同一策略)
          setDoc(decision.doc)
          docRef.current = decision.doc
          // 内存已经换成这份,base 跟着走 —— 下一轮回调不把它当外部改动
          controller?.setBase(baseAfterExternalChange(decision, { memory: decision.doc, canWrite: false }))
        }
        setStatus(
          decision.conflicts.length > 0
            ? "status.libraryConflictKeptOutside"
            : "status.libraryChangedOutside",
          decision.conflicts.length > 0
            ? { names: joinNames(langRef.current, decision.conflicts.map(c => c.name)) }
            : undefined
        )
        inspectedDocumentContent.current = file.content
      }

      try {
        // P2-9:只补跑一次最新的一份;第二次处理期间再来的回调不再排队
        await replayLatest(files, pendingExternalFiles, applyOnce)
      } finally {
        applyingExternal.current = false
        pendingExternalFiles.current = null
      }
    },
    [commit, permissionApi, setStatus, schedulePendingMerge]
  )

  useEffect(() => {
    applyExternalRef.current = files => void applyExternalCodeFiles(files)
    return framerAdapter.subscribeToCodeFiles(files => {
      void applyExternalCodeFiles(files)
    })
  }, [applyExternalCodeFiles])

  /**
   * 画布根变化时重新归纳断点(和 reload 同一套合并规则)。
   *
   * 只在断点表真的变了时才落盘 —— 画布根变化不等于断点变化,
   * 普通编辑不该触发一次 code file 写入。
   */
  const refreshBreakpoints = useCallback(async () => {
    if (loadingRef.current) return // 文档还没读完,不许落盘
    try {
      const physical = await framerAdapter.readPhysicalBreakpoints()
      if (physical.length === 0) return
      // 没写库权限时只更新内存,不 commit、不 notify
      const canWriteLibrary = requiredProtected(
        "library.updateVariable",
        docExistsRef.current
      ).every(method => framer.isAllowedTo(method))
      resyncBreakpoints(docRef.current, physical, canWriteLibrary, {
        persist: commit,
        memoryOnly: next => {
          setDoc(next)
          docRef.current = next
        },
      })
    } catch {
      // 读不到就保持现状 —— 下轮 reload 会再试
    }
  }, [commit])

  // ── 跟随选中 ───────────────────────────────────────────────

  const readSelection = useCallback(async (nodes: readonly CanvasNode[]) => {
    const bindable = nodes.filter(framerAdapter.supportsBinding)

    if (bindable.length === 0) {
      setSelection({ ...EMPTY_SELECTION, unsupported: nodes.length > 0 })
      return
    }

    const snapshots: framerAdapter.NodeSnapshot[] = []
    const selected: SelectedNode[] = []
    const allLinks: LinkGroups[] = []
    const presetIds: (string | null)[] = []
    let modes: Partial<Record<FusedProperty, BoxMode>> = {}

    for (const node of bindable) {
      const snapshot = await framerAdapter.readNode(node)
      if (!snapshot) continue
      const data = await framerAdapter.readNodeData(node)
      snapshots.push(snapshot)
      // modes/stash 一起传下去 —— 不生效那层的格子要显示自己的暂存值(用户 2026-08-13)
      selected.push({
        // grid / anchor 的分量各是独立原生字段,单独挂在各自的状态上
        values: { ...snapshot.values, gridState: snapshot.gridState, sizeState: snapshot.sizeState, anchorState: snapshot.anchorState },
        bindings: data.bindings,
        modes: data.modes,
        stash: data.stash,
      })
      allLinks.push(data.links)
      presetIds.push(data.presetId)

      // 多选时以第一个为准 —— 各节点模式不同时没有更好的选择
      if (allLinks.length === 1) {
        modes = Object.fromEntries(
          (["padding", "gap", "borderRadius"] as FusedProperty[]).map(p => [
            p,
            currentMode(data.modes, p, snapshot.values[p] ?? null),
          ])
        )
      }
    }

    setSelection({
      nodes: bindable,
      snapshots,
      selected,
      links: commonLinks(allLinks),
      // 多选时各节点预设不同就不显示
      presetId: presetIds.every(id => id === presetIds[0]) ? (presetIds[0] ?? null) : null,
      modes,
      unsupported: false,
      // 选中数也按逻辑图层计 —— Desktop 选 1 个、传播到 4 个断点,提示说 1
      logicalCount: countLogicalLayers(
        snapshots.map(s => s.id),
        (await framerAdapter.getPairingMap()).map
      ),
      logicalNoLayout: countLogicalLayers(
        snapshots.filter(s => !s.hasLayout).map(s => s.id),
        (await framerAdapter.getPairingMap()).map
      ),
    })
  }, [])

  useEffect(() => {
    return framer.subscribeToSelection(nodes => void readSelection(nodes))
  }, [readSelection])

  /** 写完之后重新读一遍选中,让界面反映画布的真实状态 */
  const refreshSelection = useCallback(async () => {
    await readSelection(await framer.getSelection())
  }, [readSelection])

  // ── 第 6 期:Cmd+Z / Shift+Cmd+Z(库 + 受影响的图层一起回去) ─────────

  /** 现在读一遍图层状态,给撤销计划判断「现值还是不是这批写后的值」 */
  const observeForRestore = useCallback(
    async (entries: readonly BindingSnapshot[]) => {
      const ids = [...new Set(entries.map(entry => entry.nodeId))]
      const captured =
        ids.length > 0 ? await framerAdapter.captureNodeStates(ids) : new Map<string, framerAdapter.CapturedFrameState>()
      return {
        captured,
        observe: (entry: BindingSnapshot) => {
          const state = captured.get(entry.nodeId)
          if (!state) return undefined
          const binding = state.bindings.find(b => b.property === entry.property && b.slot === entry.slot)
          return {
            variable: binding ? binding.variable : null,
            // grid / size / anchor / control 每个分量是独立字段 —— 按分量取,不能按属性取一条
            canvas:
              entry.property === "grid"
                ? (state.gridCanvas?.[entry.slot] ?? null)
                : entry.property === "anchor"
                  ? (state.anchorCanvas?.[entry.slot] ?? null)
                  : entry.property === "size"
                    ? (state.sizeCanvas?.[entry.slot] ?? null)
                    : entry.property === "control"
                      ? (state.controlCanvas?.[entry.slot] ?? null)
                      : (state.canvas[entry.property as FusedProperty] ?? null),
          }
        },
        label: (entry: BindingSnapshot) => captured.get(entry.nodeId)?.name ?? entry.nodeId,
      }
    },
    []
  )

  /**
   * 撤销 / 重做一步。
   *
   * `undo`:历史里最近一批仍然生效的改动(不区分来源,面板和 Agent 同一份历史);
   * `redo`:最近一次撤销(撤销的撤销)。
   *
   * 规则:库恢复 + 受影响的图层按「现值 === 这批写后值」
   * 才写回;其余点名跳过、不覆盖。没合流的 CLI 条目先清掉(节点还是旧值)。
   */
  const historyStep = useCallback(
    async (mode: "undo" | "redo"): Promise<{ canvasDirty: boolean }> => {
      if (openBatchRef.current) return { canvasDirty: false }
      // 撤销会写库 + 画布:执行时再查一次权限(动作表里登记为 history.undo)
      if (!ensureAllowed("history.undo")) return { canvasDirty: false }
      setBusy(true)
      try {
        // 先把待记的库改动落成一批,再等历史写完 —— 刚做的改动必须能被撤
        flushPendingDocRecord()
        await historyChainRef.current
        // 复核 E2:撤销目标要同时看两份历史 —— 控件批次的留底在 CaliperControlHistory.ts
        const [content, controlContent] = await Promise.all([
          framerAdapter.readHistoryContent(),
          framerAdapter.readControlHistoryContent(),
        ])
        const history: ProjectHistory = parseHistory(content)
        const controlHistory: ProjectHistory = parseHistory(controlContent)
        const mergedHistory = { batches: mergeHistoryBatches(history, controlHistory) }
        const target =
          mode === "undo"
            ? latestUndoBatch(mergedHistory, { skipEmpty: true })
            : latestRedoBatch(mergedHistory, { skipEmpty: true })
        if (!target) {
          setStatus(mode === "undo" ? "undo.nothing" : "undo.nothingRedo")
          return { canvasDirty: false }
        }

        const libraryBefore = docRef.current
        const outcome = applyUndo(libraryBefore, target)

        // 还没合流的条目:CLI 写的批次在面板合流前,节点上还是旧值 —— 直接清掉就算撤了
        // 复核 E2:两本账一起看、分开清 —— 控件待合流条目在 CaliperControls.ts
        const [index, controlIndex] = await Promise.all([
          framerAdapter.readBindingIndex(),
          framerAdapter.readControlIndex(),
        ])
        const allPending = [...(index.pending ?? []), ...(controlIndex.pending ?? [])]
        const stalePending = allPending.filter(entry => entry.batchId === target.batchId)

        const entries = target.bindings ?? []
        const observed = await observeForRestore(entries)
        const plan = planPanelRestore(target, observed.observe, {
          label: observed.label,
          // 第 7 期:同一分量上有别的批次的待合流条目 → 整批拒绝(和 CLI 同一条规则)
          // 复核 E2:固定与控件两本账的待合流条目都要参与判定
          pendingNow: entry =>
            allPending.find(
              pending =>
                pending.nodeId === entry.nodeId && pending.property === entry.property && pending.slot === entry.slot
            ),
        })
        // 整批拒绝:库、画布、账本一个字都不写 —— 到这一步还什么都没动,直接停下
        if (plan.blocked.length > 0) {
          setStatus("undo.nothing")
          return { canvasDirty: false }
        }

        // 库先写;体积闸门拒绝就整步停下,画布还没动
        if (outcome.restored.length > 0 || outcome.removed.length > 0 || outcome.notes.length > 0) {
          skipRecordRef.current = true
          let accepted = false
          try {
            accepted = commit(outcome.doc)
          } finally {
            skipRecordRef.current = false
          }
          if (!accepted) return { canvasDirty: false }
        }

        // 库恢复之后,仍然绑着这些 variable 的图层要按新(旧)值重写一遍 ——
        // 「面板改值 → Sync → Cmd+Z」一步就把库和画布一起带回去。
        let resynced = 0
        const touchedVariables = new Set([...Object.keys(target.before), ...Object.keys(target.after)])

        await framerAdapter.suppressCanvasEvents(async () => {
          // 复核 F5:未合流批次的撤销不只是「清掉本批」——还要把被它盖掉的上一批放回去。
          // 计划层已经按条目身份算好 remove / restore；按两本账分开写。
          const pendingRemove = [...plan.pendingRemove]
          // 兜底:历史里找不到对应留底的旧批次条目仍按 batchId 清掉，避免永远卡待写入。
          for (const entry of stalePending) {
            if (!pendingRemove.some(candidate => samePendingEntry(candidate, entry))) pendingRemove.push(entry)
          }
          const pendingRestore = plan.pendingRestore
          const applyPending = async (
            remove: typeof pendingRemove,
            add: typeof pendingRestore,
            control: boolean
          ): Promise<void> => {
            const removed = remove.filter(entry => (entry.property === "control") === control)
            const added = add.filter(entry => (entry.property === "control") === control)
            if (removed.length === 0 && added.length === 0) return
            const ok = control
              ? await framerAdapter.replacePendingControlEntries(removed, added)
              : await framerAdapter.replacePendingBindingEntries(removed, added)
            if (!ok) reportHistoryFailure()
          }
          await Promise.all([applyPending(pendingRemove, pendingRestore, false), applyPending(pendingRemove, pendingRestore, true)])
          if (touchedVariables.size > 0) {
            const boundNodeIds = new Set<string>()
            for (const [nodeId, encoded] of Object.entries(index.nodes)) {
              const used = decodeBindingsCompact(encoded).some(
                binding => isVariableBinding(binding) && touchedVariables.has(binding.variable)
              )
              if (used) boundNodeIds.add(nodeId)
            }
            for (const nodeId of boundNodeIds) {
              const node = await framerAdapter.getBindableNode(nodeId)
              if (!node) continue
              const result = await applyNodeBindings(outcome.doc, node)
              if (result.updated) resynced++
            }
          }
          if (plan.bindings.length > 0) await framerAdapter.restoreNodeBindings(plan.bindings)
          if (plan.canvas.length > 0) {
            await framerAdapter.writeCanvasValues(
              plan.canvas.map(item => ({
                nodeId: item.nodeId,
                property: item.property as FusedProperty,
                ...(item.slot !== undefined ? { slot: item.slot } : {}),
                value: item.to,
              }))
            )
          }
          // P2:恢复节点绑定后派生索引还在防抖窗口里，文件里仍是撤销前的节点。
          // 立即落盘，CLI / 下一次合流读到的 CaliperControls.ts 才是节点真相。
          await Promise.all([
            framerAdapter.flushBindingIndex(),
            framerAdapter.flushControlIndex(),
          ])
        })

        // 这一撤销本身也记一批(前 / 后对调),Shift+Cmd+Z 才有东西可重做。
        // 复核 E3:即使这一批实际没恢复东西(全冲突 / 空转)也要记 ——
        // 不记会让 Cmd+Z 每次都选中同一批、永远卡在它上面(空批已在目标选择里跳过)。
        const restoredCount =
          outcome.restored.length +
          outcome.removed.length +
          plan.bindings.length +
          plan.canvas.length +
          stalePending.length +
          resynced
        {
          const changed: string[] = []
          const seen = new Set<string>()
          for (const id of [...Object.keys(target.before), ...Object.keys(target.after)]) {
            if (seen.has(id)) continue
            seen.add(id)
            changed.push(id)
          }
          const diff = diffSnapshots(libraryBefore, outcome.doc, changed)
          const hasScale = target.scaleBefore !== undefined && target.scaleAfter !== undefined
          const record: BatchRecord = {
            version: 1,
            batchId: newBatchId(),
            projectId: projectIdRef.current,
            createdAt: new Date().toISOString(),
            kind: "undo",
            undoes: target.batchId,
            revisionBefore: libraryBefore.revision ?? 0,
            revisionAfter: outcome.doc.revision ?? 0,
            before: diff.before,
            after: diff.after,
            operations: [mode === "undo" ? `undo ${target.batchId}` : `undo(undo) ${target.batchId}`],
            ...(hasScale ? { scaleBefore: target.scaleAfter, scaleAfter: target.scaleBefore } : {}),
            ...(plan.undoBindings.length > 0 ? { bindings: plan.undoBindings } : {}),
            source: "panel",
          }
          const recorded = await recordBatch(record)
          if (!recorded) {
            // 复核 F7:历史没完整写进去时不能说撤销完成，更不能让下一次 Redo 指向半批。
            setStatus("undo.historyFailed")
            return { canvasDirty: restoredCount > 0 }
          }
        }

        await refreshSelection()
        if (plan.anchorKept.length > 0) {
          // BRIEF 5:原来未固定的锚点撤销后仍保留 pin —— 状态条说清楚,让用户自己去 Framer 取消
          const first = plan.anchorKept[0]
          if (plan.anchorKept.length === 1 && first) {
            setStatus("anchor.keptPinned", {
              name: first.name,
              slot: t(`anchor.${first.slot}` as MessageKey),
              px: first.value.replace(/px$/, ""),
            })
          } else {
            setStatus("anchor.keptPinnedMany", {
              n: plan.anchorKept.length,
              names: joinNames(
                langRef.current,
                [...new Set(plan.anchorKept.map(item => item.name))]
              ),
            })
          }
        } else if (plan.skipped.length > 0) {
          setStatus("undo.partial", {
            names: joinNames(langRef.current, [...new Set(plan.skipped.map(item => item.name))]),
          })
        } else if (restoredCount > 0) {
          setStatus(mode === "undo" ? "undo.done" : "undo.redone", { n: restoredCount })
        } else {
          setStatus(mode === "undo" ? "undo.nothing" : "undo.nothingRedo")
        }
        return { canvasDirty: restoredCount > 0 }
      } catch {
        setStatus(mode === "undo" ? "undo.nothing" : "undo.nothingRedo")
        return { canvasDirty: false }
      } finally {
        setBusy(false)
      }
    },
    [commit, ensureAllowed, flushPendingDocRecord, observeForRestore, recordBatch, refreshSelection, reportHistoryFailure, setStatus, t]
  )

  const undoLast = useCallback(async (): Promise<{ canvasDirty: boolean }> => historyStep("undo"), [historyStep])
  const redoLast = useCallback(async (): Promise<{ canvasDirty: boolean }> => historyStep("redo"), [historyStep])

  // ── variable 增删改 ───────────────────────────────────────────

  /** 用指定 id 建 variable —— 撞名对话的 as-new / reconnect 两条路都走这里 */
  const createVariableById = useCallback(
    async (
      id: string,
      name: string,
      category: VariableCategory,
      values: Record<string, VariableValue>
    ): Promise<DesignVariable | null> => {
      const variable: DesignVariable = { id, name, category, values }
      // 库放不下 → 没建成,返回 null(调用方按「没建」处理,不会去绑画布)
      if (!commit({ ...docRef.current, variables: [...docRef.current.variables, variable] })) return null
      return variable
    },
    [commit]
  )

  /**
   * reconnect —— 用退休 id 重建 variable,并把当前页指向它的孤儿绑定
   * 重新生效(画布值写成新 variable 的值)。用户明确选的,body 里已写明后果。
   */
  const reconnectVariable = useCallback(
    async (
      id: string,
      name: string,
      category: VariableCategory,
      values: Record<string, VariableValue>
    ): Promise<DesignVariable | null> => {
      const variable: DesignVariable = { id, name, category, values }
      const next = { ...docRef.current, variables: [...docRef.current.variables, variable] }
      // 库放不下 → 不重连,画布一处都不改
      if (!commit(next)) return null
      await framerAdapter.suppressCanvasEvents(async () => {
        for (const frame of await framerAdapter.framesFromCurrentRoot()) {
          const bindings = await framerAdapter.readBindings(frame)
          if (bindings.some(b => isVariableBinding(b) && b.variable === id)) {
            await applyNodeBindings(next, frame, bindings)
          }
        }
      })
      await refreshSelection()
      return variable
    },
    [commit, refreshSelection]
  )

  const addVariable = useCallback(
    async (name: string, category: VariableCategory, values: Record<string, VariableValue> = {}) => {
      if (!ensureAllowed("library.createVariable")) return null
      // 随机短码 id 不再从名字推 —— 撞名判断改为「退休名单里同 category、同名」
      const retiredEntry = findRetired(docRef.current, category, name)
      if (retiredEntry) {
        const layers = await countOrphansForVariableOnPage(retiredEntry.id)
        if (layers > 0) {
          return new Promise<DesignVariable | null>(resolve => {
            setPendingCollision({
              kind: "variable",
              name,
              layers,
              resolve: choice => {
                setPendingCollision(null)
                if (choice === "as-new") {
                  void createVariableById(
                    newVariableId(docRef.current),
                    name,
                    category,
                    values
                  ).then(resolve)
                } else if (choice === "reconnect") {
                  void reconnectVariable(retiredEntry.id, name, category, values).then(resolve)
                } else {
                  resolve(null)
                }
              },
            })
          })
        }
      }
      return createVariableById(newVariableId(docRef.current), name, category, values)
    },
    [createVariableById, reconnectVariable, ensureAllowed]
  )

  const updateVariable = useCallback(
    async (id: string, patch: Partial<DesignVariable>) => {
      if (!ensureAllowed("library.updateVariable")) return false
      // 后面没有画布写入 —— 返回值只透传给调用方
      return commit({
        ...docRef.current,
        variables: docRef.current.variables.map(t => (t.id === id ? { ...t, ...patch } : t)),
      })
    },
    [commit, ensureAllowed]
  )

  /**
   * 改组名 —— 一次写一批(和单个改名同一条写库路径,进同一个撤销历史)。
   *
   * 计划由 core 的纯函数算完:任何一条不合法 / 撞名整批不改,这里一个字都不写。
   * 自动名不另做处理:改完名字是否还算自动格式,由 autoName.ts 的同一判据
   * (name === autoVariableName(...))在下一次写值时决定。
   *
   * 为什么不是 useCallback(和下面的 setScaleBase 同一个理由):写路径表住在
   * core/permissions.ts,本线不动那个文件;这里照字面做同样两件事 —— 入口查权限
   * (`ensureAllowed`)、写库走 `commit`(体积闸门 + 节流落盘原样复用),能力等价。
   */
  const renameGroup = async (
    from: string,
    to: string,
    category?: VariableCategory
  ): Promise<
    | { ok: true; changes: GroupRenameChange[] }
    | { ok: false; code: GroupRenameErrorCode | "NOT_ALLOWED" | "WRITE_FAILED"; names?: string[] }
  > => {
    if (!ensureAllowed("library.updateVariable")) return { ok: false, code: "NOT_ALLOWED" }
    const plan = planGroupRename(docRef.current.variables, {
      from,
      to,
      ...(category === undefined ? {} : { category }),
    })
    if (!plan.ok) {
      return { ok: false, code: plan.code, ...(plan.names ? { names: plan.names } : {}) }
    }
    // 一个 commit = 一批;逐条 updateVariable 会留下 N 个撤销步骤。
    const names = new Map(plan.changes.map(change => [change.id, change.to]))
    const written = await commit({
      ...docRef.current,
      variables: docRef.current.variables.map(variable => {
        const next = names.get(variable.id)
        return next === undefined ? variable : { ...variable, name: next }
      }),
    })
    if (!written) return { ok: false, code: "WRITE_FAILED" }
    return { ok: true, changes: plan.changes }
  }

  /** 设某个断点下的值;value 为 null 表示清除该档(回到继承主断点) */
  const setVariableValue = useCallback(
    async (id: string, breakpointId: string, value: VariableValue | null) => {
      if (!ensureAllowed("library.setVariableValue")) return false
      const variable = docRef.current.variables.find(t => t.id === id)
      if (!variable) return false
      // size 线:带单位的值 / fit / fill 只属于 size 分类;off 属于 sticky / size
      if (value !== null && !isValueAllowedForCategory(value, variable.category)) return false

      // 第 3a 期:写值只换这一档,其它断点的引用由 withValueAt 原样保留
      const next = withValueAt(variable, breakpointId, value)
      return updateVariable(id, { values: next.values })
    },
    [updateVariable, ensureAllowed]
  )

  const removeVariable = useCallback(
    async (id: string) => {
      if (!ensureAllowed("library.removeVariable")) return
      const variable = docRef.current.variables.find(t => t.id === id)
      if (!variable) return false
      // 删除只会让库变小,实际不会被拒;返回值照样透传
      return commit({
        ...docRef.current,
        variables: docRef.current.variables.filter(t => t.id !== id),
        // / 删掉的 id 记进退休名单,永不重新分配;记名字给孤儿格子显示
        retired: [
          ...(docRef.current.retired ?? []),
          { id, name: variable.name, category: variable.category },
        ],
      })
    },
    [commit, ensureAllowed]
  )

  // ── 删除交互 ───────────────────────────────────────

  /**
   * 删除 variable 时,把**当前页**所有引用它的绑定解掉()。
   *
   * 只碰当前页(framesFromCurrentRoot 天然如此);不回滚画布数值;
   * 包进 suppressCanvasEvents —— 这是插件自己写画布。
   */
  const unbindVariableOnPage = useCallback(
    async (variableId: string): Promise<{ canvasDirty: boolean }> => {
      if (!ensureAllowed("canvas.clearOrphans")) return { canvasDirty: false }
      await framerAdapter.suppressCanvasEvents(async () => {
        for (const frame of await framerAdapter.framesFromCurrentRoot()) {
          const data = await framerAdapter.readNodeData(frame)
          // 字面量槽不引用 variable —— 解绑时保留
          const next = data.bindings.filter(b => !isVariableBinding(b) || b.variable !== variableId)
          if (next.length !== data.bindings.length) {
            await framerAdapter.writeNodeData(frame.id, { ...data, bindings: next })
          }
        }
      })
      return { canvasDirty: true }
    },
    [ensureAllowed]
  )

  /**
   * (2):清除当前页所有**孤儿绑定**(指向已删除 variable 的绑定)。
   * 返回清掉的**逻辑图层**数(不是 slot 数)。
   */
  const clearUnresolvedOnPage = useCallback(async (): Promise<{
    cleared: number
    canvasDirty: boolean
  }> => {
    if (!ensureAllowed("canvas.clearOrphans")) return { cleared: 0, canvasDirty: false }
    const valid = new Set(docRef.current.variables.map(t => t.id))
    const { map } = await framerAdapter.getPairingMap()
    const logicalIndex = createLogicalIndex(map)
    const layers = new Set<string>()
    await framerAdapter.suppressCanvasEvents(async () => {
      for (const frame of await framerAdapter.framesFromCurrentRoot()) {
        const data = await framerAdapter.readNodeData(frame)
        // 字面量槽不是孤儿 —— 保留
        const next = data.bindings.filter(b => !isVariableBinding(b) || valid.has(b.variable))
        if (next.length !== data.bindings.length) {
          await framerAdapter.writeNodeData(frame.id, { ...data, bindings: next })
          layers.add(logicalIndex.keyOf(frame.id))
        }
      }
    })
    return { cleared: layers.size, canvasDirty: true }
  }, [ensureAllowed])

  /**
   * Clear on all pages —— 照 Sync site 那套:
   * withPreservedView(失败也会回原位)+ 逐页 navigateTo + framesFromCurrentRoot
   * (不许 getNodesWithType 全局缓存)+ suppressCanvasEvents。
   */
  const clearUnresolvedAllPages = useCallback(
    async (onProgress?: (progress: SyncProgress) => void): Promise<{
      pagesVisited: number
      pagesFailed: string[]
      cleared: number
      /** 只改节点 plugin data、不碰 doc —— 收尾必须让 App 层显式重算派生数字 */
      canvasDirty: boolean
    }> => {
      if (!ensureAllowed("canvas.clearOrphans"))
        return { pagesVisited: 0, pagesFailed: [], cleared: 0, canvasDirty: false }
      const valid = new Set(docRef.current.variables.map(t => t.id))
      let cleared = 0
      const pagesFailed: string[] = []

      return framerAdapter.suppressCanvasEvents(() =>
        framerAdapter.withPreservedView(async () => {
          const pages = await framerAdapter.listPages()
          let pagesVisited = 0
          for (const [index, page] of pages.entries()) {
            onProgress?.({
              pageName: page.name,
              pageIndex: index,
              pageCount: pages.length,
              nodesScanned: 0,
              nodesUpdated: cleared,
            })
            const arrived = await framerAdapter.goToPage(page.id)
            if (!arrived) {
              pagesFailed.push(page.name)
              continue
            }
            pagesVisited++
            const { map } = await framerAdapter.getPairingMap()
            const logicalIndex = createLogicalIndex(map)
            const layers = new Set<string>()
            for (const frame of await framerAdapter.framesFromCurrentRoot()) {
              const data = await framerAdapter.readNodeData(frame)
              const next = data.bindings.filter(b => !isVariableBinding(b) || valid.has(b.variable))
              if (next.length !== data.bindings.length) {
                await framerAdapter.writeNodeData(frame.id, { ...data, bindings: next })
                layers.add(logicalIndex.keyOf(frame.id))
              }
            }
            cleared += layers.size
            onProgress?.({
              pageName: page.name,
              pageIndex: index,
              pageCount: pages.length,
              nodesScanned: 0,
              nodesUpdated: cleared,
            })
          }
          return { pagesVisited, pagesFailed, cleared, canvasDirty: true }
        })
      )
    },
    [ensureAllowed]
  )

  // ── Reset —— 整站清除 ─────────────────────────────

  /**
   * Clear all bindings —— 清除整站所有节点上的 Caliper plugin data
   * (绑定 + 联动 + 模式暂存 + 预设引用),**保留 variable 库**。
   *
   * 复用 Sync site 的逐页机制:withPreservedView + SyncProgress + suppressCanvasEvents。
   * 只清理「有数据」的节点;空的节点不碰。
   */
  const clearAllBindings = useCallback(
    async (onProgress?: (progress: SyncProgress) => void): Promise<{
      pagesVisited: number
      pagesFailed: string[]
      cleared: number
      /** 只改节点 plugin data、不碰 doc —— 收尾必须让 App 层显式重算派生数字 */
      canvasDirty: boolean
    }> => {
      if (!ensureAllowed("canvas.clearOrphans"))
        return { pagesVisited: 0, pagesFailed: [], cleared: 0, canvasDirty: false }
      let cleared = 0
      const pagesFailed: string[] = []

      return framerAdapter.suppressCanvasEvents(() =>
        framerAdapter.withPreservedView(async () => {
          const pages = await framerAdapter.listPages()
          let pagesVisited = 0
          for (const [index, page] of pages.entries()) {
            onProgress?.({
              pageName: page.name,
              pageIndex: index,
              pageCount: pages.length,
              nodesScanned: 0,
              nodesUpdated: cleared,
            })
            const arrived = await framerAdapter.goToPage(page.id)
            if (!arrived) {
              pagesFailed.push(page.name)
              continue
            }
            pagesVisited++
            const { map } = await framerAdapter.getPairingMap()
            const logicalIndex = createLogicalIndex(map)
            const layers = new Set<string>()
            for (const frame of await framerAdapter.framesFromCurrentRoot()) {
              const data = await framerAdapter.readNodeData(frame)
              if (data.bindings.length === 0 && data.presetId === null) continue
              layers.add(logicalIndex.keyOf(frame.id))
              // writeNodeData 全空 = 删掉键(绑定/联动/模式/暂存/预设一起清)
              await framerAdapter.writeNodeData(frame.id, {
                bindings: [],
                links: {},
                modes: {},
                stash: {},
                presetId: null,
              })
            }
            cleared += layers.size
            onProgress?.({
              pageName: page.name,
              pageIndex: index,
              pageCount: pages.length,
              nodesScanned: 0,
              nodesUpdated: cleared,
            })
          }
          return { pagesVisited, pagesFailed, cleared, canvasDirty: true }
        })
      )
    },
    [ensureAllowed]
  )

  /**
   * Reset everything —— Clear all bindings + 清空 variable 库和预设。
   * 落盘立即执行(不等 200ms 防抖),让用户当场看到结果。
   *
   * Reset 是逃生出口 —— corrupt / newer-schema / older-schema
   * 任何状态都必须真能用。forceWrite 解锁硬只读并立即覆盖落盘,
   * 然后 reload 重读一遍(证明库真的被清空),readOnlyReason / warnings 归位。
   */
  const resetEverything = useCallback(
    async (onProgress?: (progress: SyncProgress) => void) => {
      if (!ensureAllowed("library.reset")) {
        return {
          pagesVisited: 0,
          pagesFailed: [] as string[],
          cleared: 0,
          canvasDirty: false,
          libraryCleared: false,
          flushResult: "no-permission" as FlushResult,
          reloadedStatus: null,
          variablesLength: docRef.current.variables.length,
        }
      }
      const result = await clearAllBindings(onProgress)
      const c = persistControllerRef.current
      let flushResult: FlushResult = "error"
      if (c) {
        // 把 forceWrite 的结果暴露出来 —— "no-permission" 是
        // 「没写 code file 权限」的真根因,和 Reset 无关。
        flushResult = await c.forceWrite(emptyDocument())
        setPersistState(c.state)
      }
      // 重读后的 ParseStatus —— "written" 但仍是 older-schema,
      // 说明写入和读取不是同一个文件(查 STORAGE_KEYS.documentFile)。
      const reloadedStatus = await reload()
      // Reset 报成功之前必须核实库那半写没写成 ——
      // 以 forceWrite 后 reload() 重读的结果为准(状态 saved + 库里确实没有变量),
      // 不许拿「没抛错」当成功。
      const libraryCleared =
        persistControllerRef.current?.state === "saved" &&
        docRef.current.variables.length === 0
      if (libraryCleared) setLastImportRollback(null)
      return {
        ...result,
        canvasDirty: true,
        libraryCleared,
        flushResult,
        reloadedStatus,
        variablesLength: docRef.current.variables.length,
      }
    },
    [clearAllBindings, reload, ensureAllowed]
  )

  // ── 绑定(写完立刻生效)────────────────────────────────────

  /**
   * 把一次写入应用到「主动节点 + 它的配对组」。
   *
   * 不变式:同一配对组内,同一 property:slot 必须绑同一个 variable。
   * 所以 apply 收到的是**主动节点算出来的结果**,peer 不自己重算绑定;
   * 只有「写到哪几格」按 peer 自己的 links 展开。
   *
   * 配不上的不写、不报错(单断点图层 pairedNodeIds 回自己)。
   * processed 由调用方持有 —— 多选时主节点和 replica 可能同时被选中,同一个 peer 不写两遍。
   */
  async function applyToPairedGroup(
    node: FrameNode,
    pairing: { map: Map<string, string[]> },
    processed: Set<string>,
    apply: (target: FrameNode, data: NodeData) => Promise<void>,
    /** 4a 的教训:副本先写、主图层最后(sticky 用;其它属性维持原顺序) */
    copiesFirst = false
  ): Promise<void> {
    const targets: FrameNode[] = []
    if (!processed.has(node.id)) {
      processed.add(node.id)
      targets.push(node)
    }
    if (pairing) {
      for (const peerId of pairedNodeIds(framerAdapter.describeNodePairing(node), pairing.map)) {
        if (processed.has(peerId)) continue
        const peer = await framerAdapter.getBindableNode(peerId)
        if (!peer) continue
        processed.add(peerId)
        targets.push(peer)
      }
    }
    const ordered = copiesFirst
      ? [...targets].sort(
          (a, b) =>
            Number(framerAdapter.describeNodePairing(b).isReplica) -
            Number(framerAdapter.describeNodePairing(a).isReplica)
        )
      : targets
    for (const target of ordered) {
      await apply(target, await framerAdapter.readNodeData(target))
    }
  }

  /**
   * 把选中的所有节点上某个格子绑到 variable(传 null 解绑)。
   *
   * **写完立刻把值应用到画布** —— 这是「绑定即生效」的关键。
   * 不这样做的话用户得再去点一次同步,反馈回路是断的。
   *
   * 默认把同一条绑定**传播到当前页全部配对节点**(原生 originalId,
   * 见 core/breakpointOriginalPairing.ts),解绑同样传播 —— 否则解绑之后其它
   * 断点还绑着,比不传播更糟。状态条说清写了哪些档:
   * `Bound on Desktop, Tablet and Phone` / `Bound on Desktop (no match in Tablet)`。
   */
  const setBindingScoped = useCallback(
    async (
      property: FusedProperty,
      slots: readonly Slot<FusedProperty>[],
      variableId: string | null
    ): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0 || slots.length === 0) return { canvasDirty: false }
      // BRIEF B:absolute / fixed 的图层不在流里,粘性无从谈起 —— 整个动作拒绝
      if (property === "sticky" && selection.snapshots.some(snapshot => !stickyBindableAt(snapshot.position))) {
        setStatus("sticky.notInFlow")
        await framerAdapter.notify(t("sticky.notInFlow"), "error")
        return { canvasDirty: false }
      }
      // BRIEF B:锚点只对绝对定位 / 固定定位开放 —— 在流里的图层整个动作拒绝
      if (
        property === "anchor" &&
        variableId !== null &&
        selection.snapshots.some(snapshot => !anchorBindableAt(snapshot.position))
      ) {
        setStatus("anchor.notPositioned")
        await framerAdapter.notify(t("anchor.notPositioned"), "error")
        return { canvasDirty: false }
      }
      // BRIEF B:只有 grid 布局的图层能用 grid 属性(面板已不显示分区,这里兜底)
      if (property === "grid" && selection.snapshots.some(snapshot => snapshot.layoutType !== "grid")) {
        await framerAdapter.notify("Grid bindings only work on layers with a grid layout", "error")
        return { canvasDirty: false }
      }
      if (!ensureAllowed("canvas.setBinding")) return { canvasDirty: false }
      // 第 6 期:整组(选中 + 配对)同批记录
      const batch = await preparePanelBatch(`${variableId === null ? "unbind" : "bind"} ${property}`, await captureIdsForSelection())
      setBusy(true)

      try {
        const pairing = await framerAdapter.getPairingMap()

        // 先编码、再动手 —— 碰画布之前,对所有目标节点预检一遍。
        // 只要有一个放不下,整个动作不做(画布不改、内存文档不改),明确拒绝。
        const nextBindingsFor = (data: NodeData): Binding[] => {
          const targets = expandThroughLinks(data.links, property, slots) as Slot<FusedProperty>[]
          const rest = data.bindings.filter(
            b => !(b.property === property && targets.includes(b.slot))
          )
          return variableId === null
            ? rest
            : [...rest, ...targets.map(slot => ({ property, slot, variable: variableId }))]
        }

        const pre: { oversized: { bytes: number; limit: number } | null } = { oversized: null }
        const preflightSeen = new Set<string>()
        for (const node of selection.nodes) {
          await applyToPairedGroup(node, pairing, preflightSeen, async (target, data) => {
            if (pre.oversized) return
            const result = framerAdapter.preflightNodeData({
              ...data,
              bindings: nextBindingsFor(data),
            })
            if (!result.ok) pre.oversized = { bytes: result.bytes, limit: result.limit }
            void target
          })
        }
        if (pre.oversized) {
          const vars = { bytes: pre.oversized.bytes, limit: pre.oversized.limit }
          setStatus("err.bindingTooLarge", vars)
          await framerAdapter.notify(t("err.bindingTooLarge", vars), "error")
          return { canvasDirty: false }
        }

        await framerAdapter.suppressCanvasEvents(async () => {
          // 整组去重 —— 多选时主节点和 replica 可能同时被选中,同一个 peer 不写两遍
          const processed = new Set<string>()
          // 状态条要报的断点名:选中节点 + 配对节点里真正写过的
          const boundBpNames: string[] = []
          // BRIEF A:列数不是正整数、被跳过的断点
          const invalidCountBps: string[] = []
          // 第 7 行 B:size 属性不接受这个值 / 副本上无法关闭的断点
          const invalidSizeBps: string[] = []
          const cannotOffBps: string[] = []
          let sizeSkipProperty = "size"
          // 路线图 4a:百分比圆角四角不全相同 → 这些断点跳过
          const percentRadiusBps: string[] = []
          // 锚点被跳过的断点:notPositioned(在流里)/ invalidValue(不是像素)
          const anchorNotPositionedBps: string[] = []
          const anchorInvalidValueBps: string[] = []

          const applyOne = async (node: FrameNode, data: NodeData) => {
            const next = nextBindingsFor(data)

            await framerAdapter.writeNodeData(node.id, { ...data, bindings: next })
            // 解绑时不回滚数值 —— 保留当前外观,只是不再跟着 variable 走
            if (variableId !== null) {
              const applied = await applyNodeBindings(docRef.current, node, next)
              // BRIEF A:列数不是正整数 → 这个断点跳过并点名
              if (applied.invalidCount.length > 0) {
                const snap = await framerAdapter.readNode(node)
                if (snap?.breakpointName) invalidCountBps.push(snap.breakpointName)
              }
              // 第 7 行 B:size 跳过的分量 —— 状态条点名断点
              if (applied.sizeSkipped.length > 0) {
                const snap = await framerAdapter.readNode(node)
                const bp = snap?.breakpointName ?? framerAdapter.nodeName(node)
                for (const skip of applied.sizeSkipped) {
                  sizeSkipProperty = `size.${String(skip.binding.slot)}`
                  if (skip.code === "size.invalidForProperty") invalidSizeBps.push(bp)
                  else cannotOffBps.push(bp)
                }
              }
              // 路线图 4a:百分比圆角只能四角一起用 —— 点名跳过它的断点
              if (applied.radiusSkipped.length > 0) {
                const snap = await framerAdapter.readNode(node)
                percentRadiusBps.push(snap?.breakpointName ?? framerAdapter.nodeName(node))
              }
              // 锚点:在流里的图层 / 值不是像素 —— 和 grid / size / radius 一样点名断点
              if (applied.anchorSkipped.length > 0) {
                const snap = await framerAdapter.readNode(node)
                const bp = snap?.breakpointName ?? framerAdapter.nodeName(node)
                for (const skip of applied.anchorSkipped) {
                  if (skip.code === "anchor.notPositioned") anchorNotPositionedBps.push(bp)
                  else anchorInvalidValueBps.push(bp)
                }
              }
            }
            const snap = await framerAdapter.readNode(node)
            if (snap?.breakpointName) boundBpNames.push(snap.breakpointName)
          }

          for (const node of selection.nodes) {
            // sticky / grid 走「主图层先写、副本后写」;其它属性维持原有顺序
            await applyToPairedGroup(
              node,
              pairing,
              processed,
              applyOne,
              property === "sticky" ||
                property === "grid" ||
                property === "size" ||
                property === "borderRadius" ||
                property === "anchor"
            )
          }

          // 列数校验失败时,这一条状态最重要 —— 盖过普通的绑定成功提示
          if (invalidCountBps.length > 0) {
            setStatus("grid.countInvalid", { bps: joinNames(lang, [...new Set(invalidCountBps)]) })
            await refreshSelection()
            return { canvasDirty: true }
          }

          // size 的两个跳过原因各报一条(BRIEF D 的文案键)
          if (invalidSizeBps.length > 0) {
            setStatus("size.invalidForProperty", {
              property: sizeSkipProperty,
              bps: joinNames(lang, [...new Set(invalidSizeBps)]),
            })
            await refreshSelection()
            return { canvasDirty: true }
          }
          if (cannotOffBps.length > 0) {
            setStatus("size.cannotTurnOffOnCopy", {
              bps: joinNames(lang, [...new Set(cannotOffBps)]),
            })
            await refreshSelection()
            return { canvasDirty: true }
          }

          // 路线图 4a:百分比圆角四角不全相同的断点被跳过(文案键 BRIEF 已给)
          if (percentRadiusBps.length > 0) {
            setStatus("radius.percentNeedsAllCorners", {
              bps: joinNames(lang, [...new Set(percentRadiusBps)]),
            })
            await refreshSelection()
            return { canvasDirty: true }
          }

          // 锚点:在流里的图层没有锚点分量;非像素值这一档也跳过(BRIEF 7)
          if (anchorNotPositionedBps.length > 0) {
            setStatus("anchor.notPositionedSkipped", {
              bps: joinNames(lang, [...new Set(anchorNotPositionedBps)]),
            })
            await refreshSelection()
            return { canvasDirty: true }
          }
          if (anchorInvalidValueBps.length > 0) {
            setStatus("anchor.invalidValue", {
              bps: joinNames(lang, [...new Set(anchorInvalidValueBps)]),
            })
            await refreshSelection()
            return { canvasDirty: true }
          }

          // 非响应式页(没有断点)时没有「档」可说 —— 退回普通状态条
          if (pairing.pageBreakpoints.length > 0) {
            const boundSet = new Set(boundBpNames)
            const missing = pairing.pageBreakpoints.filter(name => !boundSet.has(name))
            if (variableId === null) {
              // 连接词按语言走 —— en 末项前 and,fr et,es y,zh/ja 顿号
              const bps = joinNames(lang, [...boundSet])
              const suffix =
                missing.length > 0
                  ? ` ${t("status.noMatch", { bps: joinNames(lang, missing) })}`
                  : ""
              setStatus("status.unboundAcross", { bps: bps + suffix })
            } else {
              // author 2026-11-07:绑定成功要说「绑到哪个图层」,没说到的断点才点名
              const status = boundStatus(
                lang,
                selection.snapshots[0]?.name ?? "",
                selection.logicalCount,
                missing
              )
              setStatus(status.key, status.vars)
            }
          } else {
            setStatus(variableId === null ? "status.unbound" : "status.applied", {
              // 提示按逻辑图层计
              n: selection.logicalCount,
            })
          }
        })
        await refreshSelection()
        return { canvasDirty: true }
      } catch (e) {
        await framerAdapter.notify(errorText(e, t), "error")
        return { canvasDirty: false }
      } finally {
        endPanelBatch(batch)
        setBusy(false)
      }
    },
    [
      selection.nodes,
      selection.snapshots,
      selection.logicalCount,
      refreshSelection,
      setStatus,
      t,
      lang,
      ensureAllowed,
      captureIdsForSelection,
      preparePanelBatch,
      endPanelBatch,
    ]
  )

  const setBinding = useCallback(
    (property: FusedProperty, slot: Slot<FusedProperty>, variableId: string | null) =>
      setBindingScoped(property, [slot], variableId),
    [setBindingScoped]
  )

  /**
   * 把选中节点的绑定重新应用一遍 —— 用于「偏离后恢复为 variable 的值」。
   *
   * 不需要指定分量:重算整个节点,凡是绑了 variable 的都会回到应有的值。
   */
  const reapplyBindings = useCallback(async (): Promise<{ canvasDirty: boolean }> => {
    if (selection.nodes.length === 0) return { canvasDirty: false }
    if (!ensureAllowed("canvas.restore")) return { canvasDirty: false }
    setBusy(true)
    try {
      const restoredIds: string[] = []
      // Restore 是插件自己写画布(重算 frame 属性)→ 必须包进抑制窗口,
      // 否则 App 的 subscribeCanvasRoot 会以 suppressed=false 处理,把新鲜审计
      // 错误标成 Outdated(qa 真机复现)。包住整段节点循环,改动与 bind/adopt 同模式。
      await framerAdapter.suppressCanvasEvents(async () => {
        for (const node of selection.nodes) {
          const result = await applyNodeBindings(docRef.current, node)
          if (result.updated) restoredIds.push(node.id)
        }
      })
      await refreshSelection()
      // 恢复数按逻辑图层计
      const restored = countLogicalLayers(restoredIds, (await framerAdapter.getPairingMap()).map)
      setStatus(restored > 0 ? "status.restored" : "status.nothingToRestore", { n: restored })
      // 只要有节点被恢复(写了画布),就报告 canvasDirty 让调用方显式重算派生数据
      return { canvasDirty: restored > 0 }
    } catch (e) {
      await framerAdapter.notify(errorText(e, t), "error")
      return { canvasDirty: false }
    } finally {
      setBusy(false)
    }
  }, [selection.nodes, refreshSelection, setStatus, t, ensureAllowed])

  /**
   * 建立或解散一组联动。
   *
   * **解散时不动任何绑定** —— 各边保留原有 variable,只是以后改一条不再带动其它。
   * (之前解散会把其它边退化成纯数字,是错的。)
   *
   * 建立联动时把「主动那一格」的绑定和数值铺到全组,因为联动的含义就是「它们现在一样」。
   */
  const setLinked = useCallback(
    async (
      property: FusedProperty,
      slots: readonly Slot<FusedProperty>[],
      linked: boolean,
      /** 建立联动时以哪一格为准 */
      source?: Slot<FusedProperty>
    ): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0 || slots.length < 2) return { canvasDirty: false }
      // sticky / grid / anchor 没有联动概念(单格或独立分量)
      if (property === "sticky" || property === "grid" || property === "anchor") return { canvasDirty: false }
      if (!ensureAllowed("canvas.setLinked")) return { canvasDirty: false }
      setBusy(true)

      try {
        // 状态条必须说清用了哪个 —— 变量名或铺过去的数值。
        // 「一律取左 / 取上」= source 默认 slots[0];三种情形零弹窗零开关。
        let linkedName: string | undefined
        const pairing = await framerAdapter.getPairingMap()

        await framerAdapter.suppressCanvasEvents(async () => {
          const processed = new Set<string>()
          for (const node of selection.nodes) {
            const data = await framerAdapter.readNodeData(node)
            // sourceBinding 只从主动节点读一次 —— peer 不自己重算绑定(不变式)
            const from = source ?? slots[0]
            const sourceBinding = data.bindings.find(
              b => b.property === property && b.slot === from
            )
            const isActive = (target: FrameNode) => target.id === node.id

            await applyToPairedGroup(node, pairing, processed, async (target, targetData) => {
              if (!linked) {
                // 解散联动:整组一起解散,不动任何绑定 —— 各边保留原有 variable
                await framerAdapter.writeNodeData(target.id, {
                  ...targetData,
                  links: unlinkSlots(targetData.links, property, slots),
                })
                return
              }

              const links = linkSlots(targetData.links, property, slots)
              // 全组统一到 source 的绑定状态
              const rest = targetData.bindings.filter(
                b => !(b.property === property && slots.includes(b.slot))
              )
              // 主动格可能是字面量 —— 联动的含义是「它们现在一样」,数字也一起铺
              const bindings: Binding[] = sourceBinding
                ? [
                    ...rest,
                    ...slots.map(slot =>
                      isVariableBinding(sourceBinding)
                        ? ({ property, slot, variable: sourceBinding.variable } as Binding)
                        : ({ property, slot, value: sourceBinding.value } as Binding)
                    ),
                  ]
                : rest

              await framerAdapter.writeNodeData(target.id, { ...targetData, bindings, links })

              // linkedName 只取主动节点的(现有逻辑不动)
              if (isActive(target) && linkedName === undefined) {
                linkedName = sourceBinding
                  ? isVariableBinding(sourceBinding)
                    ? (docRef.current.variables.find(v => v.id === sourceBinding.variable)?.name ??
                      sourceBinding.variable)
                    : String(sourceBinding.value)
                  : undefined
              }
              if (sourceBinding) {
                await applyNodeBindings(docRef.current, target, bindings)
              } else if (isActive(target)) {
                // 没绑 variable 就把 source 的数值铺过去 —— 只对主动节点做,不传播
                const parts = expand(property, fusedText(target, property))
                const index = (SLOTS[property] as readonly string[]).indexOf(from)
                if (linkedName === undefined && index >= 0) {
                  linkedName = String(parseSlotPx(parts[index]) ?? "")
                }
                if (index >= 0) {
                  const patch = new Map(
                    slots.map(s => [s as SlotRef<FusedProperty>, parseSlotPx(parts[index]) ?? 0])
                  )
                  const next = applyPatch(property, fusedText(target, property), patch)
                  if (next !== null) await framerAdapter.writeNode(target.id, { [property]: next })
                }
              }
            })
          }
        })
        await refreshSelection()
        setStatus(
          linked ? "status.linked" : "status.unlinked",
          linked ? { name: linkedName || "—" } : undefined
        )
        return { canvasDirty: true }
      } catch (e) {
        await framerAdapter.notify(errorText(e, t), "error")
        return { canvasDirty: false }
      } finally {
        setBusy(false)
      }
    },
    [selection.nodes, refreshSelection, setStatus, t, ensureAllowed]
  )

  // ── 导入 / 导出 ────────────────────────────────────────────

  /**
   * 导出成 JSON 文本。
   *
   * 第 5 期:带项目 id 和绑定分区(取自 `CaliperBindings.ts` 的索引条目,
   * 不含待合流条目);拿不到项目 id 就不写这个字段,导入方会按「别的项目」处理。
   */
  const exportDocument = useCallback(async () => {
    const index = await framerAdapter.readBindingIndex().catch(() => null)
    const projectId = await framerAdapter.getProjectId().catch(() => null)
    return exportToJson(docRef.current, new Date().toISOString(), {
      projectId,
      ...(index ? { bindings: bindingsFromIndex(index) } : {}),
    })
  }, [])

  /**
   * 写盘失败后的手动重试。快照在失败时保留在队列里,
   * retry 会拿它再写一次(期间若有新编辑,以新的为准)。
   */
  const retryPersist = useCallback(async () => {
    const c = persistControllerRef.current
    if (!c) return
    await c.retry()
    setPersistState(c.state)
  }, [])

  /**
   * 只读时的恢复路径 —— 导出**原始**文件内容(不是重新序列化后的),
   * 复用现有导出通道(剪贴板 + 失败时落 textarea)。
   */
  const exportRaw = useCallback(async () => {
    const content = rawContent ?? (await exportDocument())
    try {
      await navigator.clipboard.writeText(content)
      setStatus("io.copied")
    } catch {
      // 剪贴板不可用时由调用方展示文本;这里至少不假装成功
      throw new Error("clipboard-unavailable")
    }
  }, [rawContent, exportDocument, setStatus])

  /**
   * 第 5 期:导入结果和绑定结果都要看得到。
   *
   * 状态条一次只显示一条 —— 先显示库的导入结果,1.6 秒后接着显示绑定那一行;
   * 期间又有新的状态就不覆盖它(只发一次)。
   */
  const importFollowUpTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const setStatusAfterImport = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) => {
      if (importFollowUpTimer.current) clearTimeout(importFollowUpTimer.current)
      importFollowUpTimer.current = setTimeout(() => {
        importFollowUpTimer.current = null
        setStatus(key, vars)
      }, 1600)
    },
    [setStatus]
  )

  /**
   * 第 5 期:把文件里的绑定写成待合流条目(和 Agent 写绑定同一个入口)。
   *
   * 只看形状和项目;variable 是否存在按**合并后的库**判断。写不进去时返回
   * "write-failed" —— 库已经导入成功,不能假装绑定也导入了。
   */
  const applyImportedBindings = useCallback(
    async (
      parsed: ReturnType<typeof importFromJson>,
      merged: CaliperDocument
    ): Promise<{ n: number } | "other-project" | "write-failed" | null> => {
      const imported = parsed.bindings ?? null
      if (!imported) return null
      const projectId = await framerAdapter.getProjectId().catch(() => null)
      const index = await framerAdapter.readBindingIndex()
      const plan = planBindingImport({
        imported,
        projectId,
        doc: merged,
        index,
        batchId: `import-${Date.now().toString(36)}`,
        at: new Date().toISOString(),
      })
      if (plan.otherProject) return "other-project"
      if (plan.entries.length === 0) return { n: 0 }
      const written = await framerAdapter.addPendingBindingEntries(plan.entries)
      return written ? { n: plan.entries.length } : "write-failed"
    },
    []
  )

  const importDocument = useCallback(
    async (text: string, strategy: MergeStrategy) => {
      if (!ensureAllowed("library.import")) return null
      // 只读时不先改内存再假装导入成功;错误反馈由这里统一给出。
      if (persistState === "read-only") {
        setWarnings([])
        setStatus("err.importFailed", {
          detail:
            readOnlyReason === "corrupt"
              ? t("persist.readOnlyCorrupt")
              : readOnlyReason === "newer-schema"
                ? t("persist.readOnlyNewer")
                : t("persist.readOnlyNoPermission"),
        })
        return null
      }

      // 清掉上一次加载/导入的 warning,保证本次操作只留下自己的终态反馈。
      setWarnings([])
      setStatus(null)
      const parsed = importFromJson(text)
      if (!parsed.doc) {
        const feedback = importParseFeedback(parsed.error)
        setStatus(feedback.code, feedback.vars)
        return null
      }
      // D5:导入前深拷贝保留完整库文档快照,用于一键撤销回退
      const beforeDoc: CaliperDocument = JSON.parse(JSON.stringify(docRef.current))
      const merged = mergeDocument(docRef.current, parsed.doc, strategy)
      try {
        // 附二 / 导入后的库也过同一个体积闸门 —— 超了整份拒绝,
        // 提示由 commit 给出(notify + 状态栏),和其它写入同一种方式
        if (!commit(merged.doc)) return null
        // 导入会立即等待一次真实落盘;取消 commit 自带的防抖 flush,避免失败后
        // 200ms 再次自动重试并弹第二条错误反馈。
        if (persistTimer.current) {
          clearTimeout(persistTimer.current)
          persistTimer.current = null
        }
        const controller = persistControllerRef.current
        if (controller) {
          for (let attempt = 0; attempt < 40; attempt++) {
            const result = await controller.flush()
            setPersistState(controller.state)
            const outcome = importFlushOutcome(result)
            if (outcome === "success") {
              setWarnings(parsed.warnings)
              // 第 5 期:库落盘之后再写绑定 —— 绑定里的 variable 必须已经在库里
              const bindings = await applyImportedBindings(parsed, merged.doc).catch(
                () => "write-failed" as const
              )
              const bindingsApplied = bindings !== null && bindings !== "write-failed" && bindings !== "other-project"
              // D5:导入成功落盘后,记录回退信息供一键撤销。
              // :记录时就把 merged.doc 的身份钉住,并且只在「flush / 绑定写入的
              // 异步等待期间库文档没被换掉」时才记录 —— 期间用户编辑过、或外部合流 /
              // 撤销换过文档,身份已过期,不记录,回退入口自然不会出现,
              // 一键撤销就不会盖掉这些后续编辑。
              const record: ImportRollbackRecord = {
                beforeDoc,
                importedDoc: merged.doc,
                strategy,
                bindingsApplied,
              }
              if (importRollbackIsCurrent(record, docRef.current)) {
                setLastImportRollback(record)
              }
              setStatus("status.imported", { added: merged.added, updated: merged.updated })
              if (bindings === "other-project") {
                setStatusAfterImport("io.bindingsSkippedOtherProject")
              } else if (bindings === "write-failed") {
                setStatusAfterImport("err.importFailed", { detail: t("persist.writeFailed") })
              } else if (bindings) {
                setStatusAfterImport("io.bindingsImported", { n: bindings.n })
              }
              return merged
            }
            if (outcome === "retry") {
              await new Promise<void>(resolve => setTimeout(resolve, 25))
              continue
            }
            // D2:no-permission / error 之前只有 persistenceController 的 notify(面板外的
            // Framer 宿主 toast),面板本身一个字都不说,像是悄悄成功了。这里补一条面板内
            // 反馈,和 locked(没有 notify)共用同一条 err.importFailed。
            setStatus("err.importFailed", {
              detail:
                outcome === "status-error"
                  ? t(
                      readOnlyReason === "newer-schema"
                        ? "persist.readOnlyNewer"
                        : "persist.readOnlyCorrupt"
                    )
                  : result === "no-permission"
                    ? t("persist.noPermission")
                    : t("persist.writeFailed"),
            })
            return null
          }
        }
        setStatus("err.importFailed", { detail: t("persist.writeFailed") })
        return null
      } catch (e) {
        setStatus("err.importFailed", { detail: e instanceof Error ? e.message : String(e) })
        return null
      }
    },
    [commit, persistState, readOnlyReason, setStatus, setStatusAfterImport, applyImportedBindings, t, ensureAllowed]
  )

  /**
   * D5:一键撤销上次导入 —— 恢复到导入前的库文档。
   * 同样走权限守卫和只读检查;落盘成功后清空回退快照。
   */
  const undoLastImport = useCallback(async (): Promise<boolean> => {
    if (!lastImportRollback) return false
    // :执行时再查一次身份 —— 上次渲染之后库可能已经被编辑 / 外部合流 /
    // 撤销换掉(暴露是渲染时派生的,点击和状态更新之间仍有窗口)。当前库不再是
    // 导入后那一个就拒绝:commit(beforeDoc) 会把这些后续编辑整个盖掉。
    if (!importRollbackIsCurrent(lastImportRollback, docRef.current)) {
      setLastImportRollback(null)
      return false
    }
    if (!ensureAllowed("library.import")) return false
    if (persistState === "read-only") {
      setWarnings([])
      setStatus("err.importFailed", {
        detail:
          readOnlyReason === "corrupt"
            ? t("persist.readOnlyCorrupt")
            : readOnlyReason === "newer-schema"
              ? t("persist.readOnlyNewer")
              : t("persist.readOnlyNoPermission"),
      })
      return false
    }

    setWarnings([])
    setStatus(null)
    const { beforeDoc, bindingsApplied } = lastImportRollback
    try {
      if (!commit(beforeDoc)) return false
      // 取消 commit 自带的防抖 flush,立即等待落盘
      if (persistTimer.current) {
        clearTimeout(persistTimer.current)
        persistTimer.current = null
      }
      const controller = persistControllerRef.current
      if (controller) {
        for (let attempt = 0; attempt < 40; attempt++) {
          const result = await controller.flush()
          setPersistState(controller.state)
          const outcome = importFlushOutcome(result)
          if (outcome === "success") {
            setLastImportRollback(null)
            setStatus("io.undoImportDone")
            if (bindingsApplied) {
              setStatusAfterImport("io.undoImportBindingsNote")
            }
            return true
          }
          if (outcome === "retry") {
            await new Promise<void>(resolve => setTimeout(resolve, 25))
            continue
          }
          setStatus("err.importFailed", {
            detail:
              outcome === "status-error"
                ? t(
                    readOnlyReason === "newer-schema"
                      ? "persist.readOnlyNewer"
                      : "persist.readOnlyCorrupt"
                  )
                : result === "no-permission"
                  ? t("persist.noPermission")
                  : t("persist.writeFailed"),
          })
          return false
        }
      }
      setStatus("err.importFailed", { detail: t("persist.writeFailed") })
      return false
    } catch (e) {
      setStatus("err.importFailed", { detail: e instanceof Error ? e.message : String(e) })
      return false
    }
  }, [lastImportRollback, commit, persistState, readOnlyReason, setStatus, setStatusAfterImport, t, ensureAllowed])

  // ── 预设 ───────────────────────────────────────────────────

  /** 把预设套到所有选中图层,并记住它们用的是这个预设 */
  const usePreset = useCallback(
    async (presetId: string | null): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0) return { canvasDirty: false }
      const preset = presetId
        ? docRef.current.presets.find(p => p.id === presetId)
        : undefined
      if (presetId !== null && !preset) return { canvasDirty: false }

      if (!ensureAllowed("canvas.applyPreset")) return { canvasDirty: false }
      // 第 6 期:套预设会改绑定和画布 —— 整组同批记录
      const batch = await preparePanelBatch(`preset.apply ${preset?.name ?? "(detach)"}`, await captureIdsForSelection())
      setBusy(true)
      try {
        const pairing = await framerAdapter.getPairingMap()

        // 先编码、再动手 —— 套用预设前先对所有目标节点预检,放不下就整个动作不做
        const nextDataFor = (data: NodeData): NodeData =>
          preset
            ? {
                ...data,
                bindings: applyPreset(data.bindings, preset),
                links: preset.links ?? data.links,
                presetId: preset.id,
              }
            : { ...data, presetId: null }

        const pre: { oversized: { bytes: number; limit: number } | null } = { oversized: null }
        const preflightSeen = new Set<string>()
        for (const node of selection.nodes) {
          await applyToPairedGroup(node, pairing, preflightSeen, async (target, targetData) => {
            if (pre.oversized) return
            const result = framerAdapter.preflightNodeData(nextDataFor(targetData))
            if (!result.ok) pre.oversized = { bytes: result.bytes, limit: result.limit }
            void target
          })
        }
        if (pre.oversized) {
          const vars = { bytes: pre.oversized.bytes, limit: pre.oversized.limit }
          setStatus("err.bindingTooLarge", vars)
          await framerAdapter.notify(t("err.bindingTooLarge", vars), "error")
          return { canvasDirty: false }
        }

        const boundBpNames: string[] = []

        await framerAdapter.suppressCanvasEvents(async () => {
          const processed = new Set<string>()
          for (const node of selection.nodes) {
            await applyToPairedGroup(node, pairing, processed, async (target, targetData) => {
              if (preset) {
                await framerAdapter.writeNodeData(target.id, nextDataFor(targetData))
                await applyNodeBindings(docRef.current, target)
                const snap = await framerAdapter.readNode(target)
                if (snap?.breakpointName) boundBpNames.push(snap.breakpointName)
              } else {
                // 只是脱离预设,不动任何绑定 —— 图层保持现状,只是以后改预设不再跟随
                await framerAdapter.writeNodeData(target.id, { ...targetData, presetId: null })
              }
            })
          }
        })
        await refreshSelection()
        // usePreset 和 setBindingScoped 同源报告写了哪些断点 —— 无断点页(没有
        // 「档」可说)退回原句,不出现空的 "on " 片段。
        if (preset && pairing.pageBreakpoints.length > 0) {
          const boundSet = new Set(boundBpNames)
          const missing = pairing.pageBreakpoints.filter(name => !boundSet.has(name))
          const bps = joinNames(lang, [...boundSet])
          const suffix =
            missing.length > 0 ? ` ${t("status.noMatch", { bps: joinNames(lang, missing) })}` : ""
          setStatus("status.presetAppliedAcross", { name: preset.name, bps: bps + suffix })
        } else {
          setStatus(preset ? "status.presetApplied" : "status.presetDetached", { name: preset?.name ?? "" })
        }
        return { canvasDirty: true }
      } catch (e) {
        await framerAdapter.notify(errorText(e, t), "error")
        return { canvasDirty: false }
      } finally {
        endPanelBatch(batch)
        setBusy(false)
      }
    },
    [selection.nodes, refreshSelection, setStatus, t, lang, ensureAllowed, captureIdsForSelection, preparePanelBatch, endPanelBatch]
  )

  /** 用当前选中图层的绑定新建一个预设 */
  /** 用指定 id 建预设 —— as-new / reconnect 两条路共用(顺手写回当前节点的 presetId) */
  const createPresetById = useCallback(
    async (
      name: string,
      id: string,
      properties: readonly FusedProperty[]
    ): Promise<Preset | null> => {
      const node = selection.nodes[0]
      if (!node) return null
      if (!ensureAllowed("library.createPreset")) return null

      const data = await framerAdapter.readNodeData(node)
      // 节点的当前数值一起带上 —— 没绑定的格子「有值」就收成字面量槽
      // properties = 新建时勾选的属性 —— 勾掉的属性一个都不进预设
      const preset = presetFromBindings(name, id, data.bindings, data.links, {
        padding: node.padding,
        gap: node.gap,
        borderRadius: node.borderRadius,
      }, properties)
      // 库放不下 → 预设没建成,**不许**把 presetId 写到图层上(否则留下孤儿引用)
      if (!commit({ ...docRef.current, presets: [...docRef.current.presets, preset] })) return null
      // 「一个图层的所有断点是一个单位」—— presetId 和 bindings 一样必须整组写
      const pairing = await framerAdapter.getPairingMap()
      await applyToPairedGroup(node, pairing, new Set<string>(), async target => {
        await framerAdapter.writePresetId(target.id, preset.id)
      })
      await refreshSelection()
      setStatus("status.presetCreated", { name })
      return preset
    },
    [selection.nodes, commit, refreshSelection, setStatus, ensureAllowed]
  )

  const createPreset = useCallback(
    async (name: string, properties: readonly FusedProperty[]) => {
      const node = selection.nodes[0]
      if (!node) return null
      if (!ensureAllowed("library.createPreset")) return null

      // 撞名判断改为「退休名单里同 category(preset)、同名」
      const retiredEntry = findRetired(docRef.current, "preset", name)
      if (retiredEntry) {
        const layers = await countPresetUsageOnPage(retiredEntry.id)
        if (layers > 0) {
          return new Promise<Preset | null>(resolve => {
            setPendingCollision({
              kind: "preset",
              name,
              layers,
              resolve: choice => {
                setPendingCollision(null)
                if (choice === "as-new") {
                  // 🔴 两条分支都要把 properties 透传下去 —— 漏一条就会出现「撞名后勾选被无视」
                  void createPresetById(name, newPresetId(docRef.current), properties).then(resolve)
                } else if (choice === "reconnect") {
                  // 图层已经指向这个 id —— 重建同名 preset,下次 Sync 按新预设改写
                  void createPresetById(name, retiredEntry.id, properties).then(resolve)
                } else {
                  resolve(null)
                }
              },
            })
          })
        }
      }
      return createPresetById(name, newPresetId(docRef.current), properties)
    },
    [selection.nodes, createPresetById, ensureAllowed]
  )

  const updatePreset = useCallback(
    async (id: string, patch: Partial<Preset>) => {
      if (!ensureAllowed("library.updatePreset")) return false
      // 后面没有画布写入 —— 返回值只透传给调用方
      return commit({
        ...docRef.current,
        presets: docRef.current.presets.map(p => (p.id === id ? { ...p, ...patch } : p)),
      })
    },
    [commit, ensureAllowed]
  )

  const removePreset = useCallback(
    async (id: string) => {
      if (!ensureAllowed("library.removePreset")) return
      const preset = docRef.current.presets.find(p => p.id === id)
      if (!preset) return
      // 删除只会让库变小,实际不会被拒;被拒就不再提示跨页清理
      if (!commit({
        ...docRef.current,
        presets: docRef.current.presets.filter(p => p.id !== id),
        // / 删掉的 id 记进退休名单,永不重新分配;记名字给撞名对话
        retired: [
          ...(docRef.current.retired ?? []),
          { id, name: preset.name, category: "preset" },
        ],
      })) return
      // 其它页还有图层套着它 → 提示跑 Sync site 清理(跨页数,挂 Sync site 的清理由它自己做)
      if (preset) {
        try {
          const others = await countPresetUsageOnOtherPages(id)
          if (others > 0) setStatus("preset.otherPagesHint", { n: others })
        } catch {
          // 扫不到就不打扰 —— 下次 Sync site 也会顺手清
        }
      }
    },
    [commit, setStatus, ensureAllowed]
  )

  /**
   * 把选中图层的当前绑定**回写**到它所用的预设 —— 「以此图层为准更新预设」。
   *
   * 改完之后其它用同一预设的图层要靠「同步预设」才会跟上(见 syncEngine)。
   *
   * `data.bindings` 只有变量绑定,旧的 updatePreset 直接把它当预设内容,
   * 用户在 Presets 页手填的数字全丢 —— 字面量槽和新建的捕获规则不一致。
   * 现在走 `updatePresetFromLayer`:作用域 = 预设当前覆盖的属性,收字面量和新建同一路。
   */
  const savePresetFromSelection = useCallback(
    async (presetId: string) => {
      const node = selection.nodes[0]
      if (!node) return
      if (!ensureAllowed("library.updatePresetFromLayer")) return
      const preset = docRef.current.presets.find(p => p.id === presetId)
      if (!preset) return
      const data = await framerAdapter.readNodeData(node)
      const next = updatePresetFromLayer(preset, data.bindings, data.links, {
        padding: node.padding,
        gap: node.gap,
        borderRadius: node.borderRadius,
      })
      // 库放不下 → 保留 commit 给出的错误提示,不报「已更新」
      const saved = await updatePreset(presetId, {
        bindings: next.bindings,
        links: next.links,
        stash: next.stash,
      })
      if (!saved) return
      setStatus("status.presetUpdated")
    },
    [selection.nodes, updatePreset, setStatus, ensureAllowed]
  )

  /**
   * 切换某个属性的「统一 / 分别」形式。
   *
   * Framer 没有单独的模式字段 —— **值的形式本身就编码了这个状态**:
   * 1 值 → 属性面板显示统一,全量 → 显示分别。所以这里把当前值按对应形式重写一次,
   * Framer 那边的开关就会跟着动。数值不变,只变书写形式。
   */
  const setUnifiedMode = useCallback(
    async (property: FusedProperty, unified: boolean): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0) return { canvasDirty: false }
      // sticky / grid / anchor 没有统一 / 分别这套形式
      if (property === "sticky" || property === "grid" || property === "anchor") return { canvasDirty: false }
      if (!ensureAllowed("canvas.setUnifiedMode")) return { canvasDirty: false }
      const target: BoxMode = unified ? "unified" : "individual"
      // 圆角:整体百分比不能切成四角分写(Framer 只接受整体一个 %),
      // 照分别模式角格拒绝 % 的现有提示 —— 绑定 / modes 都不先写
      if (property === "borderRadius" && target === "individual") {
        const blockedBps: string[] = []
        for (const node of selection.nodes) {
          if (!radiusIndividualBlocked(fusedText(node, "borderRadius"))) continue
          const snap = await framerAdapter.readNode(node)
          blockedBps.push(snap?.breakpointName ?? framerAdapter.nodeName(node))
        }
        if (blockedBps.length > 0) {
          setStatus("radius.percentNeedsAllCorners", {
            bps: joinNames(lang, [...new Set(blockedBps)]),
          })
          return { canvasDirty: false }
        }
      }
      const slots = SLOTS[property] as readonly string[]
      setBusy(true)

      try {
        const pairing = await framerAdapter.getPairingMap()

        await framerAdapter.suppressCanvasEvents(async () => {
          const processed = new Set<string>()
          for (const node of selection.nodes) {
            const data = await framerAdapter.readNodeData(node)
            const current = fusedText(node, property)
            const from = currentMode(data.modes, property, current)
            const isActive = (peer: FrameNode) => peer.id === node.id

            // 主动节点的最终绑定:有存档就还原,没有就保持 data.bindings
            const activeStash = stashCurrent(data.stash, property, from, current, data.bindings)
            const saved = restore(activeStash, property, target, slots)
            const activeBindings: Binding[] =
              saved.value !== undefined && saved.bindings !== undefined
                ? replacePropertyBindings(data.bindings, property, saved.bindings)
                : data.bindings
            const activePropertyBindings = activeBindings.filter(b => b.property === property)

            await applyToPairedGroup(node, pairing, processed, async (peer, peerData) => {
              const peerCurrent = fusedText(peer, property)
              const peerFrom = currentMode(peerData.modes, property, peerCurrent)
              const peerAlreadyTarget = peerFrom === target
              // 主动节点已是目标模式:自身不做任何写 —— 但 peer 仍要对齐到同一模式
              if (isActive(peer) && peerAlreadyTarget) return

              // stash:每个 target 存自己的,切回去时各自的旧值不丢;
              // 已经在目标模式的 peer 没离开任何模式,不许污染它的暂存
              const peerStash = peerAlreadyTarget
                ? peerData.stash
                : isActive(peer)
                  ? activeStash
                  : stashCurrent(peerData.stash, property, peerFrom, peerCurrent, peerData.bindings)
              const peerSaved = peerAlreadyTarget
                ? restore(peerData.stash, property, target, slots)
                : isActive(peer)
                  ? saved
                  : restore(peerStash, property, target, slots)
              // 绑定:取主动节点的最终结果铺给每个 peer,peer 其余 property 原样保留
              const bindings: Binding[] = isActive(peer)
                ? activeBindings
                : replacePropertyBindings(peerData.bindings, property, activePropertyBindings)

              // 画布数值仍逐节点算 —— 按各 target 自己的当前值推导
              let value: string
              if (peerSaved.value !== undefined && peerSaved.bindings !== undefined) {
                value = peerSaved.value ?? collapse(property, expand(property, peerCurrent), !unified)
              } else {
                const parts = expand(property, peerCurrent)
                value = unified
                  ? collapse(property, new Array(parts.length).fill(parts[0]))
                  : collapse(property, parts, true)
              }

              await framerAdapter.writeNodeData(peer.id, {
                ...peerData,
                bindings,
                modes: { ...peerData.modes, [property]: target },
                stash: peerStash,
              })
              if (value !== peerCurrent) {
                await framerAdapter.writeNode(peer.id, { [property]: value })
              }
              // 还原出来的绑定要重新解析成实际数值
              if (peerSaved.bindings !== undefined) {
                await applyNodeBindings(docRef.current, peer, bindings)
              }
            })
          }
        })
        await refreshSelection()
        setStatus(unified ? "status.modeUnified" : "status.modeIndividual")
        return { canvasDirty: true }
      } catch (e) {
        await framerAdapter.notify(errorText(e, t), "error")
        return { canvasDirty: false }
      } finally {
        setBusy(false)
      }
    },
    [selection.nodes, refreshSelection, setStatus, t, lang, ensureAllowed]
  )

  /** 直接改数值,不经过 variable(格子里手输数字时用) */
  const setRawValue = useCallback(
    async (
      property: FusedProperty,
      slot: SlotRef<FusedProperty>,
      px: number
    ): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0) return { canvasDirty: false }
      if (!ensureAllowed("canvas.setRawValue")) return { canvasDirty: false }
      setBusy(true)

      try {
        // grid:每个分量一个独立数字字段,写成字面量绑定(BRIEF A / C)
        if (property === "grid") {
          if (!isGridSlot(slot as string)) return { canvasDirty: false }
          const gridSlot = slot as Slot<"grid">
          if (gridSlot === "columns" && !isPositiveInteger(px)) {
            await framerAdapter.notify(
              t("grid.countInvalid", { bps: selection.snapshots[0]?.breakpointName ?? "" }),
              "error"
            )
            return { canvasDirty: false }
          }
          // 和绑定同一套:同组副本一起写
          const batch = await preparePanelBatch(`set grid.${gridSlot}`, await captureIdsForSelection())
          try {
            const pairing = await framerAdapter.getPairingMap()
            const processed = new Set<string>()
            const applyOne = async (node: FrameNode, data: NodeData) => {
              const next: Binding[] = [
                ...data.bindings.filter(b => !(b.property === "grid" && b.slot === gridSlot)),
                { property: "grid", slot: gridSlot, value: px },
              ]
              await framerAdapter.writeNodeData(node.id, { ...data, bindings: next })
              await applyNodeBindings(docRef.current, node, next)
            }
            await framerAdapter.suppressCanvasEvents(async () => {
              for (const node of selection.nodes) {
                await applyToPairedGroup(node, pairing, processed, applyOne, true)
              }
            })
          } finally {
            endPanelBatch(batch)
          }
          await refreshSelection()
          setStatus("status.rawSet", { value: px, n: selection.logicalCount })
          return { canvasDirty: true }
        }
        // sticky:写 position + top;不在流里的图层跳过(和绑定同一条规则)
        if (property === "sticky") {
          for (const [index, node] of selection.nodes.entries()) {
            if (!stickyBindableAt(selection.snapshots[index]?.position)) continue
            await framerAdapter.writeNode(node.id, stickyAttributes(stickyValueFromPx(px)))
          }
          await refreshSelection()
          setStatus("status.rawSet", { value: px, n: selection.logicalCount })
          return { canvasDirty: true }
        }
        for (const node of selection.nodes) {
          const { links } = await framerAdapter.readNodeData(node)
          const targets = expandThroughLinks(links, property, [slot])
          const patch = new Map(targets.map(s => [s as SlotRef<FusedProperty>, px]))
          const next = applyPatch(property, fusedText(node, property), patch)
          if (next !== null) {
            await framerAdapter.writeNode(node.id, { [property]: next })
          }
        }
        await refreshSelection()
        // 提示按逻辑图层计
        setStatus("status.rawSet", { value: px, n: selection.logicalCount })
        return { canvasDirty: true }
      } catch (e) {
        await framerAdapter.notify(errorText(e, t), "error")
        return { canvasDirty: false }
      } finally {
        setBusy(false)
      }
    },
    [
      selection,
      refreshSelection,
      setStatus,
      t,
      ensureAllowed,
      preparePanelBatch,
      captureIdsForSelection,
      endPanelBatch,
    ]
  )

  /**
   * 把某个格子的当前数值存成 variable 并绑上 —— 一步完成。
   *
   * category 由属性推断,所以**不可能建出绑不上的 variable**
   * (之前圆角绑不上就是因为 category 被写死成 spacing)。
   *
   * 值写**所有断点**(`staticVariableValues(px)` = `{"*": px}`),
   * 不是「当前节点所属的断点」—— 那是 修掉之前的旧行为,注释已更正。
   * 作用域可见性:弹层底部常驻的断点详情条—— 新建那一刻就显示
   * 当前断点名 + 当前值,不再需要额外的文字说明。
   */
  const createVariableFromValue = useCallback(
    async (
      property: FusedProperty,
      slots: readonly Slot<FusedProperty>[],
      name: string,
      px: number
    ) => {
      // 只写当前档会让非主断点下建的 variable 在其它断点解析成 null。
      // 默认写保留键 {"*": px} —— 所有断点都用这个值。
      // 第 6 期:建 variable + 顺手绑定是同一批 —— 一个 Cmd+Z 整步回去
      if (!ensureAllowed("canvas.adopt")) return null
      const batch = await preparePanelBatch(`variables.create.from-value ${property}`, await captureIdsForSelection())
      try {
        const variable = await addVariable(name, PROPERTY_CATEGORY[property], staticVariableValues(px))
        if (!variable) return null // 撞名对话里用户取消 —— 不绑
        await setBindingScoped(property, slots, variable.id)
        return variable
      } finally {
        endPanelBatch(batch)
      }
    },
    [addVariable, setBindingScoped, captureIdsForSelection, ensureAllowed, preparePanelBatch, endPanelBatch]
  )

  /**
   * 算式值存成 variable 并绑上。
   *
   * 规格:算式不能直接写在图层上 —— 提交就是「把算式存为 variable」。
   * 所以和 createVariableFromValue 同一条路:建 variable(值 = 算式,写保留键
   * `"*"` → 所有断点同一个算式)+ setBindingScoped,同一个 undo 批次。
   */
  const createExpressionVariable = useCallback(
    async (
      property: FusedProperty,
      slots: readonly Slot<FusedProperty>[],
      name: string,
      value: ExprValue
    ) => {
      if (!ensureAllowed("canvas.adopt")) return null
      const batch = await preparePanelBatch(
        `variables.create.from-expression ${property}`,
        await captureIdsForSelection()
      )
      try {
        const variable = await addVariable(name, PROPERTY_CATEGORY[property], expressionValues(value))
        if (!variable) return null // 撞名对话里用户取消 —— 不绑
        await setBindingScoped(property, slots, variable.id)
        return variable
      } finally {
        endPanelBatch(batch)
      }
    },
    [addVariable, setBindingScoped, captureIdsForSelection, ensureAllowed, preparePanelBatch, endPanelBatch]
  )

  /**
   * 锚点的一条边写字面值(B4)。
   *
   * 和 sticky / size 一样是纯画布写入、不存字面量绑定:锚点值只能是像素,
   * 但存成字面量槽会让同步多一条融合字符串路径,不值得。
   * 只对绝对 / 固定定位的图层写;其它图层跳过(面板已置灰,这里兜底)。
   */
  const setAnchorRaw = useCallback(
    async (slot: AnchorSlot, px: number): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0) return { canvasDirty: false }
      if (!isAnchorSlot(slot)) return { canvasDirty: false }
      if (!Number.isFinite(px)) return { canvasDirty: false }
      if (!ensureAllowed("canvas.setRawValue")) return { canvasDirty: false }
      setBusy(true)
      const batch = await preparePanelBatch(`set anchor.${slot}`, await captureIdsForSelection())
      let written = 0
      try {
        await framerAdapter.suppressCanvasEvents(async () => {
          for (const [index, node] of selection.nodes.entries()) {
            if (!anchorBindableAt(selection.snapshots[index]?.position)) continue
            // 永远是 px,绝不写 null
            await framerAdapter.writeNode(node.id, { [slot]: anchorWriteValue(px) })
            written++
          }
        })
      } finally {
        endPanelBatch(batch)
        setBusy(false)
      }
      await refreshSelection()
      if (written > 0) setStatus("status.rawSet", { value: px, n: selection.logicalCount })
      return { canvasDirty: written > 0 }
    },
    [
      selection,
      refreshSelection,
      setStatus,
      ensureAllowed,
      preparePanelBatch,
      captureIdsForSelection,
      endPanelBatch,
    ]
  )

  /**
   * size 的一格写字面值(第 7 行 D)。
   *
   * 和 sticky 一样是纯画布写入、不存字面量绑定:尺寸值可以是 50% / 2fr / fit /
   * 不限制,数值字面量槽装不下这些形状。六个分量各写自己的原生字段。
   */
  const setSizeRaw = useCallback(
    async (slot: SizeSlot, token: string): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0) return { canvasDirty: false }
      const target = parseSizeInput(token)
      if (target === null) return { canvasDirty: false }
      // 这个分量不接受这个值(如 width 取 off / maxWidth 取 2fr)—— 不写画布
      if (target.kind === "off" ? !sizeAllowsOff(slot) : !sizeAllows(slot, target)) {
        return { canvasDirty: false }
      }
      if (!ensureAllowed("canvas.setRawValue")) return { canvasDirty: false }
      setBusy(true)
      const batch = await preparePanelBatch(`set size.${slot}`, await captureIdsForSelection())
      /** 副本上写「关闭」会被跳过(写 null = 删覆盖值、改继承主图层)—— 点名这些断点 */
      const cannotOffBps: string[] = []
      let written = 0
      try {
        await framerAdapter.suppressCanvasEvents(async () => {
          for (const [index, node] of selection.nodes.entries()) {
            // 同组副本一起写?尺寸不传播:每个断点副本可以有自己的尺寸
            const context = await framerAdapter.readSizeContext(node)
            const decision = sizeRawWrite(target, slot, {
              isCopy: context.isCopy,
              primary: context.primary,
              parentIsStack: context.state.parentIsStack,
            })
            if (decision.skipped) {
              cannotOffBps.push(
                selection.snapshots[index]?.breakpointName ?? framerAdapter.nodeName(node)
              )
              continue
            }
            await framerAdapter.writeNode(node.id, { [slot]: decision.write })
            written++
          }
        })
      } finally {
        endPanelBatch(batch)
        setBusy(false)
      }
      await refreshSelection()
      // 有跳过的断点时不能说「全部设成功」
      if (cannotOffBps.length > 0) {
        setStatus("size.cannotTurnOffOnCopy", {
          bps: joinNames(lang, [...new Set(cannotOffBps)]),
        })
      } else {
        setStatus("status.rawSet", { value: sizeTargetText(target), n: selection.logicalCount })
      }
      return { canvasDirty: written > 0 }
    },
    [
      selection,
      refreshSelection,
      setStatus,
      lang,
      ensureAllowed,
      preparePanelBatch,
      captureIdsForSelection,
      endPanelBatch,
    ]
  )

  /** 偏离时把画布上的尺寸值写回 variable(支持带单位的值) */
  const adoptSizeValue = useCallback(
    async (variableId: string, breakpointId: string, token: string) => {
      if (!ensureAllowed("library.setVariableValue")) return
      const target = parseSizeInput(token)
      if (target === null) return
      await setVariableValue(variableId, breakpointId, sizeTargetToVariableValue(target))
      setStatus("status.variableWritten")
    },
    [setVariableValue, setStatus, ensureAllowed]
  )

  /** size 格子的值存成 size 类 variable(值带单位时原样存,px 存数字) */
  const createSizeVariableFromValue = useCallback(
    async (slot: SizeSlot, name: string, token: string) => {
      const target = parseSizeInput(token)
      if (target === null) return null
      if (!ensureAllowed("canvas.adopt")) return null
      const batch = await preparePanelBatch(`variables.create.from-value size.${slot}`, await captureIdsForSelection())
      try {
        const variable = await addVariable(name, "size", {
          [ANY_BREAKPOINT]: sizeTargetToVariableValue(target),
        })
        if (!variable) return null
        await setBindingScoped("size", [slot], variable.id)
        return variable
      } finally {
        endPanelBatch(batch)
      }
    },
    [addVariable, setBindingScoped, captureIdsForSelection, ensureAllowed, preparePanelBatch, endPanelBatch]
  )

  /**
   * 圆角统一格写字面值。
   *
   * px 和原来一样四角一起写;`50%` 是**整体值** —— Framer 的圆角接口不接受
   * 「四角各自百分比」,所以直接写整条 `"50%"`,四角读回都是 50%。
   * 分别模式下的角格不提供这个入口(见 SlotCell 的 radiusWhole)。
   */
  const setRadiusRaw = useCallback(
    async (token: string): Promise<{ canvasDirty: boolean }> => {
      if (selection.nodes.length === 0) return { canvasDirty: false }
      const target = parseRadiusInput(token)
      if (target === null) return { canvasDirty: false }
      if (!ensureAllowed("canvas.setRawValue")) return { canvasDirty: false }
      setBusy(true)
      const batch = await preparePanelBatch(`set borderRadius`, await captureIdsForSelection())
      let written = 0
      try {
        await framerAdapter.suppressCanvasEvents(async () => {
          for (const node of selection.nodes) {
            const corners = new Map<string, RadiusTarget>(
              RADIUS_SLOTS.map(slot => [slot as string, target])
            )
            const decision = radiusWriteFor(fusedText(node, "borderRadius"), corners)
            // 四角不全相同的百分比:这个节点不写(统一格四角同值,正常不会发生)
            if (decision.kind === "skip") continue
            await framerAdapter.writeNode(node.id, { borderRadius: decision.value })
            written++
          }
        })
      } finally {
        endPanelBatch(batch)
        setBusy(false)
      }
      await refreshSelection()
      if (written > 0) {
        setStatus("status.rawSet", { value: radiusTargetText(target), n: selection.logicalCount })
      }
      return { canvasDirty: written > 0 }
    },
    [selection, refreshSelection, setStatus, ensureAllowed, preparePanelBatch, captureIdsForSelection, endPanelBatch]
  )

  /** 圆角整体值存成 radius variable(百分比原样存,px 存数字) */
  const createRadiusVariableFromValue = useCallback(
    async (name: string, token: string) => {
      const target = parseRadiusInput(token)
      if (target === null) return null
      if (!ensureAllowed("canvas.adopt")) return null
      const batch = await preparePanelBatch(`variables.create.from-value radius`, await captureIdsForSelection())
      try {
        const variable = await addVariable(name, "radius", {
          [ANY_BREAKPOINT]: radiusTargetToVariableValue(target),
        })
        if (!variable) return null
        await setBindingScoped("borderRadius", [...RADIUS_SLOTS], variable.id)
        return variable
      } finally {
        endPanelBatch(batch)
      }
    },
    [addVariable, setBindingScoped, captureIdsForSelection, ensureAllowed, preparePanelBatch, endPanelBatch]
  )

  /**
   * 库界面刻度栏:改刻度基准(写库 + 按现有同步路径更新当前页画布)。
   *
   * 为什么不是 useCallback:`permissionsGate` 的写路径表住在 core/permissions.ts,
   * 本线不动那个文件;这里照字面做同样的两件事 —— 入口查权限(`ensureAllowed`)、
   * 写库走 `commit`(体积闸门 + 节流落盘原样复用),所以能力等价。
   */
  const setScaleBase = async (base: number): Promise<boolean> => {
    // 正整数(和界面输入校验同一口径);库 + 画布两边都要有权,没权就整件事不做
    if (!Number.isInteger(base) || base < 1) return false
    if (!ensureAllowed("library.updateVariable")) return false
    if (!ensureAllowed("canvas.sync")) return false

    const current = docRef.current
    if ((current.scale?.base ?? null) === base) return true
    // 还没有任何引用 = 只是建立规则(等同 CLI scale set)—— 不生成 variable、不碰画布
    const hasRefs = variablesUsingScale(current.variables).length > 0

    // 第 6 期:改刻度基准会重写本页所有引用 —— 库和受影响的图层记同一批,
    // 一个 Cmd+Z 把基准和画布一起带回去。
    const pageIds = (await framerAdapter.framesFromCurrentRoot()).map(frame => frame.id)
    const batch = await preparePanelBatch(`scale.base ${base}`, pageIds)
    try {
      if (!commit({ ...current, scale: { base } })) return false
      if (!hasRefs) return true

      // 画布:刻度引用按新基准解析 —— 走手动 Sync 同一条同步路径(只当前页)。
      setBusy(true)
      try {
        await runSync(docRef.current, "current-page", () => {})
        await refreshSelection()
      } catch (e) {
        await framerAdapter.notify(errorText(e, tRef.current), "error")
      } finally {
        setBusy(false)
      }
      return true
    } finally {
      endPanelBatch(batch)
    }
  }

  return {
    doc,
    loading,
    busy,
    status,
    setStatus,
    warnings,
    selection,
    persistState,
    readOnlyReason,
    retryPersist,
    exportRaw,
    reload,
    refreshBreakpoints,
    exportDocument,
    importDocument,
    refreshSelection,
    addVariable,
    updateVariable,
    renameGroup,
    setVariableValue,
    setScaleBase,
    removeVariable,
    setBinding,
    setBindingScoped,
    setLinked,
    usePreset,
    createPreset,
    updatePreset,
    removePreset,
    savePresetFromSelection,
    unbindVariableOnPage,
    clearUnresolvedOnPage,
    clearUnresolvedAllPages,
    clearAllBindings,
    resetEverything,
    setUnifiedMode,
    reapplyBindings,
    setRawValue,
    createVariableFromValue,
    createExpressionVariable,
    setSizeRaw,
    setAnchorRaw,
    createSizeVariableFromValue,
    adoptSizeValue,
    setRadiusRaw,
    createRadiusVariableFromValue,
    pendingCollision,
    // 权限 —— 界面从这张表算 disabled / 置灰原因
    can: permissionApi.can,
    permissionReason: permissionApi.reason,
    readOnlyProject: permissionApi.readOnlyProject,
    // 执行时再查一次的入口 —— App 层(adopt / sync)复用,不另写检查
    ensureAllowed,
    // 附二:库快满(>700 KB)时的字节数;null = 正常
    libraryNearFull,
    docExists,
    // 第 4b 期:小条要的三样 —— 待写入条数、最近一次应用的条数与时间、人的操作信号
    mergeWaiting,
    mergeApplied,
    noteHumanActivity,
    // 第 6 期:Cmd+Z / Shift+Cmd+Z,以及 Sync 的画布批次记录
    undoLast,
    redoLast,
    recordSyncBatch,
    // D5:导入回退 —— 最近一次成功导入的回退信息 + 一键撤销。
    // :只暴露「当前库仍是导入后那一个文档对象」的回退 ——
    // 导入后的任何编辑 / 外部合流 / 撤销都会换掉文档对象,入口随之撤回。
    lastImportRollback: importRollbackIsCurrent(lastImportRollback, doc) ? lastImportRollback : null,
    undoLastImport,
  }
}

export { ALL_SLOTS }

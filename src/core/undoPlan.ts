/**
 * 第 6 期:撤销计划 —— 面板与 CLI 共用的纯函数。
 *
 * 三块:
 * 1. `applyUndo`:库那一半;
 * 2. `planBindingUndo`:绑定 + 画布那一半;
 * 3. `planPanelRestore`:面板直接写节点时用的恢复计划——
 * 只写「现值 === 这一批写后值」的分量,其余点名跳过。
 *
 * 撤销本身也返回一份新文档 / 一份新计划,调用方照常当一批写出去,
 * 所以「撤销的撤销」就是再撤销这一批。
 */

import {
  pendingEntryKey,
  pendingKey,
  samePendingEntry,
  serializeBindingIndex,
  setPendingBindings,
  type BindingIndex,
  type PendingBinding,
} from "./bindingIndex.ts"
import {
  indexVariableAt,
  sameSnapshot,
  sameValue,
  type BatchRecord,
  type BindingSnapshot,
  type VariableSnapshot,
} from "./caliperHistory.ts"
import { SIZE_PLAN_OFF, sizePlanMatches } from "./size.ts"
import { ANCHOR_PLAN_INHERIT } from "./anchor.ts"

/** 每个分量各有自己的画布值 —— 画布恢复的去重键必须带上分量 */
const PER_COMPONENT_PROPERTIES: ReadonlySet<string> = new Set(["grid", "size", "anchor", "control"])
import type { CaliperDocument, DesignVariable, ScaleRule } from "./types.ts"

// ─────────────────────────────────────────────────────────────
// 批次结果的类型(CLI 的 batch.ts 从这里取,保持同一形状)
// ─────────────────────────────────────────────────────────────

export interface ValueChange {
  op: string
  variableId: string
  variableName: string
  /** 断点 id;`"*"` = 不分断点 */
  breakpoint: string | null
  from: VariableValueLike
  to: VariableValueLike
}

export interface RenameChange {
  variableId: string
  from: string
  to: string
  /** requested = 这次命令点名改的;auto = 值变了名字跟着变 */
  reason: "requested" | "auto"
}

export interface BatchSkip {
  op: string
  variableId: string | null
  breakpoint: string | null
  reason: string
}

/** 和 core/types.ts 的 VariableValue | null 同形;单独取名避免历史模块反向依赖 */
type VariableValueLike = DesignVariable["values"][string] | null

// ─────────────────────────────────────────────────────────────
// 库:applyUndo
// ─────────────────────────────────────────────────────────────

export interface UndoOutcome {
  ok: true
  doc: CaliperDocument
  changes: ValueChange[]
  renames: RenameChange[]
  skipped: BatchSkip[]
  notes: string[]
  restored: string[]
  removed: string[]
}

function cloneDoc(doc: CaliperDocument): CaliperDocument {
  return {
    ...doc,
    breakpoints: [...doc.breakpoints],
    variables: doc.variables.map(variable => ({ ...variable, values: { ...variable.values } })),
    presets: [...doc.presets],
    ...(doc.retired ? { retired: doc.retired.map(entry => ({ ...entry })) } : {}),
    ...(doc.scale ? { scale: { ...doc.scale } } : {}),
  }
}

function restore(snapshot: VariableSnapshot, id: string): DesignVariable {
  return {
    id,
    name: snapshot.name,
    category: snapshot.category,
    values: { ...snapshot.values },
  }
}

function valueChanges(current: DesignVariable, before: VariableSnapshot, op: string): ValueChange[] {
  const keys = new Set([...Object.keys(current.values), ...Object.keys(before.values)])
  const changes: ValueChange[] = []
  for (const breakpoint of [...keys].sort()) {
    const from = current.values[breakpoint]
    const to = before.values[breakpoint]
    if (sameValue(from, to)) continue
    changes.push({
      op,
      variableId: current.id,
      variableName: before.name,
      breakpoint,
      from: from ?? null,
      to: to ?? null,
    })
  }
  return changes
}

export function applyUndo(input: CaliperDocument, record: BatchRecord): UndoOutcome {
  let doc = cloneDoc(input)
  const changes: ValueChange[] = []
  const renames: RenameChange[] = []
  const skipped: BatchSkip[] = []
  const notes: string[] = []
  const restored: string[] = []
  const removed: string[] = []
  const op = record.kind === "undo" ? "undo(undo)" : "undo"

  const sameScale = (a: ScaleRule | undefined, b: ScaleRule | null | undefined): boolean =>
    b === undefined ? true : a === undefined ? b === null : b !== null && a.base === b.base

  if (record.scaleBefore !== undefined && record.scaleAfter !== undefined) {
    if (!sameScale(doc.scale, record.scaleAfter)) {
      skipped.push({ op, variableId: null, breakpoint: null, reason: "scale rule changed after this batch" })
    } else if (!sameScale(doc.scale, record.scaleBefore)) {
      if (record.scaleBefore === null) {
        const { scale, ...rest } = doc
        void scale
        doc = rest
      } else {
        doc = { ...doc, scale: { ...record.scaleBefore } }
      }
      notes.push("Restored the previous scale rule")
    }
  }

  const ids = [...new Set([...Object.keys(record.before), ...Object.keys(record.after)])].sort()

  for (const id of ids) {
    const before = record.before[id] ?? null
    const after = record.after[id] ?? null
    const current = doc.variables.find(variable => variable.id === id)

    if (before && after) {
      if (!current) {
        skipped.push({ op, variableId: id, breakpoint: null, reason: "deleted after this batch" })
        continue
      }
      if (!sameSnapshot(current, after)) {
        skipped.push({ op, variableId: id, breakpoint: null, reason: "changed after this batch" })
        continue
      }
      if (current.name !== before.name) {
        renames.push({ variableId: id, from: current.name, to: before.name, reason: "requested" })
      }
      changes.push(...valueChanges(current, before, op))
      doc = {
        ...doc,
        variables: doc.variables.map(variable =>
          variable.id === id ? { ...current, name: before.name, category: before.category, values: { ...before.values } } : variable
        ),
      }
      restored.push(id)
      continue
    }

    if (before && !after) {
      // 这批删掉的 variable —— 它还不在库里就恢复;被重新建出来过就跳过。
      if (current) {
        skipped.push({ op, variableId: id, breakpoint: null, reason: "id was re-created after this batch" })
        continue
      }
      doc = {
        ...doc,
        variables: [...doc.variables, restore(before, id)],
        ...(doc.retired ? { retired: doc.retired.filter(entry => entry.id !== id) } : {}),
      }
      restored.push(id)
      notes.push(`Restored ${before.name} (${id})`)
      continue
    }

    if (!before && after) {
      // 这批新建的 variable —— 现在还是这批写入后的值才删。
      if (!current) {
        skipped.push({ op, variableId: id, breakpoint: null, reason: "already deleted" })
        continue
      }
      if (!sameSnapshot(current, after)) {
        skipped.push({ op, variableId: id, breakpoint: null, reason: "changed after this batch" })
        continue
      }
      doc = {
        ...doc,
        variables: doc.variables.filter(variable => variable.id !== id),
        retired: [...(doc.retired ?? []), { id, name: current.name, category: current.category }],
      }
      removed.push(id)
      notes.push(`Removed ${current.name} (${id})`)
    }
  }

  if (restored.length === 0 && removed.length === 0 && skipped.length > 0) {
    notes.push("Nothing was restored; every changed variable has been modified since that batch.")
  }

  return { ok: true, doc, changes, renames, skipped, notes, restored, removed }
}

// ─────────────────────────────────────────────────────────────
// 绑定:planBindingUndo
// ─────────────────────────────────────────────────────────────

export interface BindingUndoPlan {
  /** 要恢复成的条目(可能为空) */
  restore: PendingBinding[]
  /** 要删掉的条目 key(属于这一批的) */
  remove: Set<string>
  /** 恢复画布:现在等于 after 才写回 before */
  canvas: { nodeId: string; property: string; slot?: string; expected: string | null; next: string; controlType?: "number" | "padding" }[]
  /** 第 4c 期:off-page 部分,生成反向 MCP 程序,不走插件 API */
  offpage: { nodeId: string; property: string; slot?: string; expected: string | null; next: string; controlType?: "number" | "padding" }[]
  /** 没写成、也没冲突的条目(留作报告) */
  skipped: string[]
  /** 写成了、但需要让人知道的限制(例:控件副本的继承无法恢复) */
  notes: string[]
  /** 第 4d 期:这一批之后被别人(人或别的批次)改过的分量 —— 点名,不写,不覆盖 */
  conflicts: string[]
  /**
   * 第 7 期:整批拒绝 —— 同一分量上已经有**更新的待合流条目**盖掉了这一批,
   * 这一批不能再按原样撤回去。非空时 `restore` / `remove` / `canvas` /
   * `offpage` / `undoBindings` 一律为空,调用方必须不写库、不写账本、不写画布,
   * 只把原因报出去(规则 7:要么按规则做完,要么不写)。
   */
  blocked: string[]
  /** 第 4d 期:这次撤销自己的绑定留底(前 / 后对调),写进撤销批次,undo 的 undo 用 */
  undoBindings: BindingSnapshot[]
}

/**
 * 一批绑定改动的撤销计划。
 *
 * 三种情况:
 * · 条目还在账本里 —— 删掉它,把它盖掉的上一批条目放回去;
 * · 条目已被面板合进图层 —— 按索引里的**现值**判断:等于这批写入的值,就写一条
 * **反向**待合流条目(写回这批之前的值),由面板合流回去;不等于就是后来被人改过,
 * 点名 conflict、不写;
 * · 只有画布改动(sync)—— 只比画布值。
 *
 * 第 6 期:面板直接写节点的条目(`panel: true`,两端都没有待合流条目)也走
 * 「按索引现值判断」这一支 —— 面板稳定地把节点绑定回写索引,所以这条路径对
 * 面板批次和「已合流的 CLI 批次」是同一套规则。CLI `undo` 因此能撤面板批次。
 *
 * 第 7 期(规则 7):整批被拒时一个字都不写。
 * 先给每条留底判一个动作(`decide`),判完再决定写什么:
 * · 同一分量上已经有**更新的待合流条目**(别的批次盖掉了这一批)→ `blocked`,
 * 整批拒绝:不删条目、不写反向条目、不碰画布、不留撤销留底;
 * · 只是这一批之后被人改过(索引现值不等于这批写入的值、也没有更新的条目)
 * → 4d 的部分 conflict:点名跳过这一条,其余照写。
 * 所以「先写画布、后判条目」那种「被拒了画布却已经改了」不会再出现:
 * 画布 / 账本 / 库三样都只在计划通过之后才动。
 *
 * 画布恢复与账本能否认领无关:面板合流之后画布照样按「现值 === 这批写入的值」回去
 * 。绑定和画布都只动点的名那几项,绝不写 null。
 */
export function planBindingUndo(
  record: BatchRecord,
  index: BindingIndex,
  options: { batchId?: string; at?: string } = {}
): BindingUndoPlan {
  const batchId = options.batchId ?? record.batchId
  const at = options.at ?? new Date().toISOString()
  const restore: PendingBinding[] = []
  const remove = new Set<string>()
  const skipped: string[] = []
  const notes: string[] = []
  const conflicts: string[] = []
  const blocked: string[] = []
  const undoBindings: BindingSnapshot[] = []
  const current = new Map((index.pending ?? []).map(entry => [pendingEntryKey(entry), entry]))
  /**
   * 画布恢复按「节点 + 属性」去重:同一属性多个分量(gap.vertical / gap.horizontal)
   * 共用一份画布值,整批只写一次 —— expected 取最后一条写入后的值,
   * next 取第一条(最早)的整批前原值。
   */
  const canvasByTarget = new Map<string, BindingUndoPlan["canvas"][number]>()
  const offpageByTarget = new Map<string, BindingUndoPlan["offpage"][number]>()
  const addCanvas = (entry: BindingSnapshot): void => {
    // 控件副本写前与主图层同值（同值不能证明继承）。值可以恢复，但 Framer API 不能删除
    // 副本覆盖；恢复后副本可能仍带显式覆盖，必须让人知道（STORAGE.md ）。
    if (entry.property === "control" && entry.controlSameAsMain === true && entry.canvasAfter !== null) {
      const note = `${entry.nodeId} control.${entry.slot}: the value is restored, but this copy may still carry an explicit override because the Framer API cannot remove one; reset it in Framer if you need inheritance back`
      if (!notes.includes(note)) notes.push(note)
    }
    // size 的「不限制」在留底里是 "off"(不是 null),所以 size 允许任意一端为 null
    const isSize = entry.property === "size"
    const isAnchor = entry.property === "anchor"
    // BRIEF 4:副本原来继承主图层 —— 撤销写回继承(删掉覆盖值),不把继承来的数字写成显式 pin。
    // 判在「未固定」之前:副本自己没覆盖值时画布读数是 null,但它继承的 pin 是主图层那一条。
    // off-page 的 MCP patch null 不会恢复继承(11-15 实测),不生成程序,点名交给用户。
    if (isAnchor && entry.anchorInherited === true) {
      if (entry.canvasAfter === null) return
      if (entry.offpage === true) {
        skipped.push(
          `${entry.nodeId} anchor.${entry.slot} was inherited from the main layer; the off-page MCP write cannot restore inheritance, so it was left alone`
        )
        return
      }
      canvasByTarget.set(`${entry.nodeId}\u0000${entry.property}\u0000${entry.slot}`, {
        nodeId: entry.nodeId,
        property: entry.property,
        slot: entry.slot,
        expected: entry.canvasAfter,
        next: ANCHOR_PLAN_INHERIT,
      })
      return
    }
    // BRIEF 5:这条边原来未固定 —— 不写 null(写 null 等于取消固定),画布保留这一批写下的
    // pin;撤销结果里点名,请用户自己在 Framer 里取消。
    if (isAnchor && entry.canvasBefore === null) {
      if (entry.canvasAfter !== null) {
        skipped.push(
          `${entry.nodeId} anchor.${entry.slot} stays at ${entry.canvasAfter}; Caliper never unpins a layer — unpin it in Framer if you need to`
        )
      }
      return
    }
    if (!isSize && (entry.canvasAfter === null || entry.canvasBefore === null)) return
    if (entry.canvasBefore === entry.canvasAfter) return
    // 复核 S6:控件类型必须来自历史（新历史会保存 controlType）。旧历史缺类型时
    // 不能按值猜 number / padding —— 猜错会拿数字写 padding 或反过来，宁可点名不写。
    if (entry.property === "control" && entry.controlType === undefined) {
      skipped.push(
        `${entry.nodeId} control.${entry.slot}: this history record has no control type, so the canvas value was left alone; re-run caliper bind or sync to restore it`
      )
      return
    }
    // 复核 S6:控件类型必须来自留底，不能按值猜（1e+21 / 1e-7 会被猜成 padding）。
    // 旧历史缺类型时保守不写画布，点名让用户重跑 bind / sync，避免写错类型。
    if (entry.property === "control" && entry.controlType === undefined) {
      skipped.push(
        `${entry.nodeId} control.${entry.slot}: this history record has no control type, so the canvas value was left alone; run bind or sync again to restore it`
      )
      return
    }
    // grid / size 的每个分量各有自己的画布值 —— 去重键必须带上分量,否则会互相覆盖
    const target = `${entry.nodeId}\u0000${entry.property}${PER_COMPONENT_PROPERTIES.has(entry.property) ? `\u0000${entry.slot}` : ""}`
    const bucket = entry.offpage === true ? offpageByTarget : canvasByTarget
    const after = entry.canvasAfter ?? SIZE_PLAN_OFF
    const before = entry.canvasBefore ?? SIZE_PLAN_OFF
    const existing = bucket.get(target)
    if (existing) {
      existing.expected = after
    } else {
      bucket.set(target, {
        nodeId: entry.nodeId,
        property: entry.property,
        ...(PER_COMPONENT_PROPERTIES.has(entry.property) ? { slot: entry.slot } : {}),
        expected: after,
        next: before,
        ...(entry.property === "control" && entry.controlType !== undefined
          ? { controlType: entry.controlType }
          : {}),
      })
    }
  }

  const nameOf = (entry: BindingSnapshot): string => `${entry.nodeId} ${entry.property}.${entry.slot}`

  /**
   * 这次撤销自己的留底 —— before / after 对调。undo 的 undo 拿它按同一套规则
   * 再对调一次,就能把绑定和画布推回这一批之后的状态。
   */
  const undoSnapshot = (entry: BindingSnapshot, produced: PendingBinding | null): BindingSnapshot => ({
    nodeId: entry.nodeId,
    property: entry.property,
    slot: entry.slot,
    beforeVariable: entry.afterVariable,
    afterVariable: entry.beforeVariable,
    beforePending: entry.afterPending,
    afterPending: produced,
    canvasBefore: entry.canvasAfter,
    canvasAfter: entry.canvasBefore,
    ...(entry.offpage === true ? { offpage: true as const } : {}),
    ...(entry.canvasOnly === true ? { canvasOnly: true as const } : {}),
    ...(entry.panel === true ? { panel: true as const } : {}),
    ...(entry.controlSameAsMain === true ? { controlSameAsMain: true as const } : {}),
    ...(entry.controlType !== undefined ? { controlType: entry.controlType } : {}),
  })

  /**
   * 第一步(只判不写):这一条留底现在该做什么。
   *
   * `unmerged` = 这一批的待合流条目还在账本里 —— 删掉它,放回它盖掉的上一批条目;
   * `merged` = 账本里没有这一批的条目了 —— 按索引现值决定写不写反向条目;
   * `blocked` = 更新的待合流条目盖掉了这一批 —— 整批拒绝;
   * `conflict` = 这一批之后被人改过 —— 只跳过这一条。
   */
  type Decision =
    | { kind: "canvas-only"; entry: BindingSnapshot }
    | { kind: "unmerged"; entry: BindingSnapshot; after: PendingBinding }
    | { kind: "merged"; entry: BindingSnapshot; reverse: PendingBinding }
    | { kind: "conflict"; entry: BindingSnapshot; reason: string }
    | { kind: "blocked"; entry: BindingSnapshot; reason: string }

  const decide = (entry: BindingSnapshot): Decision => {
    if (entry.canvasOnly) return { kind: "canvas-only", entry }
    const after = entry.afterPending
    const now = current.get(after ? pendingEntryKey(after) : pendingKey(entry.nodeId, entry.property, entry.slot))
    if (after && now && now.batchId === after.batchId) return { kind: "unmerged", entry, after }
    if (now) {
      return {
        kind: "blocked",
        entry,
        reason: `${nameOf(entry)}: a newer pending change (batch ${now.batchId}) replaced this batch's entry; the whole undo was refused and nothing was written`,
      }
    }
    const variable = indexVariableAt(index, entry.nodeId, entry.property, entry.slot)
    if (variable === entry.afterVariable) {
      return {
        kind: "merged",
        entry,
        reverse: {
          nodeId: entry.nodeId,
          property: entry.property as PendingBinding["property"],
          slot: entry.slot,
          variable: entry.beforeVariable,
          baseline: entry.afterVariable,
          batchId,
          at,
        },
      }
    }
    return {
      kind: "conflict",
      entry,
      reason: `${nameOf(entry)}: now ${variable ?? "unbound"}, this batch wrote ${entry.afterVariable ?? "no binding"}; someone changed it after this batch, so the binding was left alone`,
    }
  }

  const decisions = (record.bindings ?? []).map(decide)

  // 第二步:整批拒绝时三样都不写,连撤销留底都不留 —— 这一批没有发生过
  for (const decision of decisions) {
    if (decision.kind === "blocked") blocked.push(decision.reason)
    if (decision.kind === "conflict") conflicts.push(decision.reason)
  }
  if (blocked.length > 0) {
    return { restore, remove, canvas: [], offpage: [], skipped, notes, conflicts, blocked, undoBindings }
  }

  for (const decision of decisions) {
    const entry = decision.entry
    // 整批拒绝的那几条在计划阶段已经定调(整批不写),这里不可能走到
    if (decision.kind === "blocked") continue
    // 4d 的部分 conflict:绑定不写(点名跳过了),画布照样按「现值 === 这批写入的值」恢复
    if (decision.kind === "conflict") {
      addCanvas(entry)
      continue
    }
    // 第 4d 期 B:画布恢复和账本能否认领无关,排进恢复计划
    addCanvas(entry)
    if (decision.kind === "canvas-only") {
      undoBindings.push(undoSnapshot(entry, null))
      continue
    }
    if (decision.kind === "unmerged") {
      remove.add(pendingEntryKey(decision.after))
      if (entry.beforePending) restore.push(entry.beforePending)
      undoBindings.push(undoSnapshot(entry, entry.beforePending))
      continue
    }
    restore.push(decision.reverse)
    undoBindings.push(undoSnapshot(entry, decision.reverse))
  }

  return {
    restore,
    remove,
    canvas: [...canvasByTarget.values()],
    offpage: [...offpageByTarget.values()],
    skipped,
    notes,
    conflicts,
    blocked,
    undoBindings,
  }
}

/** 恢复条目 + 删掉本批条目后的新账本文本 */
export function applyBindingUndoToIndex(
  index: BindingIndex,
  plan: BindingUndoPlan,
  at: string
): { index: BindingIndex; nextContent: string } {
  const pending = (index.pending ?? []).filter(entry => !plan.remove.has(pendingEntryKey(entry)))
  const restored = setPendingBindings({ ...index, pending }, plan.restore, at)
  return { index: restored, nextContent: serializeBindingIndex(restored) }
}

// ─────────────────────────────────────────────────────────────
// 面板:直接恢复节点
// ─────────────────────────────────────────────────────────────

export interface PanelObservedState {
  /** 这个分量现在绑的 variable(没有为 null) */
  variable: string | null
  /** 这个「节点 + 属性」现在的画布原值 */
  canvas: string | null
}

export interface PanelRestorePlan {
  /** 要写回的绑定(只含现值仍等于这一批写后值的分量) */
  bindings: { nodeId: string; property: string; slot: string; variable: string | null }[]
  /** 要写回的画布(按节点 + 属性去重;grid 按节点 + 分量) */
  canvas: { nodeId: string; property: string; slot?: string; from: string | null; to: string }[]
  /** 别人后来改过的分量 —— 点名,不写,不覆盖 */
  skipped: { name: string; reason: string }[]
  /**
   * 第 7 期:整批拒绝 —— 同一分量上已经有别的批次的待合流条目盖着这一批。
   * 非空时 `bindings` / `canvas` / `undoBindings` 一律为空,面板必须什么都不写
   * (和 CLI `planBindingUndo` 同一条规则)。
   */
  blocked: string[]
  /** 这次撤销自己的留底(前 / 后对调,只含真正恢复的条目) */
  undoBindings: BindingSnapshot[]
  /**
   * 复核 F5:撤销未合流批次时，要清掉的「本批」条目和要恢复的「上一批」条目。
   * 调用方必须按 property 分到两本账上（control → CaliperControls.ts）。
   */
  pendingRemove: PendingBinding[]
  pendingRestore: PendingBinding[]
  /**
   * 锚点这条边原来未固定:撤销不写 null,画布保留这一批写下的 pin。
   * 面板用现有状态条点名(BRIEF 5);这些条目不算「已撤销的画布」。
   */
  anchorKept: { name: string; slot: string; value: string }[]
}

/**
 * 面板的恢复计划。
 *
 * 规则和 CLI 的 4d 一致,只是面板看到的是节点(真相)而不是账本:
 * · 绑定:现值 === 这一批写后值才写回之前的值;否则点名跳过;
 * · 画布:现值 === 写后值才写回;写 null 一律不写(只恢复非空值);
 * · 只有画布改动的条目(sync)不碰绑定。
 *
 * 第 7 期:同一分量上已经有**别的批次的待合流条目** → 整批拒绝,什么都不写
 * (和 CLI 的 `blocked` 同一规则)。整份计划算完才交回调用方去写,所以面板的
 * Cmd+Z 也是「要么按规则做完,要么不写」。
 *
 * `observed` 由调用方按条目实时读取;不读的知识(节点不在当前页 / 已删除)
 * 返回 undefined,按「读不到」跳过。
 */
export function planPanelRestore(
  record: BatchRecord,
  observed: (entry: BindingSnapshot) => PanelObservedState | undefined,
  options: {
    label?: (entry: BindingSnapshot) => string
    /**
     * 同一分量上现在等着的待合流条目(有就说明有别的批次盖在上面)。
     * 复核 F5:撤销未合流批次时需要完整条目，才能清掉本批、把 beforePending 放回去。
     */
    pendingNow?: (entry: BindingSnapshot) => PendingBinding | { batchId: string } | undefined
  } = {}
): PanelRestorePlan {
  const labelOf = options.label ?? ((entry: BindingSnapshot) => `${entry.nodeId} ${entry.property}.${entry.slot}`)
  const bindings: PanelRestorePlan["bindings"] = []
  const skipped: PanelRestorePlan["skipped"] = []
  const blocked: string[] = []
  const undoBindings: BindingSnapshot[] = []
  const anchorKept: PanelRestorePlan["anchorKept"] = []
  const pendingRemove: PendingBinding[] = []
  const pendingRestore: PendingBinding[] = []
  const canvasByTarget = new Map<string, PanelRestorePlan["canvas"][number]>()

  const swap = (entry: BindingSnapshot, unmerged: boolean): BindingSnapshot => ({
    nodeId: entry.nodeId,
    property: entry.property,
    slot: entry.slot,
    beforeVariable: entry.afterVariable,
    afterVariable: entry.beforeVariable,
    // 复核 F5:没合流的批次撤销后恢复的是上一批条目；两端对调，Shift+Cmd+Z 才能放回本批。
    beforePending: unmerged ? entry.afterPending : null,
    afterPending: unmerged ? entry.beforePending : null,
    canvasBefore: entry.canvasAfter,
    canvasAfter: entry.canvasBefore,
    panel: true,
    ...(entry.offpage === true ? { offpage: true as const } : {}),
    ...(entry.canvasOnly === true ? { canvasOnly: true as const } : {}),
    ...(entry.controlSameAsMain === true ? { controlSameAsMain: true as const } : {}),
    ...(entry.controlType !== undefined ? { controlType: entry.controlType } : {}),
  })

  const matchesAfterPending = (
    waiting: PendingBinding | { batchId: string },
    after: PendingBinding | null
  ): boolean => {
    if (after === null || waiting.batchId !== after.batchId) return false
    // 测试里的旧调用只传 batchId；真实面板路径会传完整条目，按身份精确匹配。
    if (!("nodeId" in waiting)) return true
    return samePendingEntry(waiting, after)
  }

  for (const entry of record.bindings ?? []) {
    // 第 4c 期的 off-page 条目要 MCP 程序,面板做不到 —— 点名跳过,不假装撤了
    if (entry.offpage === true) {
      skipped.push({ name: labelOf(entry), reason: "off-page layer; undo it with the CLI" })
      continue
    }
    // 第 7 期:另一批次的待合流条目盖在同一分量上 —— 整批拒绝,一条都不写
    // 复核 F5:如果等着的正是这一批自己的条目（或撤销批的 afterPending），
    // 就是「还没合流」——清掉它、把 beforePending 放回去，而不是拒绝。
    const waiting = options.pendingNow?.(entry)
    const unmerged =
      waiting !== undefined && entry.afterPending !== null && matchesAfterPending(waiting, entry.afterPending)
    if (waiting && waiting.batchId !== record.batchId && !unmerged) {
      blocked.push(
        `${labelOf(entry)}: a newer pending change (batch ${waiting.batchId}) replaced this batch's entry; the undo was refused and nothing was written`
      )
      continue
    }
    let restored = false
    if (unmerged && waiting) {
      if ("nodeId" in waiting) {
        if (!pendingRemove.some(candidate => samePendingEntry(candidate, waiting))) {
          pendingRemove.push(waiting)
        }
      }
      if (entry.beforePending) {
        if (!pendingRestore.some(candidate => samePendingEntry(candidate, entry.beforePending!))) {
          pendingRestore.push(entry.beforePending)
        }
      }
      // 账本确实动了（清本批 / 放回上一批）—— 即使画布同值，也要留撤销底，Redo 才有东西。
      restored = "nodeId" in waiting || entry.beforePending !== null
    }
    const state = observed(entry)
    if (!state) {
      if (restored) undoBindings.push(swap(entry, unmerged))
      else skipped.push({ name: labelOf(entry), reason: "layer not reachable" })
      continue
    }

    if (!unmerged && !entry.canvasOnly && entry.beforeVariable !== entry.afterVariable) {
      if (state.variable === entry.afterVariable) {
        bindings.push({
          nodeId: entry.nodeId,
          property: entry.property,
          slot: entry.slot,
          variable: entry.beforeVariable,
        })
        restored = true
      } else {
        skipped.push({
          name: labelOf(entry),
          reason: `now ${state.variable ?? "unbound"}, this batch wrote ${entry.afterVariable ?? "no binding"}`,
        })
      }
    }

    // BRIEF 5:锚点这条边原来未固定 —— 不写 null,画布保留这一批写下的 pin(面板点名)
    if (
      entry.property === "anchor" &&
      entry.anchorInherited !== true &&
      entry.canvasBefore === null &&
      entry.canvasAfter !== null &&
      entry.afterVariable !== null
    ) {
      anchorKept.push({ name: labelOf(entry), slot: entry.slot, value: entry.canvasAfter })
      if (restored) undoBindings.push(swap(entry, unmerged))
      continue
    }

    const isSize = entry.property === "size"
    const beforePlan = entry.canvasBefore ?? SIZE_PLAN_OFF
    const afterPlan = entry.canvasAfter ?? SIZE_PLAN_OFF
    const canRestoreCanvas =
      entry.canvasBefore !== entry.canvasAfter &&
      (isSize || (entry.canvasAfter !== null && entry.canvasBefore !== null))
    // BRIEF 4:副本原来继承主图层 —— 撤销写回继承(删覆盖值),不写显式 pin
    const inheritedAnchor =
      entry.property === "anchor" &&
      entry.anchorInherited === true &&
      entry.canvasAfter !== null
    if (inheritedAnchor) {
      if (state.canvas === entry.canvasAfter) {
        const target = `${entry.nodeId}\u0000${entry.property}\u0000${entry.slot}`
        const existing = canvasByTarget.get(target)
        if (existing) existing.to = ANCHOR_PLAN_INHERIT
        else {
          canvasByTarget.set(target, {
            nodeId: entry.nodeId,
            property: entry.property,
            slot: entry.slot,
            from: entry.canvasAfter,
            to: ANCHOR_PLAN_INHERIT,
          })
        }
        restored = true
      } else if (entry.canvasOnly) {
        skipped.push({
          name: labelOf(entry),
          reason: `canvas is ${state.canvas ?? "unreadable"}, this batch wrote ${afterPlan}`,
        })
      }
    } else if (canRestoreCanvas) {
      const matches = isSize
        ? sizePlanMatches(state.canvas, afterPlan)
        : state.canvas === entry.canvasAfter
      if (matches) {
        const target = `${entry.nodeId}\u0000${entry.property}${PER_COMPONENT_PROPERTIES.has(entry.property) ? `\u0000${entry.slot}` : ""}`
        const existing = canvasByTarget.get(target)
        if (existing) existing.to = beforePlan
        else {
          canvasByTarget.set(target, {
            nodeId: entry.nodeId,
            property: entry.property,
            ...(PER_COMPONENT_PROPERTIES.has(entry.property) ? { slot: entry.slot } : {}),
            from: afterPlan,
            to: beforePlan,
          })
        }
        restored = true
      } else if (entry.canvasOnly) {
        skipped.push({
          name: labelOf(entry),
          reason: `canvas is ${state.canvas ?? "unreadable"}, this batch wrote ${afterPlan}`,
        })
      }
    }

    if (restored) undoBindings.push(swap(entry, unmerged))
  }

  if (blocked.length > 0) {
    // 整批拒绝:绑定 / 画布 / 留底全空 —— 调用方拿到的是「什么都不写」
    return { bindings: [], canvas: [], skipped, blocked, undoBindings: [], anchorKept: [], pendingRemove: [], pendingRestore: [] }
  }

  return {
    bindings,
    canvas: [...canvasByTarget.values()],
    skipped,
    blocked,
    undoBindings,
    anchorKept,
    pendingRemove,
    pendingRestore,
  }
}

// ─────────────────────────────────────────────────────────────
// 撤销 / 重做目标
// ─────────────────────────────────────────────────────────────

/**
 * 一批历史是否「仍然生效」。
 *
 * 从后往前扫:后面的批次撤销了它 → 不生效;撤销它的那批又被撤销 → 它重新生效。
 * 只按批次顺序递归,不依赖时间字段(时间可能同秒)。
 */
function stillInEffect(batches: readonly BatchRecord[], index: number, seen: Set<number> = new Set()): boolean {
  const batch = batches[index]
  if (!batch || seen.has(index)) return false
  seen.add(index)
  for (let later = batches.length - 1; later > index; later--) {
    const candidate = batches[later]
    if (candidate.kind !== "undo" || candidate.undoes !== batch.batchId) continue
    if (stillInEffect(batches, later, seen)) return false
  }
  return true
}

/** Cmd+Z 的目标:最近一批仍然生效的 apply(不区分来源) */
export function latestUndoBatch(
  history: { batches: readonly BatchRecord[] },
  options: { skipEmpty?: boolean } = {}
): BatchRecord | null {
  const batches = history.batches
  for (let index = batches.length - 1; index >= 0; index--) {
    const batch = batches[index]
    if (batch.kind !== "apply") continue
    // 复核 F7:跨文件半成功 / 未完成标记的批次不可撤销
    if (batch.incomplete === true) continue
    // 复核 E3:空批(没有绑定、没有库改动、没有 scale)跳过 —— 撤它没有任何效果,
    // 选中它会让 Cmd+Z 永远卡在同一目标上
    if (options.skipEmpty === true && isEmptyBatch(batch)) continue
    if (stillInEffect(batches, index)) return batch
  }
  return null
}

/** Shift+Cmd+Z 的目标:最近一次仍然生效的撤销(撤销的撤销 = 重做) */
export function latestRedoBatch(
  history: { batches: readonly BatchRecord[] },
  options: { skipEmpty?: boolean } = {}
): BatchRecord | null {
  const batches = history.batches
  for (let index = batches.length - 1; index >= 0; index--) {
    const batch = batches[index]
    if (batch.kind !== "undo") continue
    if (batch.incomplete === true) continue
    if (options.skipEmpty === true && isEmptyBatch(batch)) continue
    if (stillInEffect(batches, index)) return batch
  }
  return null
}

/** 这一批有没有可撤的东西(绑定 / 库改动 / scale)—— 空批撤了等于没撤 */
export function isEmptyBatch(batch: BatchRecord): boolean {
  return (
    (batch.bindings ?? []).length === 0 &&
    Object.keys(batch.before ?? {}).length === 0 &&
    Object.keys(batch.after ?? {}).length === 0 &&
    batch.scaleBefore === undefined &&
    batch.scaleAfter === undefined
  )
}

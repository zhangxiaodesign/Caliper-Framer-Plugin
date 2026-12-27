/**
 * S5 不一致绑定 fixture —— 纯逻辑层(不 import framer)。
 *
 * 唯一目的是让 DEV-only 探针能对一个原生配对组做 capture / inject / restore /
 * read-back,以构造「同一 property:slot 在不同断点副本上绑定不同 valid variable id」
 * 的场景。这**故意绕过** 整组传播不变式,所以整条路径只允许被 DEV 探针引用,
 * 永不进入产品绑定路径(见 fixtureInject.ts 与 src/fixtureBinding.test.ts 的结构闸门)。
 */

import { STORAGE_KEYS, type Binding, type CaliperDocument, type NodeData } from "./core/types.ts"
import { EMPTY_NODE_DATA, decodeNodeData, encodeNodeData } from "./core/nodeDataCodec.ts"
import type { FusedProperty, Slot } from "./core/cssValue.ts"
import {
  calculateCoverage,
  type CoverageIssue,
  type CoverageNode,
} from "./core/coverage.ts"

export interface FixtureNativeValues {
  padding: string | null
  gap: string | null
  borderRadius: string | null
}

export interface FixtureMember {
  nodeId: string
  name: string
  breakpointName: string | null
  originalId: string | null
  isReplica: boolean
  hasLayout: boolean
  native: FixtureNativeValues
  /** capture 时刻的 exact 原始字符串,null 代表键不存在 */
  rawBindings: string | null
}

export interface FixtureCapture {
  primaryId: string
  members: FixtureMember[]
}

/** 注入端只认这两个 plugin-data 操作 —— 宿主实现见 fixtureInject.ts,测试用内存实现。 */
export interface FixtureStore {
  read(nodeId: string, key: string): Promise<string | null>
  write(nodeId: string, key: string, value: string | null): Promise<void>
}

/**
 * 解析一个节点的 caliper.bindings 原始字符串。
 *
 * 非对象 / 坏 JSON 直接抛错 —— 宁可在 DEV 探针里显式失败,也不静默覆盖捕获不到的字段。
 */
export function parseNodeBindingData(raw: string | null): NodeData {
  if (raw === null || raw === "") return EMPTY_NODE_DATA
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("caliper fixture: caliper.bindings is not a JSON object")
  }
  return decodeNodeData(raw)
}

export function serializeNodeBindingData(data: NodeData): string {
  const result = encodeNodeData(data)
  if (!result.ok) {
    throw new Error(`caliper fixture: node data exceeds ${result.limit} B (${result.bytes} B)`)
  }
  return result.payload ?? ""
}

/** 只替换目标 property:slot 那一条绑定,其余绑定原样保留。 */
export function replaceSlotBinding(
  bindings: readonly Binding[],
  property: FusedProperty,
  slot: Slot<FusedProperty>,
  variable: string
): Binding[] {
  const rest = bindings.filter(b => !(b.property === property && b.slot === slot))
  return [...rest, { property, slot, variable } as Binding]
}

export interface FixtureInjectionPlan {
  property: FusedProperty
  slot: Slot<FusedProperty>
  variableByBreakpoint: Readonly<Record<string, string>>
}

export interface FixtureInjectionEntry {
  nodeId: string
  breakpointName: string | null
  variable: string
  beforeRaw: string | null
  afterRaw: string
}

export interface FixtureInjectionSkip {
  nodeId: string
  breakpointName: string | null
  reason: string
}

export interface FixtureInjectionReport {
  entries: FixtureInjectionEntry[]
  skipped: FixtureInjectionSkip[]
}

/**
 * 对每个成员按断点名取目标 variable,写入时先读回当前原始值,
 * 只替换 bindings 数组,links / modes / stash 原样保留。
 */
export async function injectFixture(
  store: FixtureStore,
  capture: FixtureCapture,
  plan: FixtureInjectionPlan
): Promise<FixtureInjectionReport> {
  const entries: FixtureInjectionEntry[] = []
  const skipped: FixtureInjectionSkip[] = []
  for (const member of capture.members) {
    const variable =
      member.breakpointName === null
        ? undefined
        : plan.variableByBreakpoint[member.breakpointName]
    if (variable === undefined) {
      skipped.push({
        nodeId: member.nodeId,
        breakpointName: member.breakpointName,
        reason: "no-variable-for-breakpoint",
      })
      continue
    }
    const beforeRaw = await store.read(member.nodeId, STORAGE_KEYS.nodeBindings)
    const parsed = parseNodeBindingData(beforeRaw)
    const afterRaw = serializeNodeBindingData({
      ...parsed,
      bindings: replaceSlotBinding(parsed.bindings, plan.property, plan.slot, variable),
    })
    await store.write(member.nodeId, STORAGE_KEYS.nodeBindings, afterRaw)
    entries.push({
      nodeId: member.nodeId,
      breakpointName: member.breakpointName,
      variable,
      beforeRaw,
      afterRaw,
    })
  }
  return { entries, skipped }
}

export interface FixtureRestoreEntry {
  nodeId: string
  key: string
  restored: string | null
}

export interface FixtureRestoreReport {
  entries: FixtureRestoreEntry[]
}

/** 逐字节写回 capture 的原始字符串;原始为 null 时删除键。 */
export async function restoreFixture(
  store: FixtureStore,
  capture: FixtureCapture
): Promise<FixtureRestoreReport> {
  const entries: FixtureRestoreEntry[] = []
  for (const member of capture.members) {
    await store.write(member.nodeId, STORAGE_KEYS.nodeBindings, member.rawBindings)
    entries.push({ nodeId: member.nodeId, key: STORAGE_KEYS.nodeBindings, restored: member.rawBindings })
  }
  return { entries }
}

export interface FixtureReadBackMismatch {
  nodeId: string
  key: string
  expected: string | null
  actual: string | null
}

export interface FixtureReadBackReport {
  ok: boolean
  checked: number
  mismatches: FixtureReadBackMismatch[]
}

/** 重新读回 plugin-data,与 capture 的原字符串逐字节比较。 */
export async function readBackFixture(
  store: FixtureStore,
  capture: FixtureCapture
): Promise<FixtureReadBackReport> {
  const mismatches: FixtureReadBackMismatch[] = []
  let checked = 0
  for (const member of capture.members) {
    const checks: readonly [string, string | null][] = [
      [STORAGE_KEYS.nodeBindings, member.rawBindings],
    ]
    for (const [key, expected] of checks) {
      checked++
      const actual = await store.read(member.nodeId, key)
      if (actual !== expected) mismatches.push({ nodeId: member.nodeId, key, expected, actual })
    }
  }
  return { ok: mismatches.length === 0, checked, mismatches }
}

/** plan 的场景:三副本同一槽各绑 valid 但不同的 variable。 */
export const S5_FIXTURE_SCENARIO: FixtureInjectionPlan = {
  property: "padding",
  slot: "top",
  variableByBreakpoint: {
    Desktop: "spacing.64",
    Tablet: "spacing.48",
    Phone: "spacing.32",
  },
}

// ── target-only Coverage 报告(只读,复用 calculateCoverage) ───────

export interface FixtureTargetMemberRef {
  nodeId: string
  breakpointName: string | null
}

/**
 * 只反映当前 capture 的 logical group 的 Coverage 结果。
 *
 * `issues` 是**完整**数组(Astra 全页 diagnostics 被宿主截断的问题正是要绕开它)。
 */
export interface FixtureTargetReport {
  /** 目标 logical group 的配对 key(= capture 的 primaryId) */
  layerId: string
  bound: number
  total: number
  slots: { bound: number; total: number }
  issues: CoverageIssue[]
  differentVariableCount: number
  invalidVariableCount: number
  /** 目标 group 的成员 nodeId / 断点名 */
  members: FixtureTargetMemberRef[]
}

/**
 * 只对 capture 的目标 group 计算 Coverage —— 判定规则完全复用 `calculateCoverage`,
 * 这里不做任何第二套 Coverage 规则。
 *
 * 传入的 `nodes` 允许含同页其它 logical group(调用方可能整页描述);这里按 capture
 * 的 member ids 过滤,保证报告只反映目标 group。断点 id 取自目标成员自身的
 * `breakpointId` —— 这是 target-only 口径,不替整页推断 `missing-breakpoint`。
 */
export function summarizeTargetCoverage(
  capture: FixtureCapture,
  nodes: readonly CoverageNode[],
  doc: CaliperDocument
): FixtureTargetReport {
  const memberIds = new Set(capture.members.map(member => member.nodeId))
  const targetNodes = nodes.filter(node => memberIds.has(node.id))
  const breakpointIds = [
    ...new Set(
      targetNodes
        .map(node => node.breakpointId)
        .filter((id): id is string => id !== null)
    ),
  ]
  const coverage = calculateCoverage(targetNodes, breakpointIds, doc)
  return {
    layerId: capture.primaryId,
    bound: coverage.bound,
    total: coverage.total,
    slots: coverage.slots,
    issues: coverage.issues,
    differentVariableCount: coverage.issues.filter(issue => issue.reason === "different-variable").length,
    invalidVariableCount: coverage.issues.filter(issue => issue.reason === "invalid-variable").length,
    members: capture.members.map(member => ({
      nodeId: member.nodeId,
      breakpointName: member.breakpointName,
    })),
  }
}

/**
 * 审计:扫出当前页面上高频的硬编码值,按**跨断点响应式签名**聚合。
 *
 * 审计的单位从「一个值」改成「一条响应式签名」。
 * 桌面那层 padding 80、平板 48、手机 24 —— 是**一条** 80 · 48 · 24,
 * 不是一个 80、一个 48、一个 24。Adopt 时所有断点的 node 绑**同一个 variable**,
 * 各自靠 resolveVariableValue(variable, 所在断点) 解析。
 *
 * 配对走路径法,walk 逻辑与探针共用 core/breakpointPairing.ts(不许各写一份)。
 */

import type { FrameNode } from "@framer/plugin"
import { collectCoverage } from "./coverageService.ts"
import type { CoverageNode } from "../core/coverage.ts"
import { SLOTS, expand, type FusedProperty } from "../core/cssValue.ts"
import { stickyCanvasValue } from "../core/sticky.ts"
import { parseSlotPx } from "../core/slotView.ts"
import { matchLogical } from "../core/breakpoints.ts"
import { countLogicalLayers } from "../core/logicalCount.ts"
import { isVariableBinding, type CaliperDocument } from "../core/types.ts"
import {
  walkBreakpointFrames,
  pairByPath,
} from "../core/breakpointPairing.ts"
import {
  aggregateAudit,
  auditableSlotPx,
  type AuditEntry,
  type MixedEntry,
  type PairFrame,
} from "../core/auditPairing.ts"
import { anchorCountableAt } from "../core/anchor.ts"
import * as framerAdapter from "../adapters/framerAdapter.ts"
import type { AuditFingerprint, AuditNodeState } from "../core/canvasAudit.ts"
import { auditBindingSignature } from "../core/canvasAudit.ts"

export type { AuditEntry, MixedEntry }

/**
 * 该节点已绑 variable 的槽位集合,键 `${property}:${slot}`。
 *
 * 字面量槽不是「已绑 variable」—— 审计的已绑判定不把它算进去。
 * 抽成纯函数以便单测。
 */
export function boundVariableSlots(bindings: readonly import("../core/types.ts").Binding[]): Set<string> {
  const bound = new Set<string>()
  for (const b of bindings) {
    if (isVariableBinding(b)) bound.add(`${b.property}:${b.slot}`)
  }
  return bound
}

export interface AuditResult {
  entries: AuditEntry[]
  mixed: MixedEntry[]
}

/**
 * 抓取当前页面的画布审计内容指纹(用于 Outdated 判定,见 core/canvasAudit.ts)。
 *
 * 和审计走同一条 walk(不许各写一份)—— css 值从 walk 的 NodeDescriptor 取;绑定槽
 * 状态再从节点 plugin data 单独读(审计/指纹的 freshness 同时依赖两者)。
 *
 * 插件自己写画布后显式刷新 snapshot;迟到的无来源 canvas-root 回执若要标
 * Outdated,先拿本指纹对账 —— 内容与绑定都没变就不算用户编辑。
 */
export async function captureAuditedCanvasFingerprint(): Promise<AuditFingerprint> {
  const rootId = await framerAdapter.currentRootId()
  const { frames } = await walkBreakpointFrames(rootId, {
    getChildren: framerAdapter.describeChildren,
  })
  const fp = new Map<string, AuditNodeState>()
  for (const f of frames) {
    const node = await framerAdapter.getBindableNode(f.id)
    const bindings = node ? await framerAdapter.readBindings(node) : []
    fp.set(f.id, {
      css: f.values,
      bindings: auditBindingSignature(bindings),
    })
  }
  return fp
}

/** 统计口径:一个节点的某个属性只要有**任一分量**是这个值,就算它一次 */
export async function auditCurrentPage(
  doc: CaliperDocument,
  properties: readonly FusedProperty[] = ["padding", "gap", "borderRadius", "sticky", "size", "anchor"]
): Promise<AuditResult> {
  const rootId = await framerAdapter.currentRootId()
  const { frames } = await walkBreakpointFrames(rootId, {
    getChildren: framerAdapter.describeChildren,
  })

  // 单断点页面没有「跨断点配对」可言 —— 退回单值审计(和 及以前一致),
  // 别让整个审计因为没配对对象而全部变成 Mixed、一个都收编不了。
  const bpCount = new Set(frames.map(f => f.bpNodeId)).size
  if (bpCount < 2) {
    return aggregateSingleBreakpoint(frames, properties)
  }

  // 把 walked frame 转成聚合输入:逻辑断点 id + 绑定情况
  const pairFrames: PairFrame[] = []
  for (const f of frames) {
    const logical = matchLogical(f.bpName, doc.breakpoints)
    if (!logical) continue
    const node = await framerAdapter.getBindableNode(f.id)
    const bindings = node ? await framerAdapter.readBindings(node) : []
    // bound 从 property 级改成 property:slot 级 —— 键 `${property}:${slot}`,
    // 和 adoptEntry 实际会跳过的槽位对齐(见 core/auditPairing.ts 的注释)。
    const bound = boundVariableSlots(bindings)
    pairFrames.push({
      id: f.id,
      bpId: logical.id,
      bpName: logical.name,
      position: f.position,
      values: f.values,
      bound,
    })
  }

  const { pairs } = pairByPath(frames)
  // pairByPath 用的是 WalkedFrame;聚合要 PairFrame —— 按 node id 换一组引用
  const byId = new Map(pairFrames.map(p => [p.id, p]))
  const pairGroups = new Map<string, PairFrame[]>()
  const pairedIds = new Set<string>()
  for (const [key, group] of pairs) {
    const list: PairFrame[] = []
    for (const f of group) {
      const match = byId.get(f.id)
      if (match) {
        list.push(match)
        pairedIds.add(f.id)
      }
    }
    if (list.length > 0) pairGroups.set(key, list)
  }

  // singles 里没配上的 frame,同样换成 PairFrame
  const singleFrames = pairFrames.filter(p => !pairedIds.has(p.id))

  return aggregateAudit(pairGroups, singleFrames, properties)
}

/**
 * 把审计条目收编成 variable:给这些节点的对应分量绑上指定 variable。
 *
 * variable 的 values 已按断点填好(调用方用 entry.signature 建 variable)。
 * 这里只绑**值等于该节点所在断点的签名值**的分量,不动其它分量。
 */
export async function adoptEntry(
  entry: AuditEntry,
  variableId: string
): Promise<{ bound: number; failed: number }> {
  return framerAdapter.suppressCanvasEvents(() => adoptEntryInner(entry, variableId))
}

async function adoptEntryInner(
  entry: AuditEntry,
  variableId: string
): Promise<{ bound: number; failed: number }> {
  const changed = new Set<string>()
  const failedNodes = new Set<string>()

  const slots = SLOTS[entry.property] as readonly string[]

  for (const nodeId of entry.nodeIds) {
    try {
      const node = await framerAdapter.getBindableNode(nodeId)
      if (!node) {
        failedNodes.add(nodeId)
        continue
      }

      const bpId = entry.nodeBreakpoints[nodeId] ?? null
      const expected = bpId !== null ? entry.signature[bpId] : null

      const parts = expand(entry.property, canvasRaw(node, entry.property))
      const current = await framerAdapter.readBindings(node)
      const next = [...current]

      parts.forEach((part, index) => {
        // 没有这一档的签名就不动(理论上不该发生:进组时必然有值)
        if (expected === null || parseSlotPx(part) !== expected) return
        const slot = slots[index]
        // 已经绑过的这一格就别覆盖
        if (next.some(b => b.property === entry.property && b.slot === slot)) return
        next.push({ property: entry.property, slot: slot as never, variable: variableId })
      })

      if (next.length !== current.length) {
        await framerAdapter.writeBindings(nodeId, next)
        changed.add(nodeId)
      }
    } catch {
      failedNodes.add(nodeId)
    }
  }

  // adopt 数按逻辑图层计 —— 跨断点副本写的是同一件事,只算 1
  const { map } = await framerAdapter.getPairingMap()
  const bound = countLogicalLayers(changed, map)
  const failed = countLogicalLayers(failedNodes, map)
  return { bound, failed }
}

/** 画布原值 —— sticky 是 position + top 合成出来的规范值,其余是融合字符串 */
function canvasRaw(node: FrameNode, property: FusedProperty): string | null {
  // grid 的四个分量是独立数字字段,不吃「一条字符串」这套审计口径
  if (property === "grid") return null
  // size:六个分量拼成一条(px 之外的值得解析不出,审计自然跳过)
  if (property === "size") return framerAdapter.sizeAuditString(node as unknown as Record<string, unknown>)
  // anchor:四条 pin 拼成一条;未固定的边写 `unset` 占位(不是 0px),解析不出 px,等价于不计
  if (property === "anchor") return framerAdapter.anchorAuditString(node as unknown as Record<string, unknown>)
  return property === "sticky"
    ? stickyCanvasValue(node.position, node.top)
    : (node[property] ?? null)
}

/**
 * 单断点页面的回退:按「属性 + 值」聚合,和 及以前的审计一致。
 * 签名用保留键 `"*"`,建出来的 variable 是静态 variable(所有断点同一个值)。
 */
async function aggregateSingleBreakpoint(
  frames: readonly import("../core/breakpointPairing.ts").WalkedFrame[],
  properties: readonly FusedProperty[]
): Promise<AuditResult> {
  const tally = new Map<string, AuditEntry>()

  for (const f of frames) {
    const node = await framerAdapter.getBindableNode(f.id)
    const bindings = node ? await framerAdapter.readBindings(node) : []
    const boundSlots = boundVariableSlots(bindings)

    for (const property of properties) {
      if (property === "anchor" && f.values.anchor === undefined) continue
      // 在流里(relative / sticky)的图层没有锚点分量,top/right/bottom/left 是偏移(BRIEF 2)
      if (property === "anchor" && !anchorCountableAt(f.position)) continue
      const parts = expand(property, f.values[property] ?? null)
      const slots = SLOTS[property] as readonly string[]
      // 0 不收编;锚点固定到 0 是真实值,保留(BRIEF 6)
      const distinct = new Set(
        parts.map(part => auditableSlotPx(property, part)).filter((v): v is number => v !== null)
      )
      for (const value of distinct) {
        const key = `${property}:${value}`
        let entry = tally.get(key)
        if (!entry) {
          entry = {
            property,
            signature: { "*": value },
            nodeIds: [],
            nodeBreakpoints: {},
            // 单断点页面没有副本 —— 每个 frame 自成一个逻辑图层
            logicalLayers: 0,
            alreadyBound: 0,
          }
          tally.set(key, entry)
        }
        if (!entry.nodeIds.includes(f.id)) {
          entry.nodeIds.push(f.id)
          entry.nodeBreakpoints[f.id] = "*"
          entry.logicalLayers = entry.nodeIds.length
        }
        // 单断点回退走同一口径 —— 只有「值 === value 的槽位绑过 variable」
        // 才算已绑;只绑了 top 的节点,左右 40 的条目 alreadyBound 仍是 0。
        const matchingBound = slots.some((slot, index) => {
          const px = parseSlotPx(parts[index])
          return px === value && boundSlots.has(`${property}:${slot}`)
        })
        if (matchingBound) entry.alreadyBound++
      }
    }
  }

  return {
    entries: [...tally.values()]
      .filter(e => e.nodeIds.length > 1)
      .sort((a, b) => b.nodeIds.length - a.nodeIds.length),
    mixed: [],
  }
}

/** Current-page coverage uses the same native pairing rule as binding propagation. */
export type { Coverage } from "../core/coverage.ts"
export type { CoverageReadResult } from "./coverageService.ts"

/**
 * 把一个当前页 Frame 描述成 Coverage 采集认识的节点。
 *
 * 这是 Coverage 的唯一 describe 口径 —— `coverageCurrentPage` 与 DEV target 报告
 * 共用它,不各写一份。
 */
export async function describeCoverageNode(frame: FrameNode): Promise<CoverageNode> {
  const breakpoint = await framerAdapter.findBreakpointAncestor(frame)
  return {
    ...framerAdapter.describeNodePairing(frame),
    hasLayout: frame.layout !== null,
    breakpointId: breakpoint?.id ?? null,
    breakpointName: breakpoint ? framerAdapter.nodeName(breakpoint) : null,
    position: frame.position,
    values: {
      padding: frame.padding ?? null,
      gap: frame.gap ?? null,
      borderRadius: frame.borderRadius ?? null,
      sticky: stickyCanvasValue(frame.position, frame.top),
      anchor: framerAdapter.anchorAuditString(frame as unknown as Record<string, unknown>),
    },
    bindings: await framerAdapter.readBindings(frame),
  }
}

export async function coverageCurrentPage(doc: CaliperDocument): Promise<import("./coverageService.ts").CoverageReadResult> {
  return collectCoverage(doc, {
    rootId: framerAdapter.currentRootId,
    rootKind: framerAdapter.currentCanvasRootKind,
    frames: () => framerAdapter.framesFromCurrentRoot(true),
    isBreakpoint: frame => framerAdapter.describeNodePairing(frame).isBreakpoint,
    describe: describeCoverageNode,
  })
}

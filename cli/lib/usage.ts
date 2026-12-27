/**
 * `variables usage` 与删除保护共用的用途索引 —— 纯函数,不碰 framer。
 *
 * 数据来源是派生绑定索引 `CaliperBindings.ts`(节点 → 紧凑绑定)和库里的
 * variable 引用。索引不完整时如实标出,不拿半份索引冒充「没人用」——
 * 删除保护宁可多拦一次,也不让一个近似推断把活绑定删掉。
 */

import { parseBindingIndex, overlayPendingBindings, pendingForNode, type BindingIndex } from "../../src/core/bindingIndex.ts"
import { isVariableBinding, type CaliperDocument, type VariableCategory } from "../../src/core/types.ts"
import { decodeBindingsCompact } from "../../src/core/nodeDataCodec.ts"
import { valueReferencesVariable } from "../../src/core/types.ts"
import { parse, type StorageIssue } from "../../src/storage/serialize.ts"
import { APP_VERSION } from "../../src/version.ts"
import type { RawSnapshot } from "./scripts.ts"

export interface VariableUse {
  nodeId: string
  property: string
  slot: string
}

export interface UsageIndex {
  indexPresent: boolean
  indexComplete: boolean
  /** variable id → 用到它的图层槽位 */
  uses: Map<string, VariableUse[]>
  /** 被引用 variable id → 引用它的 variable id */
  referencedBy: Map<string, string[]>
  /** 第 3c 期:这条用途来自待合流条目(还没合进图层) */
  pendingUses: Set<string>
}

export function buildUsageIndex(doc: CaliperDocument, index: BindingIndex): UsageIndex {
  const uses = new Map<string, VariableUse[]>()
  const pendingUses = new Set<string>()
  const nodeIds = new Set([...Object.keys(index.nodes), ...(index.pending ?? []).map(entry => entry.nodeId)])
  for (const nodeId of [...nodeIds].sort()) {
    const overlaid = overlayPendingBindings(
      decodeBindingsCompact(index.nodes[nodeId]),
      pendingForNode(index, nodeId)
    )
    const pendingKeys = new Set(overlaid.applied.map(entry => `${entry.property}\u0000${entry.slot}`))
    for (const binding of overlaid.bindings) {
      if (!isVariableBinding(binding)) continue
      const list = uses.get(binding.variable) ?? []
      list.push({ nodeId, property: binding.property, slot: binding.slot })
      uses.set(binding.variable, list)
      if (pendingKeys.has(`${binding.property}\u0000${binding.slot}`)) {
        pendingUses.add(`${binding.variable}\u0000${nodeId}\u0000${binding.property}\u0000${binding.slot}`)
      }
    }
  }

  const referencedBy = new Map<string, string[]>()
  for (const variable of doc.variables) {
    for (const value of Object.values(variable.values)) {
      // `var:<id>` 与算式里的项同等处理:被引用的 variable 都算「有人引用」
      for (const target of doc.variables) {
        if (target.id === variable.id) continue
        if (!valueReferencesVariable(value, target.id)) continue
        const list = referencedBy.get(target.id) ?? []
        if (!list.includes(variable.id)) list.push(variable.id)
        referencedBy.set(target.id, list)
      }
    }
  }

  return {
    indexPresent: Object.keys(index.nodes).length > 0,
    indexComplete: index.fullScanAt !== null,
    uses,
    referencedBy,
    pendingUses,
  }
}

export function usageSummary(usage: UsageIndex, variableId: string): { layers: number; bindings: number; referencedBy: number } {
  const uses = usage.uses.get(variableId) ?? []
  return {
    layers: new Set(uses.map(use => use.nodeId)).size,
    bindings: uses.length,
    referencedBy: (usage.referencedBy.get(variableId) ?? []).length,
  }
}

export interface UsageLayer {
  nodeId: string
  name: string | null
  breakpointName: string | null
  properties: { property: string; slots: string[] }[]
}

export interface VariableUsageEntry {
  id: string
  name: string
  category: VariableCategory
  layers: UsageLayer[]
  referencedBy: { id: string; name: string | null }[]
  counts: { layers: number; properties: number; slots: number }
  /** 第 3c 期:至少有一条用途来自待合流条目 */
  pending: boolean
}

export interface UsageBody {
  ok: true
  documentPresent: boolean
  indexPresent: boolean
  indexComplete: boolean
  variables: VariableUsageEntry[]
  warnings: StorageIssue[]
  note?: string
  /** 第 3c 期:账本里还没合进图层的条目数 */
  pendingBindings: number
}

export interface UsageInput {
  snapshot: RawSnapshot
  /** 只看一个 variable 时传 id */
  variableId?: string | null
}

export function buildVariablesUsage(input: UsageInput): UsageBody {
  const parsed = input.snapshot.document === null ? parse("") : parse(input.snapshot.document)
  const doc = parsed.doc
  const index = parseBindingIndex(input.snapshot.index, APP_VERSION)
  const usage = buildUsageIndex(doc, index)
  const names = new Map(doc.variables.map(variable => [variable.id, variable.name]))

  const selected =
    input.variableId === undefined || input.variableId === null
      ? doc.variables
      : doc.variables.filter(variable => variable.id === input.variableId)

  const variables = selected.map(variable => {
    const uses = usage.uses.get(variable.id) ?? []
    const byNode = new Map<string, Map<string, string[]>>()
    for (const use of uses) {
      const properties = byNode.get(use.nodeId) ?? new Map<string, string[]>()
      const slots = properties.get(use.property) ?? []
      if (!slots.includes(use.slot)) slots.push(use.slot)
      properties.set(use.property, slots)
      byNode.set(use.nodeId, properties)
    }
    const layers: UsageLayer[] = [...byNode.entries()].map(([nodeId, properties]) => {
      const node = input.snapshot.nodes[nodeId]
      return {
        nodeId,
        name: node?.name ?? null,
        breakpointName: node?.breakpointName ?? null,
        properties: [...properties.entries()].map(([property, slots]) => ({ property, slots })),
      }
    })
    const slots = new Set(layers.flatMap(layer => layer.properties.flatMap(p => p.slots.map(slot => `${p.property}.${slot}`))))

    return {
      id: variable.id,
      name: variable.name,
      category: variable.category,
      layers,
      referencedBy: (usage.referencedBy.get(variable.id) ?? []).map(id => ({
        id,
        name: names.get(id) ?? null,
      })),
      counts: { layers: layers.length, properties: layers.reduce((sum, layer) => sum + layer.properties.length, 0), slots: slots.size },
      pending: [...usage.pendingUses].some(key => key.startsWith(`${variable.id}\u0000`)),
    }
  })

  return {
    ok: true,
    documentPresent: input.snapshot.document !== null,
    indexPresent: input.snapshot.index !== null,
    indexComplete: usage.indexComplete,
    variables,
    warnings: parsed.warnings,
    pendingBindings: index.pending?.length ?? 0,
    ...(usage.indexComplete
      ? {}
      : {
          note: "The binding index is incomplete, so layer usage may be missing bindings. Open Caliper and run Sync site once.",
        }),
  }
}

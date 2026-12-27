/**
 * DEV 绑定一致性自检 —— 扫当前页,列出同一配对组内绑定不一致的图层。
 *
 * 用户实测:「有一个图层只有 Desktop XL 是不同的 variable,还有黄色提示」。
 * 三种可能,输出直接分清(不许猜着改传播逻辑):
 * A 残留 —— 引用的 variable 已不在库里(输出标「已删」)
 * B 传播漏 —— 库里有,但只写进了部分断点(同组内不同 variable)
 * C 本来就不同 —— 用户自己单独绑过(两组都「在库」)
 *
 * 纪律:只读不写 · 只被 ProbePanel 引用(ProbePanel 由 App 的
 * `import.meta.env.DEV` 分支摇掉,生产构建 dist/ 零命中)·
 * 0 命中先怀疑探针本身(配对缓存过期 / getNodesWithType 全局列表漏页)。
 */

import * as framerAdapter from "./adapters/framerAdapter.ts"
import { isVariableBinding, type DesignVariable } from "./core/types.ts"
import type { ProbeResult } from "./probes.ts"

/** 一条绑定在报告里的表示:variable id(带在库标记)或字面量 */
interface RefInfo {
  label: string
  exists: boolean
}

function refOf(binding: { variable?: string; value?: number }, varIds: Set<string>): RefInfo {
  if ("variable" in binding && binding.variable !== undefined) {
    return {
      label: binding.variable,
      exists: varIds.has(binding.variable as string),
    }
  }
  return { label: `${binding.value ?? "?"}px(字面量)`, exists: true }
}

export async function bindingConsistencySelfCheck(
  variables: readonly DesignVariable[]
): Promise<ProbeResult> {
  const { map } = await framerAdapter.getPairingMap()
  const varIds = new Set(variables.map(v => v.id))

  /** groupKey → per-slot → per-node 绑定引用 */
  interface GroupSlotRow {
    nodeId: string
    name: string
    breakpoint: string | null
    ref: RefInfo
  }

  const groups = new Map<
    string,
    Map<string, GroupSlotRow[]>
  >()
  let nodesRead = 0

  for (const [primaryId, nodeIds] of map) {
    if (nodeIds.length < 2) continue // 单断点图层没有「组内比较」可言
    for (const nodeId of nodeIds) {
      const node = await framerAdapter.getBindableNode(nodeId)
      if (!node) continue
      const snap = await framerAdapter.readNode(node)
      const data = await framerAdapter.readNodeData(node)
      nodesRead++
      for (const b of data.bindings) {
        const isVar = isVariableBinding(b)
        const key = `${b.property}\u0000${b.slot}`
        const slotRows = groups.get(primaryId)?.get(key) ?? []
        slotRows.push({
          nodeId,
          name: snap?.name ?? nodeId,
          breakpoint: snap?.breakpointName ?? null,
          ref: refOf(isVar ? { variable: b.variable } : { value: b.value }, varIds),
        })
        let bySlot = groups.get(primaryId)
        if (!bySlot) {
          bySlot = new Map()
          groups.set(primaryId, bySlot)
        }
        bySlot.set(key, slotRows)
      }
    }
  }

  const lines: string[] = []
  let inconsistentGroups = 0

  for (const [primaryId, bySlot] of groups) {
    for (const [key, rows] of bySlot) {
      const distinct = new Set(rows.map(r => r.ref.label))
      if (distinct.size <= 1) continue
      inconsistentGroups++
      const [property, slot] = key.split("\u0000")
      lines.push(`组 ${primaryId} · ${property}:${slot}`)
      for (const r of rows) {
        lines.push(
          `  ${r.name} [${r.breakpoint ?? "?"}] → ${r.ref.label} (${r.ref.exists ? "在库" : "已删"})`
        )
      }
    }
  }

  const answer =
    inconsistentGroups === 0
      ? `0 组不一致(扫了 ${nodesRead} 个图层)—— 若用户实测仍看到琥珀提示,先怀疑探针本身:配对缓存是否过期 / getNodesWithType 是否漏了当前页`
      : `${inconsistentGroups} 组不一致(扫了 ${nodesRead} 个图层)—— 明细见 detail`

  return {
    id: "BIND-CONSISTENCY",
    question: "绑定一致性自检 —— 同一配对组内各断点绑了什么 variable,是否还在库",
    status: inconsistentGroups === 0 ? "pass" : "manual",
    answer,
    detail: lines.join("\n") || undefined,
  }
}

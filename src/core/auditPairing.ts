/**
 * 审计聚合 —— 把「跨断点配对好的 frame」聚成响应式签名条目。
 *
 * 纯函数,不 import framer。Framer 侧的口子见 services/auditService.ts。
 *
 * 口径:
 * - 配成组的 frame 按 (property, 逐槽位的断点签名) 聚合
 * - 一个条目 = 一个签名,nodeIds 装该签名下所有断点的所有 node
 * - 配不上的 node 归 Mixed,只显示不参与批量 Adopt
 * - 0 遍地都是,不收编
 */

import { SLOTS, expand, type FusedProperty } from "./cssValue.ts"
import { anchorCountableAt } from "./anchor.ts"
import { parseSlotPx } from "./slotView.ts"

/**
 * 审计 / 覆盖率收编的像素值:0 遍地都是、不收编;
 * 锚点固定到 0 是真实值,保留(BRIEF 2 / 6)。
 */
export function auditableSlotPx(
  property: FusedProperty,
  part: string | null | undefined
): number | null {
  const px = parseSlotPx(part ?? null)
  if (px === null) return null
  if (px === 0 && property !== "anchor") return null
  return px
}

/** 一条审计条目:一个响应式签名(逻辑断点 id → 值)下的所有 node */
export interface AuditEntry {
  property: FusedProperty
  /** 逻辑断点 id → 值(px)。只含观测到该值的断点。 */
  signature: Record<string, number>
  nodeIds: string[]
  /** nodeId → 逻辑断点 id(adopt 时按断点解析该绑哪一档) */
  nodeBreakpoints: Record<string, string>
  /**
   * 这条签名覆盖的**逻辑图层**数(跨断点副本算 1)。
   * 面向用户的「N layers」用它,不用 nodeIds.length(那是物理 frame 数)。
   */
  logicalLayers: number
  /** 已绑了该属性 variable 的**逻辑图层**数(去重) */
  alreadyBound: number
}

/** 配不上的 node —— 只显示,不参与批量 Adopt */
export interface MixedEntry {
  /** 只出现在这个断点 */
  bpName: string
  property: FusedProperty
  value: number
  nodeIds: string[]
}

export interface AuditAggregate {
  entries: AuditEntry[]
  mixed: MixedEntry[]
}

/** 配对聚合的输入:一组跨断点的 frame */
export interface PairFrame {
  id: string
  /** 逻辑断点 id */
  bpId: string
  /** 断点名(展示用) */
  bpName: string
  /** 原生 position —— 锚点只收编绝对 / 固定定位(缺省按可收编) */
  position?: string | null
  values: Partial<Record<FusedProperty, string | null>>
  /**
   * 该节点上已经绑了 variable 的槽位,键 `${property}:${slot}`。
   *
   * 从 property 级布尔改成 property:slot 级,是为了和 `adoptEntry()` 的跳过条件
   * 对齐:只绑了 `padding.top` 的节点,它的左右 `40` 不该被算进 `40` 签名的
   * alreadyBound —— 否则默认 Unbound 筛选把还能收编的边藏起来,`(x/y bound)` 也虚高。
   */
  bound: Set<string>
}

/** 条目在聚合 Map 里的 key —— 和 aggregateAudit 内部拼法一致 */
function keyOf(e: AuditEntry): string {
  return `${e.property}:${Object.entries(e.signature)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(",")}`
}

/**
 * 把配对结果聚合成条目。
 *
 * @param pairs path → 跨断点 frame 组
 * @param singles 配不上的 frame(只在单一断点出现)
 * @param properties 要审计的属性
 */
export function aggregateAudit(
  pairs: ReadonlyMap<string, readonly PairFrame[]>,
  singles: readonly PairFrame[],
  properties: readonly FusedProperty[] = ["padding", "gap", "borderRadius", "sticky", "size", "anchor"]
): AuditAggregate {
  const entries = new Map<string, AuditEntry>()
  // 每条目覆盖的逻辑图层集合(groupKey 就是配对组,一组 = 一个逻辑图层)
  const layerSets = new Map<string, Set<string>>()
  // 每条目里「该槽位已绑 variable」的逻辑图层集合
  const boundLayerSets = new Map<string, Set<string>>()

  for (const [groupKey, group] of pairs) {
    for (const property of properties) {
      // 没有 anchor 数据的帧(旧节点 / 没读这一项)不参与,避免凭空多出 4 个 0;
      // 在流里(relative / sticky)的帧也没有锚点分量(BRIEF 2)。
      const frames = property === "anchor" ? group.filter(frame => anchorCountableAt(frame.position)) : group
      if (property === "anchor" && frames.every(frame => frame.values.anchor === undefined)) continue
      if (property === "anchor" && frames.length === 0) continue
      const slots = SLOTS[property] as readonly string[]
      slots.forEach((_, slotIndex) => {
        // 从组内每个断点的 frame 读该槽位的值,组成签名
        const signature: Record<string, number> = {}
        for (const frame of frames) {
          const parts = expand(property, frame.values[property] ?? null)
          // 0 遍地都是,不收编(null / auto 也没法收编);
          // 锚点固定到 0 是真实值,保留,未固定的 unset 解析不出 px 自然跳过
          const px = auditableSlotPx(property, parts[slotIndex])
          if (px === null) return
          signature[frame.bpId] = px
        }
        if (Object.keys(signature).length === 0) return

        const key = `${property}:${Object.entries(signature)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${v}`)
          .join(",")}`
        let entry = entries.get(key)
        if (!entry) {
          entry = {
            property,
            signature,
            nodeIds: [],
            nodeBreakpoints: {},
            logicalLayers: 0,
            alreadyBound: 0,
          }
          entries.set(key, entry)
        }
        let layerSet = layerSets.get(key)
        if (!layerSet) {
          layerSet = new Set<string>()
          layerSets.set(key, layerSet)
        }
        layerSet.add(groupKey)
        let boundLayerSet = boundLayerSets.get(key)
        if (!boundLayerSet) {
          boundLayerSet = new Set<string>()
          boundLayerSets.set(key, boundLayerSet)
        }

        for (const frame of frames) {
          if (!entry.nodeIds.includes(frame.id)) {
            entry.nodeIds.push(frame.id)
            entry.nodeBreakpoints[frame.id] = frame.bpId
          }
          // 按**当前聚合的这个槽位**判定 —— 只绑了 top 的节点,
          // 它的左右 `40` 不该把 `40` 签名的 alreadyBound 撑高。
          if (frame.bound.has(`${property}:${slots[slotIndex]}`)) boundLayerSet.add(groupKey)
        }
      })
    }
  }

  // 只出现一次的不值得建 variable —— 但配对后的组天然 ≥2 断点,这里再兜一道
  const result = [...entries.values()]
    .map(e => ({
      ...e,
      logicalLayers: layerSets.get(keyOf(e))?.size ?? e.nodeIds.length,
      alreadyBound: boundLayerSets.get(keyOf(e))?.size ?? 0,
    }))
    .filter(e => e.nodeIds.length > 1)
    .sort((a, b) => b.logicalLayers - a.logicalLayers)

  // Mixed:配不上的 node,按 (断点, 属性, 值) 归组,只显示
  const mixedMap = new Map<string, MixedEntry>()
  for (const frame of singles) {
    for (const property of properties) {
      if (property === "anchor" && frame.values.anchor === undefined) continue
      // 在流里的图层没有锚点分量
      if (property === "anchor" && !anchorCountableAt(frame.position)) continue
      const parts = expand(property, frame.values[property] ?? null)
      const distinct = new Set(
        parts.map(part => auditableSlotPx(property, part)).filter((v): v is number => v !== null)
      )
      for (const value of distinct) {
        const key = `${frame.bpName}:${property}:${value}`
        const m = mixedMap.get(key) ?? {
          bpName: frame.bpName,
          property,
          value,
          nodeIds: [],
        }
        if (!m.nodeIds.includes(frame.id)) m.nodeIds.push(frame.id)
        mixedMap.set(key, m)
      }
    }
  }

  return { entries: result, mixed: [...mixedMap.values()] }
}

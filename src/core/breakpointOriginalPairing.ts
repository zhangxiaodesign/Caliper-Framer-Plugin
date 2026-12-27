/**
 * 跨断点配对 —— Framer 原生 originalId / isReplica。
 *
 * P16 探针结论(2026-08-15,真实项目):非主断点图层 225/225 带完整 replica 标记、
 * 主断点图层 75/75 isReplica === false,与路径法逐对比对一致 44850 · 不一致 0。
 * 路径法(breakpointPairing.ts 的 pairByPath)在手动绑定这条路径上退役,
 * 这里只负责「反查配对」这一个方向。
 *
 * 配对规则(任务书 ):
 * 选中节点 N
 * primaryId = N.isReplica ? N.originalId : N.id
 * 配对集合 = 当前页所有布局 Frame 中,满足 (X.id === primaryId || X.originalId === primaryId) 的
 *
 * 两条注意(任务书 ,探针输出里读出来的):
 * 1. 断点节点自己也带 originalId(指向主断点容器)—— 配对时必须排除(isBreakpoint)
 * 2. 「originalId === null = 没有对应物」这条没实测支撑,所以不许把 null 当
 * 唯一依据 —— 用双向判定:X.originalId === primaryId 也能把别人拉进组。
 *
 * 纯逻辑,不 import framer —— 适配层把 Framer 节点描述成 NodePairDescriptor。
 */

/** 配对 walk 眼里的一个布局 Frame(适配层负责转换) */
export interface NodePairDescriptor {
  id: string
  /** 非主断点 replica → 主断点对应图层 id;主断点图层为 null */
  originalId: string | null
  isReplica: boolean
  /** 断点容器节点(自己也带 originalId,指向主断点容器)—— 配对必须排除 */
  isBreakpoint: boolean
}

/**
 * 建配对映射:primaryId → [primaryId, ...replica ids](当前页)。
 *
 * 规则就是任务书那一条:
 * 满足 (X.id === primaryId || X.originalId === primaryId) 的全部布局 Frame
 * 所以组里**含主节点自己**,也只含这一页真正存在的节点。
 */
export function buildPairingMap(
  nodes: readonly NodePairDescriptor[]
): Map<string, string[]> {
  const byPrimary = new Map<string, string[]>()
  for (const n of nodes) {
    if (n.isBreakpoint) continue
    const primaryId = n.isReplica && n.originalId !== null ? n.originalId : n.id
    const list = byPrimary.get(primaryId) ?? []
    list.push(n.id)
    byPrimary.set(primaryId, list)
  }
  return byPrimary
}

/**
 * 反查:给定一个选中节点,返回它所属配对组的全部 node id(含它自己)。
 *
 * 找不到组时返回 [node.id] —— 单断点图层就只写自己,不报错、不扩散。
 */
export function pairedNodeIds(
  node: NodePairDescriptor,
  map: Map<string, string[]>
): string[] {
  const primaryId = node.isReplica && node.originalId !== null ? node.originalId : node.id
  return map.get(primaryId) ?? [node.id]
}

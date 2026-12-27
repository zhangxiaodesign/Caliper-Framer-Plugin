/**
 * 断点配对 —— 路径法(从断点根到节点的 child index 链)。
 *
 * ⚠️ 这份 walk 是 的「同一份」:审计(services/auditService.ts)与探针
 * (probes.ts 的 probeP15BreakpointPairing)**都调这里**,不许各写一份。
 * 算法照 定稿的路径法:
 * - 从画布根递归,链条从断点节点**自己**开始重算(归零)
 * - 开了布局的 Frame 才是配对对象;断点节点自己是容器,跳过
 * - 只在当前断点子树内收集
 *
 * 纯逻辑,不 import framer —— 适配层把 Framer 节点描述成 NodeDescriptor。
 */

import type { FusedProperty } from "./cssValue.ts"

/** Framer 节点在 walk 眼里长什么样(适配层负责转换) */
export interface NodeDescriptor {
  id: string
  name: string
  isBreakpoint: boolean
  /** Frame 才有 padding —— 拿这个当「是不是 Frame」的试金石 */
  isFrame: boolean
  /** 原生 position —— 锚点只对绝对 / 固定定位的图层收编(BRIEF 2) */
  position?: string | null
  values: Partial<Record<FusedProperty, string | null>>
}

export interface WalkDeps {
  /** 取子节点;单层读取失败按空处理(和探针一致,不影响整体) */
  getChildren: (nodeId: string) => Promise<NodeDescriptor[]>
}

/** 一个被配对候选的 Frame:从断点根到它的 child index 链 + 属性值 */
export interface WalkedFrame {
  id: string
  name: string
  /** 所属断点节点 id(walk 内部用) */
  bpNodeId: string
  /** 所属断点名字 */
  bpName: string
  /** 从断点根到该节点的 child index 链 —— 路径法的 key */
  path: number[]
  /** 从断点根到该节点的图层名链(名字法备用) */
  names: string[]
  /** 原生 position(锚点只看绝对 / 固定定位) */
  position?: string | null
  values: Partial<Record<FusedProperty, string | null>>
}

export interface BreakpointInfo {
  nodeId: string
  name: string
}

export interface WalkResult {
  breakpoints: BreakpointInfo[]
  frames: WalkedFrame[]
}

/**
 * 从根递归收集当前页全部布局 Frame,按断点归属 + 路径记录。
 *
 * 规则(与 probeP15BreakpointPairing 逐行同源):
 * - 遇到断点节点:链条从断点自己开始重算(path/names 归零),断点自己不算配对对象
 * - 只收集「在当前断点子树下」的 Frame(padding !== undefined)
 */
export async function walkBreakpointFrames(
  rootId: string,
  deps: WalkDeps
): Promise<WalkResult> {
  const breakpoints: BreakpointInfo[] = []
  const frames: WalkedFrame[] = []

  async function walk(
    nodeId: string,
    path: number[],
    names: string[],
    bp: { nodeId: string; name: string } | null
  ): Promise<void> {
    let children: NodeDescriptor[]
    try {
      children = await deps.getChildren(nodeId)
    } catch {
      return
    }
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      let childBp = bp
      let childPath = [...path, i]
      let childNames = [...names, child.name]
      if (child.isBreakpoint) {
        // 链条从断点节点**自己**开始重算。
        // 之前把「画布根到断点」的 index / 名字也接在前面,两边的 key 永远碰不上。
        childBp = { nodeId: child.id, name: child.name }
        childPath = []
        childNames = []
        breakpoints.push(childBp)
      }
      // 开了布局的 Frame 才是有价值的配对对象(padding/gap 只在布局非 null 时生效)
      if (child.isFrame && childBp !== null) {
        frames.push({
          id: child.id,
          name: child.name,
          bpNodeId: childBp.nodeId,
          bpName: childBp.name,
          path: childPath,
          names: childNames,
          position: child.position,
          values: child.values,
        })
      }
      await walk(child.id, childPath, childNames, childBp)
    }
  }

  await walk(rootId, [], [], null)
  return { breakpoints, frames }
}

/**
 * 路径法配对:path key 相同且**跨了 ≥2 个断点**的 Frame 配成一组。
 *
 * - pairs:path → 该逻辑层在各断点下的 frame
 * - singles:只出现在一个断点下的 frame(配不上,进审计的 Mixed 组)
 */
export function pairByPath(
  frames: readonly WalkedFrame[]
): { pairs: Map<string, WalkedFrame[]>; singles: WalkedFrame[] } {
  const index = new Map<string, WalkedFrame[]>()
  for (const f of frames) {
    const key = f.path.join("/")
    const list = index.get(key) ?? []
    list.push(f)
    index.set(key, list)
  }

  const pairs = new Map<string, WalkedFrame[]>()
  const singles: WalkedFrame[] = []
  for (const [key, list] of index) {
    const distinctBps = new Set(list.map(x => x.bpNodeId))
    if (distinctBps.size >= 2) pairs.set(key, list)
    else singles.push(...list)
  }
  return { pairs, singles }
}

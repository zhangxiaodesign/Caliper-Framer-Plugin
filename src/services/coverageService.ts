import {
  isCoverageRootSupported,
  type CanvasRootKind,
} from "../core/canvasRoot.ts"
import { calculateCoverage, type Coverage, type CoverageNode } from "../core/coverage.ts"
import type { CaliperDocument } from "../core/types.ts"

/** Read ports keep collection testable without a Framer session. Never enumerate global nodes. */
export interface CoverageReader<Frame extends { id: string }> {
  rootId(): Promise<string>
  /** 画布根类别 —— unsupported 的根不进入枚举,直接报状态。 */
  rootKind(): Promise<CanvasRootKind>
  frames(): Promise<Frame[]>
  isBreakpoint(frame: Frame): boolean
  describe(frame: Frame): Promise<CoverageNode>
}

/**
 * 一次 Coverage 采集的结果。
 *
 * `ok` 才携带数字;`unsupported-root` 与 `error` 都**没有** bound/total,
 * UI 不能拿 `?? 0` 把它们渲染成合法的 `0/0`。
 *
 * `error` 由 App 层在采集抛错时合成(collectCoverage 自身仍按 reject 传播错误)。
 */
export type CoverageReadResult =
  | { status: "ok"; rootKind: CanvasRootKind; coverage: Coverage }
  | { status: "unsupported-root"; rootKind: CanvasRootKind }
  | { status: "error" }

export async function collectCoverage<Frame extends { id: string }>(
  doc: CaliperDocument,
  reader: CoverageReader<Frame>,
): Promise<CoverageReadResult> {
  const root = await reader.rootId()
  const rootKind = await reader.rootKind()
  // 不可枚举的根(Framer `UnknownNode`,如 Page Template)不是「空页」——
  // 扫描没有意义,显式报 unsupported。
  if (!isCoverageRootSupported(rootKind)) return { status: "unsupported-root", rootKind }
  const frames = await reader.frames()
  const breakpointIds = new Set<string>()
  const nodes: CoverageNode[] = []
  for (const frame of frames) {
    if (reader.isBreakpoint(frame)) {
      breakpointIds.add(frame.id)
      continue
    }
    const node = await reader.describe(frame)
    if (node.breakpointId) breakpointIds.add(node.breakpointId)
    nodes.push(node)
  }
  // A navigation while collecting must not install a mixed-page result.
  if (await reader.rootId() !== root) throw new Error("Coverage page changed during scan")
  return { status: "ok", rootKind, coverage: calculateCoverage(nodes, [...breakpointIds], doc) }
}

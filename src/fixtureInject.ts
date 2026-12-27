/**
 * S5 不一致绑定 fixture —— DEV-only 宿主通道。
 *
 * 仅被 ui/ProbePanel.tsx 引用,而 ProbePanel 整棵由 App.tsx 的
 * `import.meta.env.DEV` 分支摇掉 —— 生产构建 dist/ 零命中。
 *
 * 故意绕过产品整组传播与产品节点写入路径:
 * 直接对单个 nodeId 写 caliper.bindings,以便构造配对组内绑定不一致。
 * 这是 fixture 存在的唯一理由,不是产品绑定路径。
 */

import { framer } from "@framer/plugin"
import * as framerAdapter from "./adapters/framerAdapter.ts"
import { pairedNodeIds } from "./core/breakpointOriginalPairing.ts"
import { STORAGE_KEYS } from "./core/types.ts"
import type { CoverageNode } from "./core/coverage.ts"
import { describeCoverageNode } from "./services/auditService.ts"
import {
  injectFixture,
  readBackFixture,
  restoreFixture,
  summarizeTargetCoverage,
  S5_FIXTURE_SCENARIO,
  type FixtureCapture,
  type FixtureMember,
  type FixtureStore,
} from "./fixtureBinding.ts"
import type { ProbeResult } from "./probes.ts"

/** 生产构建 grep 用的哨兵;被摇掉时应零命中。 */
export const S5_FIXTURE_SENTINEL = "S5-FIXTURE-HOOK"

/** 只在 DEV 可达;生产里即便被误引用也立即失败而不是写画布。 */
function assertDev(): void {
  if (!import.meta.env.DEV) {
    throw new Error("caliper fixture hook is DEV-only")
  }
}

async function safeGetPluginData(
  node: Awaited<ReturnType<typeof framerAdapter.getBindableNode>>,
  key: string
): Promise<string | null> {
  if (!node) return null
  try {
    return await node.getPluginData(key)
  } catch {
    return null
  }
}

function nodeStore(): FixtureStore {
  return {
    read: async (nodeId, key) => safeGetPluginData(await framerAdapter.getBindableNode(nodeId), key),
    write: async (nodeId, key, value) => {
      const node = await framerAdapter.getBindableNode(nodeId)
      if (!node) throw new Error(`caliper fixture: node ${nodeId} is not bindable on the current page`)
      await node.setPluginData(key, value)
    },
  }
}

async function captureSelectedGroup(): Promise<FixtureCapture | string> {
  const selection = await framer.getSelection()
  if (selection.length !== 1) return `需要恰好选中 1 个图层(当前 ${selection.length} 个)`
  const selected = await framerAdapter.getBindableNode(selection[0].id)
  if (!selected) return "选中的图层不支持绑定(不是 Frame / 没有布局属性)"

  const descriptor = framerAdapter.describeNodePairing(selected)
  const { map } = await framerAdapter.getPairingMap()
  const memberIds = pairedNodeIds(descriptor, map)
  const primaryId =
    descriptor.isReplica && descriptor.originalId !== null ? descriptor.originalId : descriptor.id

  const members: FixtureMember[] = []
  for (const nodeId of memberIds) {
    const node = await framerAdapter.getBindableNode(nodeId)
    if (!node) continue
    const snap = await framerAdapter.readNode(node)
    const pair = framerAdapter.describeNodePairing(node)
    members.push({
      nodeId,
      name: snap?.name ?? nodeId,
      breakpointName: snap?.breakpointName ?? null,
      originalId: pair.originalId,
      isReplica: pair.isReplica,
      hasLayout: snap?.hasLayout ?? false,
      native: {
        padding: snap?.values.padding ?? null,
        gap: snap?.values.gap ?? null,
        borderRadius: snap?.values.borderRadius ?? null,
      },
      rawBindings: await safeGetPluginData(node, STORAGE_KEYS.nodeBindings),
    })
  }
  return { primaryId, members }
}

let lastCapture: FixtureCapture | null = null

function memberLine(member: FixtureMember): string {
  return (
    `  ${member.name} [${member.breakpointName ?? "?"}] nodeId=${member.nodeId}` +
    `${member.isReplica ? " replica" : " primary"} originalId=${member.originalId ?? "null"}` +
    ` hasLayout=${String(member.hasLayout)}` +
    `\n    native: ${JSON.stringify(member.native)}` +
    `\n    caliper.bindings: ${member.rawBindings ?? "null"}`
  )
}

export async function fixtureCapture(): Promise<ProbeResult> {
  assertDev()
  const id = "S5-CAPTURE"
  const question = "S5 fixture:capture 配对组 exact plugin-data 基线"
  const captured = await captureSelectedGroup()
  if (typeof captured === "string") {
    return { id, question, status: "skip", answer: captured }
  }
  lastCapture = captured
  return {
    id,
    question,
    status: "pass",
    answer:
      `已捕获 primary ${captured.primaryId} · ${captured.members.length} 个成员。` +
      `把 detail 的 JSON 粘回任务书,再跑 inject;restore 依赖本次面板会话的内存快照 —— ` +
      `inject 后不要重载/重开面板,否则快照丢失只能按 plan 失败兜底停下回报。`,
    detail: JSON.stringify(captured, null, 2),
  }
}

export async function fixtureInject(): Promise<ProbeResult> {
  assertDev()
  const id = "S5-INJECT"
  const question = "S5 fixture:按断点注入不同 valid variable(Desktop/Tablet/Phone)"
  if (!lastCapture) {
    return { id, question, status: "skip", answer: "先跑 S5 fixture capture 保存基线,再 inject" }
  }
  const report = await injectFixture(nodeStore(), lastCapture, S5_FIXTURE_SCENARIO)
  const lines = [
    `primary: ${lastCapture.primaryId}`,
    `plan: ${S5_FIXTURE_SCENARIO.property}:${S5_FIXTURE_SCENARIO.slot}` +
      ` → ${JSON.stringify(S5_FIXTURE_SCENARIO.variableByBreakpoint)}`,
    "",
    "写入:",
    ...report.entries.map(
      e => `  ${e.nodeId} [${e.breakpointName ?? "?"}] → ${e.variable}\n    ${e.afterRaw}`
    ),
    ...(report.skipped.length > 0
      ? ["", "跳过:", ...report.skipped.map(s => `  ${s.nodeId} [${s.breakpointName ?? "?"}] ${s.reason}`)]
      : []),
  ]
  return {
    id,
    question,
    status: report.entries.length > 0 ? "pass" : "fail",
    answer:
      `已注入 ${report.entries.length} / ${lastCapture.members.length} 个成员` +
      (report.skipped.length > 0 ? `,跳过 ${report.skipped.length} 个(断点名不匹配)` : "") +
      `。等待覆盖率/自检刷新后读取观察结果。`,
    detail: lines.join("\n"),
  }
}

export async function fixtureRestore(): Promise<ProbeResult> {
  assertDev()
  const id = "S5-RESTORE"
  const question = "S5 fixture:逐字节恢复 capture 的原始 plugin-data 并 read-back"
  if (!lastCapture) {
    return { id, question, status: "skip", answer: "没有可用的 capture 快照 —— 先跑 S5 fixture capture" }
  }
  const restored = await restoreFixture(nodeStore(), lastCapture)
  const readBack = await readBackFixture(nodeStore(), lastCapture)
  return {
    id,
    question,
    status: readBack.ok ? "pass" : "fail",
    answer: readBack.ok
      ? `已写回 ${restored.entries.length} 个键,read-back ${readBack.checked} 项逐字节一致。`
      : `read-back 有 ${readBack.mismatches.length} 处不一致 —— 不要用 UI 重绑冒充字节级恢复,停下回报。`,
    detail: [
      "写入:",
      ...restored.entries.map(e => `  ${e.nodeId} · ${e.key} = ${e.restored ?? "null(删键)"}`),
      "",
      `read-back: ${readBack.ok ? "全部一致" : "存在不一致"} (${readBack.checked} 项)`,
      ...readBack.mismatches.map(
        m => `  ✗ ${m.nodeId} · ${m.key}\n    expected ${m.expected ?? "null"}\n    actual   ${m.actual ?? "null"}`
      ),
    ].join("\n"),
  }
}

export async function fixtureReadBack(): Promise<ProbeResult> {
  assertDev()
  const id = "S5-READBACK"
  const question = "S5 fixture:read-back 当前 plugin-data 与 capture 是否逐字节一致"
  if (!lastCapture) {
    return { id, question, status: "skip", answer: "没有可用的 capture 快照 —— 先跑 S5 fixture capture" }
  }
  const readBack = await readBackFixture(nodeStore(), lastCapture)
  return {
    id,
    question,
    status: readBack.ok ? "pass" : "manual",
    answer: readBack.ok
      ? `${readBack.checked} 项全部与基线逐字节一致。`
      : `${readBack.mismatches.length} / ${readBack.checked} 项与基线不同(注入后的预期状态,或恢复未完成)。`,
    detail: lastCapture.members.map(memberLine).join("\n"),
  }
}

/**
 * 只读 target 报告:只用当前 capture 的 member ids,重新 describe 这几个节点,
 * 复用 calculateCoverage 算出目标 logical group 的 Coverage。
 *
 * 与 inject/restore 不同,这个入口**不写任何 node/plugin-data、不改画布**;
 * 它读的是当前实时绑定,所以 inject 之后跑就能看到目标 group 的真实 Coverage,
 * 不必依赖会被宿主截断的整页 diagnostics。
 */
export async function fixtureTargetReport(): Promise<ProbeResult> {
  assertDev()
  const id = "S5-TARGET"
  const question = "S5 target:只读 target group Coverage(不写画布)"
  if (!lastCapture) {
    return { id, question, status: "skip", answer: "没有 target capture —— 先跑 S5 fixture capture" }
  }
  const nodes: CoverageNode[] = []
  for (const member of lastCapture.members) {
    const node = await framerAdapter.getBindableNode(member.nodeId)
    if (!node) continue
    nodes.push(await describeCoverageNode(node))
  }
  const { doc } = await framerAdapter.loadDocument()
  const report = summarizeTargetCoverage(lastCapture, nodes, doc)
  return {
    id,
    question,
    status: "pass",
    answer:
      `target ${report.layerId} · ${report.bound}/${report.total} · ` +
      `slots ${report.slots.bound}/${report.slots.total} · ` +
      `different-variable ${report.differentVariableCount} · ` +
      `invalid-variable ${report.invalidVariableCount}` +
      `(detail 是完整目标报告,可直接复制)`,
    detail: JSON.stringify(report, null, 2),
  }
}

import { framer, isBreakpoint, type AnyNode, type FrameNode } from "@framer/plugin"
import { pairByPath, walkBreakpointFrames } from "./core/breakpointPairing.ts"
import { P6_RUNG_TIMEOUT_MS, makeP6Content, withTimeout } from "./probeP6Content.ts"
import {
  goToPage,
  listPages,
  nodeName as adapterNodeName,
  readableFrames,
  readBindingIndex,
  readControlIndex,
  readNodeData,
  withPreservedView,
} from "./adapters/framerAdapter.ts"

/**
 * Phase 0 API 探针。
 *
 * 目标不是产品代码,是回答「Framer Plugin API 到底能不能支撑 Caliper」。
 * 每个探针回答计划文档第三节表格里的一个问题。
 *
 * 分两类:
 * - kind: "read" → 只读,可以随便跑
 * - kind: "write" → 会修改当前项目,必须单独点、跑完自己清理
 */

export type ProbeStatus = "pass" | "fail" | "manual" | "skip"

export interface ProbeResult {
  id: string
  question: string
  status: ProbeStatus
  /** 结论一句话 */
  answer: string
  /** 原始证据,写进报告 */
  detail?: string
}

const TEST_KEY = "caliper.probe.test"
/** 只用来试探「这个节点能不能读 plugin data」,不写入 */
const STORAGE_PROBE_KEY = "caliper.binding"

function err(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e)
}

function fmt(value: unknown): string {
  return JSON.stringify(value)
}

/** UnknownNode 没有 name,统一走这个取名字 */
function nodeName(node: AnyNode): string {
  return ("name" in node && node.name) || node.id
}

/**
 * 受保护的写操作之前先查权限(和 P6 同一个做法)。不查的话,开发版 SDK 会弹
 * `Invoking protected message type "…" without checking permissions first`;
 * 不允许时记为失败并写明缺哪个权限。
 */
function missingPermission(
  id: string,
  question: string,
  ...methods: Parameters<typeof framer.isAllowedTo>
): ProbeResult | null {
  if (framer.isAllowedTo(...methods)) return null
  return { id, question, status: "fail", answer: `没有权限:${methods.join(" / ")},跳过` }
}

/** padding/gap/borderRadius 都是 CSS 字符串,这里把它拆成数组好观察 */
function splitCss(value: string | null): string[] | null {
  if (value === null) return null
  return value.trim().split(/\s+/)
}

// ─────────────────────────────────────────────────────────────
// P1 — padding 的确切形状,能否单独写一边
// ─────────────────────────────────────────────────────────────

export async function probeP1(): Promise<ProbeResult> {
  const id = "P1"
  const question = "padding 读出来是什么形状?能否单独写一边?"
  const denied = missingPermission(id, question, "Node.setAttributes")
  if (denied) return denied

  const selection = await framer.getSelection()
  if (selection.length !== 1) {
    return { id, question, status: "skip", answer: "需要恰好选中 1 个图层再跑" }
  }

  const node = selection[0]
  if (!("padding" in node)) {
    return {
      id,
      question,
      status: "skip",
      answer: `选中的是 ${node.__class},它没有 padding 特性。请选一个 Frame。`,
    }
  }

  const frame = node as FrameNode
  const before = frame.padding
  const layout = frame.layout

  const lines = [
    `节点类型: ${frame.__class}`,
    `layout:   ${fmt(layout)}`,
    `padding:  ${fmt(before)}`,
    `拆分后:   ${fmt(splitCss(before))}`,
    `gap:      ${fmt(frame.gap)}`,
    `borderRadius: ${fmt(frame.borderRadius)}`,
  ]

  // layout 为 null 时 padding 不生效 —— 这是类型定义里写死的约束,先如实记录
  if (layout === null) {
    lines.push("", "⚠️ layout 为 null。类型定义注明 padding「Only works with layout enabled」。")
  }

  // 试写单边:读现值 → 展开成四值 → 只改 left → 写回
  let writeResult: string
  try {
    const parts = splitCss(before) ?? ["0px"]
    // CSS 简写展开成 [top, right, bottom, left]
    const four =
      parts.length === 1
        ? [parts[0], parts[0], parts[0], parts[0]]
        : parts.length === 2
          ? [parts[0], parts[1], parts[0], parts[1]]
          : parts.length === 3
            ? [parts[0], parts[1], parts[2], parts[1]]
            : parts

    const probeValue = "123px"
    const next = [four[0], four[1], four[2], probeValue].join(" ")

    await frame.setAttributes({ padding: next as never })

    const after = (await framer.getNode(frame.id)) as FrameNode | null
    const readBack = after && "padding" in after ? after.padding : null

    writeResult =
      readBack === next
        ? `✅ 单边写入成功,读回完全一致: ${fmt(readBack)}`
        : `⚠️ 写入了 ${fmt(next)},但读回是 ${fmt(readBack)} —— Framer 做了归一化`

    // 还原
    await frame.setAttributes({ padding: before as never })
    writeResult += `\n已还原为 ${fmt(before)}`
  } catch (e) {
    writeResult = `❌ 写入失败: ${err(e)}`
  }

  lines.push("", "单边写入测试(把 left 改成 123px):", writeResult)

  return {
    id,
    question,
    status: writeResult.startsWith("✅") ? "pass" : "fail",
    answer:
      "padding 是单个 CSS 字符串属性(1 值或 4 值,顺序 top right bottom left)," +
      "不存在 paddingLeft/paddingRight 这样的独立属性。改单边必须读-改-写整串。",
    detail: lines.join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P3 / P4 — 断点
// ─────────────────────────────────────────────────────────────

/** 从任意节点往上走,找到它所属的断点 */
async function findBreakpointAncestor(
  node: AnyNode
): Promise<{ node: AnyNode; depth: number } | null> {
  let current: AnyNode | null = node
  let depth = 0
  // 防御:画布层级不会很深,但别让坏数据把插件挂死
  while (current && depth < 100) {
    if (isBreakpoint(current)) return { node: current, depth }
    current = await framer.getParent(current.id)
    depth++
  }
  return null
}

export async function probeP3(): Promise<ProbeResult> {
  const id = "P3"
  const question = "如何从任意节点找到它所属的断点?"

  const selection = await framer.getSelection()
  if (selection.length !== 1) {
    return { id, question, status: "skip", answer: "需要恰好选中 1 个图层再跑" }
  }

  const node = selection[0]
  const t0 = performance.now()
  const found = await findBreakpointAncestor(node)
  const ms = Math.round(performance.now() - t0)

  if (!found) {
    return {
      id,
      question,
      status: "fail",
      answer: "往上走到根都没找到断点祖先 —— 该节点可能不在响应式页面里",
      detail: `起点: ${nodeName(node)} (${node.__class})\n耗时 ${ms}ms`,
    }
  }

  const bp = found.node as FrameNode
  return {
    id,
    question,
    status: "pass",
    answer: `可行:getParent() 逐级上溯 + isBreakpoint() 判定。本次向上 ${found.depth} 层命中。`,
    detail: [
      `起点:   ${nodeName(node)} (${node.__class})`,
      `断点:   ${nodeName(bp)}`,
      `是主断点: ${bp.isPrimaryBreakpoint}`,
      `宽度:   ${fmt(bp.width)}`,
      `上溯层数: ${found.depth}`,
      `耗时:   ${ms}ms`,
    ].join("\n"),
  }
}

export async function probeP4(): Promise<ProbeResult> {
  const id = "P4"
  const question = "项目实际有哪些断点?"

  const t0 = performance.now()
  const frames = await framer.getNodesWithType("FrameNode")
  const breakpoints = frames.filter(f => f.isBreakpoint)
  const ms = Math.round(performance.now() - t0)

  if (breakpoints.length === 0) {
    return {
      id,
      question,
      status: "fail",
      answer: `扫了 ${frames.length} 个 Frame,一个断点都没有 —— 当前项目可能没有响应式页面`,
      detail: `耗时 ${ms}ms`,
    }
  }

  const rows = breakpoints.map(
    bp => `  ${bp.isPrimaryBreakpoint ? "★" : " "} ${nodeName(bp)}  width=${fmt(bp.width)}`
  )

  return {
    id,
    question,
    status: "pass",
    answer: `getNodesWithType("FrameNode") 一次拿到全部,再按 isBreakpoint 过滤。找到 ${breakpoints.length} 个断点(★=主断点)。`,
    detail: [`共扫描 ${frames.length} 个 Frame,耗时 ${ms}ms`, "", ...rows].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P5 — plugin data 的真实上限
// ─────────────────────────────────────────────────────────────

export async function probeP5(): Promise<ProbeResult> {
  const id = "P5"
  const question = "plugin data 超限的真实行为?"
  const denied = missingPermission(id, question, "setPluginData")
  if (denied) return denied

  const sizes = [1_000, 2_000, 2_048, 2_100, 4_000, 5_000]
  const lines: string[] = []
  let firstFailure: number | null = null

  for (const size of sizes) {
    const payload = "x".repeat(size)
    try {
      await framer.setPluginData(TEST_KEY, payload)
      const readBack = await framer.getPluginData(TEST_KEY)
      const ok = readBack?.length === size
      lines.push(`${String(size).padStart(5)} B → ${ok ? "✅ 写入并读回一致" : `⚠️ 读回长度 ${readBack?.length}`}`)
    } catch (e) {
      lines.push(`${String(size).padStart(5)} B → ❌ ${err(e)}`)
      firstFailure ??= size
    }
  }

  // 清理
  try {
    await framer.setPluginData(TEST_KEY, null)
    lines.push("", "已清理测试键")
  } catch (e) {
    lines.push("", `⚠️ 清理失败: ${err(e)}`)
  }

  return {
    id,
    question,
    status: "pass",
    answer:
      firstFailure === null
        ? "所有测试尺寸都写入成功 —— 实际上限比文档说的 2kB/条 宽松,需要复核"
        : `第一次 throw 出现在 ${firstFailure} B。低于此值可安全写入。`,
    detail: lines.join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P6 — Code file 能否当纯数据存储
// ─────────────────────────────────────────────────────────────

const CODE_FILE_NAME = "CaliperProbeStore.ts"

/**
 * P6 —— code file 容量阶梯探针。
 *
 * 每一档写进去、从项目里读回来、逐字节比对,记录耗时;遇到第一个失败/超时就停下。
 * **每档跑完立刻通过 onProgress 回报一行**(不要等全部跑完),并带上已用秒数。
 * 8 KB 档用来区分「探针根本跑不起来」和「大文件才卡」。
 *
 * 写入前对每个受保护操作先 `framer.isAllowedTo(...)`(附三),不允许就记失败;
 * 不管成功失败都在 finally 里删掉测试文件。
 */
export async function probeP6(
  onProgress?: (result: ProbeResult) => void
): Promise<ProbeResult> {
  const id = "P6"
  const question = "Code file 的容量上限在哪一档?(阶梯:8 KB / 64 KB / 256 KB / 1 MB)"

  const lines: string[] = []
  const rungs = [8 * 1024, 64 * 1024, 256 * 1024, 1024 * 1024]
  const startedAt = Date.now()
  let maxOk = 0

  const emit = (answer: string, status: ProbeStatus) => {
    onProgress?.({
      id,
      question,
      status,
      answer: `${answer}(已用 ${((Date.now() - startedAt) / 1000).toFixed(1)}s)`,
      detail: lines.join("\n"),
    })
  }

  // 附三:受保护操作前先查权限,否则 SDK 会弹 "without checking permissions first"
  if (!framer.isAllowedTo("createCodeFile")) {
    return { id, question, status: "fail", answer: "没有 createCodeFile 权限,跳过" }
  }
  const canSetContent = framer.isAllowedTo("CodeFile.setFileContent")
  const canRemove = framer.isAllowedTo("CodeFile.remove")

  let created: Awaited<ReturnType<typeof framer.createCodeFile>> | null = null
  try {
    // 开跑前先清理上一次可能卡住留下的文件
    const stale = (await framer.getCodeFiles()).find(f => f.name === CODE_FILE_NAME)
    if (stale) {
      if (canRemove) {
        await stale.remove()
        lines.push("🧹 先删掉上次留下的 CaliperProbeStore.ts")
      } else {
        lines.push("⚠️ 已存在 CaliperProbeStore.ts,但没有 CodeFile.remove 权限,无法先清理")
      }
    }

    emit(`已开始:准备写入 8 KB…`, "manual")
    const initial = `export const data = ${JSON.stringify({ schema: 1, variables: [] })} as const\n`
    created = await framer.createCodeFile(CODE_FILE_NAME, initial)
    lines.push(`✅ createCodeFile 成功: ${created.name} (id=${created.id})`)

    if (!canSetContent) {
      lines.push("❌ 没有 CodeFile.setFileContent 权限,无法写内容")
      emit("没有 setFileContent 权限", "fail")
      return { id, question, status: "fail", answer: "没有 setFileContent 权限", detail: lines.join("\n") }
    }

    for (const target of rungs) {
      const kb = (target / 1024).toFixed(0)
      const content = makeP6Content(target)
      const t0 = performance.now()
      try {
        await withTimeout(created.setFileContent(content), P6_RUNG_TIMEOUT_MS)
        const writeMs = Math.round(performance.now() - t0)
        // 从项目里重新取,确认真的落盘
        const found = (await framer.getCodeFiles()).find(f => f.name === CODE_FILE_NAME)
        const readMs = Math.round(performance.now() - t0) - writeMs
        const same = found?.content === content
        lines.push(
          `${same ? "✅" : "❌"} ${kb} KB:写 ${writeMs}ms · 读回比对 ${readMs}ms · ` +
            `逐字节一致=${same}(读回 ${found?.content.length ?? 0} 字符)`
        )
        if (!same) {
          emit(`失败档 ${kb} KB:读回内容与写入不一致`, "fail")
          break
        }
        maxOk = target
        emit(`已跑完 ${kb} KB,继续下一档…`, "manual")
      } catch (e) {
        lines.push(`❌ ${kb} KB 写入失败:${err(e)}`)
        lines.push(`   失败档:${kb} KB —— 上一档成功的是 ${(maxOk / 1024).toFixed(0)} KB`)
        emit(`失败档 ${kb} KB:${err(e)}`, "fail")
        break
      }
    }

    return {
      id,
      question,
      status: "pass",
      answer: `阶梯测试完成:最大稳定写入 ${(maxOk / 1024).toFixed(0)} KB(逐字节读回一致,共 ${((Date.now() - startedAt) / 1000).toFixed(1)}s)。`,
      detail: lines.join("\n"),
    }
  } catch (e) {
    lines.push(`❌ ${err(e)}`)
    return {
      id,
      question,
      status: "fail",
      answer: "Code file 探针无法运行,请检查宿主环境",
      detail: lines.join("\n"),
    }
  } finally {
    // 不管成功、失败还是超时,都删掉测试文件
    try {
      const file =
        created ?? (await framer.getCodeFiles()).find(f => f.name === CODE_FILE_NAME) ?? null
      if (file) {
        if (canRemove) {
          await file.remove()
          lines.push("", "已删除测试文件")
        } else {
          lines.push("", "⚠️ 没有 CodeFile.remove 权限,测试文件未删除")
        }
      }
    } catch (e) {
      lines.push("", `⚠️ 清理测试文件失败:${err(e)}`)
    }
    emit(`已结束(最后成功 ${(maxOk / 1024).toFixed(0)} KB)`, maxOk > 0 ? "pass" : "fail")
  }
}

// ─────────────────────────────────────────────────────────────
// P7 — 连续 setAttributes 产生几步 undo
// ─────────────────────────────────────────────────────────────

export async function probeP7(count = 10): Promise<ProbeResult> {
  const id = "P7"
  const question = `连续 ${count} 次 setAttributes 产生几步 undo?`
  const denied = missingPermission(id, question, "Node.setAttributes")
  if (denied) return denied

  const frames = await framer.getNodesWithType("FrameNode")
  const targets = frames.filter(f => !f.isBreakpoint && "padding" in f).slice(0, count)

  if (targets.length === 0) {
    return { id, question, status: "skip", answer: "项目里没有可改的 Frame" }
  }

  const before = targets.map(f => ({ id: f.id, padding: f.padding }))

  for (const f of targets) {
    await f.setAttributes({ padding: "77px" as never })
  }

  return {
    id,
    question,
    status: "manual",
    answer: `已把 ${targets.length} 个 Frame 的 padding 改成 77px。**现在手动按 Cmd+Z,数需要按几次才全部还原。**`,
    detail: [
      `改动的节点(${targets.length} 个):`,
      ...before.map(b => `  ${b.id}  原值 ${fmt(b.padding)}`),
      "",
      "按 1 次就全还原 → 有隐式事务合并,Sync 安全",
      `按 ${targets.length} 次才还原 → 无事务,必须自己实现 Revert(见计划第三节 P7 缓解方案)`,
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P8 — 全树遍历 + 读 plugin data 的真实耗时
// ─────────────────────────────────────────────────────────────

export async function probeP8(): Promise<ProbeResult> {
  const id = "P8"
  const question = "全量扫描(Find Usage 的底层操作)在真实项目上要多久?"

  const t0 = performance.now()
  const frames = await framer.getNodesWithType("FrameNode")
  const tEnumerate = performance.now()

  // Find Usage 的真实代价:枚举之后还要逐个读 plugin data。
  // 注意:getNodesWithType 返回的节点里,有一部分再去读会抛 "Node not found"
  // (推测是组件定义内部 / 已失效的节点)。这本身就是个结论,所以逐个兜住而不是整批失败。
  const settled = await Promise.allSettled(
    frames.map(f => f.getPluginData("caliper.binding"))
  )
  const tRead = performance.now()

  const ok = settled.filter(r => r.status === "fulfilled")
  const failed = settled.filter(r => r.status === "rejected")
  const bound = ok.filter(r => (r as PromiseFulfilledResult<string | null>).value !== null)

  // 把失败原因归类,看是不是都是同一种
  const reasons = new Map<string, number>()
  for (const f of failed) {
    const msg = err((f as PromiseRejectedResult).reason)
    reasons.set(msg, (reasons.get(msg) ?? 0) + 1)
  }

  const total = Math.round(tRead - t0)

  return {
    id,
    question,
    status: "pass",
    answer:
      `枚举 ${frames.length} 个 Frame 用 ${Math.round(tEnumerate - t0)}ms,` +
      `逐个读 plugin data 用 ${Math.round(tRead - tEnumerate)}ms,合计 ${total}ms。` +
      (failed.length > 0 ? ` 其中 ${failed.length} 个节点读不到。` : ""),
    detail: [
      `Frame 总数:        ${frames.length}`,
      `getNodesWithType:  ${Math.round(tEnumerate - t0)}ms`,
      `N× getPluginData:  ${Math.round(tRead - tEnumerate)}ms`,
      `合计:              ${total}ms`,
      `读成功:            ${ok.length}`,
      `读失败:            ${failed.length}`,
      `已绑定节点:        ${bound.length}`,
      ...(reasons.size > 0
        ? ["", "失败原因分布:", ...[...reasons].map(([msg, n]) => `  ${n}× ${msg}`)]
        : []),
      "",
      total > 1000
        ? "⚠️ 超过 1 秒 —— Find Usage 必须走 code file 里的索引缓存,不能每次全扫。"
        : "✅ 在 1 秒以内 —— Find Usage 可以直接全扫,索引缓存暂时不必做。",
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P11 — 那些读不到 plugin data 的节点到底是什么
// ─────────────────────────────────────────────────────────────

/**
 * P8 实测:483 个 Frame 里有 258 个(53%)读 plugin data 抛 "Node not found"。
 *
 * 这条必须查清楚 —— 如果一半的 Frame 存不了 plugin data,绑定就没地方放,
 * 整个「绑定存在节点上」的方案要重新考虑。
 */
export async function probeP11(): Promise<ProbeResult> {
  const id = "P11"
  const question = "读不到 plugin data 的节点是什么?绑定还能不能存在节点上?"

  const frames = await framer.getNodesWithType("FrameNode")

  interface Profile {
    isBreakpoint: boolean
    isVariant: boolean
    inherits: boolean
    visible: boolean
    locked: boolean
  }

  function profile(f: FrameNode): Profile {
    return {
      isBreakpoint: f.isBreakpoint === true,
      isVariant: "isVariant" in f && f.isVariant === true,
      inherits: "inheritsFromId" in f && f.inheritsFromId !== null,
      visible: !("visible" in f) || f.visible === true,
      locked: "locked" in f && f.locked === true,
    }
  }

  const okProfiles: Profile[] = []
  const badProfiles: Profile[] = []
  // 抽几个失败样本,看看 getNode 是否也失败 —— 区分「节点真没了」和「只是 plugin data 读不到」
  const samples: string[] = []

  for (const f of frames) {
    const p = profile(f)
    try {
      await f.getPluginData(STORAGE_PROBE_KEY)
      okProfiles.push(p)
    } catch {
      badProfiles.push(p)
      if (samples.length < 5) {
        let viaGetNode: string
        try {
          const again = await framer.getNode(f.id)
          viaGetNode = again ? `getNode 拿得到 (${again.__class})` : "getNode 返回 null"
        } catch (e) {
          viaGetNode = `getNode 也抛错: ${err(e)}`
        }

        let parentInfo: string
        try {
          const parent = await framer.getParent(f.id)
          parentInfo = parent ? `${nodeName(parent)} (${parent.__class})` : "无父节点"
        } catch (e) {
          parentInfo = `读父节点失败: ${err(e)}`
        }

        samples.push(
          `  ${nodeName(f)} [${f.id}]\n` +
            `    variant=${p.isVariant} inherits=${p.inherits} breakpoint=${p.isBreakpoint}\n` +
            `    ${viaGetNode}\n    父: ${parentInfo}`
        )
      }
    }
  }

  function tally(list: Profile[], key: keyof Profile): string {
    const n = list.filter(p => p[key]).length
    const pct = list.length > 0 ? Math.round((n / list.length) * 100) : 0
    return `${String(n).padStart(4)} / ${list.length} (${pct}%)`
  }

  // 关键判据:失败的是不是几乎都是 variant / 继承节点
  const badInherits = badProfiles.filter(p => p.inherits || p.isVariant).length
  const explained = badProfiles.length > 0 ? badInherits / badProfiles.length : 0

  const answer =
    badProfiles.length === 0
      ? "本次全部可读 —— 之前的失败可能和当时的画布状态有关"
      : explained > 0.9
        ? `${badProfiles.length} 个失败节点里 ${badInherits} 个是 variant/继承节点(${Math.round(explained * 100)}%)。` +
          `**结论:失败的是断点下的继承副本,不是独立节点** —— 绑定存在主节点上即可,方案不受影响。`
        : `${badProfiles.length} 个失败节点里只有 ${badInherits} 个是 variant/继承节点(${Math.round(explained * 100)}%),` +
          `**解释不了** —— 需要看下面的样本进一步排查。`

  return {
    id,
    question,
    status: badProfiles.length === 0 || explained > 0.9 ? "pass" : "fail",
    answer,
    detail: [
      `Frame 总数: ${frames.length}   可读: ${okProfiles.length}   读不到: ${badProfiles.length}`,
      "",
      "                   读得到              读不到",
      `isVariant     ${tally(okProfiles, "isVariant")}    ${tally(badProfiles, "isVariant")}`,
      `inheritsFrom  ${tally(okProfiles, "inherits")}    ${tally(badProfiles, "inherits")}`,
      `isBreakpoint  ${tally(okProfiles, "isBreakpoint")}    ${tally(badProfiles, "isBreakpoint")}`,
      `locked        ${tally(okProfiles, "locked")}    ${tally(badProfiles, "locked")}`,
      `不可见        ${tally(okProfiles, "visible")}    ${tally(badProfiles, "visible")}`,
      ...(samples.length > 0 ? ["", "失败样本:", ...samples] : []),
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P12 — 寻址不到的节点是不是「不在当前页面上」
// ─────────────────────────────────────────────────────────────

/**
 * P11 推翻了 variant 假设(只有 3%),但留下一条决定性线索:
 * 失败样本 **getNode 返回 null、getParent 也返回 null** —— 整个节点寻址不到,
 * 不只是 plugin data 读不到。
 *
 * 而且数字对得上:P4 数出 12 个断点,P11 显示可读 3 个 —— **恰好一个页面的一套**。
 *
 * 新假设:`getNodesWithType()` 枚举**整个项目**,但 `getNode` / `getParent` /
 * `getPluginData` 只对**当前打开的页面**有效。
 *
 * 这条如果成立,对 Sync 是硬约束:改一个 variable 没法一次性更新所有页面。
 */
export async function probeP12(): Promise<ProbeResult> {
  const id = "P12"
  const question = "寻址不到的节点是不是因为不在当前打开的页面上?"

  // 1. 当前画布根(= 当前页面)下的所有节点 id
  const root = await framer.getCanvasRoot()
  const inCurrentPage = new Set<string>()

  async function walk(nodeId: string, depth: number): Promise<void> {
    if (depth > 200) return
    let children
    try {
      children = await framer.getChildren(nodeId)
    } catch {
      return
    }
    for (const child of children) {
      inCurrentPage.add(child.id)
      await walk(child.id, depth + 1)
    }
  }

  const t0 = performance.now()
  inCurrentPage.add(root.id)
  await walk(root.id, 0)
  const walkMs = Math.round(performance.now() - t0)

  // 2. 全项目的 Frame,按「是否在当前页面」和「是否可读」交叉分类
  const frames = await framer.getNodesWithType("FrameNode")

  let inPageReadable = 0
  let inPageUnreadable = 0
  let offPageReadable = 0
  let offPageUnreadable = 0

  for (const f of frames) {
    const onPage = inCurrentPage.has(f.id)
    let readable: boolean
    try {
      await f.getPluginData(STORAGE_PROBE_KEY)
      readable = true
    } catch {
      readable = false
    }

    if (onPage && readable) inPageReadable++
    else if (onPage && !readable) inPageUnreadable++
    else if (!onPage && readable) offPageReadable++
    else offPageUnreadable++
  }

  // 3. 项目里到底有几个页面 / 组件
  const pages = await framer.getNodesWithType("WebPageNode")
  const components = await framer.getNodesWithType("ComponentNode")

  // 假设成立的判据:可读 ⟺ 在当前页面
  const confirmed = offPageReadable === 0 && inPageUnreadable === 0

  return {
    id,
    question,
    status: confirmed ? "pass" : "fail",
    answer: confirmed
      ? `✅ 假设成立:可读 ⟺ 在当前页面。` +
        `**Sync 只能改当前页面的节点,跨页必须逐页切换。** 这是 Phase 1 的硬约束。`
      : `部分成立:当前页可读 ${inPageReadable}/${inPageReadable + inPageUnreadable},` +
        `非当前页可读 ${offPageReadable}/${offPageReadable + offPageUnreadable}。还有别的因素。`,
    detail: [
      `当前画布根: ${nodeName(root)} (${root.__class})`,
      `根下节点数: ${inCurrentPage.size}   遍历耗时 ${walkMs}ms`,
      `项目页面数: ${pages.length}   组件数: ${components.length}`,
      `Frame 总数: ${frames.length}`,
      "",
      "                可读      读不到",
      `在当前页    ${String(inPageReadable).padStart(6)}  ${String(inPageUnreadable).padStart(10)}`,
      `不在当前页  ${String(offPageReadable).padStart(6)}  ${String(offPageUnreadable).padStart(10)}`,
      "",
      confirmed
        ? "两个「异常」格子都是 0 → 可读性完全由「是否在当前页面」决定。"
        : "有非 0 的异常格子 → 除了页面归属还有别的因素在起作用。",
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P13 — 能不能靠 navigateTo 遍历所有页面
// ─────────────────────────────────────────────────────────────

/**
 * P12 已确认:只有当前页面的节点可寻址。
 *
 * 那么跨页同步就归结为一个问题:**插件能不能自己切页面?**
 * 能 → Sync 逐页遍历,代价是画布会跳来跳去
 * 不能 → Sync 只能作用于当前页,得靠 UI 提示用户手动切
 *
 * ⚠️ 这个探针会**切换你正在看的页面**,跑完会切回来。
 */
export async function probeP13(): Promise<ProbeResult> {
  const id = "P13"
  const question = "能不能用 navigateTo 切换页面,从而让其它页面的节点变得可寻址?"

  const pages = await framer.getNodesWithType("WebPageNode")
  if (pages.length < 2) {
    return { id, question, status: "skip", answer: "项目只有 1 个页面,没法验证切换" }
  }

  const originalRoot = await framer.getCanvasRoot()

  /** 轮询等画布根变化 —— navigateTo 返回后画布可能还没更新完 */
  async function waitForRootChange(fromId: string, timeoutMs = 3000): Promise<string | null> {
    const deadline = performance.now() + timeoutMs
    while (performance.now() < deadline) {
      const root = await framer.getCanvasRoot()
      if (root.id !== fromId) return root.id
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return null
  }

  /** 当前页面上有多少 Frame 是可寻址的 */
  async function countReadable(): Promise<number> {
    const frames = await framer.getNodesWithType("FrameNode")
    let n = 0
    for (const f of frames) {
      try {
        await f.getPluginData(STORAGE_PROBE_KEY)
        n++
      } catch {
        /* 不可寻址 */
      }
    }
    return n
  }

  const lines: string[] = [
    `项目页面数: ${pages.length}`,
    `起始页: ${nodeName(originalRoot)} [${originalRoot.id}]`,
    `起始页可寻址 Frame: ${await countReadable()}`,
    "",
  ]

  // 找一个不是当前页的页面
  const target = pages.find(p => p.id !== originalRoot.id)
  if (!target) {
    return { id, question, status: "skip", answer: "找不到另一个页面" }
  }

  let switched = false
  try {
    lines.push(`→ navigateTo("${nodeName(target)}")`)
    await framer.navigateTo(target.id)

    const newRootId = await waitForRootChange(originalRoot.id)
    if (newRootId === null) {
      lines.push("❌ 3 秒内画布根没有变化 —— navigateTo 没有切换页面")
    } else {
      switched = true
      const newRoot = await framer.getCanvasRoot()
      lines.push(`✅ 画布根变了: ${nodeName(newRoot)} [${newRootId}]`)
      lines.push(`   新页面可寻址 Frame: ${await countReadable()}`)
    }
  } catch (e) {
    lines.push(`❌ navigateTo 抛错: ${err(e)}`)
  }

  // 无论成败都切回去,别把用户扔在别的页面上
  try {
    await framer.navigateTo(originalRoot.id)
    await waitForRootChange(switched ? (await framer.getCanvasRoot()).id : "", 2000)
    const back = await framer.getCanvasRoot()
    lines.push("", `切回: ${nodeName(back)} ${back.id === originalRoot.id ? "✅" : "⚠️ 没回到起始页"}`)
  } catch (e) {
    lines.push("", `⚠️ 切回失败: ${err(e)}`)
  }

  return {
    id,
    question,
    status: switched ? "pass" : "fail",
    answer: switched
      ? "✅ navigateTo 能切换页面,切换后新页面的节点变为可寻址。**跨页 Sync 可行** —— 代价是画布会逐页跳动,需要在 UI 上提示。"
      : "❌ navigateTo 切不动页面。**Sync 只能作用于当前页**,跨页要靠提示用户手动切换。",
    detail: lines.join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P14 — 跨页同步能不能一次撤销
// ─────────────────────────────────────────────────────────────

/**
 * P7 证明**同一页内**连续 setAttributes 会合并成一步 undo。
 * 但「同步全站」中间夹着 `navigateTo` 切页 —— 切页很可能会打断 undo 分组。
 *
 * ⚠️ **Framer 没有 undo API**,插件按不了 Cmd+Z,所以这条只能这样测:
 * 探针在**两个页面上各改几个节点**,然后由人按 Cmd+Z 数次数。
 *
 * 按 1 次全还原 → 跨页也合并,同步是安全的
 * 按 2 次(每页一次)→ 按页分组,撤销一次只能退回一页
 * 按 N 次 → 根本没合并,同步的撤销体验很差,需要单独做「撤销上次同步」
 */
export async function probeP14(): Promise<ProbeResult> {
  const id = "P14"
  const question = "「同步全站」能不能用一次 Cmd+Z 撤销?"
  const denied = missingPermission(id, question, "Node.setAttributes")
  if (denied) return denied

  const pages = await listPages()
  if (pages.length < 2) {
    return { id, question, status: "skip", answer: "项目只有 1 个页面,测不了跨页" }
  }

  const lines: string[] = []
  let totalChanged = 0
  const changedPerPage: { page: string; count: number }[] = []
  // 记录写成了 77px 的 frame id —— 全部写完后逐页读回验证「还在不在」,
  // 直接回答用户「是没改到,还是改完又被还原了」。
  const written: { page: string; id: string; name: string }[] = []

  /** 从当前页根递归遍历,取全部 Frame —— 绕开 getNodesWithType,用于对照 */
  async function framesFromCurrentRoot(): Promise<FrameNode[]> {
    const root = await framer.getCanvasRoot()
    const out: FrameNode[] = []
    const stack: AnyNode[] = [root]
    while (stack.length > 0) {
      const n = stack.pop()!
      try {
        const kids = await n.getChildren()
        for (const k of kids) {
          // Frame 才有 padding —— 拿这个当「是不是 Frame」的试金石,
          // CanvasNode 类型上没有 type 字段,不能走 type === "FRAME"
          if ((k as FrameNode).padding !== undefined) {
            out.push(k as FrameNode)
          }
          stack.push(k)
        }
      } catch {
        // 某一层的读取失败不影响整体
      }
    }
    return out
  }

  async function touchThisPage(pageName: string): Promise<number> {
    const frames = await readableFrames()
    const rootFrames = await framesFromCurrentRoot()
    // 诊断:两条取帧路径分别返回多少 —— 若 rootFrames 明显多于 frames,
    // 说明 getNodesWithType 拿到的是全局缓存列表,过滤后把第二页的帧全滤掉了。
    lines.push(
      `  ${pageName} · readableFrames=${frames.length} · 从当前根递归=${rootFrames.length}`
    )
    let changed = 0
    let noLayout = 0
    let skipped = 0

    for (const frame of rootFrames) {
      if (changed >= 3) break
      if (frame.layout === null) {
        noLayout++
        continue
      }

      const before = frame.padding
      try {
        await frame.setAttributes({ padding: "77px" })
      } catch (e) {
        lines.push(`  ${pageName} · ${adapterNodeName(frame)}  写入抛错: ${err(e)}`)
        skipped++
        continue
      }

      // 写完稍等,再读回来确认真的改了 —— 排除「写入假成功」和「写后被还原」
      await new Promise(resolve => setTimeout(resolve, 150))
      const after = (await framer.getNode(frame.id)) as typeof frame | null
      if (!after || after.padding === before) {
        lines.push(
          `  ${pageName} · ${adapterNodeName(frame)}  读回无变化(before=${before}, after=${after?.padding ?? "null"})`
        )
        skipped++
        continue
      }

      lines.push(`  ${pageName} · ${adapterNodeName(frame)}  ${before ?? "null"} → ${after.padding}`)
      written.push({ page: pageName, id: frame.id, name: adapterNodeName(frame) })
      changed++
    }
    lines.push(
      `  ${pageName} · 从根递归 ${rootFrames.length} 帧, 无布局 ${noLayout}, 写入成功 ${changed}, 跳过 ${skipped}`
    )
    return changed
  }

  // 只动前两页,够验证「跨页会不会打断」了。
  // 全程包 in withPreservedView —— 跑完(或抛错)都回到用户原来的页面和选中。
  await withPreservedView(async () => {
    for (const page of pages.slice(0, 2)) {
      const arrived = await goToPage(page.id)
      if (!arrived) {
        lines.push(`  ⚠️ 切不到 ${page.name},跳过`)
        continue
      }
      const changed = await touchThisPage(page.name)
      changedPerPage.push({ page: page.name, count: changed })
      totalChanged += changed
    }

    // 写完全部后再逐页读回,验证 77px 还在不在 —— 区分「没改到」和「改完被还原」
    const verify: string[] = []
    for (const page of pages.slice(0, 2)) {
      await goToPage(page.id)
      const mine = written.filter(w => w.page === page.name)
      for (const w of mine) {
        const node = await framer.getNode(w.id)
        const now = node ? (node as FrameNode).padding : null
        verify.push(`  [验证] ${page.name} · ${w.name}  现在是 ${now ?? "null"}`)
      }
    }
    lines.push("", "写后逐页读回验证:")
    lines.push(...verify)
    return
  })

  if (totalChanged === 0) {
    return {
      id,
      question,
      status: "fail",
      answer:
        "一个 Frame 都没改动 —— 前两个页面上找不到开了布局(Stack / Grid)的 Frame。" +
        "padding 只在有布局时才生效,所以没法用它做撤销测试。",
      detail: lines.join("\n"),
    }
  }

  return {
    id,
    question,
    status: "manual",
    answer:
      `已在**前 2 个页面**上共改了 ${totalChanged} 个 Frame 的 padding(都改成 77px,**故意不还原**)。` +
      `现在按 Cmd+Z,数**需要按几次才把这些 77px 全部还原**。`,
    detail: [
      `改动分布: ${changedPerPage.map(p => `${p.page} ${p.count} 个`).join(" · ")}`,
      ...lines,
      "",
      "怎么数:",
      "  每按一次 Cmd+Z,看上面列出的图层 padding 是不是回到原值(0px)。",
      "  **只数「padding 回到原值」的次数** —— 连续按 Cmd+Z 时,中间",
      "  可能夹着「选中/非选中」「切页」这类无关的撤销(探针跑完会还原你的",
      "  选中和页面,这会在撤销栈里留下条目),那些不算。",
      "",
      "判读:",
      "  按 1 次全还原      → 跨页也合并成一步,同步的撤销体验没问题",
      "  按 2 次(每页一次)→ 按页分组,撤销一次只退回一页",
      `  按 ${totalChanged} 次           → 完全没合并,需要单独做「撤销上次同步」功能`,
      "",
      "⚠️ 注意:撤销时画布可能不会自动切回对应页面,",
      "   如果按 Cmd+Z 后当前页没变化,切到另一页看看是不是那边被还原了。",
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P9 — 复制图层后 plugin data 还在吗
// ─────────────────────────────────────────────────────────────

export async function probeP9Mark(): Promise<ProbeResult> {
  const id = "P9a"
  const question = "复制图层后 plugin data 还在吗?(第一步:打标)"
  const denied = missingPermission(id, question, "Node.setPluginData")
  if (denied) return denied

  const selection = await framer.getSelection()
  if (selection.length !== 1) {
    return { id, question, status: "skip", answer: "需要恰好选中 1 个图层" }
  }

  const node = selection[0]
  const stamp = `probe-${node.id}`
  await node.setPluginData(TEST_KEY, stamp)

  return {
    id,
    question,
    status: "manual",
    answer: `已在「${nodeName(node)}」上写入标记。**现在 Cmd+D 复制这个图层,选中副本,再点 P9b。**`,
    detail: `标记内容: ${stamp}\n键: ${TEST_KEY}`,
  }
}

export async function probeP9Check(): Promise<ProbeResult> {
  const id = "P9b"
  const question = "复制图层后 plugin data 还在吗?(第二步:验副本)"

  const selection = await framer.getSelection()
  if (selection.length !== 1) {
    return { id, question, status: "skip", answer: "需要选中复制出来的那个副本" }
  }

  const node = selection[0]
  const data = await node.getPluginData(TEST_KEY)

  if (data === null) {
    return {
      id,
      question,
      status: "pass",
      answer: "❌ 副本上没有 plugin data —— 复制图层会丢绑定。Caliper 必须提供「重新扫描并修复」入口。",
      detail: `节点: ${nodeName(node)} (${node.id})`,
    }
  }

  const isCopy = data !== `probe-${node.id}`
  return {
    id,
    question,
    status: "pass",
    answer: isCopy
      ? "✅ plugin data 被一起复制了。注意:副本带着原节点的标记,索引里会出现重复,需要去重。"
      : "读到的标记就是本节点自己的 —— 你可能选中了原节点而不是副本",
    detail: `节点: ${nodeName(node)} (${node.id})\n读到: ${data}\n本节点应有的标记: probe-${node.id}`,
  }
}

// ─────────────────────────────────────────────────────────────
// 报告
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// P15 — 导出主题变量(给设计文件校准 Foundations 用)
// ─────────────────────────────────────────────────────────────

const FRAMER_COLOR_VARS = [
  "bg",
  "bg-secondary",
  "bg-tertiary",
  "control",
  "control-hover",
  "divider",
  "text",
  "text-secondary",
  "text-tertiary",
  "text-reversed",
  "tint",
  "tint-dark",
  "tint-dimmed",
  "tint-extra-dark",
] as const

/**
 * Framer 插件运行时按 `prefers-color-scheme` 决定 theme,
 * 同时给 `body` 挂 `data-framer-theme` 属性(framer.css 里用它做暗色覆盖)。
 * 用户实测时发现插件主题可以独立于系统切换(系统浅色时插件照样能出深色变量值),
 * 所以两个来源都如实输出,用来对照哪个才是插件实际采信的信号。
 */
function detectTheme(): string {
  const attr = document.body.getAttribute("data-framer-theme")
  return `data-framer-theme=${attr ?? "unset"} · dark-mode=${matchMedia("(prefers-color-scheme: dark)").matches}`
}

export async function probeP15(): Promise<ProbeResult> {
  const id = "P15"
  const question = "Framer 14 个颜色变量在当前主题下的真实 rgb 值"

  // 读某个 CSS 变量的真实计算值。兜底值设成品红 —— 读到品红就说明 Framer 没提供这个变量
  function readVar(name: string): string {
    const probe = document.createElement("span")
    probe.style.display = "none"
    document.body.appendChild(probe)
    probe.style.color = `var(--framer-color-${name}, rgb(255,0,255))`
    const value = getComputedStyle(probe).color
    probe.remove()
    return value
  }

  const lines = FRAMER_COLOR_VARS.map(name => {
    const value = readVar(name)
    const marker = value === "rgb(255, 0, 255)" ? "  ← 未提供" : ""
    return `  ${name.padEnd(18)} ${value}${marker}`
  })

  return {
    id,
    question,
    status: "pass",
    answer: `14 个变量 + 主题来源。检出 ${FRAMER_COLOR_VARS.filter(n => readVar(n) !== "rgb(255, 0, 255)").length}/14 个有效值。`,
    detail: [
      `主题来源: ${detectTheme()}`,
      "",
      ...lines,
      "",
      "用法:浅色一次、深色一次,把两段 JSON/文本都贴回任务书 A0-3。",
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P15-BP — 断点配对可行性
// ─────────────────────────────────────────────────────────────

/**
 * 审计该不该按「响应式签名」而不是「一个值」为聚合单位,取决于一件事:
 * 能不能可靠认出「桌面的这层和手机的那层是同一个图层」。
 *
 * 输出七个数字(任务书 ):
 * 1. 当前页有几个断点节点,各叫什么
 * 2. 每个断点子树下开了布局的 Frame 各有多少个
 * 3. 路径法(从断点根到节点的 child index 链)配对成功/失败
 * 4. 名字法(从断点根到节点的图层名链)配对成功/失败
 * 5. 两种方法结论不一致的组数 —— 最关键
 * 6. node 上有没有现成的跨断点关联字段(枚举属性)
 * 7. 抽 5 组配对样本,列出每断点下的图层名 + padding,供人工核对
 *
 * 只读,不改任何东西。
 */
export async function probeP15BreakpointPairing(): Promise<ProbeResult> {
  const id = "P15-BP"
  const question = "断点配对:路径法 vs 名字法,能否可靠认出跨断点的同一图层?"

  interface BpNode {
    nodeId: string
    name: string
  }
  interface FrameSample {
    id: string
    name: string
    padding: string | null
    /** 从断点根到该节点的 child index 链 */
    path: number[]
    /** 从断点根到该节点的图层名链 */
    names: string[]
  }

  // 从当前页根递归,收集全部布局 Frame 并按所在断点归类。
  // walk 逻辑与审计**共用** core/breakpointPairing.ts 的 walkBreakpointFrames,
  // 不在这里各写一份 —— 这份是 定稿的路径法。
  const root = await framer.getCanvasRoot()
  const { breakpoints: bpNodes, frames } = await walkBreakpointFrames(root.id, {
    getChildren: async nodeId => {
      const kids = await framer.getChildren(nodeId)
      return kids.map(k => ({
        id: k.id,
        name: nodeName(k),
        isBreakpoint: isBreakpoint(k),
        isFrame: (k as FrameNode).padding !== undefined,
        values: {
          padding: (k as FrameNode).padding ?? null,
          gap: (k as FrameNode).gap ?? null,
          borderRadius: (k as FrameNode).borderRadius ?? null,
        },
      }))
    },
  })
  const breakpoints: BpNode[] = bpNodes.map(b => ({ nodeId: b.nodeId, name: b.name }))
  const byBreakpoint = new Map<string, FrameSample[]>() // 断点 nodeId → 该断点子树下的布局 Frame
  for (const f of frames) {
    const samples = byBreakpoint.get(f.bpNodeId) ?? []
    samples.push({
      id: f.id,
      name: f.name,
      padding: f.values.padding ?? null,
      path: f.path,
      names: f.names,
    })
    byBreakpoint.set(f.bpNodeId, samples)
  }

  // 只统计「当前页的断点」:判断标准是这个断点节点可寻址(在当前页)
  const onPageBreakpoints: BpNode[] = []
  for (const bp of breakpoints) {
    try {
      await framer.getNode(bp.nodeId)
      onPageBreakpoints.push(bp)
    } catch {
      // 不在当前页
    }
  }

  if (onPageBreakpoints.length < 2) {
    return {
      id,
      question,
      status: "skip",
      answer: `当前页只有 ${onPageBreakpoints.length} 个断点节点 —— 配对需要 ≥2 个断点。请在至少有两个断点的响应式页面(每个断点下有开了布局的 Frame)上跑。`,
      detail: `断点(当前页可寻址): ${onPageBreakpoints.map(b => b.name).join("、") || "无"}\n全项目断点节点数: ${breakpoints.length}`,
    }
  }

  // 只取当前页断点对应的子树样本(避免把别页同名断点混进来)
  const usable = new Map<string, FrameSample[]>()
  for (const bp of onPageBreakpoints) {
    usable.set(bp.nodeId, byBreakpoint.get(bp.nodeId) ?? [])
  }

  // 配对:把一个 breakpoint 下每个 frame 的 key(路径链 / 名字链)抽出来,
  // 统计「出现在 ≥2 个断点子树里」的 key —— 那才算配成了一组。
  // `failed` 统计的是**帧数**不是 key 数 —— 之前每个 key 只记一个 frame,
  // 「222 个帧塌成 81 个 key」被误读成「只有 81 个没配上」。现在整组没配上的帧全记上,
  // 于是「覆盖 M 帧 + 剩 K 帧 = 总帧数」才对得上。
  function pairBy(
    keyOf: (f: FrameSample) => string
  ): { pairs: { key: string; frames: { bp: string; f: FrameSample }[] }[]; failed: FrameSample[] } {
    const index = new Map<string, { bp: string; f: FrameSample }[]>()
    for (const [bpId, samples] of usable) {
      for (const f of samples) {
        const key = keyOf(f)
        if (!index.has(key)) index.set(key, [])
        index.get(key)!.push({ bp: bpId, f })
      }
    }
    const pairs = []
    const failed: FrameSample[] = []
    for (const [key, frames] of index) {
      const distinctBps = new Set(frames.map(x => x.bp))
      if (distinctBps.size >= 2) pairs.push({ key, frames })
      else failed.push(...frames.map(x => x.f))
    }
    return { pairs, failed }
  }

  const pathKey = (f: FrameSample) => f.path.join("/")
  const nameKey = (f: FrameSample) => f.names.join(" › ")

  const pathPairs = pairBy(pathKey)
  const namePairs = pairBy(nameKey)

  // 两种方法结论不一致:同一个 frame,路径法配对但名字法没配对(或反之)
  const pathKeys = new Set(pathPairs.pairs.map(p => p.key))
  const nameKeys = new Set(namePairs.pairs.map(p => p.key))
  let disagreement = 0
  const disagreementSamples: string[] = []
  for (const [bpId, samples] of usable) {
    for (const f of samples) {
      const inPath = pathKeys.has(pathKey(f))
      const inName = nameKeys.has(nameKey(f))
      if (inPath !== inName) {
        disagreement++
        if (disagreementSamples.length < 8) {
          disagreementSamples.push(
            `  [${bpId.slice(0, 8)}…] ${f.name}  path=${pathKey(f)}  name=${nameKey(f)}  ` +
              `${inPath ? "路径配成" : "路径没配成"} / ${inName ? "名字配成" : "名字没配成"}`
          )
        }
      }
    }
  }

  // #6 —— 枚举一个 node 的属性,看有没有现成的跨断点关联字段
  const someBp = (await framer.getNode(onPageBreakpoints[0].nodeId)) as FrameNode
  const enumerable: string[] = []
  for (const key of Object.keys(someBp)) {
    try {
      const v = (someBp as unknown as Record<string, unknown>)[key]
      const type = typeof v
      if (type === "string" || type === "number" || type === "boolean" || v === null) {
        enumerable.push(`${key} = ${JSON.stringify(v)}`)
      } else {
        enumerable.push(`${key}: ${type}`)
      }
    } catch {
      /* 读不到就算了 */
    }
  }

  // 样本 —— 抽前 5 组,列出每断点下的图层名 + padding
  const samples: string[] = []
  for (const pair of pathPairs.pairs.slice(0, 5)) {
    samples.push(
      `组 "${pair.key}":\n` +
        pair.frames
          .map(x => `  ${x.bp.slice(0, 8)}… ${x.f.name}  padding=${x.f.padding}`)
          .join("\n")
    )
  }

  const bpCounts = onPageBreakpoints.map(bp => {
    const n = usable.get(bp.nodeId)?.length ?? 0
    return `  ${bp.name}: ${n} 个布局 Frame`
  })

  const totalFrames = [...usable.values()].reduce((a, l) => a + l.length, 0)

  // 三个数字口径 —— 配成 N 组 / 覆盖 M 帧 / 剩 K 帧没配上,
  // 校验 M + K = 总帧数 要能对上(对不上就是探针还有 bug)。
  const pathCovered = totalFrames - pathPairs.failed.length
  const nameCovered = totalFrames - namePairs.failed.length

  return {
    id,
    question,
    status: "pass",
    answer:
      `路径法: 配成 ${pathPairs.pairs.length} 组 · 覆盖 ${pathCovered} 帧 · 剩 ${pathPairs.failed.length} 帧没配上 (${pathCovered} + ${pathPairs.failed.length} = ${totalFrames} 总帧数);` +
      `名字法: 配成 ${namePairs.pairs.length} 组 · 覆盖 ${nameCovered} 帧 · 剩 ${namePairs.failed.length} 帧没配上 (${nameCovered} + ${namePairs.failed.length} = ${totalFrames});` +
      `两种方法结论不一致 ${disagreement} 处。` +
      (disagreement === 0 && (pathPairs.pairs.length > 0 || namePairs.pairs.length > 0)
        ? "高度一致 —— 断点配对可行,方向看 。"
        : "两种方法大量不一致或都没配上 —— 不做跨断点配对,审计维持单断点,判读见任务书 。"),
    detail: [
      `断点节点(当前页): ${onPageBreakpoints.length} 个`,
      ...bpCounts,
      `布局 Frame 总数: ${totalFrames}`,
      "",
      `路径法: 配成 ${pathPairs.pairs.length} 组 · 覆盖 ${pathCovered} 帧 · 没配上 ${pathPairs.failed.length} 帧`,
      `名字法: 配成 ${namePairs.pairs.length} 组 · 覆盖 ${nameCovered} 帧 · 没配上 ${namePairs.failed.length} 帧`,
      `两种方法不一致: ${disagreement} 处`,
      ...(disagreementSamples.length > 0 ? ["不一致样本:", ...disagreementSamples] : []),
      "",
      "#6 跨断点关联字段(枚举首个断点节点属性,截断到 60 项):",
      ...enumerable.slice(0, 60),
      "",
      "配对样本(前 5 组,路径法):",
      samples.length > 0 ? samples.join("\n") : "(无配对样本)",
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P16-REPLICA — Framer 原生跨断点配对字段
// ─────────────────────────────────────────────────────────────

/**
 * 调研方指出 Framer 可能原生就有跨断点配对(originalId / isReplica),
 * 而我们二十多轮零使用、自己写了一套路径法。如果成立,
 * 的跨断点绑定方案要整个重写 —— 这个探针回答「成立吗」。
 *
 * 输出四组数 + 与 pairByPath 的交叉比对三个计数:
 * 1. 非主断点图层里,isReplica === true 且 originalId 非空的有多少
 * 2. 拿 originalId 去 getNode(),拿到的是不是主断点里的对应图层(名字 / 路径对上)
 * 3. 只存在于一个断点的图层,originalId 应为 null(实际 null 的有多少)
 * 4. 主断点里的图层,isReplica 应为 false(实际 false 的有多少)
 * 5. 与路径法(pairByPath)逐对比对:一致 / 不一致 / 只有一方有
 *
 * 三条纪律:
 * 1. 只读,不写画布
 * 2. DEV 门控(ProbePanel 整棵 import.meta.env.DEV,生产构建零命中)
 * 3. 0 命中先怀疑探针本身 —— 附「探针自检」段:getNode 可读、
 * 枚举属性里能看到 originalId / isReplica 键,才允许下「API 没用」的结论
 */
export async function probeP16Replica(): Promise<ProbeResult> {
  const id = "P16-REPLICA"
  const question = "Framer 原生跨断点配对字段 originalId / isReplica 是否可用?"

  interface FrameMeta {
    id: string
    name: string
    bpId: string
    bpName: string
    path: number[]
    originalId: string | null
    isReplica: unknown
    readErr: string
  }

  const root = await framer.getCanvasRoot()
  const { breakpoints: bpNodes, frames } = await walkBreakpointFrames(root.id, {
    getChildren: async nodeId => {
      const kids = await framer.getChildren(nodeId)
      return kids.map(k => ({
        id: k.id,
        name: nodeName(k),
        isBreakpoint: isBreakpoint(k),
        isFrame: (k as FrameNode).padding !== undefined,
        values: {
          padding: (k as FrameNode).padding ?? null,
          gap: (k as FrameNode).gap ?? null,
          borderRadius: (k as FrameNode).borderRadius ?? null,
        },
      }))
    },
  })

  const byBreakpoint = new Map<string, typeof frames>()
  for (const f of frames) {
    const list = byBreakpoint.get(f.bpNodeId) ?? []
    list.push(f)
    byBreakpoint.set(f.bpNodeId, list)
  }

  // 当前页可寻址的断点 + 谁是主断点
  const onPageBps: { nodeId: string; name: string; isPrimary: boolean }[] = []
  for (const bp of bpNodes) {
    try {
      const n = await framer.getNode(bp.nodeId)
      onPageBps.push({
        nodeId: bp.nodeId,
        name: bp.name,
        isPrimary: (n as FrameNode).isPrimaryBreakpoint === true,
      })
    } catch {
      // 不在当前页
    }
  }

  const primary = onPageBps.find(b => b.isPrimary)
  if (onPageBps.length < 2 || !primary) {
    return {
      id,
      question,
      status: "skip",
      answer: `需要 ≥2 个断点且至少一个主断点。当前页可寻址断点 ${onPageBps.length} 个` +
        `${primary ? "" : "(无主断点)"}。请在有响应式页面的项目上跑。`,
      detail: onPageBps.map(b => `  ${b.isPrimary ? "★" : " "} ${b.name}`).join("\n") || "(无)",
    }
  }

  const usable = new Map<string, typeof frames>()
  for (const bp of onPageBps) usable.set(bp.nodeId, byBreakpoint.get(bp.nodeId) ?? [])

  // 逐帧读 originalId / isReplica(只读)
  const metaList: FrameMeta[] = []
  for (const [bpId, list] of usable) {
    const bpName = onPageBps.find(b => b.nodeId === bpId)?.name ?? bpId
    for (const f of list) {
      let originalId: string | null = null
      let isReplica: unknown = null
      let readErr = ""
      try {
        const node = await framer.getNode(f.id)
        if (node) {
          const rec = node as unknown as Record<string, unknown>
          originalId =
            typeof rec.originalId === "string" && rec.originalId !== ""
              ? rec.originalId
              : null
          isReplica = rec.isReplica
        } else {
          readErr = "getNode 返回 null"
        }
      } catch (e) {
        readErr = err(e)
      }
      metaList.push({
        id: f.id,
        name: f.name,
        bpId,
        bpName,
        path: f.path,
        originalId,
        isReplica,
        readErr,
      })
    }
  }

  const nonPrimary = metaList.filter(m => m.bpId !== primary.nodeId)
  const primaryLayers = metaList.filter(m => m.bpId === primary.nodeId)
  const readOk = nonPrimary.filter(m => m.readErr === "")

  // #1 —— 非主断点里带完整 replica 标记的
  const marked = readOk.filter(m => m.isReplica === true && m.originalId !== null)

  // #2 —— originalId → getNode,核对名字 / 路径
  const pathFromBreakpoint = async (
    nodeId: string,
    bpId: string
  ): Promise<number[] | null> => {
    const chain: number[] = []
    let cur = await framer.getNode(nodeId)
    while (cur && cur.id !== bpId) {
      const parent = await framer.getParent(cur.id)
      if (!parent) return null
      const kids = await framer.getChildren(parent.id)
      const idx = kids.findIndex(k => k.id === cur!.id)
      if (idx < 0) return null
      chain.unshift(idx)
      cur = parent
    }
    return cur?.id === bpId ? chain : null
  }

  let nameMatch = 0
  let pathMatch = 0
  const originalSamples: string[] = []
  for (const m of marked.slice(0, 30)) {
    try {
      const original = await framer.getNode(m.originalId!)
      const nameOk = original !== null && nodeName(original) === m.name
      const path = original ? await pathFromBreakpoint(original.id, primary.nodeId) : null
      const pathOk = path !== null && path.join("/") === m.path.join("/")
      if (nameOk) nameMatch++
      if (pathOk) pathMatch++
      originalSamples.push(
        `  ${m.name} (${m.bpName}) → originalId ${m.originalId!.slice(0, 12)}… ` +
          `getNode: ${original ? nodeName(original) : "null"} · 名字${nameOk ? "对上" : "对不上"} · 路径${pathOk ? "对上" : "对不上"}`
      )
    } catch (e) {
      originalSamples.push(`  ${m.name}: getNode(originalId) 抛错 ${err(e)}`)
    }
  }

  // #3 —— 只出现在一个断点的图层,originalId 应为 null
  const { pairs, singles } = pairByPath(frames)
  const singleIds = new Set(singles.map(f => f.id))
  const singleLayers = metaList.filter(m => singleIds.has(m.id))
  const singleOriginalNull = singleLayers.filter(m => m.originalId === null).length

  // #4 —— 主断点图层 isReplica 应为 false
  const primaryReplicaFalse = primaryLayers.filter(m => m.isReplica === false).length

  // 探针自检:0 命中时能证明「探针本身没写错」
  const selfCheck: string[] = []
  const sample = readOk[0] ?? nonPrimary[0]
  if (sample) {
    try {
      const node = await framer.getNode(sample.id)
      if (node) {
        const rec = node as unknown as Record<string, unknown>
        selfCheck.push(
          `  样本 ${nodeName(node)} (${sample.bpName}):` +
            ` 对象上有 originalId 键=${"originalId" in rec},值=${fmt(rec.originalId)};` +
            ` isReplica 键=${"isReplica" in rec},值=${fmt(rec.isReplica)};` +
            ` getNode 返回名=${nodeName(node)}(证明读路径通)`
        )
      } else {
        selfCheck.push(`  样本 ${sample.name}: getNode 返回 null`)
      }
    } catch (e) {
      selfCheck.push(`  样本读取失败: ${err(e)}`)
    }
  } else {
    selfCheck.push("  当前页断点子树里没有任何可读的布局 Frame")
  }

  // #5 —— 与路径法逐对比对
  const pathGroups: Set<string>[] = [...pairs.entries()].map(
    ([, list]) => new Set(list.map(f => f.id))
  )
  const byOriginal = new Map<string, FrameMeta[]>()
  for (const m of metaList) {
    if (m.originalId !== null) {
      const arr = byOriginal.get(m.originalId) ?? []
      arr.push(m)
      byOriginal.set(m.originalId, arr)
    }
  }
  const replicaGroups: Set<string>[] = [...byOriginal.entries()].map(
    ([origId, replicas]) => new Set([origId, ...replicas.map(r => r.id)])
  )
  const pairedIds = new Set<string>([
    ...[...pathGroups].flatMap(g => [...g]),
    ...[...replicaGroups].flatMap(g => [...g]),
  ])
  const inPair = (id: string, groups: Set<string>[]) => groups.some(g => g.has(id))
  let crossAgree = 0
  let crossDisagree = 0
  let crossOnlyOne = 0
  const ids = [...pairedIds]
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]
      const b = ids[j]
      const aPath = inPair(a, pathGroups)
      const bPath = inPair(b, pathGroups)
      const aRepl = inPair(a, replicaGroups)
      const bRepl = inPair(b, replicaGroups)
      if (!aPath && !bPath && !aRepl && !bRepl) continue
      const samePath = pathGroups.some(g => g.has(a) && g.has(b))
      const sameRepl = replicaGroups.some(g => g.has(a) && g.has(b))
      if (aPath && bPath && aRepl && bRepl) {
        if (samePath === sameRepl) crossAgree++
        else crossDisagree++
      } else {
        crossOnlyOne++
      }
    }
  }

  const zeroHits = marked.length === 0
  return {
    id,
    question,
    status: zeroHits ? "manual" : "pass",
    answer:
      `① 非主断点带完整 replica 标记(isReplica=true + originalId 非空): ${marked.length} / ${readOk.length} 个可读图层` +
      `\n② originalId → getNode:名字对上 ${nameMatch} 个 · 路径对上 ${pathMatch} 个(抽前 30)` +
      `\n③ 单断点图层 originalId 应为 null:${singleOriginalNull} / ${singleLayers.length} 个为 null` +
      `\n④ 主断点图层 isReplica 应为 false:${primaryReplicaFalse} / ${primaryLayers.length} 个为 false` +
      `\n⑤ 与路径法逐对比对:一致 ${crossAgree} · 不一致 ${crossDisagree} · 只有一方有 ${crossOnlyOne}` +
      (zeroHits
        ? "\n⚠️ 0 命中 —— 按纪律先排除探针自身(见 detail「探针自检」),再谈 API 有没有用"
        : ""),
    detail: [
      `主断点: ${primary.name} · 断点(当前页): ${onPageBps.map(b => `${b.isPrimary ? "★" : ""}${b.name}`).join("、")}`,
      `布局 Frame 总数: ${frames.length}(非主断点 ${nonPrimary.length} · 主断点 ${primaryLayers.length})`,
      "",
      "① replica 标记命中(前 15):",
      ...(marked.length > 0
        ? marked.slice(0, 15).map(m => `  ${m.name} (${m.bpName}) · originalId=${m.originalId!.slice(0, 12)}…`)
        : ["  (0 命中)"]),
      "",
      "② originalId 核对样本(前 10):",
      ...(originalSamples.length > 0 ? originalSamples.slice(0, 10) : ["  (无 originalId 可核对)"]),
      "",
      "探针自检(0 命中时必须先看这一段):",
      ...selfCheck,
      "",
      `路径法配成 ${pairs.size} 组 · 单断点图层 ${singles.length} 个`,
      `replica 法配成 ${replicaGroups.length} 组`,
    ].join("\n"),
  }
}

// ─────────────────────────────────────────────────────────────
// P17 — 面板宿主的页面上下文 vs pending 实例所在页
// ─────────────────────────────────────────────────────────────

/**
 * 真机排查辅助:同一个项目里,插件面板的 `getCanvasRoot()`、pending 实例所在的页面树、
 * 以及 `getNode` / plugin data 的可读性可能不一致。这个探针把四件事一次记下来:
 *
 * · 面板宿主当前 canvas root 的 path;
 * · 两本账里 pending 的 nodeId(它指向哪个页面);
 * · 当前页直接 `getNode` / 读 `caliper.bindings` / `caliper.controls` 的结果;
 * · 切到实例所在页后再读一次的结果(跑完 `withPreservedView` 回原位)。
 *
 * 只读画布内容;唯一副作用是切页,和 Sync site 一样会短暂跳动。它不判断该不该合流,
 * 只把「面板宿主看到什么」与「agent session 看到什么」分开记录,避免把宿主限制写成产品失败。
 */
export async function probeP17HostPageContext(): Promise<ProbeResult> {
  const id = "P17"
  const question = "面板宿主的当前页是哪个？pending 实例在哪个页？plugin data 在哪一页可读？"
  const MAX_NODES_PER_PAGE = 2500
  const PAGE_TIME_BUDGET_MS = 15000

  const root = await framer.getCanvasRoot()
  const rootPath =
    "path" in root && typeof (root as { path?: unknown }).path === "string"
      ? (root as { path: string }).path
      : adapterNodeName(root)

  const pages = await framer.getNodesWithType("WebPageNode")
  const pagePathOf = (page: { path?: string | null }) => page.path ?? "(unknown path)"
  const pageRows = pages.map(page => `${pagePathOf(page)} (${page.id})`)

  let pending: { nodeId: string; property: string; slot: string }[] = []
  let indexError: string | null = null
  try {
    const [fixed, control] = await Promise.all([readBindingIndex(), readControlIndex()])
    pending = [...(fixed.pending ?? []), ...(control.pending ?? [])].map(entry => ({
      nodeId: entry.nodeId,
      property: entry.property,
      slot: entry.slot,
    }))
  } catch (error) {
    indexError = err(error)
  }

  const countByNode = new Map<string, number>()
  for (const entry of pending) countByNode.set(entry.nodeId, (countByNode.get(entry.nodeId) ?? 0) + 1)
  const nodeIds = [...countByNode.keys()]
  const targets = new Set(nodeIds)

  const pageOf = new Map<string, { id: string; path: string }>()
  for (const page of pages) {
    if (nodeIds.every(nodeId => pageOf.has(nodeId))) break
    const started = performance.now()
    let frontier: AnyNode[] = []
    try {
      frontier = await page.getChildren()
    } catch {
      continue
    }
    const remember = (node: AnyNode) => {
      if (targets.has(node.id)) pageOf.set(node.id, { id: page.id, path: pagePathOf(page) })
    }
    frontier.forEach(remember)
    let visited = frontier.length
    while (
      frontier.length > 0 &&
      visited < MAX_NODES_PER_PAGE &&
      performance.now() - started < PAGE_TIME_BUDGET_MS
    ) {
      const pack = frontier
      frontier = []
      const childrenLists = await Promise.all(
        pack.map(node => node.getChildren().catch(() => [] as AnyNode[]))
      )
      for (const children of childrenLists) {
        visited += children.length
        for (const child of children) {
          remember(child)
          frontier.push(child)
        }
      }
    }
  }

  interface ReadRow {
    nodeId: string
    pagePath: string | null
    getNode: string | null
    bindings: number | null
    controls: string[] | null
    controlsUnreadable: boolean
    rawBindings: string | null
    rawControls: string | null
    error: string | null
  }

  const readAt = async (nodeId: string, pagePath: string | null): Promise<ReadRow> => {
    const row: ReadRow = {
      nodeId,
      pagePath,
      getNode: null,
      bindings: null,
      controls: null,
      controlsUnreadable: false,
      rawBindings: null,
      rawControls: null,
      error: null,
    }
    try {
      const node = await framer.getNode(nodeId)
      if (!node) {
        row.error = "getNode returned null"
        return row
      }
      row.getNode = `${adapterNodeName(node)} [${node.__class}]`
      for (const key of ["caliper.bindings", "caliper.controls"] as const) {
        try {
          const raw = await node.getPluginData(key)
          if (key === "caliper.bindings") row.rawBindings = raw === null ? "(none)" : `${raw.length}B`
          else row.rawControls = raw === null ? "(none)" : `${raw.length}B`
        } catch (error) {
          if (key === "caliper.bindings") row.rawBindings = `ERROR ${err(error)}`
          else row.rawControls = `ERROR ${err(error)}`
        }
      }
      try {
        const data = await readNodeData(node)
        row.bindings = data.bindings.length
        row.controls = (data.controls ?? []).map(control => control.controlKey)
        row.controlsUnreadable = data.controlsUnreadable === true
      } catch (error) {
        row.error = `readNodeData failed: ${err(error)}`
      }
    } catch (error) {
      row.error = `getNode threw: ${err(error)}`
    }
    return row
  }

  const currentRows = await Promise.all(nodeIds.map(nodeId => readAt(nodeId, null)))
  const offPageIds = nodeIds.filter(nodeId => {
    const page = pageOf.get(nodeId)
    return page !== undefined && page.id !== root.id
  })

  const afterNavigateRows: ReadRow[] = []
  if (offPageIds.length > 0) {
    await withPreservedView(async () => {
      const byPage = new Map<string, { path: string; ids: string[] }>()
      for (const nodeId of offPageIds) {
        const page = pageOf.get(nodeId)
        if (!page) continue
        const group = byPage.get(page.id) ?? { path: pagePathOf(page), ids: [] }
        group.ids.push(nodeId)
        byPage.set(page.id, group)
      }
      for (const [pageId, group] of byPage) {
        const switched = await goToPage(pageId)
        for (const nodeId of group.ids) {
          afterNavigateRows.push(await readAt(nodeId, group.path))
        }
        if (!switched) {
          for (const nodeId of group.ids) {
            const row = afterNavigateRows.find(candidate => candidate.nodeId === nodeId)
            if (row) row.error = `goToPage(${group.path}) timed out; ${row.error ?? "read not attempted"}`
          }
        }
      }
    })
  }

  const allRows = [...currentRows, ...afterNavigateRows]
  const readable = allRows.filter(row => row.error === null && row.getNode !== null)
  const missingPage = nodeIds.filter(nodeId => !pageOf.has(nodeId))
  const offPageCurrent = currentRows.filter(row => {
    const page = pageOf.get(row.nodeId)
    return page !== undefined && page.id !== root.id
  })

  return {
    id,
    question,
    status: indexError ? "fail" : "manual",
    answer:
      indexError
        ? `读账本失败，无法比较：${indexError}`
        : nodeIds.length === 0
          ? `面板宿主当前页 ${rootPath}；两本账没有 pending。`
          : `面板宿主当前页 ${rootPath}；pending 指向 ${nodeIds.length} 个节点，` +
            `${offPageCurrent.length} 个不在当前页；切换到实例所在页后 ` +
            `${readable.filter(row => row.pagePath !== null).length}/${offPageIds.length} 个可读。`,
    detail: [
      `面板宿主 canvas root: ${rootPath} (${root.id})`,
      `项目页面: ${pageRows.join(" · ") || "(无)"}`,
      indexError ? `读账本失败: ${indexError}` : `pending 条目: ${pending.length}`,
      "",
      "pending 节点 → 页面:",
      ...(nodeIds.length === 0
        ? ["  (无)"]
        : nodeIds.map(nodeId => {
            const page = pageOf.get(nodeId)
            return `  ${nodeId} × ${countByNode.get(nodeId)} → ${page ? page.path : "(页面树里找不到)"}`
          })),
      "",
      "当前页直接读:",
      ...currentRows.map(row =>
        `  ${row.nodeId} · ${row.getNode ?? "getNode=null"} · bindings=${row.rawBindings ?? "?"} · controls=${
          row.rawControls ?? "?"
        }${row.error ? ` · ${row.error}` : ""}`
      ),
      "",
      "切到实例所在页后读:",
      ...(afterNavigateRows.length === 0
        ? ["  (没有跨页节点，或页面树里找不到)"]
        : afterNavigateRows.map(
            row =>
              `  ${row.nodeId} @ ${row.pagePath} · ${row.getNode ?? "getNode=null"} · bindings=${
                row.rawBindings ?? "?"
              } · controls=${row.rawControls ?? "?"}${row.controlsUnreadable ? " · controls 不可解码" : ""}${
                row.error ? ` · ${row.error}` : ""
              }`
          )),
      "",
      missingPage.length > 0
        ? `⚠️ 有 ${missingPage.length} 个 pending 节点不在这 6 个页面的树里：${missingPage.join("、")}（可能在组件定义或全局缓存里）。`
        : "所有 pending 节点都能在页面树里定位。",
      offPageIds.length > 0
        ? "结论：面板宿主与 pending 实例不在同一页。合流必须切到实例所在页，或保留 pending 并提示用户切页；不能在当前页假装成功。"
        : "结论：pending 实例都在面板宿主当前页；此时若仍不合流，问题不在页面上下文。",
    ].join("\n"),
  }
}

export function toMarkdown(results: ProbeResult[]): string {
  const icon = (s: ProbeStatus) =>
    s === "pass" ? "✅" : s === "fail" ? "❌" : s === "manual" ? "🖐" : "⏭"

  const body = results
    .map(r =>
      [
        `### ${r.id} ${icon(r.status)} ${r.question}`,
        "",
        r.answer,
        r.detail ? "\n```\n" + r.detail + "\n```" : "",
      ].join("\n")
    )
    .join("\n\n")

  return `# Caliper Phase 0 探针报告\n\n${body}\n`
}

export const READ_ONLY_PROBES = [probeP3, probeP4, probeP8] as const

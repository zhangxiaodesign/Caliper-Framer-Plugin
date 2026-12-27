/**
 * 第 3c 期:绑定命令用的 Framer 脚本 —— 生成字符串 + 解析输出。
 *
 * 两条通道:
 * · 只读:枚举当前页 Frame 的配对字段(originalId / isReplica / isBreakpoint);
 * · 写画布:一次 exec 里「读 → 比对 → 写 → 读回」,一批全做,失败只报告不重写。
 *
 * 写画布遵守 3b 的规则:
 * 比对期望值,现状不同就跳过这个节点;写后读回,不一致如实报告。
 */

import { CliError } from "./errors.ts"

export const PAIRING_MARKER = "CALIPER_PAIRING:"
export const CANVAS_MARKER = "CALIPER_CANVAS:"

export interface PairDescriptor {
  id: string
  originalId: string | null
  isReplica: boolean
  isBreakpoint: boolean
}

/**
 * 枚举可寻址 Frame 的配对字段。
 *
 * 只读元数据,不读 plugin data —— 和面板 adapters/framerAdapter.describePairingNodes
 * 同一套字段;配对规则本身在 core/breakpointOriginalPairing.ts,这里不重算。
 *
 * 第 4a 期(规格 ):`getNodesWithType` 是全局列表,组件变体和页面模板里的
 * 图层通常也在里面。若目标节点不在列表里(组件定义里的图层只在组件内部可寻址),
 * 再从目标往上找到最顶层祖先,把它整棵子树补进来 —— 组件各变体是兄弟节点,
 * 模板各断点副本是子孙节点,都因此能进配对。
 */
export function buildPairingScript(focusNodeId: string | null = null): string {
  return `function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
const out = { nodes: [], errors: [] }
const seen = {}
function push(frame) {
  try {
    const rec = frame
    const id = rec.id
    if (typeof id !== "string" || id.length === 0 || seen[id]) return
    seen[id] = true
    out.nodes.push({
      id: id,
      originalId: typeof rec.originalId === "string" && rec.originalId !== "" ? rec.originalId : null,
      isReplica: rec.isReplica === true,
      isBreakpoint: rec.isBreakpoint === true,
    })
  } catch (e) {
    out.errors.push({ id: frame && frame.id ? frame.id : "", message: describeError(e) })
  }
}
async function walk(nodeId, depth) {
  if (depth > 100) return
  let kids = []
  try {
    kids = await framer.getChildren(nodeId)
  } catch (e) {
    return
  }
  for (const kid of kids) {
    push(kid)
    await walk(kid.id, depth + 1)
  }
}
try {
  const frames = await framer.getNodesWithType("FrameNode")
  for (const frame of frames) push(frame)
} catch (e) {
  out.errors.push({ id: "", message: describeError(e) })
}
const focusId = ${JSON.stringify(focusNodeId)}
if (focusId && !seen[focusId]) {
  const chain = []
  let currentId = focusId
  for (let depth = 0; depth < 100 && currentId; depth++) {
    let node = null
    try {
      node = await framer.getNode(currentId)
    } catch (e) {
      break
    }
    if (!node) break
    chain.push({ id: node.id, node: node })
    let parent = null
    try {
      parent = await framer.getParent(currentId)
    } catch (e) {
      break
    }
    if (!parent) break
    currentId = parent.id
  }
  for (let index = chain.length - 1; index >= 0; index--) {
    push(chain[index].node)
    await walk(chain[index].id, 0)
  }
}
console.log(${JSON.stringify(PAIRING_MARKER)} + JSON.stringify(out))
`
}

export interface CanvasWritePlanItem {
  nodeId: string
  property: string
  /** grid 专用:写哪一个分量(其余属性整条写) */
  slot?: string
  /** 计划时看到的原值;现状不同就跳过这个节点(不覆盖人刚改的) */
  expected: string | null
  /** 要写成的整串 */
  next: string
  /**
   * sticky 副本专用:同一逻辑图层的主图层 id。主图层自己不设。
   *
   * 副本没写自己的值时会继承主图层,主图层本批刚写成的新值会出现在副本上 ——
   * 那个值也算「没人改过」,照写(显式落成副本自己的覆盖值)。
   */
  mainNodeId?: string | null
}

export interface CanvasWriteScriptInput {
  items: readonly CanvasWritePlanItem[]
  waitMs?: number
  attempts?: number
}

export interface CanvasWriteItemResult {
  nodeId: string
  property: string
  /** grid 专用:写的是哪一个分量 */
  slot?: string
  /**
   * framer-variable = 这个属性绑着 Framer 自己的变量,没写(不算失败);
   * written = sticky 显式写成功(现值已等于目标也写了一次),算成功。
   */
  status: "ok" | "written" | "conflict" | "readback-mismatch" | "missing" | "error" | "framer-variable"
  current: string | null
  readback: string | null
  detail: string | null
}

/**
 * 一次 exec 写完整批画布值。
 *
 * `expected` 是计划时的原值 —— 读到的不是它就不写(人可能刚改过)。
 *
 * sticky 多两种现值允许:副本会继承主图层的值,主图层本批刚写成的新值出现在副本上
 * 也算「没人改过」,照写(显式落成副本自己的覆盖值);主图层自己只认 `expected`,
 * 它一旦 conflict,同组副本一律不写,免得把主图层的新值当成继承值写下去。
 * sticky 现值已经等于目标也显式写一次(副本没有自己的值就还会跟着主图层变)。
 *
 * 读回比对允许等几秒,连接断开不代表没写成。
 */
export function buildCanvasWriteScript(input: CanvasWriteScriptInput): string {
  const items = JSON.stringify(input.items)
  const waitMs = input.waitMs ?? 2000
  const attempts = input.attempts ?? 3
  return `const items = ${items}
const waitMs = ${waitMs}
const attempts = ${attempts}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
function gridField(slot) {
  if (slot === "columns") return "gridColumnCount"
  if (slot === "columnWidth") return "gridColumnWidth"
  if (slot === "columnMinWidth") return "gridColumnMinWidth"
  if (slot === "rowHeight") return "gridRowHeight"
  return null
}
function readProperty(node, property, slot) {
  if (property === "grid") {
    const field = gridField(slot)
    if (field === null) return null
    const value = node[field]
    if (value === "auto-fill") return "auto-fill"
    return typeof value === "number" && isFinite(value) ? String(value) : null
  }
  if (property === "padding") return node.padding === undefined ? null : node.padding
  if (property === "gap") return node.gap === undefined ? null : node.gap
  if (property === "borderRadius") return node.borderRadius === undefined ? null : node.borderRadius
  if (property === "sticky") {
    if (node.position === "sticky") {
      return typeof node.top === "string" && node.top.trim() !== "" ? node.top : "0px"
    }
    return node.position === "relative" ? "off" : null
  }
  if (property === "size") return normalizeSize(node[slot])
  if (property === "anchor") return normalizeAnchor(node[slot])
  return null
}
/** 画布锚点值 → 规范值;只认 px(和 src/core/anchor.ts 同一口径) */
function normalizeAnchor(value) {
  if (value === null || value === undefined) return null
  if (typeof value === "number") return isFinite(value) ? String(value) + "px" : null
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (trimmed === "") return null
  const match = /^(-?(?:\\d+\\.?\\d*|\\.\\d+))(px)?$/.exec(trimmed)
  if (match === null) return trimmed
  return String(Number(match[1])) + "px"
}
/** 画布尺寸值 → 规范值;和 src/core/size.ts 的 normalizeSizeCanvasValue 同一口径 */
function normalizeSize(value) {
  if (value === null || value === undefined) return null
  if (typeof value === "number") return String(value) + "px"
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (trimmed === "") return null
  if (trimmed === "auto" || trimmed === "fit-content") return "fit-content"
  return trimmed
}
function isReference(value) {
  return typeof value === "object" && value !== null && value.type === "reference"
}
function keyOf(item) {
  return item.nodeId + "|" + item.property + "|" + (item.slot || "")
}
const results = []
// 本批写入成功的项 —— 副本只有在这之后读到的值才可能来自主图层的继承
const writtenKeys = []
function result(nodeId, property, status, current, readback, detail, slot) {
  results.push({ nodeId: nodeId, property: property, slot: slot || null, status: status, current: current, readback: readback, detail: detail })
}
for (const item of items) {
  try {
    const node = await framer.getNode(item.nodeId)
    if (!node) {
      result(item.nodeId, item.property, "missing", null, null, "node does not exist")
      continue
    }
    const current = readProperty(node, item.property, item.slot)
    // Framer 自己的变量绑定:不写、不算失败
    const boundToFramerVariable =
      item.property === "sticky"
        ? (isReference(node.top) || isReference(node.position))
        : item.property === "grid"
          ? isReference(node[gridField(item.slot)])
          : item.property === "anchor"
            ? isReference(node[item.slot])
            : isReference(current)
    if (boundToFramerVariable) {
      result(item.nodeId, item.property, "framer-variable", null, null, "bound to a Framer variable", item.slot)
      continue
    }
    if (
      item.property === "sticky" ||
      item.property === "grid" ||
      item.property === "size" ||
      item.property === "borderRadius" ||
      item.property === "anchor"
    ) {
      // grid 列数的现值是 "auto-fill":不是数字,按冲突处理,不写(BRIEF A)
      if (item.property === "grid" && item.slot === "columns" && current !== null && (current === "auto-fill" || !isFinite(Number(current)))) {
        result(item.nodeId, item.property, "conflict", current, null, "the canvas column count is " + current + ", not a number, so nothing was written", item.slot)
        continue
      }
      // size / anchor:expected / next 里的 "off" 是哨兵(size = 不限制,anchor = 恢复继承),
      // 画布读回 / 写入都是 null
      const sentinel = item.property === "size" || item.property === "anchor"
      const expected = sentinel && item.expected === "off" ? null : item.expected
      const next = sentinel && item.next === "off" ? null : item.next
      // 规则 7:只写仍是预期状态的部分。副本允许 ① 试运行时的值 ② 本批刚写到主图层的值
      const group = typeof item.mainNodeId === "string" && item.mainNodeId !== "" ? item.mainNodeId : null
      const found = group === null ? undefined : items.find(function (candidate) {
        return candidate.nodeId === group && candidate.property === item.property && (candidate.slot || "") === (item.slot || "")
      })
      const mainItem = found === undefined ? null : found
      // 主图层没写成功 → 同组副本一律不写(主图层的新值会带动继承它的副本)
      if (mainItem !== null && writtenKeys.indexOf(keyOf(mainItem)) === -1) {
        result(item.nodeId, item.property, "conflict", current, null, "the main layer " + group + " was not written, so this copy was left alone", item.slot)
        continue
      }
      // grid 撤销 / 同步时也可能「现值已经是目标」—— 那是继承或上一笔的效果,照写不改语义
      const allowed =
        current === expected ||
        current === next ||
        (mainItem !== null && current === mainItem.next)
      if (!allowed) {
        result(item.nodeId, item.property, "conflict", current, null, "canvas value changed after the dry run", item.slot)
        continue
      }
    } else {
      // 已经是目标值 → 成功,不写(写主断点会连没有覆盖值的副本一起变,
      // 后续副本读到时已经是新值,不能当成「别人改过」)
      if (current === item.next) {
        result(item.nodeId, item.property, "ok", current, current, null, item.slot)
        continue
      }
      if (current !== item.expected) {
        result(item.nodeId, item.property, "conflict", current, null, "canvas value changed after the dry run", item.slot)
        continue
      }
    }
    const update = {}
    if (item.property === "sticky") {
      // 开:position + top;关:只写 position,不碰 top
      if (item.next === "off") {
        update.position = "relative"
      } else {
        update.position = "sticky"
        update.top = item.next
      }
    } else if (item.property === "grid") {
      // 只写这一个数字字段,不动 gridColumnWidthType / gridRowHeightType(BRIEF A)
      const field = gridField(item.slot)
      if (field === null) {
        result(item.nodeId, item.property, "error", current, null, "unknown grid component " + String(item.slot), item.slot)
        continue
      }
      update[field] = Number(item.next)
    } else if (item.property === "size") {
      // 六个原生字符串字段之一;"off" 是计划里的哨兵,画布上写 null(不限制)
      if (typeof item.slot !== "string" || item.slot === "") {
        result(item.nodeId, item.property, "error", current, null, "unknown size component " + String(item.slot), item.slot)
        continue
      }
      update[item.slot] = item.next === "off" ? null : item.next
    } else if (item.property === "anchor") {
      // 四条 pin 之一;绑定 / 同步永远写 px,绝不写 null。
      // "off" 只出现在撤销「副本恢复继承」时 → 写 null,删掉覆盖值。
      if (typeof item.slot !== "string" || item.slot === "") {
        result(item.nodeId, item.property, "error", current, null, "unknown anchor component " + String(item.slot), item.slot)
        continue
      }
      update[item.slot] = item.next === "off" ? null : normalizeAnchor(item.next)
    } else {
      update[item.property] = item.next
    }
    await node.setAttributes(update)
    writtenKeys.push(keyOf(item))
    result(item.nodeId, item.property, "readback-mismatch", current, null, null, item.slot)
  } catch (e) {
    result(item.nodeId, item.property, "error", null, null, describeError(e))
  }
}
// 写后读回(最多 attempts 次,第一次立即读)
for (const item of items) {
  const entry = results.find(function (candidate) { return candidate.nodeId === item.nodeId && candidate.property === item.property && (candidate.slot || "") === (item.slot || "") && candidate.status === "readback-mismatch" })
  if (!entry) continue
  let matched = false
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise(function (resolve) { setTimeout(resolve, waitMs) })
    try {
      const node = await framer.getNode(item.nodeId)
      const value = node ? readProperty(node, item.property, item.slot) : null
      entry.readback = value
      const target =
        (item.property === "size" || item.property === "anchor") && item.next === "off"
          ? null
          : item.next
      if (value === target) { matched = true; break }
    } catch (e) {
      entry.detail = describeError(e)
    }
  }
  // sticky 显式写过的记 written(现值已经等于目标也写了一次),其余成功仍是 ok
  entry.status = matched ? (writtenKeys.indexOf(keyOf(item)) === -1 ? "ok" : "written") : "readback-mismatch"
}
console.log(${JSON.stringify(CANVAS_MARKER)} + JSON.stringify({ items: results }))
`
}

function markedPayload(stdout: string, marker: string): unknown {
  const line = stdout
    .split(/\r?\n/)
    .filter(candidate => candidate.startsWith(marker))
    .pop()
  if (line === undefined) {
    throw new CliError("BAD_EXEC_OUTPUT", `Framer exec output is missing the ${marker} marker`)
  }
  try {
    return JSON.parse(line.slice(marker.length))
  } catch {
    throw new CliError("BAD_EXEC_OUTPUT", `Framer exec output after ${marker} is not valid JSON`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parsePairing(stdout: string): { nodes: PairDescriptor[]; errors: { id: string; message: string }[] } {
  const raw = markedPayload(stdout, PAIRING_MARKER)
  if (!isRecord(raw) || !Array.isArray(raw.nodes)) {
    throw new CliError("BAD_EXEC_OUTPUT", "Framer pairing script returned a bad payload")
  }
  const nodes: PairDescriptor[] = []
  for (const item of raw.nodes) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue
    nodes.push({
      id: item.id,
      originalId: typeof item.originalId === "string" && item.originalId.length > 0 ? item.originalId : null,
      isReplica: item.isReplica === true,
      isBreakpoint: item.isBreakpoint === true,
    })
  }
  const errors = Array.isArray(raw.errors)
    ? raw.errors
        .filter(isRecord)
        .map(item => ({
          id: typeof item.id === "string" ? item.id : "",
          message: typeof item.message === "string" ? item.message : "unknown error",
        }))
    : []
  return { nodes, errors }
}

const CANVAS_STATUSES: readonly CanvasWriteItemResult["status"][] = [
  "ok",
  "written",
  "conflict",
  "readback-mismatch",
  "missing",
  "error",
  "framer-variable",
]

export function parseCanvasWrite(stdout: string): CanvasWriteItemResult[] {
  const raw = markedPayload(stdout, CANVAS_MARKER)
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    throw new CliError("BAD_EXEC_OUTPUT", "Framer canvas script returned a bad payload")
  }
  const items: CanvasWriteItemResult[] = []
  for (const item of raw.items) {
    if (!isRecord(item) || typeof item.nodeId !== "string" || typeof item.property !== "string") continue
    const status = CANVAS_STATUSES.includes(item.status as CanvasWriteItemResult["status"])
      ? (item.status as CanvasWriteItemResult["status"])
      : "error"
    items.push({
      nodeId: item.nodeId,
      property: item.property,
      ...(typeof item.slot === "string" ? { slot: item.slot } : {}),
      status,
      current: typeof item.current === "string" ? item.current : null,
      readback: typeof item.readback === "string" ? item.readback : null,
      detail: typeof item.detail === "string" ? item.detail : null,
    })
  }
  return items
}

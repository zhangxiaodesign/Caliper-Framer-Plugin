/**
 * 组件实例控件绑定的 Framer 脚本。
 *
 * 和固定属性脚本分开：
 * · 控件在 `ComponentInstanceNode` 上，`getNode` 对非当前页实例拿不到，
 * 但 `getNodesWithType("ComponentInstanceNode")` 能拿到并可跨页直接写（探针实测）；
 * · 控件 key 是动态的，值形态由 `typedControls[key].type` 决定。
 *
 * 两条通道：
 * · 只读：枚举全部组件实例，读 typedControls、originalId / isReplica，
 * 再用 WebPageNode 树补断点名（探针：getParent 对非当前页实例返回 null）；
 * · 写画布：一次 exec 里「读 → 比对 → 写 → 读回」，失败逐条报告。
 */

import { CliError } from "./errors.ts"

export const CONTROL_READ_MARKER = "CALIPER_CONTROLS:"
export const CONTROL_WRITE_MARKER = "CALIPER_CONTROL_WRITE:"

export interface RawControl {
  type: string
  title: string | null
  /** 原始值；引用 / 对象 / 读不出为 null */
  value: string | number | null
  /** 是不是 Framer 自己的变量绑定（不写、不算失败） */
  reference: boolean
}

export interface ControlNodeRecord {
  id: string
  exists: boolean
  name: string | null
  originalId: string | null
  isReplica: boolean
  breakpointName: string | null
  pagePath: string | null
  controls: Record<string, RawControl>
  error: string | null
}

export interface ControlReadResult {
  /** nodeId → 记录 */
  instances: Record<string, ControlNodeRecord>
  /** 枚举 / 页面树读取的硬错误（不是「没有实例」） */
  errors: string[]
}

export interface ControlWriteItem {
  nodeId: string
  controlKey: string
  /** 计划时看到的规范值 */
  expected: string | null
  /** 要写成的规范值 */
  next: string
  /** 计划时读到的控件类型；写时不同 = 改型，拒绝 */
  controlType: string
}

export interface ControlWriteItemResult {
  nodeId: string
  controlKey: string
  status:
    | "ok"
    | "written"
    | "conflict"
    | "readback-mismatch"
    | "missing"
    | "error"
    | "framer-variable"
  current: string | null
  readback: string | null
  detail: string | null
}

/**
 * 控件只读脚本。
 *
 * 页面树遍历可能较慢（测试项目 611 个节点约 23s），所以按层并发、找到全部实例就停。
 * 只读 API：getNodesWithType / getChildren / 读 typedControls。
 */
export function buildControlReadScript(): string {
  return `function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
function readControl(control) {
  if (!control || typeof control !== "object") return null
  const value = control.value
  const reference = typeof value === "object" && value !== null && value.type === "reference"
  const primitive = reference ? null : (typeof value === "number" || typeof value === "string" ? value : null)
  return {
    type: typeof control.type === "string" ? control.type : "",
    title: typeof control.title === "string" ? control.title : null,
    value: primitive,
    reference: reference,
  }
}
function readControls(node) {
  // 复核:读异常 ≠ 空控件 —— 读不出要记 error,不能让计划层当成「这实例没有控件」
  const out = { controls: {}, error: null }
  let controls = null
  try { controls = node.typedControls } catch (e) { out.error = "controls read failed: " + describeError(e); return out }
  if (!controls || typeof controls !== "object") return out
  for (const key of Object.keys(controls)) {
    const control = readControl(controls[key])
    if (control !== null) out.controls[key] = control
  }
  return out
}
const out = { instances: {}, errors: [] }
let instances = []
try {
  instances = await framer.getNodesWithType("ComponentInstanceNode")
} catch (e) {
  out.errors.push("component instance enumeration failed: " + describeError(e))
}
// 复核 S1:首次枚举的瞬态空结果不等于「项目里没有实例」——有界重读一次。
// 否则 CLI 会把已绑定实例误诊成 NODE_NOT_FOUND / 控件不存在。
if (instances.length === 0) {
  try {
    instances = await framer.getNodesWithType("ComponentInstanceNode")
  } catch (e) {
    out.errors.push("component instance enumeration failed on retry: " + describeError(e))
  }
}
// 复核 S1:首次枚举返回空可能是瞬态。有界重读一次；重读也失败就把读错记下来，
// 不能让计划层把「读不到」当成「项目里没有实例」。
if (instances.length === 0) {
  try {
    instances = await framer.getNodesWithType("ComponentInstanceNode")
  } catch (e) {
    out.errors.push("component instance enumeration failed on retry: " + describeError(e))
  }
}
const wanted = {}
for (const node of instances) {
  if (!node || typeof node.id !== "string") continue
  wanted[node.id] = true
  const controlRead = readControls(node)
  out.instances[node.id] = {
    exists: true,
    name: typeof node.name === "string" ? node.name : node.id,
    originalId: typeof node.originalId === "string" && node.originalId !== "" ? node.originalId : null,
    isReplica: node.isReplica === true,
    breakpointName: null,
    pagePath: null,
    controls: controlRead.controls,
    error: controlRead.error,
  }
}
// 冷读防御(复核实测:闲置后第一次读 typedControls 可能返回空但不报错)——
// 对「读到空控件」的实例重新枚举再读一次,和写脚本「每次读回都重新枚举」同款对策。
const coldIds = Object.keys(out.instances).filter(function (id) {
  const rec = out.instances[id]
  return rec.exists && rec.error === null && Object.keys(rec.controls).length === 0
})
if (coldIds.length > 0) {
  try {
    const fresh = await framer.getNodesWithType("ComponentInstanceNode")
    const seen = {}
    for (const node of fresh) {
      if (coldIds.indexOf(node.id) === -1) continue
      seen[node.id] = true
      const reread = readControls(node)
      if (Object.keys(reread.controls).length > 0 || reread.error !== null) {
        out.instances[node.id].controls = reread.controls
        if (reread.error !== null) out.instances[node.id].error = reread.error
      }
    }
    // 复核 S1:重读成功但列表里没有这个实例 —— 不能当成「确定没有控件」。
    // 保守记读错，计划层会保留条目 / 拒绝判断，而不是误报控件不存在。
    for (const id of coldIds) {
      if (seen[id] !== true) out.instances[id].error = "instance was missing from the controls reread"
    }
  } catch (e) {
    // 复核 S1:重读失败不能静默保留第一次的空结果 —— 那会被计划层当成「控件不存在」。
    for (const id of coldIds) {
      out.instances[id].error = "controls reread failed: " + describeError(e)
    }
  }
}
// 页面树只补「实例属于哪个断点」。按层并发；找到全部实例或遍历完就停。
try {
  const pages = await framer.getNodesWithType("WebPageNode")
  const remaining = Object.keys(wanted).length
  let found = 0
  for (const page of pages) {
    if (found >= remaining) break
    const pagePath = typeof page.path === "string" ? page.path : null
    let roots = []
    try { roots = await framer.getChildren(page.id) } catch (e) { continue }
    for (const root of roots) {
      if (root.isBreakpoint !== true) continue
      const breakpointName = typeof root.name === "string" && root.name !== "" ? root.name : root.id
      let frontier = [root]
      while (frontier.length > 0 && found < remaining) {
        const lists = await Promise.all(frontier.map(function (node) {
          return framer.getChildren(node.id).then(
            function (children) { return Array.isArray(children) ? children : [] },
            function () { return [] }
          )
        }))
        const next = []
        for (let i = 0; i < frontier.length; i++) {
          const node = frontier[i]
          const record = node && typeof node.id === "string" ? out.instances[node.id] : undefined
          if (record && record.breakpointName === null) {
            record.breakpointName = breakpointName
            record.pagePath = pagePath
            found += 1
          }
          for (const child of lists[i]) next.push(child)
        }
        frontier = next
      }
    }
  }
} catch (e) {
  out.errors.push("page tree read failed: " + describeError(e))
}
console.log(${JSON.stringify(CONTROL_READ_MARKER)} + JSON.stringify(out))
`
}

/**
 * 控件写画布脚本。
 *
 * `setAttributes({controls:{key:value}})` 是合并语义（面板 API 文档：attributes are merged），
 * 所以只写目标 key，不重写 variant / 其它控件。实测对象会缓存旧值，所以每个 item 和
 * 每次读回都重新枚举 `getNodesWithType("ComponentInstanceNode")`，不信任旧对象。
 */
export function buildControlWriteScript(input: { items: readonly ControlWriteItem[]; attempts?: number; waitMs?: number }): string {
  const items = JSON.stringify(input.items)
  const attempts = input.attempts ?? 3
  const waitMs = input.waitMs ?? 500
  return `const items = ${items}
const attempts = ${attempts}
const waitMs = ${waitMs}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
function normalize(type, value) {
  if (type === "number") return typeof value === "number" && isFinite(value) ? String(value) : null
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null
}
function isReference(value) {
  return typeof value === "object" && value !== null && value.type === "reference"
}
function controlOf(node, key) {
  let controls = null
  try { controls = node.typedControls } catch (e) { controls = null }
  return controls && typeof controls === "object" ? controls[key] : undefined
}
async function instancesById() {
  const list = await framer.getNodesWithType("ComponentInstanceNode")
  const map = {}
  for (const node of list) if (node && typeof node.id === "string") map[node.id] = node
  return map
}
const results = []
function result(item, index, status, current, readback, detail) {
  results.push({ index: index, nodeId: item.nodeId, controlKey: item.controlKey, status: status, current: current, readback: readback, detail: detail })
}
const written = {}
for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
  const item = items[itemIndex]
  let node = null
  try {
    const fresh = await instancesById()
    node = fresh[item.nodeId] || null
  } catch (e) {
    result(item, itemIndex, "error", null, null, "component instance enumeration failed: " + describeError(e))
    continue
  }
  if (!node) {
    result(item, itemIndex, "missing", null, null, "component instance does not exist")
    continue
  }
  const control = controlOf(node, item.controlKey)
  if (!control) {
    result(item, itemIndex, "missing", null, null, "control " + item.controlKey + " does not exist on this instance")
    continue
  }
  if (isReference(control.value)) {
    result(item, itemIndex, "framer-variable", null, null, "bound to a Framer variable")
    continue
  }
  if (typeof control.type !== "string" || control.type !== item.controlType) {
    result(item, itemIndex, "conflict", normalize(typeof control.type === "string" ? control.type : "", control.value), null, "control type changed from " + item.controlType + " to " + String(control.type))
    continue
  }
  const current = normalize(control.type, control.value)
  if (current === item.next) {
    result(item, itemIndex, "ok", current, current, null)
    continue
  }
  if (current !== item.expected && current !== item.next) {
    result(item, itemIndex, "conflict", current, null, "control value changed after the dry run")
    continue
  }
  let writeValue = item.next
  if (item.controlType === "number") {
    const parsed = Number(item.next)
    if (!isFinite(parsed)) {
      result(item, itemIndex, "error", current, null, "not a finite number: " + item.next)
      continue
    }
    writeValue = parsed
  }
  try {
    await node.setAttributes({ controls: { [item.controlKey]: writeValue } })
    written[item.nodeId + "|" + item.controlKey] = true
    result(item, itemIndex, "readback-mismatch", current, null, null)
  } catch (e) {
    result(item, itemIndex, "error", current, null, describeError(e))
  }
}
for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
  const item = items[itemIndex]
  const entry = results.find(function (candidate) { return candidate.index === itemIndex && candidate.status === "readback-mismatch" })
  if (!entry) continue
  let matched = false
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise(function (resolve) { setTimeout(resolve, waitMs) })
    try {
      const fresh = await instancesById()
      const node = fresh[item.nodeId]
      if (!node) continue
      const control = controlOf(node, item.controlKey)
      if (!control) continue
      entry.readback = normalize(control.type, control.value)
      if (entry.readback === item.next) { matched = true; break }
    } catch (e) {
      entry.detail = describeError(e)
    }
  }
  entry.status = matched ? (written[item.nodeId + "|" + item.controlKey] ? "written" : "ok") : "readback-mismatch"
}
console.log(${JSON.stringify(CONTROL_WRITE_MARKER)} + JSON.stringify({ items: results }))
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

const CONTROL_WRITE_STATUSES: readonly ControlWriteItemResult["status"][] = [
  "ok",
  "written",
  "conflict",
  "readback-mismatch",
  "missing",
  "error",
  "framer-variable",
]

export function parseControlRead(stdout: string): ControlReadResult {
  const raw = markedPayload(stdout, CONTROL_READ_MARKER)
  if (!isRecord(raw)) throw new CliError("BAD_EXEC_OUTPUT", "Framer control script returned a bad payload")
  const instances: Record<string, ControlNodeRecord> = {}
  const rawInstances = raw.instances
  if (isRecord(rawInstances)) {
    for (const [nodeId, value] of Object.entries(rawInstances)) {
      if (!isRecord(value)) continue
      const controls: Record<string, RawControl> = {}
      if (isRecord(value.controls)) {
        for (const [key, control] of Object.entries(value.controls)) {
          if (!isRecord(control)) continue
          const primitive = control.value
          controls[key] = {
            type: typeof control.type === "string" ? control.type : "",
            title: typeof control.title === "string" ? control.title : null,
            value:
              typeof primitive === "number" || typeof primitive === "string" ? primitive : null,
            reference: control.reference === true,
          }
        }
      }
      instances[nodeId] = {
        id: nodeId,
        exists: value.exists === true,
        name: typeof value.name === "string" ? value.name : null,
        originalId: typeof value.originalId === "string" && value.originalId !== "" ? value.originalId : null,
        isReplica: value.isReplica === true,
        breakpointName: typeof value.breakpointName === "string" ? value.breakpointName : null,
        pagePath: typeof value.pagePath === "string" ? value.pagePath : null,
        controls,
        error: typeof value.error === "string" ? value.error : null,
      }
    }
  }
  const errors = Array.isArray(raw.errors)
    ? raw.errors.filter((item): item is string => typeof item === "string")
    : []
  return { instances, errors }
}

export function parseControlWrite(stdout: string): ControlWriteItemResult[] {
  const raw = markedPayload(stdout, CONTROL_WRITE_MARKER)
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    throw new CliError("BAD_EXEC_OUTPUT", "Framer control write script returned a bad payload")
  }
  const items: ControlWriteItemResult[] = []
  for (const item of raw.items) {
    if (!isRecord(item) || typeof item.nodeId !== "string" || typeof item.controlKey !== "string") continue
    const status = CONTROL_WRITE_STATUSES.includes(item.status as ControlWriteItemResult["status"])
      ? (item.status as ControlWriteItemResult["status"])
      : "error"
    items.push({
      nodeId: item.nodeId,
      controlKey: item.controlKey,
      status,
      current: typeof item.current === "string" ? item.current : null,
      readback: typeof item.readback === "string" ? item.readback : null,
      detail: typeof item.detail === "string" ? item.detail : null,
    })
  }
  return items
}

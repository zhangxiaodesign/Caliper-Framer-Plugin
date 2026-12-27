/**
 * 第 4c 期:组件定义 / 页面模板 / 其它页里的图层 —— 走 Framer MCP 的 `api.tree`。
 *
 * CLI 连不上 MCP(要 OAuth,worker 不碰凭据),所以这里只做两件事:
 * · 生成可以直接粘进 MCP `exec` 的 JS 程序(读快照 / 比较后写 / 撤销);
 * · 解析程序返回的 JSON。
 *
 * 计算全部留在 CLI:目标值、分量合成、unchanged 跳过、reference 跳过都在
 * `bind.ts` / `sync.ts` 里算完,程序只负责读写。
 *
 * 程序生成规则来自第 4c 期 BRIEF 的 MCP 实测事实:
 * const { tree } = api；tree.get(id) 同步；tree.patch(id, {...}) 按键原子生效；
 * 副本 id = `${变体或断点 id}${主变体里的图层 id}`；主变体用
 * tree.serialize(变体 id, { depth: 0 }).$isReplica === false 判断。
 * 绝不写 null:对副本 patch null 会把属性删空,不会恢复继承。
 */

import type { FusedProperty } from "../../src/core/cssValue.ts"
import { parseGridMCPLength, type GridCanvas } from "../../src/core/grid.ts"
import type { SizeCanvas } from "../../src/core/size.ts"
import type { AnchorCanvas } from "../../src/core/anchor.ts"
import { CliError } from "./errors.ts"
import type { BindCanvasValues } from "./bind.ts"
import type { CanvasValues, RawNode } from "./scripts.ts"

export const SNAPSHOT_FORMAT = "caliper-offpage-snapshot"
export const RESULT_FORMAT = "caliper-offpage-result"
export const OFFPAGE_VERSION = 1

export type OffpageScopeKind = "component" | "page" | "unknown"

export interface OffpageSnapshotNode {
  /** 调用 `offpage snapshot` 时点的那个节点 id —— 同一个文件里可以有多组 */
  requestedId: string
  /** 这一份副本的真实 id(复合 id) */
  id: string
  name: string
  scope: { id: string | null; kind: OffpageScopeKind; name: string | null }
  /** 所在组件变体 / 页面断点 */
  variantId: string
  variantName: string
  /** 主变体(写它会让没覆盖的副本一起变,所以最后写) */
  isMainVariant: boolean
  /**
   * 物理断点名;组件变体没有断点祖先,面板也读成 null —— 按 `*` 值解析。
   * 模板 / 页面的断点副本这里是断点名,和面板的 matchLogical 同一套。
   */
  breakpointName: string | null
  /** 原生 position —— sticky 只对在流里的图层开放 */
  position: string | null
  values: CanvasValues
  /** 这些属性绑着 Framer 自己的变量(`{ type: "reference" }`)—— 不写、不算失败 */
  framerVariables: FusedProperty[]
}

export interface OffpageSnapshot {
  format: typeof SNAPSHOT_FORMAT
  version: number
  nodes: OffpageSnapshotNode[]
}

/** 一条要写 / 要撤的画布项。program 只读这几个字段。 */
export interface OffpageWriteItem {
  nodeId: string
  property: string
  /** 试运行时看到的原值;现值不同就是 conflict,不写 */
  expected: string | null
  /** 目标值;null 一律拒绝(不能写 null) */
  next: string
  /** grid 专用:写的是哪一个分量 */
  slot?: string
  /**
   * sticky 副本专用:同一组主变体的副本 id(主变体那边不设)。
   * 副本允许「本批刚写到主变体的新值」作为现值 —— 那是继承过来的。
   */
  mainNodeId?: string | null
}

// 第 6 期:类型和「留底里的确认记录」读取器挪到 core,面板读历史时共用。
export type { OffpageConfirmation, OffpageResultItem } from "../../src/core/offpageHistory.ts"

import {
  OFFPAGE_RESULT_STATUSES,
  readOffpageConfirmation,
  type OffpageResultItem,
} from "../../src/core/offpageHistory.ts"

export { readOffpageConfirmation }

export interface OffpageResult {
  format: typeof RESULT_FORMAT
  version: number
  batchId: string
  items: OffpageResultItem[]
}

const STATUSES = OFFPAGE_RESULT_STATUSES

const FUSED_PROPERTIES: readonly FusedProperty[] = ["padding", "gap", "borderRadius", "sticky", "grid", "size", "anchor"]

/** 画布尺寸值 → 规范值;MCP 读回 fit-content 是 "auto"(2026-11-15 探针) */
function normalizeSizeValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "number") return Number.isFinite(value) ? `${value}px` : null
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (trimmed === "") return null
  if (trimmed === "auto" || trimmed === "fit-content") return "fit-content"
  return trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function bad(message: string, hint: string | null = null): CliError {
  return new CliError("SNAPSHOT_INVALID", message, hint)
}

/**
 * 读快照程序。
 *
 * 对每个 nodeId:找所属作用域、全部变体 / 断点和主副关系,算副本复合 id,
 * 读回 Caliper 支持的属性原值。reference 原样标成 framerVariables,值记 null。
 */
export function buildOffpageSnapshotProgram(input: {
  nodeIds: readonly string[]
  /** 逻辑断点里 isPrimary 的名字 —— 模板 / 页面的主断点最后写 */
  primaryBreakpointNames: readonly string[]
}): string {
  const nodeIds = JSON.stringify([...input.nodeIds])
  const primaryNames = JSON.stringify([...input.primaryBreakpointNames])
  return `const requestedIds = ${nodeIds}
const primaryBreakpointNames = ${primaryNames}
const properties = ["padding", "gap", "borderRadius", "sticky", "anchor"]
// MCP 的圆角字段叫 "radius"(负责人 2026-11-16 实测),插件接口叫 borderRadius ——
// 只在程序内部映射;对外的属性名 / 结果 / 账本仍是 borderRadius,值格式不变
function mcpField(property) {
  return property === "borderRadius" ? "radius" : property
}
// 锚点四条 pin 的 MCP 字段名(按插件接口同名;本机连不上 MCP,未真机核对)
function anchorField(slot) {
  return slot
}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
function isReference(value) {
  return typeof value === "object" && value !== null && value.type === "reference"
}
// MCP 的宽高字段是 "200px" 字符串,列数是数字;交回 CLI 前统一成纯数字
function mcpNumber(value) {
  if (typeof value === "number" && isFinite(value)) return value
  if (typeof value === "string") {
    const match = /^(-?(?:\\d+\\.?\\d*|\\.\\d+))px$/.exec(value.trim())
    if (match !== null) {
      const number = Number(match[1])
      if (isFinite(number)) return number
    }
  }
  return null
}
const { tree } = api
const nodes = []
const errors = []
async function describeScope(scope) {
  if (!scope || typeof scope.id !== "string") return null
  const serialized = await tree.serialize(scope.id, { depth: 0 })
  const variants = Array.isArray(serialized.$variants) ? serialized.$variants : null
  const breakpoints = Array.isArray(serialized.$breakpoints) ? serialized.$breakpoints : null
  const list = variants || breakpoints || []
  const kind = variants ? "component" : breakpoints ? "page" : "unknown"
  const name = typeof serialized.name === "string" ? serialized.name : null
  const entries = []
  for (const entry of list) {
    if (!entry || typeof entry.id !== "string") continue
    const entryName = typeof entry.name === "string" ? entry.name : entry.id
    let isMain = false
    if (kind === "component") {
      try {
        const own = await tree.serialize(entry.id, { depth: 0 })
        isMain = own.$isReplica === false
      } catch (e) {
        isMain = false
      }
    } else {
      isMain = primaryBreakpointNames.indexOf(entryName) !== -1
    }
    entries.push({ id: entry.id, name: entryName, isMain: isMain })
  }
  return { id: scope.id, kind: kind, name: name, entries: entries }
}
function layerIdOf(nodeId, entries) {
  let best = null
  for (const entry of entries) {
    if (nodeId.length > entry.id.length && nodeId.indexOf(entry.id) === 0) {
      if (best === null || entry.id.length > best.length) best = entry.id
    }
  }
  return best === null ? nodeId : nodeId.slice(best.length)
}
function candidates(entry, layerId) {
  const compound = entry.id + layerId
  if (entry.isMain === true) return compound === layerId ? [layerId] : [compound, layerId]
  return [compound]
}
for (const requestedId of requestedIds) {
  try {
    const anchor = tree.get(requestedId)
    if (!anchor) {
      errors.push({ requestedId: requestedId, message: "node not found" })
      continue
    }
    const scopeInfo = await describeScope(await tree.getScopeNodeFor(requestedId))
    if (!scopeInfo || scopeInfo.entries.length === 0) {
      errors.push({ requestedId: requestedId, message: "could not read the component variants or page breakpoints" })
      continue
    }
    const layerId = layerIdOf(requestedId, scopeInfo.entries)
    for (const entry of scopeInfo.entries) {
      let copyId = null
      let copy = null
      for (const candidate of candidates(entry, layerId)) {
        const found = tree.get(candidate)
        if (found) {
          copyId = candidate
          copy = found
          break
        }
      }
      if (!copy) {
        errors.push({ requestedId: requestedId, message: "no copy in " + entry.name + " (" + entry.id + ")" })
        continue
      }
      const values = { padding: null, gap: null, borderRadius: null, sticky: null, gridState: null, sizeState: null }
      const framerVariables = []
      function numberOrNull(value) {
        return typeof value === "number" && isFinite(value) ? value : null
      }
      values.gridState = {
        layout: copy.layout === "grid" ? "grid" : copy.layout === "stack" ? "stack" : null,
        columnCount: copy.gridColumnCount === "auto-fill" ? "auto-fill" : numberOrNull(copy.gridColumnCount),
        columnWidthType: copy.gridColumnWidthType === "fixed" || copy.gridColumnWidthType === "minmax" ? copy.gridColumnWidthType : null,
        columnWidth: mcpNumber(copy.gridColumnWidth),
        columnMinWidth: mcpNumber(copy.gridColumnMinWidth),
        rowHeightType: copy.gridRowHeightType === "fixed" || copy.gridRowHeightType === "auto" || copy.gridRowHeightType === "fit" ? copy.gridRowHeightType : null,
        rowHeight: mcpNumber(copy.gridRowHeight),
      }
      if (isReference(copy.gridColumnCount) || isReference(copy.gridColumnWidth) || isReference(copy.gridColumnMinWidth) || isReference(copy.gridRowHeight)) {
        framerVariables.push("grid")
      }
      // size:六个原生字段(MCP 里宽高是字符串,fit 读回 "auto")
      function sizeValue(name) {
        const raw = copy[name]
        if (isReference(raw) || raw === undefined) return null
        return typeof raw === "string" || typeof raw === "number" ? raw : null
      }
      values.sizeState = {
        // MCP 的 tree 节点没有父级布局信息;Fill 写 100%(不写 1fr),见报告里的已知限制
        parentIsStack: false,
        width: sizeValue("width"),
        height: sizeValue("height"),
        maxWidth: sizeValue("maxWidth"),
        minWidth: sizeValue("minWidth"),
        maxHeight: sizeValue("maxHeight"),
        minHeight: sizeValue("minHeight"),
      }
      // anchor:四条 pin。MCP 侧字段名按插件接口同名(top / right / bottom / left)读写;
      // 本机连不上 MCP,未能真机核对(报告「已知限制」)。
      function anchorValue(name) {
        const raw = copy[anchorField(name)]
        if (isReference(raw) || raw === undefined) return null
        return typeof raw === "string" || typeof raw === "number" ? raw : null
      }
      values.anchorState = {
        top: anchorValue("top"),
        right: anchorValue("right"),
        bottom: anchorValue("bottom"),
        left: anchorValue("left"),
      }
      if (["top", "right", "bottom", "left"].some(function (name) { return isReference(copy[anchorField(name)]) })) {
        framerVariables.push("anchor")
      }
      if (["width", "height", "maxWidth", "minWidth", "maxHeight", "minHeight"].some(function (name) { return isReference(copy[name]) })) {
        framerVariables.push("size")
      }
      for (const property of properties) {
        if (property === "anchor") {
          // 上面已经读过四条 pin;对外属性名仍是 anchor
          continue
        }
        if (property === "sticky") {
          // MCP 里粘性是 position + positionStickyTop;规范值同插件接口
          if (isReference(copy.position) || isReference(copy.positionStickyTop)) {
            framerVariables.push(property)
          } else if (copy.position === "sticky") {
            values.sticky = typeof copy.positionStickyTop === "string" && copy.positionStickyTop.trim() !== "" ? copy.positionStickyTop : "0px"
          } else if (copy.position === "relative") {
            values.sticky = "off"
          }
          continue
        }
        const value = copy[mcpField(property)]
        if (isReference(value)) {
          framerVariables.push(property)
        } else if (typeof value === "string") {
          values[property] = value
        }
      }
      nodes.push({
        requestedId: requestedId,
        id: copyId,
        name: typeof copy.name === "string" ? copy.name : copyId,
        scope: { id: scopeInfo.id, kind: scopeInfo.kind, name: scopeInfo.name },
        variantId: entry.id,
        variantName: entry.name,
        isMainVariant: entry.isMain === true,
        breakpointName: scopeInfo.kind === "component" ? null : entry.name,
        position: typeof copy.position === "string" ? copy.position : null,
        values: values,
        framerVariables: framerVariables,
      })
    }
  } catch (e) {
    errors.push({ requestedId: requestedId, message: describeError(e) })
  }
}
return { format: ${JSON.stringify(SNAPSHOT_FORMAT)}, version: ${OFFPAGE_VERSION}, nodes: nodes, errors: errors }
`
}

/**
 * 写 / 撤销程序:逐个副本比较 `现值 === expected`,不等就 conflict 不写;
 * 相等才 patch(绝不为 null),写后读回。
 *
 * sticky 和 CLI 画布写同一套:副本允许 ① 快照里的值 ② 本批刚写到主变体的新值(继承);
 * 都不是 → conflict。主变体只认 ①,它 conflict 时同组副本一律不写。
 * 调用方已经排好主变体在前、副本在后(sticky 的写序见 bind.ts / sync.ts)。
 */
export function buildOffpageWriteProgram(input: {
  batchId: string
  items: readonly OffpageWriteItem[]
  waitMs?: number
  attempts?: number
}): string {
  const items = JSON.stringify(
    input.items.map(item => ({
      id: item.nodeId,
      property: item.property,
      expected: item.expected,
      next: item.next,
      slot: item.slot ?? null,
      mainNodeId: item.mainNodeId ?? null,
    }))
  )
  const waitMs = input.waitMs ?? 150
  const attempts = input.attempts ?? 3
  return `const batchId = ${JSON.stringify(input.batchId)}
const items = ${items}
const waitMs = ${waitMs}
const attempts = ${attempts}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
function isReference(value) {
  return typeof value === "object" && value !== null && value.type === "reference"
}
function gridField(slot) {
  if (slot === "columns") return "gridColumnCount"
  if (slot === "columnWidth") return "gridColumnWidth"
  if (slot === "columnMinWidth") return "gridColumnMinWidth"
  if (slot === "rowHeight") return "gridRowHeight"
  return null
}
// 列数在 MCP 里是数字;"auto-fill" 原样返回,调用方按冲突处理
function gridCount(value) {
  if (value === "auto-fill") return "auto-fill"
  if (typeof value === "number" && isFinite(value)) return String(value)
  if (typeof value === "string" && value.trim() !== "" && isFinite(Number(value))) return String(Number(value))
  return null
}
// 宽高类在 MCP 里是 "200px" 字符串 —— 比较前解析成数字
function gridLength(value) {
  if (typeof value === "number" && isFinite(value)) return String(value)
  if (typeof value === "string") {
    const match = /^(-?(?:\\d+\\.?\\d*|\\.\\d+))px$/.exec(value.trim())
    if (match !== null) {
      const number = Number(match[1])
      if (isFinite(number)) return String(number)
    }
  }
  return null
}
// MCP 的圆角字段叫 "radius"(负责人 2026-11-16 实测);对外仍是 borderRadius
function mcpField(property) {
  return property === "borderRadius" ? "radius" : property
}
// 锚点四条 pin 的 MCP 字段名(按插件接口同名;本机连不上 MCP,未真机核对)
function anchorField(slot) {
  return slot
}
function readProperty(node, property, slot) {
  if (property === "grid") {
    const field = gridField(slot)
    if (field === null) return null
    return slot === "columns" ? gridCount(node[field]) : gridLength(node[field])
  }
  if (property === "sticky") {
    if (node.position === "sticky") {
      return typeof node.positionStickyTop === "string" && node.positionStickyTop.trim() !== "" ? node.positionStickyTop : "0px"
    }
    return node.position === "relative" ? "off" : null
  }
  if (property === "size") {
    const value = node[slot]
    if (value === null || value === undefined) return null
    if (typeof value === "number") return isFinite(value) ? String(value) + "px" : null
    if (typeof value !== "string") return null
    const trimmed = value.trim()
    if (trimmed === "") return null
    if (trimmed === "auto" || trimmed === "fit-content") return "fit-content"
    return trimmed
  }
  if (property === "anchor") {
    const value = node[anchorField(slot)]
    if (value === null || value === undefined) return null
    if (typeof value === "number") return isFinite(value) ? String(value) + "px" : null
    if (typeof value !== "string") return null
    const trimmed = value.trim()
    if (trimmed === "") return null
    return trimmed
  }
  const value = node[mcpField(property)]
  return typeof value === "string" ? value : null
}
function keyOf(item) {
  return item.id + "|" + item.property + "|" + (item.slot || "")
}
const { tree } = api
const results = []
// 本批 patch 成功的项 —— 副本只有在这之后读到的值才可能来自主变体的继承
const writtenKeys = []
for (const item of items) {
  try {
    const node = tree.get(item.id)
    if (!node) {
      results.push({ id: item.id, property: item.property, status: "missing", before: null, after: null, readBack: null, detail: "node does not exist" })
      continue
    }
    const current = readProperty(node, item.property, item.slot)
    if (item.property === "sticky" ? (isReference(node.position) || isReference(node.positionStickyTop)) : item.property === "grid" ? isReference(node[gridField(item.slot)]) : item.property === "size" ? isReference(node[item.slot]) : item.property === "anchor" ? isReference(node[anchorField(item.slot)]) : isReference(node[mcpField(item.property)])) {
      results.push({ id: item.id, property: item.property, status: "framer-variable", before: null, after: null, readBack: null, detail: "bound to a Framer variable" })
      continue
    }
    if (
      item.property === "sticky" ||
      item.property === "grid" ||
      item.property === "size" ||
      item.property === "borderRadius" ||
      item.property === "anchor"
    ) {
      // 规则 7:只写仍是预期状态的部分。副本允许 ① 快照值 ② 本批刚写到主变体的值
      if (item.property === "grid" && item.slot === "columns" && current !== null && (current === "auto-fill" || !isFinite(Number(current)))) {
        results.push({ id: item.id, property: item.property, status: "conflict", before: current, after: null, readBack: current, detail: "the canvas column count is " + current + ", not a number, so nothing was written" })
        continue
      }
      const group = typeof item.mainNodeId === "string" && item.mainNodeId !== "" ? item.mainNodeId : null
      const found = group === null ? undefined : items.find(function (candidate) {
        return candidate.id === group && candidate.property === item.property && (candidate.slot || "") === (item.slot || "")
      })
      const mainItem = found === undefined ? null : found
      // 主变体没写成功 → 同组副本一律不写(主变体的新值会带动继承它的副本)
      if (mainItem !== null && writtenKeys.indexOf(keyOf(mainItem)) === -1) {
        results.push({ id: item.id, property: item.property, status: "conflict", before: current, after: null, readBack: current, detail: "the main copy " + group + " was not written, so this copy was left alone" })
        continue
      }
      const expected = item.property === "size" && item.expected === "off" ? null : item.expected
      const allowed =
        current === expected ||
        current === item.next ||
        (mainItem !== null && current === mainItem.next)
      if (!allowed) {
        results.push({ id: item.id, property: item.property, status: "conflict", before: current, after: null, readBack: current, detail: "value changed since the snapshot" })
        continue
      }
    } else {
      // 已经是目标值 → unchanged,不写
      if (current === item.next) {
        results.push({ id: item.id, property: item.property, status: "unchanged", before: current, after: item.next, readBack: current, detail: null })
        continue
      }
      if (current !== item.expected) {
        results.push({ id: item.id, property: item.property, status: "conflict", before: current, after: null, readBack: current, detail: "value changed since the snapshot" })
        continue
      }
    }
    if (item.next === null) {
      results.push({ id: item.id, property: item.property, status: "error", before: current, after: null, readBack: current, detail: "refusing to write null" })
      continue
    }
    // 尺寸的「关闭」在 MCP 里只能靠 patch null,而 patch null 会删属性、不等于不限制
    if (item.property === "size" && item.next === "off") {
      results.push({ id: item.id, property: item.property, status: "error", before: current, after: null, readBack: current, detail: "no limit cannot be expressed for a copy through the MCP (patching null deletes the override)" })
      continue
    }
    const update = {}
    if (item.property === "sticky") {
      // 开:position + positionStickyTop;关:只写 position,不碰 top
      if (item.next === "off") {
        update.position = "relative"
      } else {
        update.position = "sticky"
        update.positionStickyTop = item.next
      }
    } else if (item.property === "size") {
      // 六个原生字符串字段之一(px / % / fr / vh / fit-content)
      if (typeof item.slot !== "string" || item.slot === "") {
        results.push({ id: item.id, property: item.property, status: "error", before: current, after: null, readBack: current, detail: "unknown size component " + String(item.slot) })
        continue
      }
      update[item.slot] = item.next
    } else if (item.property === "anchor") {
      // 四条 pin 之一;永远写 px,绝不写 null
      if (typeof item.slot !== "string" || item.slot === "") {
        results.push({ id: item.id, property: item.property, status: "error", before: current, after: null, readBack: current, detail: "unknown anchor component " + String(item.slot) })
        continue
      }
      update[anchorField(item.slot)] = item.next
    } else if (item.property === "grid") {
      // 只写这一个数字字段,不动 gridColumnWidthType / gridRowHeightType(BRIEF A)
      const field = gridField(item.slot)
      if (field === null) {
        results.push({ id: item.id, property: item.property, status: "error", before: current, after: null, readBack: current, detail: "unknown grid component " + String(item.slot) })
        continue
      }
      const number = Number(item.next)
      if (!isFinite(number)) {
        results.push({ id: item.id, property: item.property, status: "error", before: current, after: item.next, readBack: current, detail: "the target value is not a number, so nothing was written" })
        continue
      }
      // 宽高类写 "240px";列数写数字
      update[field] = item.slot === "columns" ? number : String(number) + "px"
    } else {
      update[mcpField(item.property)] = item.next
    }
    await tree.patch(item.id, update)
    writtenKeys.push(keyOf(item))
    let readBack = null
    let matched = false
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        try {
          await new Promise(function (resolve) { setTimeout(resolve, waitMs) })
        } catch (e) {
          // 沙箱里没有定时器也不影响读回
        }
      }
      try {
        const now = tree.get(item.id)
        readBack = now ? readProperty(now, item.property, item.slot) : null
      } catch (e) {
        readBack = null
      }
      if (readBack === item.next) {
        matched = true
        break
      }
    }
    results.push({ id: item.id, property: item.property, status: matched ? "written" : "error", before: current, after: item.next, readBack: readBack, detail: matched ? null : "read-back does not match the value just written" })
  } catch (e) {
    results.push({ id: item.id, property: item.property, status: "error", before: null, after: item.next, readBack: null, detail: describeError(e) })
  }
}
return { format: ${JSON.stringify(RESULT_FORMAT)}, version: ${OFFPAGE_VERSION}, batchId: batchId, items: results }
`
}

/**
 * 接受两种文件:整段 MCP 结果(`{ output: { result } }` 或 `{ result }`),
 * 或只有 `output.result` 那一段。
 */
export function unwrapOffpagePayload(text: string): unknown {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw bad(
      "The snapshot / result file is not valid JSON",
      "Save the whole MCP result object, or just its output.result, as a .json file."
    )
  }
  if (typeof raw === "string") return unwrapOffpagePayload(raw)
  if (!isRecord(raw)) throw bad("The file does not contain a JSON object")
  if (isRecord(raw.output) && isRecord(raw.output.result)) return raw.output.result
  if (isRecord(raw.result) && !("format" in raw)) return raw.result
  return raw
}

function readValues(raw: unknown, where: string): CanvasValues {
  if (!isRecord(raw)) throw bad(`${where} has no property values`)
  const read = (name: string): string | null => {
    const value = raw[name]
    if (value === null || value === undefined) return null
    if (typeof value === "string") return value
    throw bad(`${where} has a non-string ${name}`)
  }
  const gridState: GridCanvas | null = isRecord(raw.gridState)
    ? {
        layout: raw.gridState.layout === "grid" ? ("grid" as const) : raw.gridState.layout === "stack" ? ("stack" as const) : null,
        columnCount:
          raw.gridState.columnCount === "auto-fill"
            ? ("auto-fill" as const)
            : typeof raw.gridState.columnCount === "number" && Number.isFinite(raw.gridState.columnCount)
              ? raw.gridState.columnCount
              : null,
        columnWidthType:
          raw.gridState.columnWidthType === "fixed" || raw.gridState.columnWidthType === "minmax"
            ? raw.gridState.columnWidthType
            : null,
        columnWidth: parseGridMCPLength(raw.gridState.columnWidth),
        columnMinWidth: parseGridMCPLength(raw.gridState.columnMinWidth),
        rowHeightType:
          raw.gridState.rowHeightType === "fixed" || raw.gridState.rowHeightType === "auto" || raw.gridState.rowHeightType === "fit"
            ? raw.gridState.rowHeightType
            : null,
        rowHeight: parseGridMCPLength(raw.gridState.rowHeight),
      }
    : null
  const sizeState: SizeCanvas | null = isRecord(raw.sizeState)
    ? {
        // 快照程序里固定 false(拿不到父级布局);Fill 写 100%
        parentIsStack: raw.sizeState.parentIsStack === true,
        width: normalizeSizeValue(raw.sizeState.width),
        height: normalizeSizeValue(raw.sizeState.height),
        maxWidth: normalizeSizeValue(raw.sizeState.maxWidth),
        minWidth: normalizeSizeValue(raw.sizeState.minWidth),
        maxHeight: normalizeSizeValue(raw.sizeState.maxHeight),
        minHeight: normalizeSizeValue(raw.sizeState.minHeight),
      }
    : null
  const anchorState: AnchorCanvas | null = isRecord(raw.anchorState)
    ? {
        top: normalizeAnchorValue(raw.anchorState.top),
        right: normalizeAnchorValue(raw.anchorState.right),
        bottom: normalizeAnchorValue(raw.anchorState.bottom),
        left: normalizeAnchorValue(raw.anchorState.left),
      }
    : null
  return {
    padding: read("padding"),
    gap: read("gap"),
    borderRadius: read("borderRadius"),
    sticky: read("sticky"),
    ...(gridState ? { gridState } : {}),
    ...(sizeState ? { sizeState } : {}),
    ...(anchorState ? { anchorState } : {}),
  }
}

/** 快照里的锚点值 → 规范 px;读不出就是 null */
function normalizeAnchorValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "number") return Number.isFinite(value) ? `${value}px` : null
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (trimmed === "") return null
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px)?$/.exec(trimmed)
  if (match === null) return trimmed
  return `${Number(match[1])}px`
}

function readFramerVariables(raw: unknown, where: string): FusedProperty[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw bad(`${where} has malformed framerVariables`)
  const out: FusedProperty[] = []
  for (const value of raw) {
    if (typeof value !== "string") throw bad(`${where} has malformed framerVariables`)
    const match = FUSED_PROPERTIES.find(property => property === value)
    if (match !== undefined && !out.includes(match)) out.push(match)
  }
  return out
}

function readScopeKind(raw: unknown): OffpageScopeKind {
  return raw === "component" || raw === "page" ? raw : "unknown"
}

export function parseOffpageSnapshot(text: string): OffpageSnapshot {
  const raw = unwrapOffpagePayload(text)
  if (!isRecord(raw)) throw bad("The snapshot is not an object")
  if (raw.format !== SNAPSHOT_FORMAT) {
    throw bad(
      `This file is not a Caliper off-page snapshot (format: ${String(raw.format)})`,
      "Pass the result of `caliper offpage snapshot`, not the write program's result."
    )
  }
  if (raw.version !== OFFPAGE_VERSION) {
    throw bad(`Unsupported snapshot version: ${String(raw.version)}`, "Update the Caliper CLI.")
  }
  if (!Array.isArray(raw.nodes)) throw bad("The snapshot has no nodes array")

  const nodes: OffpageSnapshotNode[] = []
  for (const [index, entry] of raw.nodes.entries()) {
    const where = `snapshot node ${index}`
    if (!isRecord(entry)) throw bad(`${where} is not an object`)
    if (typeof entry.id !== "string" || entry.id.length === 0) throw bad(`${where} has no id`)
    if (typeof entry.requestedId !== "string" || entry.requestedId.length === 0) {
      throw bad(`${where} has no requestedId`)
    }
    if (typeof entry.variantId !== "string" || entry.variantId.length === 0) throw bad(`${where} has no variantId`)
    if (typeof entry.isMainVariant !== "boolean") throw bad(`${where} has no isMainVariant`)
    if (entry.breakpointName !== null && typeof entry.breakpointName !== "string") {
      throw bad(`${where} has a malformed breakpointName`)
    }
    const scope = isRecord(entry.scope) ? entry.scope : {}
    nodes.push({
      requestedId: entry.requestedId,
      id: entry.id,
      name: typeof entry.name === "string" && entry.name.length > 0 ? entry.name : entry.id,
      scope: {
        id: typeof scope.id === "string" ? scope.id : null,
        kind: readScopeKind(scope.kind),
        name: typeof scope.name === "string" ? scope.name : null,
      },
      variantId: entry.variantId,
      variantName:
        typeof entry.variantName === "string" && entry.variantName.length > 0
          ? entry.variantName
          : entry.variantId,
      isMainVariant: entry.isMainVariant,
      breakpointName: typeof entry.breakpointName === "string" ? entry.breakpointName : null,
      position: typeof entry.position === "string" ? entry.position : null,
      values: readValues(entry.values, where),
      framerVariables: readFramerVariables(entry.framerVariables, where),
    })
  }
  return { format: SNAPSHOT_FORMAT, version: OFFPAGE_VERSION, nodes }
}

function readResultItem(raw: unknown, where: string): OffpageResultItem {
  if (!isRecord(raw)) throw bad(`${where} is not an object`)
  if (typeof raw.id !== "string" || raw.id.length === 0) throw bad(`${where} has no id`)
  if (typeof raw.property !== "string" || raw.property.length === 0) throw bad(`${where} has no property`)
  if (!STATUSES.includes(raw.status as OffpageResultItem["status"])) {
    throw bad(`${where} has an unknown status: ${String(raw.status)}`)
  }
  const read = (name: string): string | null => {
    const value = raw[name]
    if (value === null || value === undefined) return null
    if (typeof value === "string") return value
    throw bad(`${where} has a non-string ${name}`)
  }
  return {
    id: raw.id,
    property: raw.property,
    status: raw.status as OffpageResultItem["status"],
    before: read("before"),
    after: read("after"),
    readBack: read("readBack"),
    ...(typeof raw.detail === "string" ? { detail: raw.detail } : {}),
  }
}

export function parseOffpageResult(text: string): OffpageResult {
  const raw = unwrapOffpagePayload(text)
  if (!isRecord(raw)) throw bad("The result is not an object")
  if (raw.format !== RESULT_FORMAT) {
    throw bad(
      `This file is not a Caliper off-page result (format: ${String(raw.format)})`,
      "Pass the result of running the bind program in the Framer MCP."
    )
  }
  if (raw.version !== OFFPAGE_VERSION) {
    throw bad(`Unsupported result version: ${String(raw.version)}`, "Update the Caliper CLI.")
  }
  if (typeof raw.batchId !== "string" || raw.batchId.length === 0) throw bad("The result has no batchId")
  if (!Array.isArray(raw.items)) throw bad("The result has no items array")
  return {
    format: RESULT_FORMAT,
    version: OFFPAGE_VERSION,
    batchId: raw.batchId,
    items: raw.items.map((item, index) => readResultItem(item, `result item ${index}`)),
  }
}

/** 留底里的确认记录读取器 —— 正本在 src/core/offpageHistory.ts */

/** 快照 → `buildBindPlan` / `buildSyncPlan` 用的节点视图(和页面图层同形) */
export function offpageBindNodes(
  snapshot: OffpageSnapshot,
  requestedId: string
): {
  id: string
  name: string
  breakpointName: string | null
  values: BindCanvasValues
  isReplica: boolean
  framerVariables: FusedProperty[]
  position: string | null
}[] {
  const nodes = snapshot.nodes.filter(node => node.requestedId === requestedId)
  if (nodes.length === 0) {
    throw bad(
      `The snapshot has no copies for ${requestedId}`,
      `Run \`caliper offpage snapshot ${requestedId} --project <projectId>\` and pass the new file.`
    )
  }
  return nodes.map(node => ({
    id: node.id,
    name: node.name,
    // 面板对组件变体给 null(没有断点祖先) → 按 * 解析;模板 / 页面用断点名
    breakpointName: node.breakpointName,
    values: node.values,
    isReplica: !node.isMainVariant,
    framerVariables: node.framerVariables,
    position: node.position,
  }))
}

/** 快照里的全部副本 → sync 用的 RawNode 形状 */
export function offpageRawNodes(snapshot: OffpageSnapshot): Record<string, RawNode> {
  // 每个 requestedId 的主变体 id —— 副本的 originalId,和页面图层的口径一致
  const mainByRequested = new Map<string, string>()
  for (const node of snapshot.nodes) {
    if (node.isMainVariant) mainByRequested.set(node.requestedId, node.id)
  }
  const out: Record<string, RawNode> = {}
  for (const node of snapshot.nodes) {
    out[node.id] = {
      exists: true,
      name: node.name,
      breakpointName: node.breakpointName,
      hasLayout: true,
      // 锚点 / sticky 的同步要看原生 position(MCP 快照里有)
      position: node.position,
      values: node.values,
      framerVariables: node.framerVariables,
      isReplica: !node.isMainVariant,
      isBreakpoint: false,
      originalId: mainByRequested.get(node.requestedId) ?? null,
    }
  }
  return out
}

/** 快照里出现过的副本 id —— 用来把计划拆成「页面直接写」和「MCP 程序写」 */
export function offpageNodeIds(snapshot: OffpageSnapshot): Set<string> {
  return new Set(snapshot.nodes.map(node => node.id))
}

/** 程序项:同一节点同一属性只留一条(计划本身已按节点 + 属性聚合) */
export function toWriteItems(
  items: readonly {
    nodeId: string
    property: string
    slot?: string
    expected: string | null
    next: string | null
    mainNodeId?: string | null
  }[]
): OffpageWriteItem[] {
  return items
    .filter(
      (
        item
      ): item is {
        nodeId: string
        property: string
        slot?: string
        expected: string | null
        next: string
        mainNodeId?: string | null
      } => item.next !== null
    )
    .map(item => ({
      nodeId: item.nodeId,
      property: item.property,
      ...(item.slot !== undefined ? { slot: item.slot } : {}),
      expected: item.expected,
      next: item.next,
      ...(item.mainNodeId ? { mainNodeId: item.mainNodeId } : {}),
    }))
}

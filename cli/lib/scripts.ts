/**
 * 在 Framer 里跑的只读脚本,以及它输出的 JSON 的解析。
 *
 * 为什么生成脚本而不是直接用 `framer-api` 的类型:CLI 不依赖 Framer SDK,
 * 只通过官方 `npx @framer/agent exec` 这一条通道访问项目。脚本必须是纯读取,
 * 写命令是第 2、3 期的事(见 SKILL.md)。
 */

import type { AnchorCanvas } from "../../src/core/anchor.ts"
import type { GridCanvas } from "../../src/core/grid.ts"
import type { SizeCanvas } from "../../src/core/size.ts"
import type { StickyParentLayout } from "../../src/core/sticky.ts"
import { CliError } from "./errors.ts"

/** exec 脚本输出前的固定标记 —— 免疫 CLI 自己的日志行 */
export const OUTPUT_MARKER = "CALIPER_JSON:"

export const DOCUMENT_FILE = "CaliperVariables.ts"
export const INDEX_FILE = "CaliperBindings.ts"

export interface CanvasValues {
  padding: string | null
  gap: string | null
  borderRadius: string | null
  /** sticky 的规范值:"12px" = 开着,"off" = relative,null = 不可绑(absolute / fixed) */
  sticky: string | null
  /** grid 的四个原生数字字段 + 两个类型字段(BRIEF A / C);读不到时缺省 */
  gridState?: GridCanvas | null
  /** size 的六个原生字段 + 父级布局(第 7 行);读不到时缺省 */
  sizeState?: SizeCanvas | null
  /** anchor 四条 pin 的原生字段;读不到时缺省 */
  anchorState?: AnchorCanvas | null
}

/** 单个节点的画布快照。exists=false 且没有 lookupError = 节点已不存在 */
export interface RawNode {
  exists: boolean
  lookupError?: string
  name?: string | null
  breakpointName?: string | null
  hasLayout?: boolean | null
  values?: CanvasValues | null
  /**
   * 第 4a 期:这个属性被 Framer 自己的变量绑着(`{ type: "reference", … }`)。
   * 这些属性不写、不算失败(规格 )。
   */
  /** 第 4a 期:节点存在但不在当前画布内(组件定义 / 页面模板 / 其它页)。Server API 写不了 */
  offPage?: boolean
  framerVariables?: import("../../src/core/cssValue.ts").FusedProperty[]
  error?: string | null
  /** 原生 position —— 粘性只对在流里的图层(relative / sticky)开放 */
  position?: string | null
  /**
   * 父级布局读数 —— CLI 的单列提示要看(getParent + getChildren)。
   * 没有这个字段 = 快照里读不到(off-page 快照):不判,记 stickyParentUnknown。
   */
  parentLayout?: StickyParentLayout | null
  /** 第 2 期:跨断点配对用的原生字段(和 core/breakpointOriginalPairing.ts 同一套判定) */
  originalId?: string | null
  isReplica?: boolean
  isBreakpoint?: boolean
}

export interface CodeFileError {
  name: string
  message: string
}

export interface RawSnapshot {
  codeFiles: string[]
  codeFileErrors: CodeFileError[]
  /** `CaliperVariables.ts` 原文;文件不存在为 null */
  document: string | null
  /** `CaliperBindings.ts` 原文;文件不存在为 null */
  index: string | null
  /** nodeId → 画布快照。没请求节点时为空对象 */
  nodes: Record<string, RawNode>
}

/**
 * 两个只读脚本共用的「读一个节点的记录」—— `buildSnapshotScript` 和
 * `buildPageScanScript` 输出的节点字段必须一致,读法只写这一份。
 *
 * `parentLayout` 传了就直接用(整页扫描在遍历时已经知道父级,省掉 getParent /
 * getChildren 往返,实测每次调用约 400ms);不传才回退去读父级。
 *
 * 只允许读属性 / getParent / getChildren;`scripts.test.ts` 检查脚本里没有写 API。
 */
const READ_NODE_RECORD = `function numberOrNull(value) {
  return typeof value === "number" && isFinite(value) ? value : null
}
function parentLayoutOf(parent, childCount) {
  return {
    layout: typeof parent.layout === "string" ? parent.layout : null,
    stackDirection: typeof parent.stackDirection === "string" ? parent.stackDirection : null,
    gridColumnCount: parent.gridColumnCount === "auto-fill" ? "auto-fill" : numberOrNull(parent.gridColumnCount),
    childCount: childCount,
  }
}
async function readNodeRecord(nodeId, node, breakpointName, parentLayout) {
    const record = { exists: true, name: null, breakpointName: breakpointName, hasLayout: null, values: null, framerVariables: [], error: null, originalId: null, isReplica: false, isBreakpoint: false, parentLayout: null }
    try {
      record.name = node.name || node.id
      function isReference(value) {
        return typeof value === "object" && value !== null && value.type === "reference"
      }
      const properties = ["padding", "gap", "borderRadius"]
      for (const property of properties) {
        if (isReference(node[property])) record.framerVariables.push(property)
      }
      const anchorPosition = node.position === "absolute" || node.position === "fixed"
      if (!anchorPosition && (isReference(node.top) || isReference(node.position))) record.framerVariables.push("sticky")
      if (anchorPosition && (isReference(node.top) || isReference(node.right) || isReference(node.bottom) || isReference(node.left))) record.framerVariables.push("anchor")
      if (isReference(node.width) || isReference(node.height) || isReference(node.maxWidth) || isReference(node.minWidth) || isReference(node.maxHeight) || isReference(node.minHeight)) record.framerVariables.push("size")
      function sizeValue(value) {
        if (value === undefined || value === null || isReference(value)) return null
        return typeof value === "string" || typeof value === "number" ? value : null
      }
      if (parentLayout === undefined) {
        try {
          const parentNode = await framer.getParent(nodeId)
          if (parentNode !== null && parentNode !== undefined) {
            let childCount = 0
            try {
              const children = await framer.getChildren(parentNode.id)
              childCount = Array.isArray(children) ? children.length : 0
            } catch (e) {
              childCount = 0
            }
            record.parentLayout = parentLayoutOf(parentNode, childCount)
          }
        } catch (e) {
          record.parentLayout = null
        }
      } else {
        record.parentLayout = parentLayout
      }
      var parentIsStack = record.parentLayout !== null && record.parentLayout.layout === "stack"
      const stickyTop = typeof node.top === "string" && node.top.trim() !== "" ? node.top.trim() : null
      record.values = {
        padding: node.padding === undefined || isReference(node.padding) ? null : node.padding,
        gap: node.gap === undefined || isReference(node.gap) ? null : node.gap,
        borderRadius: node.borderRadius === undefined || isReference(node.borderRadius) ? null : node.borderRadius,
        sticky: node.position === "sticky" ? (stickyTop || "0px") : node.position === "relative" ? "off" : null,
        gridState: {
          layout: node.layout === "grid" ? "grid" : node.layout === "stack" ? "stack" : null,
          columnCount: node.gridColumnCount === "auto-fill" ? "auto-fill" : numberOrNull(node.gridColumnCount),
          columnWidthType: node.gridColumnWidthType === "fixed" || node.gridColumnWidthType === "minmax" ? node.gridColumnWidthType : null,
          columnWidth: numberOrNull(node.gridColumnWidth),
          columnMinWidth: numberOrNull(node.gridColumnMinWidth),
          rowHeightType: node.gridRowHeightType === "fixed" || node.gridRowHeightType === "auto" || node.gridRowHeightType === "fit" ? node.gridRowHeightType : null,
          rowHeight: numberOrNull(node.gridRowHeight),
        },
        sizeState: {
          parentIsStack: parentIsStack,
          width: sizeValue(node.width),
          height: sizeValue(node.height),
          maxWidth: sizeValue(node.maxWidth),
          minWidth: sizeValue(node.minWidth),
          maxHeight: sizeValue(node.maxHeight),
          minHeight: sizeValue(node.minHeight),
        },
        anchorState: {
          top: sizeValue(node.top),
          right: sizeValue(node.right),
          bottom: sizeValue(node.bottom),
          left: sizeValue(node.left),
        },
      }
      record.hasLayout = node.layout !== null && node.layout !== undefined
      record.position = typeof node.position === "string" ? node.position : null
      record.originalId = typeof node.originalId === "string" && node.originalId !== "" ? node.originalId : null
      record.isReplica = node.isReplica === true
      record.isBreakpoint = node.isBreakpoint === true
    } catch (e) {
      record.error = describeError(e)
    }
    return record
  }
`

/**
 * 生成一段只读脚本:读库文件、索引文件,再按 id 读节点。
 *
 * 只允许调用 getCodeFiles / getCodeFile 的 content / getNode / getParent /
 * 读节点属性 —— `scripts.test.ts` 会检查脚本里没有写 API。
 */
export function buildSnapshotScript(nodeIds: readonly string[]): string {
  const ids = JSON.stringify([...nodeIds])
  return `const nodeIds = ${ids}
const documentFile = ${JSON.stringify(DOCUMENT_FILE)}
const indexFile = ${JSON.stringify(INDEX_FILE)}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
const out = { codeFiles: [], codeFileErrors: [], document: null, index: null, nodes: {} }
try {
  const files = await framer.getCodeFiles()
  out.codeFiles = files.map(function (file) { return file.name })
  for (const name of [documentFile, indexFile]) {
    const file = files.find(function (candidate) { return candidate.name === name })
    if (!file) continue
    try {
      if (name === documentFile) out.document = file.content
      else out.index = file.content
    } catch (e) {
      out.codeFileErrors.push({ name: name, message: describeError(e) })
    }
  }
} catch (e) {
  out.codeFileErrors.push({ name: "*", message: describeError(e) })
}
${READ_NODE_RECORD}
for (const nodeId of nodeIds) {
  try {
    const node = await framer.getNode(nodeId)
    if (!node) {
      // 第 4a 期 不在当前画布内(组件 / 模板 / 其它页)的节点也列在全局
      // getNodesWithType 里,但 getNode 拿不到。区分「不存在」和「够不着」,
      // 报告才不会被误读成图层被删了。
      let offPage = false
      let offPageName = null
      try {
        const allFrames = await framer.getNodesWithType("FrameNode")
        const found = allFrames.find(function (candidate) { return candidate.id === nodeId })
        if (found) {
          offPage = true
          offPageName = found.name || nodeId
        }
      } catch (e) {
        offPage = false
      }
      out.nodes[nodeId] = offPage
        ? { exists: false, offPage: true, name: offPageName }
        : { exists: false }
      continue
    }
    let breakpointName = null
    try {
      let current = node
      let depth = 0
      while (current && depth < 100) {
        if (current.isBreakpoint === true) {
          breakpointName = current.name || current.id
          break
        }
        current = await framer.getParent(current.id)
        depth = depth + 1
      }
    } catch (e) {
      breakpointName = null
    }
    out.nodes[nodeId] = await readNodeRecord(nodeId, node, breakpointName)
  } catch (e) {
    out.nodes[nodeId] = { exists: false, lookupError: describeError(e) }
  }
}
console.log(${JSON.stringify(OUTPUT_MARKER)} + JSON.stringify(out))
`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function badOutput(detail: string, stdout: string): CliError {
  const preview = stdout.trim().slice(-400)
  return new CliError(
    "BAD_EXEC_OUTPUT",
    `Unexpected Framer exec output: ${detail}`,
    preview.length > 0 ? `Last output was: ${preview}` : "The Framer exec call returned nothing."
  )
}

/** 从 exec 的 stdout 里取出最后一个标记行并校验形状 */
export function parseSnapshot(stdout: string): RawSnapshot {
  const line = stdout
    .split(/\r?\n/)
    .filter(candidate => candidate.startsWith(OUTPUT_MARKER))
    .pop()

  if (line === undefined) throw badOutput("the Caliper JSON marker is missing", stdout)

  let raw: unknown
  try {
    raw = JSON.parse(line.slice(OUTPUT_MARKER.length))
  } catch {
    throw badOutput("the marked payload is not valid JSON", stdout)
  }
  if (!isRecord(raw)) throw badOutput("the marked payload is not an object", stdout)

  const codeFiles = raw.codeFiles
  if (!Array.isArray(codeFiles) || !codeFiles.every((name): name is string => typeof name === "string")) {
    throw badOutput("codeFiles is not a string array", stdout)
  }
  const document = raw.document
  if (document !== null && typeof document !== "string") {
    throw badOutput("document is neither a string nor null", stdout)
  }
  const index = raw.index
  if (index !== null && typeof index !== "string") {
    throw badOutput("index is neither a string nor null", stdout)
  }
  const rawNodes = raw.nodes
  if (!isRecord(rawNodes)) throw badOutput("nodes is not an object", stdout)

  return {
    codeFiles,
    codeFileErrors: readCodeFileErrors(raw.codeFileErrors),
    document,
    index,
    nodes: readNodes(rawNodes),
  }
}

function readCodeFileErrors(raw: unknown): CodeFileError[] {
  if (!Array.isArray(raw)) return []
  const errors: CodeFileError[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    if (typeof entry.name !== "string" || typeof entry.message !== "string") continue
    errors.push({ name: entry.name, message: entry.message })
  }
  return errors
}

function readNodes(raw: Record<string, unknown>): Record<string, RawNode> {
  const nodes: Record<string, RawNode> = {}
  for (const [nodeId, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue
    nodes[nodeId] = {
      exists: value.exists === true,
      ...(value.offPage === true ? { offPage: true } : {}),
      ...(typeof value.lookupError === "string" ? { lookupError: value.lookupError } : {}),
      ...(typeof value.name === "string" ? { name: value.name } : {}),
      ...(typeof value.breakpointName === "string" ? { breakpointName: value.breakpointName } : {}),
      ...(typeof value.hasLayout === "boolean" ? { hasLayout: value.hasLayout } : {}),
      ...(typeof value.position === "string" ? { position: value.position } : {}),
      ...(value.parentLayout === null || isRecord(value.parentLayout)
        ? { parentLayout: readParentLayout(value.parentLayout) }
        : {}),
      values: readCanvasValues(value.values),
      framerVariables: readFramerVariables(value.framerVariables),
      ...(typeof value.error === "string" ? { error: value.error } : {}),
      ...(typeof value.originalId === "string" ? { originalId: value.originalId } : { originalId: null }),
      isReplica: value.isReplica === true,
      isBreakpoint: value.isBreakpoint === true,
    }
  }
  return nodes
}

function readCanvasValues(raw: unknown): CanvasValues | null {
  if (!isRecord(raw)) return null
  return {
    padding: typeof raw.padding === "string" ? raw.padding : null,
    gap: typeof raw.gap === "string" ? raw.gap : null,
    borderRadius: typeof raw.borderRadius === "string" ? raw.borderRadius : null,
    sticky: typeof raw.sticky === "string" ? raw.sticky : null,
    gridState: readGridState(raw.gridState),
    sizeState: readSizeState(raw.sizeState),
    anchorState: readAnchorState(raw.anchorState),
  }
}

function readAnchorState(raw: unknown): AnchorCanvas | null {
  if (!isRecord(raw)) return null
  const nullableText = (value: unknown): string | null =>
    typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : null
  return {
    top: nullableText(raw.top),
    right: nullableText(raw.right),
    bottom: nullableText(raw.bottom),
    left: nullableText(raw.left),
  }
}

function readSizeState(raw: unknown): SizeCanvas | null {
  if (!isRecord(raw)) return null
  const nullableText = (value: unknown): string | null =>
    typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : null
  return {
    parentIsStack: raw.parentIsStack === true,
    width: nullableText(raw.width),
    height: nullableText(raw.height),
    maxWidth: nullableText(raw.maxWidth),
    minWidth: nullableText(raw.minWidth),
    maxHeight: nullableText(raw.maxHeight),
    minHeight: nullableText(raw.minHeight),
  }
}

function readGridState(raw: unknown): GridCanvas | null {
  if (!isRecord(raw)) return null
  const nullableNumber = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null
  return {
    layout: raw.layout === "grid" ? "grid" : raw.layout === "stack" ? "stack" : null,
    columnCount:
      raw.columnCount === "auto-fill"
        ? "auto-fill"
        : nullableNumber(raw.columnCount),
    columnWidthType:
      raw.columnWidthType === "fixed" || raw.columnWidthType === "minmax" ? raw.columnWidthType : null,
    columnWidth: nullableNumber(raw.columnWidth),
    columnMinWidth: nullableNumber(raw.columnMinWidth),
    rowHeightType:
      raw.rowHeightType === "fixed" || raw.rowHeightType === "auto" || raw.rowHeightType === "fit"
        ? raw.rowHeightType
        : null,
    rowHeight: nullableNumber(raw.rowHeight),
  }
}

function readParentLayout(raw: unknown): StickyParentLayout | null {
  if (!isRecord(raw)) return null
  const columnCount = raw.gridColumnCount
  return {
    layout: typeof raw.layout === "string" ? raw.layout : null,
    stackDirection: typeof raw.stackDirection === "string" ? raw.stackDirection : null,
    gridColumnCount:
      columnCount === "auto-fill"
        ? "auto-fill"
        : typeof columnCount === "number" && Number.isFinite(columnCount)
          ? columnCount
          : null,
    childCount:
      typeof raw.childCount === "number" && Number.isFinite(raw.childCount) ? raw.childCount : 0,
  }
}

const FUSED_PROPERTIES = ["padding", "gap", "borderRadius", "sticky", "grid", "size", "anchor"] as const

function readFramerVariables(raw: unknown): import("../../src/core/cssValue.ts").FusedProperty[] {
  if (!Array.isArray(raw)) return []
  const out: import("../../src/core/cssValue.ts").FusedProperty[] = []
  for (const name of raw) {
    if (typeof name !== "string") continue
    const match = FUSED_PROPERTIES.find(property => property === name)
    if (match !== undefined && !out.includes(match)) out.push(match)
  }
  return out
}

// ─────────────────────────────────────────────────────────────
// 整页扫描(`caliper scan --page`)—— 同一份节点读法,按页遍历
// ─────────────────────────────────────────────────────────────

/** 整页扫描读到的节点:和快照同一份读法,外加遍历才知道的 `id` */
export type PageScanNode = RawNode & { id: string }

export interface RawPageScan {
  codeFiles: string[]
  codeFileErrors: CodeFileError[]
  /** `CaliperVariables.ts` 原文;文件不存在为 null */
  document: string | null
  /** `CaliperBindings.ts` 原文;文件不存在为 null */
  index: string | null
  /** 命中的页;没有这一页时是 null */
  page: { id: string; path: string } | null
  /** 项目的可用页面(PAGE_NOT_FOUND 时报给用户) */
  availablePages: { id: string; path: string }[]
  /** 页面枚举 / 断点树读取失败 —— 不是「没有这一页」,调用方必须报出来 */
  scanError: string | null
  /** nodeId → 节点记录(含 id);没命中页时为空对象 */
  nodes: Record<string, PageScanNode>
}

/**
 * 生成一段只读脚本:按 `page.path` 找到页,收集该页各断点根节点下的全部
 * FrameNode 子孙(同一份 `readNodeRecord` 读法),外加库文件和索引原文。
 *
 * 只允许 getCodeFiles / getNodesWithType / getNode / getChildren / getParent /
 * 读节点属性 —— `scripts.test.ts` 会检查脚本里没有写 API。
 */
export function buildPageScanScript(pagePath: string): string {
  const wanted = String(pagePath).trim()
  return `const pagePath = ${JSON.stringify(wanted)}
const documentFile = ${JSON.stringify(DOCUMENT_FILE)}
const indexFile = ${JSON.stringify(INDEX_FILE)}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
const out = { codeFiles: [], codeFileErrors: [], document: null, index: null, page: null, availablePages: [], nodes: {}, scanError: null }
try {
  const files = await framer.getCodeFiles()
  out.codeFiles = files.map(function (file) { return file.name })
  for (const name of [documentFile, indexFile]) {
    const file = files.find(function (candidate) { return candidate.name === name })
    if (!file) continue
    try {
      if (name === documentFile) out.document = file.content
      else out.index = file.content
    } catch (e) {
      out.codeFileErrors.push({ name: name, message: describeError(e) })
    }
  }
} catch (e) {
  out.codeFileErrors.push({ name: "*", message: describeError(e) })
}
${READ_NODE_RECORD}
try {
  const pages = await framer.getNodesWithType("WebPageNode")
  let found = null
  for (const page of pages) {
    const path = typeof page.path === "string" ? page.path : ""
    out.availablePages.push({ id: page.id, path: path })
    if (found === null && path.trim() === pagePath) found = page
  }
  if (found !== null) {
    out.page = { id: found.id, path: typeof found.path === "string" ? found.path : pagePath }
    // 按层并发遍历:每次 getChildren 往返约 400ms,串行扫整页必超时(实测)。
    // getChildren 返回的节点对象自带全部属性,直接进 readNodeRecord;
    // FrameNode 判定用 __class,不再单独拉全项目图层列表。
    const visited = {}
    for (const root of await framer.getChildren(found.id)) {
      // 断点根节点自己不是待绑定图层;它的名字就是子孙副本的断点名
      if (root.isBreakpoint !== true) continue
      const breakpointName = root.name || root.id
      let frontier = [root]
      while (frontier.length > 0) {
        const lists = await Promise.all(frontier.map(function (node) {
          return framer.getChildren(node.id).then(
            function (children) { return { children: children } },
            function (e) { return { error: describeError(e) } }
          )
        }))
        const next = []
        for (let i = 0; i < frontier.length; i++) {
          const parent = frontier[i]
          const list = lists[i]
          if (list.children === undefined) {
            const label = parent.name || parent.id
            if (out.scanError === null) {
              out.scanError = parent === root
                ? "breakpoint tree read failed for " + label + ": " + list.error
                : "subtree read failed under " + label + ": " + list.error
            }
            continue
          }
          const children = Array.isArray(list.children) ? list.children : []
          const parentLayout = parentLayoutOf(parent, children.length)
          for (const node of children) {
            if (!node || typeof node.id !== "string" || visited[node.id]) continue
            visited[node.id] = true
            const isFrame = typeof node.__class === "string" ? node.__class === "FrameNode" : true
            if (!isFrame) continue
            out.nodes[node.id] = await readNodeRecord(node.id, node, breakpointName, parentLayout)
            next.push(node)
          }
        }
        frontier = next
      }
    }
  }
} catch (e) {
  // 页面枚举 / 断点树读不出:不是「没有这一页」,必须让调用方看得见
  out.scanError = "page enumeration failed: " + describeError(e)
}
console.log(${JSON.stringify(OUTPUT_MARKER)} + JSON.stringify(out))
`
}

/** 从 exec 的 stdout 里解析整页扫描输出;形状坏了报 BAD_EXEC_OUTPUT */
export function parsePageScan(stdout: string): RawPageScan {
  const line = stdout
    .split(/\r?\n/)
    .filter(candidate => candidate.startsWith(OUTPUT_MARKER))
    .pop()

  if (line === undefined) throw badOutput("the Caliper JSON marker is missing", stdout)

  let raw: unknown
  try {
    raw = JSON.parse(line.slice(OUTPUT_MARKER.length))
  } catch {
    throw badOutput("the marked payload is not valid JSON", stdout)
  }
  if (!isRecord(raw)) throw badOutput("the marked payload is not an object", stdout)

  const codeFiles = raw.codeFiles
  if (!Array.isArray(codeFiles) || !codeFiles.every((name): name is string => typeof name === "string")) {
    throw badOutput("codeFiles is not a string array", stdout)
  }
  const document = raw.document
  if (document !== null && typeof document !== "string") {
    throw badOutput("document is neither a string nor null", stdout)
  }
  const index = raw.index
  if (index !== null && typeof index !== "string") {
    throw badOutput("index is neither a string nor null", stdout)
  }
  const rawNodes = raw.nodes
  if (!isRecord(rawNodes)) throw badOutput("nodes is not an object", stdout)

  const nodes: Record<string, PageScanNode> = {}
  for (const [id, node] of Object.entries(readNodes(rawNodes))) {
    nodes[id] = { ...node, id }
  }
  return {
    codeFiles,
    codeFileErrors: readCodeFileErrors(raw.codeFileErrors),
    document,
    index,
    page: readPageRef(raw.page),
    availablePages: readPageRefs(raw.availablePages),
    scanError: typeof raw.scanError === "string" ? raw.scanError : null,
    nodes,
  }
}

function readPageRef(raw: unknown): { id: string; path: string } | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== "string" || typeof raw.path !== "string") return null
  return { id: raw.id, path: raw.path }
}

function readPageRefs(raw: unknown): { id: string; path: string }[] {
  if (!Array.isArray(raw)) return []
  const out: { id: string; path: string }[] = []
  for (const entry of raw) {
    const ref = readPageRef(entry)
    if (ref !== null) out.push(ref)
  }
  return out
}

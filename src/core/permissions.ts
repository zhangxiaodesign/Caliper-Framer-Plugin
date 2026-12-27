/**
 * 每个写动作 → 它需要的受保护操作 —— 全项目唯一一张表。
 *
 * 审核打回第 1 条:之前只在**写盘那一层**查权限,界面入口不查,于是没权限时按钮照样
 * 能点、内存文档照改、写盘才发现没权限。现在每个写入口都从这张表算出 `disabled`,
 * 并在处理函数开头用 `framer.isAllowedTo(...)` 再查一次(权限可能在点击之后才变)。
 *
 * 受保护操作只有这四个(查 `@framer/plugin` 4.0.3 的 permissions.d.ts,对照所有
 * `framer.*` 调用得出)。`setSelection` / `zoomIntoView` / `navigateTo` / `notify` /
 * 所有 `get*` 都不受保护。
 *
 * 纯函数、不碰 framer —— 动作表可以单测。
 */

export type ProtectedAction =
  | "createCodeFile"
  | "CodeFile.setFileContent"
  | "Node.setPluginData"
  | "Node.setAttributes"

/** 一个动作碰哪两处状态:库(code file)和画布(节点)。 */
export interface ActionNeeds {
  library: boolean
  canvas: boolean
}

/**
 * 动作总表()。
 *
 * 编排依据:只写库 = library;只写画布 = canvas;两边都写 = 两者。
 * 「删除 variable」和「adopt」都会同时改库和当前页的绑定,所以是两者。
 */
export const ACTIONS = {
  // ── 只写库 ──────────────────────────────────────────────
  "library.createVariable": { library: true, canvas: false },
  "library.updateVariable": { library: true, canvas: false },
  "library.setVariableValue": { library: true, canvas: false },
  "library.createPreset": { library: true, canvas: false },
  "library.updatePreset": { library: true, canvas: false },
  "library.removePreset": { library: true, canvas: false },
  "library.updatePresetFromLayer": { library: true, canvas: false },
  "library.import": { library: true, canvas: false },

  // ── 只写画布 ────────────────────────────────────────────
  "canvas.setBinding": { library: false, canvas: true },
  "canvas.setLinked": { library: false, canvas: true },
  "canvas.setUnifiedMode": { library: false, canvas: true },
  "canvas.setRawValue": { library: false, canvas: true },
  "canvas.restore": { library: false, canvas: true },
  "canvas.applyPreset": { library: false, canvas: true },
  "canvas.sync": { library: false, canvas: true },
  "canvas.clearOrphans": { library: false, canvas: true },

  // ── 两边都写 ────────────────────────────────────────────
  /** 删除 variable 会顺手解掉当前页的绑定 */
  "library.removeVariable": { library: true, canvas: true },
  /** 从选中图层新建 variable 并绑定(adopt) */
  "canvas.adopt": { library: true, canvas: true },
  /** Reset(Clear all bindings + 清空库) */
  "library.reset": { library: true, canvas: true },
  /** 第 6 期:Cmd+Z / Shift+Cmd+Z —— 库和受影响的图层一起回去 */
  "history.undo": { library: true, canvas: true },
} as const satisfies Record<string, ActionNeeds>

export type ActionId = keyof typeof ACTIONS

/** 运行时可渲染的权限快照 —— 由 usePermissionChecks() 提供 */
export interface PermissionChecks {
  createCodeFile: boolean
  setFileContent: boolean
  setAttributes: boolean
  setPluginData: boolean
}

/**
 * 这个动作需要的受保护操作。库文件是否已存在,决定查 `createCodeFile` 还是
 * `CodeFile.setFileContent`(两者是分开的权限)。
 */
export function requiredProtected(action: ActionId, docExists: boolean): ProtectedAction[] {
  const needs = ACTIONS[action] as ActionNeeds
  const out: ProtectedAction[] = []
  if (needs.library) {
    out.push(docExists ? "CodeFile.setFileContent" : "createCodeFile")
  }
  if (needs.canvas) {
    out.push("Node.setPluginData", "Node.setAttributes")
  }
  return out
}

function check(checks: PermissionChecks, action: ProtectedAction): boolean {
  switch (action) {
    case "createCodeFile":
      return checks.createCodeFile
    case "CodeFile.setFileContent":
      return checks.setFileContent
    case "Node.setPluginData":
      return checks.setPluginData
    case "Node.setAttributes":
      return checks.setAttributes
  }
}

/** 这个动作现在能不能做 —— 界面 `disabled` 的唯一来源 */
export function isAllowed(
  action: ActionId,
  docExists: boolean,
  checks: PermissionChecks
): boolean {
  return requiredProtected(action, docExists).every(method => check(checks, method))
}

/**
 * 置灰时给用户看的原因(文案 key,由 UI 层翻译)。能做的动作返回 null。
 * `readOnly-project` 语义 = 这个项目里连画布都写不了。
 */
export type PermissionReason = "perm.needLibrary" | "perm.needCanvas"

export function permissionReason(
  action: ActionId,
  docExists: boolean,
  checks: PermissionChecks
): PermissionReason | null {
  const needs = ACTIONS[action] as ActionNeeds
  if (needs.library && !isAllowed(action, docExists, checks)) return "perm.needLibrary"
  if (needs.canvas && !isAllowed(action, docExists, checks)) return "perm.needCanvas"
  return null
}

/** 只读项目:画布和库都写不了(比如用只读链接打开项目) */
export function isReadOnlyProject(docExists: boolean, checks: PermissionChecks): boolean {
  const canvas = isAllowed("canvas.setBinding", docExists, checks)
  const library = isAllowed("library.createVariable", docExists, checks)
  return !canvas && !library
}

/**
 * 闸门:useCaliper 里每个「会写东西的处理函数」都要在这张表里有动作。
 *
 * key = useCaliper 里导出的处理函数名(和 return 的对象键同名);
 * value = 它对应的动作 id。新增写路径却没登记,`permissionsGate.test.ts` 会红。
 */
export const WRITE_HANDLER_ACTIONS = {
  addVariable: "library.createVariable",
  updateVariable: "library.updateVariable",
  setVariableValue: "library.setVariableValue",
  removeVariable: "library.removeVariable",
  setBindingScoped: "canvas.setBinding",
  setLinked: "canvas.setLinked",
  usePreset: "canvas.applyPreset",
  createPreset: "library.createPreset",
  createPresetById: "library.createPreset",
  updatePreset: "library.updatePreset",
  removePreset: "library.removePreset",
  savePresetFromSelection: "library.updatePresetFromLayer",
  unbindVariableOnPage: "canvas.clearOrphans",
  clearUnresolvedOnPage: "canvas.clearOrphans",
  clearUnresolvedAllPages: "canvas.clearOrphans",
  clearAllBindings: "canvas.clearOrphans",
  resetEverything: "library.reset",
  setUnifiedMode: "canvas.setUnifiedMode",
  reapplyBindings: "canvas.restore",
  setRawValue: "canvas.setRawValue",
  setSizeRaw: "canvas.setRawValue",
  setRadiusRaw: "canvas.setRawValue",
  setAnchorRaw: "canvas.setRawValue",
  adoptSizeValue: "library.setVariableValue",
  importDocument: "library.import",
  undoLastImport: "library.import",
  createVariableFromValue: "canvas.adopt",
  createSizeVariableFromValue: "canvas.adopt",
  createRadiusVariableFromValue: "canvas.adopt",
  historyStep: "history.undo",
} as const satisfies Record<string, ActionId>

/**
 * 会写盘、但**只由已检查的入口调用**、因此自己不查权限的内部函数 —— 结构闸门里
 * 唯一允许不进动作表的。每次新增都要写明理由,闸门会断言这张名单精确匹配。
 */
export const WRITE_HANDLER_EXEMPTIONS: Record<string, string> = {
  /** 画布根变化时重新归纳断点 —— 系统自动落盘,没有 UI 入口 */
  refreshBreakpoints: "system: canvas-root breakpoint resync, no UI entry",
  /** 只被 addVariable 调用,权限已在 addVariable 入口查过 */
  createVariableById: "internal: called only from addVariable (checked at entry)",
  /** 只由撞名对话触发,权限已在 addVariable 入口查过 */
  reconnectVariable: "internal: called only from addVariable collision dialog (checked at entry)",
  /** 第 2 期:订阅到外部改动后合并落盘 —— 系统驱动,没有 UI 入口;权限在函数体里用 can() 现查 */
  applyExternalCodeFiles: "system: code-file subscription merge; checks library.updateVariable before writing",
}

/**
 * CLI 的错误形状。所有失败都以 JSON 走到 stdout,并让进程以非零码退出 ——
 * agent 不该靠解析人类可读的报错来判断失败。
 */

export type ErrorCode =
  | "USAGE"
  | "SESSION_NOT_FOUND"
  | "EXEC_FAILED"
  | "BAD_EXEC_OUTPUT"
  | "INDEX_MISSING"
  | "NODE_NOT_FOUND"
  /** 第 3b 期写库 */
  | "INVALID_VALUE"
  | "VARIABLE_NOT_FOUND"
  | "BREAKPOINT_NOT_FOUND"
  | "CATEGORY_NOT_FOUND"
  | "LIBRARY_UNREADABLE"
  | "DELETE_IN_USE"
  | "BATCH_FAILED"
  | "PLAN_INVALID"
  | "CONFLICT"
  | "PERMISSION"
  | "UNKNOWN_WRITE_STATE"
  | "HISTORY_NOT_FOUND"
  | "HISTORY_INVALID"
  /** 第 3c 期写绑定 */
  | "CATEGORY_MISMATCH"
  | "CANVAS_WRITE_FAILED"
  /** 第 4a 期:预设套用 */
  | "PRESET_NOT_FOUND"
  | "PRESET_UNSUPPORTED"
  /** 第 4a 期:节点在组件 / 页面模板 / 其它页,Server API 地址不到 */
  | "NODE_OFF_PAGE"
  /** 第 4c 期:MCP 快照 / 结果文件读不懂,或和当前请求对不上 */
  | "SNAPSHOT_INVALID"
  /** B4:锚点只能绑在绝对定位 / 固定定位的图层上 */
  | "ANCHOR_NOT_POSITIONED"
  /** :组件实例控件 */
  | "CONTROL_NOT_FOUND"
  | "CONTROL_TYPE_UNSUPPORTED"
  | "CONTROL_READ_FAILED"
  | "FRAMER_VARIABLE"

export class CliError extends Error {
  readonly code: ErrorCode
  readonly hint: string | null

  constructor(code: ErrorCode, message: string, hint: string | null = null) {
    super(message)
    this.name = "CliError"
    this.code = code
    this.hint = hint
  }
}

export interface ErrorBody {
  ok: false
  code: string
  message: string
  hint?: string
}

export function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof CliError) {
    return error.hint === null
      ? { ok: false, code: error.code, message: error.message }
      : { ok: false, code: error.code, message: error.message, hint: error.hint }
  }
  return {
    ok: false,
    code: "INTERNAL",
    message: error instanceof Error ? error.message : String(error),
  }
}

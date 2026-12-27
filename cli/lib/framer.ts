/**
 * 唯一的 Framer 访问层:官方远程 Framer MCP(mcp-remote stdio 桥)。
 *
 * 不读、不写、不存凭据 —— 只复用用户已有的 OAuth 缓存(~/.mcp-auth,
 * )。需要登录就停下报错,等用户本人登录。
 *
 * 生成的脚本由 framerShim.ts 拼接 framer 兼容层;本层负责:
 * - open_project 拿会话句柄(同一 CLI 进程内复用);
 * - exec 后归一化 console 输出交给各标记解析器:优先用 shim 捕获、经
 * result 字段完整带回的输出(MCP 对 console.log 的捕获每行截约 2000
 * 字符,2026-12-20 真机实测);捕获缺失时回退剥 `[log] ` 前缀;
 * - 把 branchChange(首次写入自动建分支)警示到 stderr,不破坏 JSON 契约;
 * - MCP error / isError / 程序报错 / 超时 / 登录失败 → CliError。
 */

import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { APP_VERSION } from "../../src/version.ts"
import { buildFramerShim, CALIPER_CAPTURE_VAR } from "./framerShim.ts"
import { CliError } from "./errors.ts"

export interface SessionInfo {
  /** open_project 返回的会话句柄;每个 MCP 工具都要带 */
  id: string
  projectId: string
}

export interface CliDeps {
  /** 经 MCP 打开项目,返回可复用的会话句柄 */
  openSession(projectId: string): Promise<SessionInfo>
  /** 跑一段程序(只读或写),返回归一化后的 console 输出(解析交给各标记解析器) */
  exec(sessionId: string, source: string): Promise<string>
}

const MCP_SERVER_URL = "https://mcp.framer.com/mcp"

/** 解析仓库本地锁定的 mcp-remote 入口,不走 npx 临时拉取 */
export function resolveMcpRemoteEntry(): string {
  const entry = fileURLToPath(new URL("../../node_modules/mcp-remote/dist/proxy.js", import.meta.url))
  if (!existsSync(entry)) {
    throw new CliError(
      "EXEC_FAILED",
      "Local mcp-remote binary is missing",
      "Run `npm ci` in the Caliper repository before running the CLI."
    )
  }
  return entry
}
const DEFAULT_TIMEOUT_MS = 180_000
const PROTOCOL_VERSION = "2025-06-18"
const LOG_PREFIX = "[log] "
/** stderr 留多少字符用于报错提示 */
const STDERR_TAIL_LIMIT = 2000
/** 最多留多少行 stderr */
const STDERR_TAIL_LINES = 40

/** 像登录 / 授权失败的文本 —— 给「等用户登录」的提示 */
const AUTH_PATTERN = /sign ?in|log ?in|authenticat|authoriz|unauthoriz|\b401\b|\b403\b|credential|not authenticated/i

export function looksLikeAuthError(text: string): boolean {
  return AUTH_PATTERN.test(text)
}

const LOGIN_HINT =
  "Framer MCP requires sign-in. Complete the sign-in flow for the account that owns this project (for example, open the MCP connection once in your browser or MCP client), then retry. The CLI never attempts interactive login."

/**
 * 拼要发给 MCP exec 的完整程序:shim + 脚本 + 尾部 return。
 * 尾部 return 把 shim 捕获的 console 输出经 result 字段带回(不截断);
 * 运行时支持顶层 await / return(探针实测),所以追加 return 合法。
 */
export function buildExecProgram(projectId: string, source: string): string {
  return `${buildFramerShim({ projectId })}\n${source}\nreturn { ${CALIPER_CAPTURE_VAR} }`
}

/** 从 exec 的 result 里取 shim 捕获的输出;没有捕获返回 null(走回退) */
export function extractCapturedOutput(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null
  const captured = (result as Record<string, unknown>)[CALIPER_CAPTURE_VAR]
  if (typeof captured === "string") return captured
  if (Array.isArray(captured)) {
    return captured.filter((line): line is string => typeof line === "string").join("\n")
  }
  return null
}

/** exec 的 console 输出去掉 mcp-remote 的 `[log] ` 前缀,原样交给标记解析器 */
export function normalizeExecOutput(raw: string): string {
  return raw
    .split("\n")
    .map(line => (line.startsWith(LOG_PREFIX) ? line.slice(LOG_PREFIX.length) : line))
    .join("\n")
}

interface OpenProjectInfo {
  session: string
  projectId: string | null
}

/** open_project 文本首行:`Opened <id>. Pass session <handle> to every tool …` */
export function parseOpenProjectResult(text: string): OpenProjectInfo {
  const firstLine = text.split(/\r?\n/)[0] ?? ""
  const match = /^Opened\s+(\S+)\.\s*Pass session\s+(\S+)/.exec(firstLine)
  if (match === null) {
    const preview = firstLine.trim().slice(0, 200)
    throw new CliError(
      "BAD_EXEC_OUTPUT",
      "Could not parse the Framer MCP open_project result",
      preview.length > 0 ? `First line was: ${preview}` : "The open_project call returned no text."
    )
  }
  return { session: match[2]!, projectId: match[1]! }
}

interface BranchChange {
  previousBranch?: { id?: string; title?: string } | null
  activeBranch?: { id?: string; title?: string } | null
}

/** 程序报错时 exec 把错误放在 output.error(不置 isError);没报错返回 null */
export function execScriptError(output: Record<string, unknown>): string | null {
  const scriptError = output.error
  return typeof scriptError === "string" && scriptError.length > 0 ? scriptError : null
}

/** 从 exec 输出里找 branchChange(MCP 首次写入自动建分支时返回) */
export function extractBranchChange(value: unknown): BranchChange | null {
  if (typeof value !== "object" || value === null) return null
  const record = value as Record<string, unknown>
  for (const key of ["branchChange", "change"]) {
    const candidate = record[key]
    if (typeof candidate === "object" && candidate !== null) return candidate as BranchChange
  }
  return null
}

export function formatBranchChangeWarning(change: BranchChange): string {
  const previous = change.previousBranch?.title ?? change.previousBranch?.id ?? "?"
  const active = change.activeBranch?.title ?? change.activeBranch?.id ?? "?"
  return `caliper: Framer moved this write to branch "${active}" (it was on "${previous}"). The change is not on main until that branch is merged.`
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

interface RpcError {
  code?: unknown
  message?: unknown
}

/** 一次 CLI 进程内复用的 mcp-remote 连接;进程退出时清理子进程 */
class McpBridge {
  private child: ChildProcess | null = null
  private stdoutBuffer = ""
  private stderrTail: string[] = []
  private nextRequestId = 1
  private pending = new Map<number, PendingCall>()
  private handshake: Promise<void> | null = null
  /** 会话句柄 → 项目 id(shim 注入 getProjectInfo 用) */
  private sessionProjects = new Map<string, string>()
  private timeoutMs: number

  constructor(timeoutMs: number) {
    this.timeoutMs = timeoutMs
    process.once("exit", () => {
      try {
        this.child?.kill("SIGKILL")
      } catch {
        // 进程已经在退出,杀不掉就算了
      }
    })
  }

  private stderrText(): string {
    return this.stderrTail.join("").slice(-STDERR_TAIL_LIMIT)
  }

  private errorHint(detail: string): string | null {
    return looksLikeAuthError(detail) || looksLikeAuthError(this.stderrText()) ? LOGIN_HINT : null
  }

  private killChild(): void {
    if (this.child !== null) {
      try {
        this.child.kill("SIGKILL")
      } catch {
        // 已经退出
      }
    }
  }

  private failPending(error: CliError): void {
    for (const [, call] of this.pending) {
      clearTimeout(call.timer)
      call.reject(error)
    }
    this.pending.clear()
  }

  private async ensureHandshake(): Promise<void> {
    if (this.handshake !== null) return this.handshake
    this.handshake = this.connect()
    try {
      await this.handshake
    } catch (error) {
      this.handshake = null
      throw error
    }
  }

  private async connect(): Promise<void> {
    this.stderrTail = []
    const entry = resolveMcpRemoteEntry()
    const child = spawn(process.execPath, [entry, MCP_SERVER_URL], {
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.child = child
    // mcp-remote 是长连接;不 unref 的话 CLI 跑完也退不了(子进程吊着事件循环)。
    // 退出时由 process 的 exit 钩子 kill;单次调用期间有 timeout 定时器吊着循环。
    child.unref()
    for (const stream of child.stdio) {
      ;(stream as { unref?: () => void } | null)?.unref?.()
    }

    child.stdout.on("data", (chunk: Buffer) => {
      this.stdoutBuffer += String(chunk)
      let index = -1
      while ((index = this.stdoutBuffer.indexOf("\n")) >= 0) {
        const line = this.stdoutBuffer.slice(0, index).trim()
        this.stdoutBuffer = this.stdoutBuffer.slice(index + 1)
        if (line.length === 0) continue
        let message: unknown
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (typeof message !== "object" || message === null) continue
        const record = message as Record<string, unknown>
        if (typeof record.id === "number" && this.pending.has(record.id)) {
          const call = this.pending.get(record.id)!
          this.pending.delete(record.id)
          clearTimeout(call.timer)
          if ("error" in record && typeof record.error === "object" && record.error !== null) {
            call.reject(new Error(describeRpcError(record.error as RpcError)))
          } else {
            call.resolve(record.result)
          }
        }
      }
    })

    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail.push(String(chunk))
      if (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.shift()
    })

    child.on("error", error => {
      this.child = null
      this.handshake = null
      this.failPending(
        new CliError(
          "EXEC_FAILED",
          `Could not start the Framer MCP bridge: ${error.message}`,
          "Check that npx is available (Node 24 or newer), then retry."
        )
      )
    })

    child.on("close", code => {
      const detail = this.stderrText() || `(no output, exit code ${code})`
      this.child = null
      this.handshake = null
      this.failPending(
        new CliError("EXEC_FAILED", `Framer MCP process exited: ${detail}`, this.errorHint(detail))
      )
    })

    // 握手:initialize → initialized 通知
    await this.call("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "caliper-cli", version: APP_VERSION },
    }, 60_000)
    const connectedChild = this.child
    if (connectedChild === null || connectedChild.stdin === null) {
      throw new CliError(
        "EXEC_FAILED",
        "Framer MCP process exited during the handshake",
        this.errorHint(this.stderrText())
      )
    }
    connectedChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
  }

  private call(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextRequestId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.killChild()
        this.handshake = null
        reject(
          new CliError(
            "EXEC_FAILED",
            `Framer MCP call ${method} timed out after ${timeoutMs} ms`,
            looksLikeAuthError(this.stderrText())
              ? LOGIN_HINT
              : "Check the Framer MCP connection, then retry."
          )
        )
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      const child = this.child
      if (child === null || child.stdin === null) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new CliError("EXEC_FAILED", "The Framer MCP bridge is not writable", null))
        return
      }
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new CliError("EXEC_FAILED", `Could not write to the Framer MCP bridge: ${String(error)}`, null))
      }
    })
  }

  private async toolResult(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    await this.ensureHandshake()
    const result = await this.call("tools/call", { name, arguments: args }, timeoutMs)
    if (typeof result !== "object" || result === null) {
      throw new CliError("EXEC_FAILED", `Framer MCP ${name} returned no result`, "Retry the command.")
    }
    const record = result as Record<string, unknown>
    if (record.isError === true) {
      const text = toolText(record)
      throw new CliError(
        "EXEC_FAILED",
        `Framer MCP ${name} failed: ${text}`,
        this.errorHint(text) ?? "Run the same call by hand in the Framer MCP to see the full error."
      )
    }
    return record
  }

  async openSession(projectId: string): Promise<SessionInfo> {
    const record = await this.toolResult("open_project", { projectId }, this.timeoutMs)
    const parsed = parseOpenProjectResult(toolText(record))
    const meta = record._meta
    const metaProjectId =
      typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>)["com.framer/projectId"] : undefined
    const resolvedProjectId =
      typeof metaProjectId === "string" && metaProjectId.length > 0 ? metaProjectId : parsed.projectId
    if (resolvedProjectId !== null) this.sessionProjects.set(parsed.session, resolvedProjectId)
    return { id: parsed.session, projectId: resolvedProjectId ?? projectId }
  }

  async exec(sessionId: string, source: string): Promise<string> {
    const projectId = this.sessionProjects.get(sessionId)
    if (projectId === undefined) {
      throw new Error(`Framer session ${sessionId} was not opened by this CLI process`)
    }
    const record = await this.toolResult("exec", { session: sessionId, program: buildExecProgram(projectId, source) }, this.timeoutMs)
    const structured = record.structuredContent
    if (typeof structured !== "object" || structured === null) {
      throw new CliError("EXEC_FAILED", "Framer MCP exec returned no structured content", "Retry the command; if it repeats, reopen the project session.")
    }
    const output = (structured as Record<string, unknown>).output
    if (typeof output !== "object" || output === null) return ""
    const outputRecord = output as Record<string, unknown>
    // 程序抛错时 exec 不置 isError,错误在 output.error 里(2026-12-20 真机实测);
    // 如实报 EXEC_FAILED,不能静默返回空串让标记解析器猜。
    const scriptError = execScriptError(outputRecord)
    if (scriptError !== null) {
      throw new CliError(
        "EXEC_FAILED",
        `Framer exec program failed: ${scriptError}`,
        this.errorHint(scriptError) ?? "Run the same program by hand in the Framer MCP to see the full error."
      )
    }
    const branchChange = extractBranchChange(outputRecord) ?? extractBranchChange(structured)
    if (branchChange !== null) {
      process.stderr.write(formatBranchChangeWarning(branchChange) + "\n")
    }
    // 主通道:shim 捕获、经 result 完整带回;回退:console.log 捕获(会截断)
    const captured = extractCapturedOutput(outputRecord.result)
    if (captured !== null) return captured
    const raw = typeof outputRecord.output === "string" ? outputRecord.output : ""
    return normalizeExecOutput(raw)
  }
}

function describeRpcError(error: RpcError): string {
  const message = typeof error.message === "string" ? error.message : JSON.stringify(error)
  return typeof error.code === "number" ? `Framer MCP error ${error.code}: ${message}` : `Framer MCP error: ${message}`
}

function toolText(record: Record<string, unknown>): string {
  const content = record.content
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === "object" && item !== null && (item as Record<string, unknown>).type === "text") {
      const text = (item as Record<string, unknown>).text
      if (typeof text === "string") parts.push(text)
    }
  }
  return parts.join("\n")
}

export function realDeps(options: { timeoutMs?: number } = {}): CliDeps {
  const bridge = new McpBridge(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  return {
    openSession: projectId => bridge.openSession(projectId),
    exec: (sessionId, source) => bridge.exec(sessionId, source),
  }
}

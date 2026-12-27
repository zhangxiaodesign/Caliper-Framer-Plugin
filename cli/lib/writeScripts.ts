/**
 * 第 3b 期:写库脚本 —— 读、比对、写、读回都在**同一个** `npx @framer/agent exec` 里完成。
 *
 * 规则:
 * - 脚本带期望原文;现状不同就**不写**,返回 conflict;
 * - 写后读回,内容一致才算成功;读回滞后时等几秒再读;
 * - 不重试写。断线 / 超时由调用方另跑一次只读脚本判定,绝不重复写。
 */

import { CliError } from "./errors.ts"

export const WRITE_MARKER = "CALIPER_WRITE:"
export const READ_MARKER = "CALIPER_READ:"

export type WriteStatus = "ok" | "conflict" | "readback-mismatch" | "permission" | "error"

export interface WriteScriptResult {
  status: WriteStatus
  current: string | null
  readback: string | null
  wrote: boolean
  detail: string | null
}

export interface WriteScriptInput {
  fileName: string
  /** null = 期望文件不存在 */
  expected: string | null
  next: string
  /** 读回不一致时每次等待多久 */
  waitMs?: number
  /** 读回最多尝试几次(第一次立即读) */
  attempts?: number
}

export function buildWriteScript(input: WriteScriptInput): string {
  const waitMs = input.waitMs ?? 2000
  const attempts = input.attempts ?? 3
  return `const fileName = ${JSON.stringify(input.fileName)}
const expected = ${JSON.stringify(input.expected)}
const next = ${JSON.stringify(input.next)}
const waitMs = ${JSON.stringify(waitMs)}
const attempts = ${JSON.stringify(attempts)}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
async function readFile() {
  const files = await framer.getCodeFiles()
  const file = files.find(function (candidate) { return candidate.name === fileName }) || null
  return { content: file ? file.content : null, file: file }
}
function allowed(action) {
  if (typeof framer.isAllowedTo !== "function") return true
  try { return framer.isAllowedTo(action) } catch (e) { return true }
}
const out = { status: "unknown", current: null, readback: null, detail: null, wrote: false }
try {
  const first = await readFile()
  out.current = first.content
  if (first.content !== expected) {
    out.status = "conflict"
  } else if (!first.file) {
    if (!allowed("createCodeFile")) {
      out.status = "permission"
      out.detail = "createCodeFile"
    } else {
      await framer.createCodeFile(fileName, next)
      out.wrote = true
    }
  } else if (!allowed("CodeFile.setFileContent")) {
    out.status = "permission"
    out.detail = "CodeFile.setFileContent"
  } else {
    await first.file.setFileContent(next)
    out.wrote = true
  }
  if (out.status === "unknown") {
    let matched = false
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await new Promise(function (resolve) { setTimeout(resolve, waitMs) })
      const now = await readFile()
      out.readback = now.content
      if (now.content === next) { matched = true; break }
    }
    out.status = matched ? "ok" : "readback-mismatch"
  }
} catch (e) {
  out.status = "error"
  out.detail = describeError(e)
}
console.log(${JSON.stringify(WRITE_MARKER)} + JSON.stringify(out))
`
}

export function buildReadbackScript(fileName: string): string {
  return `const fileName = ${JSON.stringify(fileName)}
function describeError(e) {
  if (e && typeof e.message === "string") return e.message
  return String(e)
}
const out = { content: null, exists: false, error: null }
try {
  const files = await framer.getCodeFiles()
  const file = files.find(function (candidate) { return candidate.name === fileName }) || null
  out.exists = file !== null
  out.content = file ? file.content : null
} catch (e) {
  out.error = describeError(e)
}
console.log(${JSON.stringify(READ_MARKER)} + JSON.stringify(out))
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

const STATUSES: readonly WriteStatus[] = ["ok", "conflict", "readback-mismatch", "permission", "error"]

export function parseWriteResult(stdout: string): WriteScriptResult {
  const raw = markedPayload(stdout, WRITE_MARKER)
  if (!isRecord(raw) || !STATUSES.includes(raw.status as WriteStatus)) {
    throw new CliError("BAD_EXEC_OUTPUT", "Framer write script returned an unknown status")
  }
  return {
    status: raw.status as WriteStatus,
    current: typeof raw.current === "string" ? raw.current : null,
    readback: typeof raw.readback === "string" ? raw.readback : null,
    wrote: raw.wrote === true,
    detail: typeof raw.detail === "string" ? raw.detail : null,
  }
}

export interface ReadbackResult {
  content: string | null
  exists: boolean
  error: string | null
}

export function parseReadback(stdout: string): ReadbackResult {
  const raw = markedPayload(stdout, READ_MARKER)
  if (!isRecord(raw)) throw new CliError("BAD_EXEC_OUTPUT", "Framer readback script returned a bad payload")
  return {
    content: typeof raw.content === "string" ? raw.content : null,
    exists: raw.exists === true,
    error: typeof raw.error === "string" ? raw.error : null,
  }
}

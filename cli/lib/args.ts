/**
 * 命令行解析。纯函数,不碰进程和网络,可单测。
 *
 * 读:
 * caliper status | variables list | variables usage | bindings get <nodeId> | audit
 * 写:
 * caliper variables create|set|rename|delete · scale set|off|convert|suggest · apply <plan> · undo <batch>
 *
 * 所有写命令都要求 `--project <项目ID>`;`--project` 可以放在命令前后。
 */

import { CliError } from "./errors.ts"
import { DEFAULT_VERSION_LIMIT, MAX_VERSION_LIMIT } from "./versions.ts"

export interface RawValueInput {
  breakpoint: string
  valueText: string
}

export type Command =
  | { readonly kind: "status" }
  | { readonly kind: "variables-list" }
  | { readonly kind: "variables-usage"; readonly id: string | null }
  | { readonly kind: "bindings-get"; readonly nodeId: string }
  | { readonly kind: "check"; readonly nodeIds: readonly string[] }
  /** B11:整页只读扫描出 plan.json 草案 */
  | {
      readonly kind: "scan"
      readonly page: string
      readonly out: string | null
      readonly includeNear: boolean
      readonly allLayers: boolean
    }
  | { readonly kind: "bind"; readonly nodeId: string; readonly target: string; readonly variableId: string; readonly apply: boolean }
  | { readonly kind: "unbind"; readonly nodeId: string; readonly target: string; readonly apply: boolean }
  | { readonly kind: "sync"; readonly vars: readonly string[]; readonly apply: boolean }
  | { readonly kind: "preset-apply"; readonly nodeId: string; readonly presetId: string; readonly apply: boolean }
  | { readonly kind: "audit" }
  | {
      readonly kind: "variables-create"
      readonly name: string | null
      readonly category: string
      readonly values: readonly RawValueInput[]
      readonly apply: boolean
      /** 第 4a 期:同一批里接着同步画布 */
      readonly sync: boolean
    }
  | {
      readonly kind: "variables-set"
      readonly id: string
      readonly values: readonly RawValueInput[]
      readonly apply: boolean
      readonly sync: boolean
    }
  | { readonly kind: "variables-rename"; readonly id: string; readonly name: string; readonly apply: boolean }
  /** 路线图 B2:一次改整组前缀,一批写入 */
  | {
      readonly kind: "variables-rename-group"
      readonly from: string
      readonly to: string
      readonly category: string | null
      readonly apply: boolean
    }
  | { readonly kind: "variables-delete"; readonly id: string; readonly force: boolean; readonly apply: boolean }
  | { readonly kind: "scale-set"; readonly base: string; readonly apply: boolean; readonly sync: boolean }
  | { readonly kind: "scale-off"; readonly apply: boolean; readonly sync: boolean }
  | { readonly kind: "scale-convert"; readonly to: string; readonly apply: boolean; readonly sync: boolean }
  /** 只读:按库里现有像素值建议基准,永不写库 */
  | { readonly kind: "scale-suggest" }
  | { readonly kind: "apply-plan"; readonly path: string; readonly apply: boolean }
  | { readonly kind: "undo"; readonly batchId: string; readonly apply: boolean }
  /** 第 5 期:导出成普通 JSON 文件(库 + 绑定) */
  | { readonly kind: "export"; readonly out: string | null; readonly withBindings: boolean }
  /** 第 5 期:从普通 JSON 文件导入(默认试运行) */
  | {
      readonly kind: "import"
      readonly path: string
      readonly strategy: "merge" | "replace"
      readonly sync: boolean
      readonly apply: boolean
    }
  /** 第 4c 期:生成读组件 / 模板 / 其它页图层的 MCP 程序 */
  | { readonly kind: "offpage-snapshot"; readonly nodeIds: readonly string[] }
  /** 第 4c 期:把 MCP 程序的结果记进该批次的留底 */
  | { readonly kind: "offpage-confirm"; readonly path: string }
  /** B5:只读列出代码文件自带的版本历史 */
  | { readonly kind: "library-versions"; readonly limit: number }
  /** B5:回到某一版(默认试运行;--apply 才写;悬空绑定要 --force) */
  | {
      readonly kind: "library-restore"
      readonly versionId: string
      readonly apply: boolean
      readonly force: boolean
    }
  | { readonly kind: "help" }

export interface ParsedArgs {
  readonly command: Command
  /** help 时可以为 null;其余命令必填,在 parseArgs 里已经校验 */
  readonly projectId: string | null
  /** 第 4c 期:off-page 绑定 / 同步用的快照文件(由 offpage snapshot 生成) */
  readonly offpageSnapshot: string | null
}

const USAGE =
  "caliper status | variables list|usage|create|set|rename|rename-group|delete | scale set|off|convert|suggest | bindings get <nodeId> | bind <nodeId> <property.slot> <variableId> | unbind <nodeId> <property.slot> | sync [--var <id> ...] | preset apply <nodeId> <presetId> | audit | check <nodeId> [<nodeId> ...] | scan --page <path> [--out <file>] [--include-near] [--all-layers] | apply <plan.json> | undo <batchId> | offpage snapshot <nodeId> ... | offpage confirm <file> | export [--out <file>] [--no-bindings] | import <file> [--strategy merge|replace] --project <projectId> [--apply] [--sync] [--offpage-snapshot <file>] | library versions [--limit n] | library restore <versionId> [--force] --project <projectId> [--apply]"

const VALUE_OPTIONS = new Set([
  "project",
  "name",
  "category",
  "value",
  "bp",
  "base",
  "to",
  "id",
  "var",
  "offpage-snapshot",
  "out",
  "page",
  "strategy",
  "limit",
])
const BOOLEAN_OPTIONS = new Set(["apply", "force", "help", "sync", "no-bindings", "include-near", "all-layers"])

interface Flags {
  project: string | null
  values: Record<string, string[]>
  booleans: Set<string>
}

function flagValues(flags: Flags, name: string): string[] {
  return flags.values[name] ?? []
}

function single(flags: Flags, name: string): string | null {
  const list = flagValues(flags, name)
  if (list.length === 0) return null
  if (list.length > 1) {
    throw new CliError("USAGE", `Option --${name} can only be used once`, `Usage: ${USAGE}`)
  }
  return list[0]
}

function only(flags: Flags, allowed: readonly string[]): void {
  const extra = [
    ...Object.keys(flags.values).filter(name => !allowed.includes(name) && name !== "project"),
    ...[...flags.booleans].filter(name => !allowed.includes(name)),
  ]
  if (extra.length > 0) {
    throw new CliError("USAGE", `Unknown option: --${extra[0]}`, `Usage: ${USAGE}`)
  }
}

function applyFlag(flags: Flags): boolean {
  return flags.booleans.has("apply")
}

function syncFlag(flags: Flags): boolean {
  return flags.booleans.has("sync")
}

function parseValueSpecs(flags: Flags): RawValueInput[] {
  const out: RawValueInput[] = []
  for (const value of flagValues(flags, "value")) {
    out.push({ breakpoint: "*", valueText: value })
  }
  for (const spec of flagValues(flags, "bp")) {
    const eq = spec.indexOf("=")
    if (eq <= 0) {
      throw new CliError("USAGE", `--bp needs <breakpoint>=<value>, got: ${spec}`, `Usage: ${USAGE}`)
    }
    out.push({ breakpoint: spec.slice(0, eq), valueText: spec.slice(eq + 1) })
  }
  return out
}

function requireId(words: readonly string[], index: number, command: string): string {
  const id = words[index]
  if (id === undefined || id.length === 0) {
    throw new CliError("USAGE", `${command} requires a variable id`, `Usage: ${USAGE}`)
  }
  return id
}

function assertLength(words: readonly string[], expected: number): void {
  if (words.length > expected) {
    throw new CliError("USAGE", `Unexpected argument: ${words[expected]}`, `Usage: ${USAGE}`)
  }
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const words: string[] = []
  const flags: Flags = { project: null, values: {}, booleans: new Set() }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]

    if (arg === "--help" || arg === "-h") {
      return { command: { kind: "help" }, projectId: flags.project, offpageSnapshot: null }
    }

    if (arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=")
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
      if (BOOLEAN_OPTIONS.has(name)) {
        if (eq !== -1) {
          throw new CliError("USAGE", `--${name} does not take a value`, `Usage: ${USAGE}`)
        }
        flags.booleans.add(name)
        continue
      }
      if (!VALUE_OPTIONS.has(name)) {
        throw new CliError("USAGE", `Unknown option: --${name}`, `Usage: ${USAGE}`)
      }
      const value = eq === -1 ? argv[index + 1] : arg.slice(eq + 1)
      if (value === undefined || (eq === -1 && value.startsWith("--"))) {
        throw new CliError("USAGE", `--${name} requires a value`, `Usage: ${USAGE}`)
      }
      if (eq === -1) index++
      if (name === "project") {
        if (value.length === 0) {
          throw new CliError("USAGE", "--project requires a project id", `Usage: ${USAGE}`)
        }
        flags.project = value
      } else {
        ;(flags.values[name] ??= []).push(value)
      }
      continue
    }

    if (arg === "-p") {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith("--")) {
        throw new CliError("USAGE", "--project requires a project id", `Usage: ${USAGE}`)
      }
      flags.project = value
      index++
      continue
    }

    if (arg.startsWith("-") && arg !== "-") {
      throw new CliError("USAGE", `Unknown option: ${arg}`, `Usage: ${USAGE}`)
    }

    words.push(arg)
  }

  const command = parseCommand(words, flags)
  if (command.kind !== "help" && flags.project === null) {
    throw new CliError("USAGE", "Missing required --project <projectId>", `Usage: ${USAGE}`)
  }
  return { command, projectId: flags.project, offpageSnapshot: single(flags, "offpage-snapshot") }
}

function parseCommand(words: readonly string[], flags: Flags): Command {
  const [head, ...rest] = words

  if (head === undefined) {
    throw new CliError("USAGE", "Missing command", `Usage: ${USAGE}`)
  }

  switch (head) {
    case "status":
      only(flags, [])
      assertLength(words, 1)
      return { kind: "status" }

    case "variables":
      return parseVariables(rest, words, flags)

    case "scale":
      return parseScale(rest, flags)

    case "bindings": {
      only(flags, [])
      if (rest[0] !== "get") {
        throw new CliError("USAGE", `Unknown bindings command: ${words.join(" ")}`, `Usage: ${USAGE}`)
      }
      const nodeId = rest[1]
      if (nodeId === undefined || nodeId.length === 0) {
        throw new CliError("USAGE", "bindings get requires a node id", `Usage: ${USAGE}`)
      }
      assertLength(words, 3)
      return { kind: "bindings-get", nodeId }
    }

    case "audit":
      only(flags, [])
      assertLength(words, 1)
      return { kind: "audit" }

    case "check": {
      // 只读:可带 --offpage-snapshot,不接受任何写选项
      only(flags, ["offpage-snapshot"])
      const nodeIds = rest
      if (nodeIds.length === 0) {
        throw new CliError("USAGE", "check requires at least one node id", `Usage: ${USAGE}`)
      }
      return { kind: "check", nodeIds }
    }

    case "scan": {
      // 只读:整页扫描出 plan.json 草案;不接受任何写选项
      only(flags, ["page", "out", "include-near", "all-layers"])
      assertLength(words, 1)
      const page = single(flags, "page")
      if (page === null || page.trim() === "") {
        throw new CliError("USAGE", "scan requires --page <path>", `Usage: ${USAGE}`)
      }
      return {
        kind: "scan",
        page: page.trim(),
        out: single(flags, "out"),
        includeNear: flags.booleans.has("include-near"),
        allLayers: flags.booleans.has("all-layers"),
      }
    }

    case "sync": {
      only(flags, ["var", "apply", "offpage-snapshot"])
      assertLength(words, 1)
      return { kind: "sync", vars: flagValues(flags, "var"), apply: applyFlag(flags) }
    }

    case "preset": {
      only(flags, ["apply", "offpage-snapshot"])
      if (rest[0] !== "apply") {
        throw new CliError("USAGE", `Unknown preset command: ${words.join(" ")}`, `Usage: ${USAGE}`)
      }
      const nodeId = rest[1]
      const presetId = rest[2]
      if (nodeId === undefined || presetId === undefined) {
        throw new CliError(
          "USAGE",
          "preset apply requires <nodeId> <presetId>",
          `Usage: ${USAGE}`
        )
      }
      assertLength(words, 4)
      return { kind: "preset-apply", nodeId, presetId, apply: applyFlag(flags) }
    }

    case "bind": {
      only(flags, ["apply", "offpage-snapshot"])
      const nodeId = rest[0]
      const target = rest[1]
      const variableId = rest[2]
      if (nodeId === undefined || target === undefined || variableId === undefined) {
        throw new CliError(
          "USAGE",
          "bind requires <nodeId> <property.slot> <variableId>",
          `Usage: ${USAGE}`
        )
      }
      assertLength(words, 4)
      return { kind: "bind", nodeId, target, variableId, apply: applyFlag(flags) }
    }

    case "unbind": {
      only(flags, ["apply", "offpage-snapshot"])
      const nodeId = rest[0]
      const target = rest[1]
      if (nodeId === undefined || target === undefined) {
        throw new CliError("USAGE", "unbind requires <nodeId> <property.slot>", `Usage: ${USAGE}`)
      }
      assertLength(words, 3)
      return { kind: "unbind", nodeId, target, apply: applyFlag(flags) }
    }

    case "apply": {
      only(flags, ["apply", "offpage-snapshot"])
      const path = rest[0]
      if (path === undefined || path.length === 0) {
        throw new CliError("USAGE", "apply requires a plan file path", `Usage: ${USAGE}`)
      }
      assertLength(words, 2)
      return { kind: "apply-plan", path, apply: applyFlag(flags) }
    }

    case "undo": {
      only(flags, ["apply"])
      const batchId = rest[0]
      if (batchId === undefined || batchId.length === 0) {
        throw new CliError("USAGE", "undo requires a batch id", `Usage: ${USAGE}`)
      }
      assertLength(words, 2)
      return { kind: "undo", batchId, apply: applyFlag(flags) }
    }

    case "offpage": {
      return parseOffpage(rest, words, flags)
    }

    case "library": {
      return parseLibrary(rest, words, flags)
    }

    case "export": {
      only(flags, ["out", "no-bindings"])
      assertLength(words, 1)
      return {
        kind: "export",
        out: single(flags, "out"),
        withBindings: !flags.booleans.has("no-bindings"),
      }
    }

    case "import": {
      only(flags, ["strategy", "apply", "sync"])
      const path = rest[0]
      if (path === undefined || path.length === 0) {
        throw new CliError("USAGE", "import requires a file path", `Usage: ${USAGE}`)
      }
      assertLength(words, 2)
      const strategy = single(flags, "strategy") ?? "merge"
      if (strategy !== "merge" && strategy !== "replace") {
        throw new CliError("USAGE", "import --strategy must be merge or replace", `Usage: ${USAGE}`)
      }
      return { kind: "import", path, strategy, sync: syncFlag(flags), apply: applyFlag(flags) }
    }

    case "help":
      return { kind: "help" }

    default:
      throw new CliError("USAGE", `Unknown command: ${words.join(" ")}`, `Usage: ${USAGE}`)
  }
}

function parseOffpage(rest: readonly string[], words: readonly string[], flags: Flags): Command {
  if (rest[0] === "snapshot") {
    only(flags, [])
    const nodeIds = rest.slice(1)
    if (nodeIds.length === 0) {
      throw new CliError("USAGE", "offpage snapshot requires at least one node id", `Usage: ${USAGE}`)
    }
    return { kind: "offpage-snapshot", nodeIds }
  }
  if (rest[0] === "confirm") {
    only(flags, [])
    const path = rest[1]
    if (path === undefined || path.length === 0) {
      throw new CliError("USAGE", "offpage confirm requires a result file path", `Usage: ${USAGE}`)
    }
    assertLength(words, 3)
    return { kind: "offpage-confirm", path }
  }
  throw new CliError("USAGE", `Unknown offpage command: ${words.join(" ")}`, `Usage: ${USAGE}`)
}

function parseLibrary(rest: readonly string[], words: readonly string[], flags: Flags): Command {
  const sub = rest[0]

  if (sub === "versions") {
    // 只读:每版都要 getContent,给 --limit 一个明确上限
    only(flags, ["limit"])
    if (rest.length > 1) {
      throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
    }
    const raw = single(flags, "limit")
    if (raw === null) return { kind: "library-versions", limit: DEFAULT_VERSION_LIMIT }
    const limit = Number(raw)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_VERSION_LIMIT) {
      throw new CliError(
        "USAGE",
        `--limit must be a whole number between 1 and ${MAX_VERSION_LIMIT}`,
        `Usage: ${USAGE}`
      )
    }
    return { kind: "library-versions", limit }
  }

  if (sub === "restore") {
    only(flags, ["apply", "force"])
    const versionId = rest[1]
    if (versionId === undefined || versionId.length === 0) {
      throw new CliError("USAGE", "library restore requires a version id", `Usage: ${USAGE}`)
    }
    assertLength(words, 3)
    return {
      kind: "library-restore",
      versionId,
      apply: applyFlag(flags),
      force: flags.booleans.has("force"),
    }
  }

  throw new CliError("USAGE", `Unknown library command: ${words.join(" ")}`, `Usage: ${USAGE}`)
}

function parseVariables(rest: readonly string[], words: readonly string[], flags: Flags): Command {
  switch (rest[0]) {
    case "list":
      only(flags, [])
      assertLength(words, 2)
      return { kind: "variables-list" }

    case "usage": {
      only(flags, ["id"])
      if (rest.length > 1) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
      }
      return { kind: "variables-usage", id: single(flags, "id") }
    }

    case "create": {
      only(flags, ["name", "category", "value", "bp", "apply", "sync", "offpage-snapshot"])
      if (rest.length > 1) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
      }
      const category = single(flags, "category")
      if (category === null) {
        throw new CliError("USAGE", "variables create requires --category", `Usage: ${USAGE}`)
      }
      const values = parseValueSpecs(flags)
      if (values.length === 0) {
        throw new CliError("USAGE", "variables create requires --value or --bp", `Usage: ${USAGE}`)
      }
      return {
        kind: "variables-create",
        name: single(flags, "name"),
        category,
        values,
        apply: applyFlag(flags),
        sync: syncFlag(flags),
      }
    }

    case "set": {
      only(flags, ["value", "bp", "apply", "sync", "offpage-snapshot"])
      const id = requireId(rest, 1, "variables set")
      if (rest.length > 2) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[2]}`, `Usage: ${USAGE}`)
      }
      const values = parseValueSpecs(flags)
      if (values.length === 0) {
        throw new CliError("USAGE", "variables set requires --value or --bp", `Usage: ${USAGE}`)
      }
      return { kind: "variables-set", id, values, apply: applyFlag(flags), sync: syncFlag(flags) }
    }

    case "rename": {
      only(flags, ["apply"])
      const id = requireId(rest, 1, "variables rename")
      const name = rest[2]
      if (name === undefined || name.length === 0) {
        throw new CliError("USAGE", "variables rename requires a new name", `Usage: ${USAGE}`)
      }
      if (rest.length > 3) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[3]}`, `Usage: ${USAGE}`)
      }
      return { kind: "variables-rename", id, name, apply: applyFlag(flags) }
    }

    case "rename-group": {
      only(flags, ["category", "apply"])
      const from = rest[1]
      const to = rest[2]
      if (from === undefined || from.length === 0 || to === undefined || to.length === 0) {
        throw new CliError(
          "USAGE",
          "variables rename-group requires <from> <to>",
          `Usage: ${USAGE}`
        )
      }
      if (rest.length > 3) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[3]}`, `Usage: ${USAGE}`)
      }
      return {
        kind: "variables-rename-group",
        from,
        to,
        category: single(flags, "category"),
        apply: applyFlag(flags),
      }
    }

    case "delete": {
      only(flags, ["force", "apply"])
      const id = requireId(rest, 1, "variables delete")
      if (rest.length > 2) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[2]}`, `Usage: ${USAGE}`)
      }
      return { kind: "variables-delete", id, force: flags.booleans.has("force"), apply: applyFlag(flags) }
    }

    default:
      throw new CliError("USAGE", `Unknown variables command: ${words.join(" ")}`, `Usage: ${USAGE}`)
  }
}

function parseScale(rest: readonly string[], flags: Flags): Command {
  switch (rest[0]) {
    case "set": {
      only(flags, ["base", "apply", "sync", "offpage-snapshot"])
      if (rest.length > 1) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
      }
      const base = single(flags, "base")
      if (base === null) {
        throw new CliError("USAGE", "scale set requires --base <number>", `Usage: ${USAGE}`)
      }
      return { kind: "scale-set", base, apply: applyFlag(flags), sync: syncFlag(flags) }
    }

    case "off":
      only(flags, ["apply", "sync", "offpage-snapshot"])
      if (rest.length > 1) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
      }
      return { kind: "scale-off", apply: applyFlag(flags), sync: syncFlag(flags) }

    case "suggest": {
      // 只读:--apply 明确拒绝,免得以为它会顺手把建议设上
      if (flags.booleans.has("apply")) {
        throw new CliError(
          "USAGE",
          "scale suggest is read-only and does not take --apply",
          "Read it, then run `caliper scale set --base <n> --apply` yourself."
        )
      }
      only(flags, [])
      if (rest.length > 1) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
      }
      return { kind: "scale-suggest" }
    }

    case "convert": {
      only(flags, ["to", "apply", "sync", "offpage-snapshot"])
      if (rest.length > 1) {
        throw new CliError("USAGE", `Unexpected argument: ${rest[1]}`, `Usage: ${USAGE}`)
      }
      const to = single(flags, "to")
      if (to !== "refs" && to !== "numbers") {
        throw new CliError("USAGE", "scale convert requires --to refs|numbers", `Usage: ${USAGE}`)
      }
      return { kind: "scale-convert", to, apply: applyFlag(flags), sync: syncFlag(flags) }
    }

    default:
      throw new CliError("USAGE", `Unknown scale command: scale ${rest.join(" ")}`, `Usage: ${USAGE}`)
  }
}

/**
 * B5:库版本历史 —— `caliper library versions` / `caliper library restore`。
 *
 * 假 exec + 内存文件表:版本列表用固定 payload,写库 / 读回和 import 走同一套
 * 假写脚本(按期望原文比对),所以「恢复 = 一个批次」能在单测里真的跑通。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { execute } from "./cli.ts"
import type { CliDeps } from "./framer.ts"
import { OUTPUT_MARKER } from "./scripts.ts"
import { VERSIONS_MARKER } from "./versions.ts"
import { READ_MARKER, WRITE_MARKER } from "./writeScripts.ts"
import { parse } from "../../src/storage/serialize.ts"
import type { CaliperDocument } from "../../src/core/types.ts"

const CURRENT: CaliperDocument = {
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v_space1", name: "spacing.16", category: "spacing", values: { desktop: 16 } },
    { id: "v_temp", name: "spacing.temp", category: "spacing", values: { desktop: 4 } },
    { id: "v_radius1", name: "radius.small", category: "radius", values: { desktop: 8 } },
  ],
  presets: [],
  retired: [],
}

const OLD: CaliperDocument = {
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [
    { id: "v_space1", name: "spacing.16", category: "spacing", values: { desktop: 24 } },
    { id: "v_radius1", name: "radius.10", category: "radius", values: { desktop: 8 } },
    { id: "v_gap1", name: "gap.8", category: "layout", values: { desktop: 8 } },
  ],
  presets: [],
  retired: [],
}

function documentText(doc: CaliperDocument): string {
  return `export const caliper = ${JSON.stringify(doc)} as const
`
}

function indexText(nodes: Record<string, unknown>): string {
  return `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-11-17T09:00:00.000Z",
    fullScanAt: "2026-11-17T09:00:00.000Z",
    pluginVersion: "1.0.1",
    nodes,
  })} as const
`
}

interface FixtureVersion {
  versionId: string
  createdAt: string
  createdBy: string | null
  content: string | null
  /** 模拟 SDK 以后多给的字段 —— 解析必须丢掉它(尤其邮箱) */
  extra?: Record<string, unknown>
}

interface Harness {
  deps: CliDeps
  files: Record<string, string>
  /** 真正写过哪些文件(顺序) */
  writes: string[]
  /** 跑过的脚本(用来断言没跑写脚本 / 没多拉版本) */
  scripts: string[]
}

function harness(options: {
  document?: string
  index?: string
  versions?: FixtureVersion[]
  currentVersionId?: string | null
} = {}): Harness {
  const files: Record<string, string> = {
    "CaliperVariables.ts": options.document ?? documentText(CURRENT),
    "CaliperBindings.ts": options.index ?? indexText({ n_desktop: { padding: ["v_temp"] } }),
  }
  const versions = options.versions ?? [
    { versionId: "v3", createdAt: "2026-11-17T10:00:00.000Z", createdBy: "Example User", content: documentText(CURRENT) },
    { versionId: "v2", createdAt: "2026-11-16T10:00:00.000Z", createdBy: "Example User", content: documentText(OLD) },
    { versionId: "v1", createdAt: "2026-11-15T10:00:00.000Z", createdBy: "Example User", content: "not a caliper file" },
  ]
  const currentVersionId = options.currentVersionId === undefined ? "v3" : options.currentVersionId
  const writes: string[] = []
  const scripts: string[] = []

  const deps: CliDeps = {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId: string, source: string) => {
      scripts.push(source)
      if (source.includes(VERSIONS_MARKER)) {
        const match = /const targetId = (.*)\nconst limit = (\d+)/.exec(source)
        if (!match) throw new Error("versions script shape changed")
        const targetId = match[1] === "null" ? null : (JSON.parse(match[1]!) as string)
        const limit = Number(match[2])
        const selected = targetId === null ? versions.slice(0, limit) : versions.filter(v => v.versionId === targetId)
        return `${VERSIONS_MARKER}${JSON.stringify({
          file: "CaliperVariables.ts",
          currentVersionId,
          total: versions.length,
          versions: selected.map(version => ({
            versionId: version.versionId,
            name: "CaliperVariables.ts",
            createdAt: version.createdAt,
            createdBy: version.createdBy,
            content: version.content,
            error: null,
            ...(version.extra ?? {}),
          })),
          errors: [],
        })}`
      }
      if (source.includes(READ_MARKER)) {
        const match = /const fileName = (".*")\n/.exec(source)
        const name = match ? (JSON.parse(match[1]!) as string) : ""
        const content = files[name] ?? null
        return `${READ_MARKER}${JSON.stringify({ content, exists: content !== null, error: null })}`
      }
      if (source.includes(WRITE_MARKER)) {
        const match = /const fileName = (".*")\nconst expected = (.*)\nconst next = (".*")\n/.exec(source)
        if (!match) throw new Error("write script shape changed")
        const name = JSON.parse(match[1]!) as string
        const expected = match[2] === "null" ? null : (JSON.parse(match[2]!) as string)
        const next = JSON.parse(match[3]!) as string
        writes.push(name)
        if ((files[name] ?? null) !== expected) {
          return `${WRITE_MARKER}${JSON.stringify({
            status: "conflict",
            current: files[name] ?? null,
            readback: null,
            wrote: false,
            detail: null,
          })}`
        }
        files[name] = next
        return `${WRITE_MARKER}${JSON.stringify({
          status: "ok",
          current: expected,
          readback: next,
          wrote: true,
          detail: null,
        })}`
      }
      if (source.includes(OUTPUT_MARKER)) {
        const match = /const nodeIds = (\[[^\]]*\])/.exec(source)
        const ids: string[] = match ? (JSON.parse(match[1]!) as string[]) : []
        const nodes: Record<string, unknown> = {}
        for (const id of ids) {
          nodes[id] = { exists: true, name: "Card", breakpointName: "Desktop", hasLayout: true, values: {} }
        }
        return `${OUTPUT_MARKER}${JSON.stringify({
          codeFiles: Object.keys(files),
          codeFileErrors: [],
          document: files["CaliperVariables.ts"] ?? null,
          index: files["CaliperBindings.ts"] ?? null,
          nodes,
        })}`
      }
      throw new Error(`unexpected script: ${source.slice(0, 60)}`)
    },
  }

  return { deps, files, writes, scripts }
}

function libraryOf(text: string): CaliperDocument {
  return parse(text).doc
}

function ids(doc: CaliperDocument): string[] {
  return doc.variables.map(variable => variable.id).sort()
}

// ─────────────────────────────────────────────────────────────
// 列表
// ─────────────────────────────────────────────────────────────

test("B5 library versions:列出版本、变量数与 schema,标出现役版本,不输出邮箱", async () => {
  const { deps } = harness({
    versions: [
      { versionId: "v3", createdAt: "2026-11-17T10:00:00.000Z", createdBy: "Example User", content: documentText(CURRENT), extra: { createdByEmail: "example@example.com" } },
      { versionId: "v2", createdAt: "2026-11-16T10:00:00.000Z", createdBy: "Example User", content: documentText(OLD) },
      { versionId: "v1", createdAt: "2026-11-15T10:00:00.000Z", createdBy: "Example User", content: "not a caliper file" },
    ],
  })

  const result = await execute(["library", "versions", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as {
    ok: boolean
    command: string
    file: string
    currentVersionId: string
    totalVersions: number
    returned: number
    versions: { versionId: string; createdBy: string | null; variableCount: number | null; schema: number | null; status: string; current: boolean }[]
  }
  assert.equal(body.ok, true)
  assert.equal(body.command, "library versions")
  assert.equal(body.file, "CaliperVariables.ts")
  assert.equal(body.currentVersionId, "v3")
  assert.equal(body.totalVersions, 3)
  assert.equal(body.returned, 3)
  assert.deepEqual(
    body.versions.map(version => ({
      versionId: version.versionId,
      createdBy: version.createdBy,
      variableCount: version.variableCount,
      schema: version.schema,
      status: version.status,
      current: version.current,
    })),
    [
      { versionId: "v3", createdBy: "Example User", variableCount: 3, schema: 4, status: "ok", current: true },
      { versionId: "v2", createdBy: "Example User", variableCount: 3, schema: 4, status: "ok", current: false },
      { versionId: "v1", createdBy: "Example User", variableCount: null, schema: null, status: "unreadable", current: false },
    ]
  )
  // 列表里出现坏内容也不报错退出;邮箱一律不出现
  assert.equal(result.exitCode, 0)
  assert.ok(!JSON.stringify(body).includes("example.com"), "an email leaked into the versions report")
  assert.ok(!JSON.stringify(body).includes("@"), "an email-like value leaked into the versions report")
})

test("B5 library versions --limit:只拉这么多版,total 仍是全量", async () => {
  const { deps, scripts } = harness()
  const result = await execute(["library", "versions", "--limit", "1", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as { totalVersions: number; returned: number; versions: { versionId: string }[] }
  assert.equal(body.totalVersions, 3)
  assert.equal(body.returned, 1)
  assert.deepEqual(body.versions.map(version => version.versionId), ["v3"])
  // 只跑一次只读脚本,没有写
  assert.equal(scripts.length, 1)
})

test("B5 library versions 的脚本:只读,且从不读 createdBy 的邮箱字段", async () => {
  const { buildVersionsScript } = await import("./versions.ts")
  const script = buildVersionsScript({ versionId: null, limit: 5 })
  assert.ok(script.includes("getVersions()"))
  assert.ok(script.includes("getContent()"))
  assert.ok(!script.includes("setFileContent"), "the versions probe must stay read-only")
  assert.ok(!script.includes("email"), "the script must not read email fields")
})

// ─────────────────────────────────────────────────────────────
// 试运行
// ─────────────────────────────────────────────────────────────

test("B5 library restore 试运行:changedVariables + 新增 / 删除 / 改名 + 悬空绑定,一个字节都不写", async () => {
  const { deps, files, writes, scripts } = harness()
  const before = files["CaliperVariables.ts"]

  const result = await execute(["library", "restore", "v2", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as {
    mode: string
    batchId: string | null
    version: { versionId: string; createdBy: string | null; variableCount: number; schema: number }
    current: { variableCount: number; schema: number }
    requiresForce: boolean
    canvasHint: string
    diff: {
      changed: { id: string; name: string }[]
      added: { id: string; name: string }[]
      removed: { id: string; name: string }[]
      renamed: { id: string; from: string; to: string }[]
      dangling: { variableId: string; name: string; bindings: { nodeId: string; property: string; slot: string }[]; referencedBy: unknown[] }[]
    }
  }
  assert.equal(body.mode, "dry-run")
  assert.equal(body.batchId, null)
  assert.deepEqual(body.version, { versionId: "v2", createdAt: "2026-11-16T10:00:00.000Z", createdBy: "Example User", variableCount: 3, schema: 4 })
  assert.deepEqual(body.current, { revision: 0, variableCount: 3, schema: 4 })
  assert.deepEqual(body.diff.changed, [
    { id: "v_space1", name: "spacing.16" },
    { id: "v_gap1", name: "gap.8" },
    { id: "v_temp", name: "spacing.temp" },
  ])
  assert.deepEqual(body.diff.added, [{ id: "v_gap1", name: "gap.8" }])
  assert.deepEqual(body.diff.removed, [{ id: "v_temp", name: "spacing.temp" }])
  assert.deepEqual(body.diff.renamed, [{ id: "v_radius1", from: "radius.small", to: "radius.10" }])
  assert.deepEqual(body.diff.dangling, [
    {
      variableId: "v_temp",
      name: "spacing.temp",
      bindings: [{ nodeId: "n_desktop", property: "padding", slot: "top" }],
      referencedBy: [],
    },
  ])
  assert.equal(body.requiresForce, true)
  assert.ok(body.canvasHint.includes("caliper sync"))
  assert.equal(files["CaliperVariables.ts"], before)
  assert.deepEqual(writes, [])
  // 试运行只跑快照 + 版本读取
  assert.equal(scripts.filter(script => script.includes(WRITE_MARKER)).length, 0)
})

// ─────────────────────────────────────────────────────────────
// 写入与撤销
// ─────────────────────────────────────────────────────────────

test("B5 library restore --apply:写成一批、撤销后回到恢复前的库", async () => {
  const { deps, files, writes } = harness()

  const applied = await execute(["library", "restore", "v2", "--apply", "--force", "--project", "p1"], deps)
  assert.equal(applied.exitCode, 0)
  const body = applied.body as { mode: string; batchId: string; undoHint: string; historyFile: string }
  assert.equal(body.mode, "applied")
  assert.equal(body.historyFile, "CaliperHistory.ts")
  assert.equal(body.undoHint, `caliper undo ${body.batchId} --apply`)

  const restored = libraryOf(files["CaliperVariables.ts"]!)
  assert.deepEqual(ids(restored), ["v_gap1", "v_radius1", "v_space1"])
  assert.equal(restored.revision, 1)

  const history = files["CaliperHistory.ts"]!
  assert.ok(history.includes(body.batchId), "the restore batch is missing from CaliperHistory.ts")
  assert.ok(history.includes("library restore v2"), "the history batch does not name the restore")
  assert.deepEqual(writes.filter(name => name === "CaliperVariables.ts").length, 1)

  const undone = await execute(["undo", body.batchId, "--apply", "--project", "p1"], deps)
  assert.equal(undone.exitCode, 0)
  const back = libraryOf(files["CaliperVariables.ts"]!)
  assert.deepEqual(ids(back), ["v_radius1", "v_space1", "v_temp"])
  assert.equal(back.variables.find(variable => variable.id === "v_space1")?.values.desktop, 16)
  assert.equal(back.variables.find(variable => variable.id === "v_radius1")?.name, "radius.small")
})

test("B5 library restore --apply:悬空绑定不带 --force 就整批拒绝,一个字节都不写", async () => {
  const { deps, files, writes } = harness()
  const before = files["CaliperVariables.ts"]

  const result = await execute(["library", "restore", "v2", "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  const body = result.body as {
    ok: boolean
    code: string
    mode: string
    requiresForce: boolean
    diff: { dangling: { variableId: string; bindings: { slot: string }[] }[] }
  }
  assert.equal(body.ok, false)
  assert.equal(body.code, "RESTORE_NEEDS_FORCE")
  assert.equal(body.mode, "rejected")
  assert.equal(body.requiresForce, true)
  assert.deepEqual(body.diff.dangling.map(item => item.variableId), ["v_temp"])
  assert.equal(files["CaliperVariables.ts"], before)
  assert.deepEqual(writes, [])
})

test("B5 library restore:版本不存在 → VERSION_NOT_FOUND,不写", async () => {
  const { deps, writes } = harness()
  const result = await execute(["library", "restore", "nope", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  const body = result.body as { ok: boolean; code: string; hint: string }
  assert.equal(body.ok, false)
  assert.equal(body.code, "VERSION_NOT_FOUND")
  assert.ok(body.hint.includes("library versions"))
  assert.deepEqual(writes, [])
})

// ─────────────────────────────────────────────────────────────
// 安全:读不懂 / 太新的版本
// ─────────────────────────────────────────────────────────────

test("B5 library restore:corrupt 版本拒绝恢复", async () => {
  const { deps, files, writes } = harness()
  const before = files["CaliperVariables.ts"]
  const result = await execute(["library", "restore", "v1", "--apply", "--force", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  const body = result.body as { ok: boolean; code: string; message: string }
  assert.equal(body.code, "LIBRARY_UNREADABLE")
  assert.ok(body.message.includes("does not parse"))
  assert.equal(files["CaliperVariables.ts"], before)
  assert.deepEqual(writes, [])
})

test("B5 library restore:schema 比当前代码新 → 拒绝恢复", async () => {
  const newer = `${JSON.stringify({ ...OLD, schema: 99 })}`
  const { deps, files, writes } = harness({
    versions: [
      { versionId: "v9", createdAt: "2026-11-17T10:00:00.000Z", createdBy: "Example User", content: `export const caliper = ${newer} as const\n` },
    ],
  })
  const before = files["CaliperVariables.ts"]
  const result = await execute(["library", "restore", "v9", "--apply", "--force", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  const body = result.body as { ok: boolean; code: string; message: string; hint: string }
  assert.equal(body.code, "LIBRARY_UNREADABLE")
  assert.ok(body.message.includes("newer Caliper schema"))
  assert.ok(body.hint.includes("Update Caliper"))
  assert.equal(files["CaliperVariables.ts"], before)
  assert.deepEqual(writes, [])
})

test("B5 library restore:空内容版本拒绝恢复(恢复它等于清空库)", async () => {
  const { deps, writes } = harness({
    versions: [{ versionId: "v0", createdAt: "2026-11-17T10:00:00.000Z", createdBy: "Example User", content: "" }],
  })
  const result = await execute(["library", "restore", "v0", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as { code: string }).code, "LIBRARY_UNREADABLE")
  assert.deepEqual(writes, [])
})

// ─────────────────────────────────────────────────────────────
// 参数
// ─────────────────────────────────────────────────────────────

test("B5 library 参数:--limit 必须是正整数,restore 必须带版本 id", async () => {
  const { deps } = harness()
  for (const argv of [
    ["library", "versions", "--limit", "0", "--project", "p1"],
    ["library", "versions", "--limit", "many", "--project", "p1"],
    ["library", "versions", "--limit", "201", "--project", "p1"],
    ["library", "restore", "--project", "p1"],
  ]) {
    const result = await execute(argv, deps)
    assert.equal(result.exitCode, 1, argv.join(" "))
    assert.equal((result.body as { code: string }).code, "USAGE", argv.join(" "))
  }
})

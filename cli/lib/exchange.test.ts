/**
 * 第 5 期:CLI 文件交换 —— `caliper export` / `caliper import`。
 *
 * 用假 exec + 内存文件表模拟 Framer:写脚本按「期望原文」比对,读回拿同一份内容。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { execute } from "./cli.ts"
import { CANVAS_MARKER } from "./bindScripts.ts"

const HASH = "5479f968e5ca4994f918b025c8a42d4fdf36e67738a5a0a1c81b202afc3f7a7e"
import type { ErrorBody } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import { OUTPUT_MARKER } from "./scripts.ts"
import { PROJECT_MARKER } from "./exchange.ts"
import { exportToJson } from "../../src/storage/portable.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { READ_MARKER, WRITE_MARKER } from "./writeScripts.ts"

const DOC: CaliperDocument = {
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [{ id: "v_space1", name: "spacing.16", category: "spacing", values: { desktop: 16 } }],
  presets: [],
  retired: [],
}

function indexText(nodes: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-11-16T09:00:00.000Z",
    fullScanAt: "2026-11-16T09:00:00.000Z",
    pluginVersion: "1.0.1",
    nodes,
    ...extra,
  })} as const
`
}

function documentText(doc: unknown = DOC): string {
  return `export const caliper = ${JSON.stringify(doc)} as const
`
}

interface Harness {
  deps: CliDeps
  files: Record<string, string>
  recorded: { canvas: unknown[]; writes: string[]; conflicts: string[] }
}

function harness(options: {
  document?: string
  index?: string
  conflictFiles?: string[]
  /** getProjectInfo() 在会话里返回什么;id 为 null = 取不到 */
  projectInfo?: { id: string | null; error?: string | null }
} = {}): Harness {
  const files: Record<string, string> = {
    "CaliperVariables.ts": options.document ?? documentText(),
    "CaliperBindings.ts":
      options.index ??
      indexText({ n_desktop: { padding: ["v_space1"] }, n_tablet: { padding: ["v_space1"] } }),
  }
  const recorded: Harness["recorded"] = { canvas: [], writes: [], conflicts: [] }
  const conflictFiles = new Set(options.conflictFiles ?? [])
  const projectInfo = options.projectInfo ?? { id: HASH, error: null }

  const deps: CliDeps = {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId: string, source: string) => {
      if (source.includes(PROJECT_MARKER)) {
        return `${PROJECT_MARKER}${JSON.stringify({
          id: projectInfo.id,
          error: projectInfo.error ?? (projectInfo.id === null ? "no id" : null),
        })}`
      }
      if (source.includes(CANVAS_MARKER)) {
        const match = /const items = (\[[\s\S]*?\])\nconst waitMs/.exec(source)
        const items = match ? (JSON.parse(match[1]!) as { nodeId: string; property: string; next: string }[]) : []
        recorded.canvas.push(...items)
        return `${CANVAS_MARKER}${JSON.stringify({
          items: items.map(item => ({
            nodeId: item.nodeId,
            property: item.property,
            status: "ok",
            current: item.next,
            readback: item.next,
            detail: null,
          })),
        })}`
      }
      if (source.includes(READ_MARKER)) {
        const match = /const fileName = (".*")\nconst expected = (.*)\nconst next = (".*")\n/.exec(source)
        const readMatch = match ?? /const fileName = (".*")\n/.exec(source)
        const name = readMatch ? (JSON.parse(readMatch[1]!) as string) : ""
        const content = files[name] ?? null
        return `${READ_MARKER}${JSON.stringify({ content, exists: content !== null, error: null })}`
      }
      if (source.includes(WRITE_MARKER)) {
        const match = /const fileName = (".*")\nconst expected = (.*)\nconst next = (".*")\n/.exec(source)
        if (!match) throw new Error("write script shape changed")
        const name = JSON.parse(match[1]!) as string
        const expected = match[2] === "null" ? null : (JSON.parse(match[2]!) as string)
        const next = JSON.parse(match[3]!) as string
        recorded.writes.push(name)
        if (conflictFiles.has(name) || (files[name] ?? null) !== expected) {
          recorded.conflicts.push(name)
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
          nodes[id] = {
            exists: true,
            name: "Card",
            breakpointName: "Desktop",
            hasLayout: true,
            values: { padding: "16px", gap: "30px 30px", borderRadius: null },
          }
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
  return { deps, files, recorded }
}

async function tempFile(name: string, content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "caliper-exchange-"))
  const path = join(dir, name)
  await writeFile(path, content, "utf8")
  return path
}

/** 库值改成一个新值、加一条绑定改变 —— 导回同一个项目 */
function importedFile(
  options: { value?: number; projectId?: string | null; projectUrlId?: string | null; bindings?: unknown } = {}
): string {
  const doc = {
    ...DOC,
    variables: [{ ...DOC.variables[0], values: { desktop: options.value ?? 24 } }],
  }
  return exportToJson(doc, "2026-11-16T10:00:00.000Z", {
    projectId: options.projectId === undefined ? HASH : options.projectId,
    projectUrlId: options.projectUrlId ?? null,
    bindings: {
      indexComplete: true,
      entries: (options.bindings ?? [
        { nodeId: "n_desktop", property: "padding", slot: "top", variableId: "v_space1" },
        { nodeId: "n_desktop", property: "padding", slot: "left", variableId: "v_space1" },
      ]) as { nodeId: string; property: string; slot: string; variableId: string }[],
    },
  })
}

function parseExport(text: string): Record<string, unknown> {
  const match = /= (\{[\s\S]*\}) as const/.exec(text)
  if (!match) throw new Error("not a Caliper file")
  return JSON.parse(match[1]!) as Record<string, unknown>
}

test("第 5 期 export --out:文件和面板同一信封,带 projectId 与绑定", async () => {
  const { deps } = harness()
  const dir = await mkdtemp(join(tmpdir(), "caliper-export-"))
  const out = join(dir, "library.json")

  const result = await execute(["export", "--out", out, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as { mode: string; projectId: string; projectUrlId: string; bindings: { entries: number; indexComplete: boolean } }
  assert.equal(body.mode, "written")
  assert.equal(body.projectId, HASH)
  assert.equal(body.projectUrlId, "p1")
  assert.deepEqual(body.bindings, { indexComplete: true, entries: 2 })

  const written = JSON.parse(await readFile(out, "utf8"))
  assert.equal(written.format, "caliper")
  // 第 5b 期:文件里是项目信息 id,不是网址 id;网址 id 只作为 projectUrlId 辅助
  assert.equal(written.projectId, HASH)
  assert.equal(written.projectUrlId, "p1")
  assert.equal(written.bindings.entries.length, 2)
  assert.equal(written.document.variables[0].values.desktop, 16)
})

test("第 5 期 export 不带 --out:直接把文件打到标准输出(结构体),--no-bindings 不写绑定", async () => {
  const { deps } = harness()
  const both = await execute(["export", "--project", "p1"], deps)
  assert.equal(both.exitCode, 0)
  const file = both.body as { format: string; projectId: string; projectUrlId: string; bindings?: unknown }
  assert.equal(file.format, "caliper")
  assert.equal(file.projectId, HASH)
  assert.equal(file.projectUrlId, "p1")
  assert.ok(file.bindings)

  const libraryOnly = await execute(["export", "--no-bindings", "--project", "p1"], deps)
  const bare = libraryOnly.body as { bindings?: unknown; document: { variables: unknown[] } }
  assert.equal(bare.bindings, undefined)
  assert.equal(bare.document.variables.length, 1)
})

test("第 5 期 import 试运行:列出库的更新和绑定的改变,一个字节都不写", async () => {
  const { deps, files, recorded } = harness()
  const path = await tempFile("library.json", importedFile())
  const before = files["CaliperVariables.ts"]

  const result = await execute(["import", path, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as {
    mode: string
    library: { updated: { id: string }[]; removed: unknown[] }
    bindings: { project: string; added: { slot: string }[]; changed: unknown[]; unchanged: number; skipped: unknown[] }
  }
  assert.equal(body.mode, "dry-run")
  assert.deepEqual(body.library.updated, [{ id: "v_space1", name: "spacing.16" }])
  assert.deepEqual(body.library.removed, [])
  assert.equal(body.bindings.project, "same")
  assert.deepEqual(body.bindings.added.map(item => item.slot), ["left"])
  assert.deepEqual(body.bindings.changed, [])
  assert.equal(body.bindings.unchanged, 1)
  assert.deepEqual(body.bindings.skipped, [])
  assert.equal(files["CaliperVariables.ts"], before)
  assert.deepEqual(recorded.writes, [])
})

test("第 5 期 import --apply:库写回新值,绑定写成待合流条目(带 baseline),undo 还原", async () => {
  const { deps, files, recorded } = harness()
  const path = await tempFile("library.json", importedFile())

  const applied = await execute(["import", path, "--apply", "--project", "p1"], deps)
  assert.equal(applied.exitCode, 0)
  const body = applied.body as { mode: string; batchId: string; pendingWritten: number; undoHint: string }
  assert.equal(body.mode, "applied")
  assert.equal(body.pendingWritten, 1)
  assert.match(body.undoHint, /^caliper undo /)

  // 库:新值已经落盘,revision 递增(写前比对靠它)
  assert.match(files["CaliperVariables.ts"] ?? "", /"desktop":24/)
  assert.equal(parseExport(files["CaliperVariables.ts"] ?? "").revision, 1)
  // 账本:一条待合流条目,原来这个分量没有绑定 → baseline null
  const index = parseExport(files["CaliperBindings.ts"] ?? "")
  const pending = index.pending as { slot: string; variable: string; baseline: string | null; batchId: string }[]
  assert.equal(pending.length, 1)
  assert.equal(pending[0].slot, "left")
  assert.equal(pending[0].variable, "v_space1")
  assert.equal(pending[0].baseline, null)
  assert.equal(pending[0].batchId, body.batchId)
  // 留底:这一批记了绑定改动
  const history = parseExport(files["CaliperHistory.ts"] ?? "")
  const batches = history.batches as { bindings: unknown[] }[]
  assert.equal(batches.length, 1)
  assert.equal(batches[0]!.bindings.length, 1)

  // 撤销:库值回到 16,待合流条目清掉
  const undone = await execute(["undo", body.batchId, "--apply", "--project", "p1"], deps)
  assert.equal(undone.exitCode, 0)
  assert.match(files["CaliperVariables.ts"] ?? "", /"desktop":16/)
  const after = parseExport(files["CaliperBindings.ts"] ?? "")
  assert.equal(after.pending, undefined)
  assert.equal(recorded.conflicts.length, 0)
})

test("第 5 期 import --sync:同一批里接着写画布", async () => {
  const { deps, recorded } = harness()
  const path = await tempFile("library.json", importedFile())

  const dry = await execute(["import", path, "--sync", "--project", "p1"], deps)
  assert.equal(dry.exitCode, 0)
  const dryBody = dry.body as { sync: { canvas: { nodeId: string; next: string }[] } }
  assert.deepEqual(
    dryBody.sync.canvas.map(item => [item.nodeId, item.next]),
    [
      ["n_desktop", "24px 16px 16px 24px"],
      ["n_tablet", "24px 16px 16px 16px"],
    ]
  )
  assert.deepEqual(recorded.canvas, [])

  const applied = await execute(["import", path, "--sync", "--apply", "--project", "p1"], deps)
  assert.equal(applied.exitCode, 0)
  assert.deepEqual(
    recorded.canvas.map(item => (item as { next: string }).next),
    ["24px 16px 16px 24px", "24px 16px 16px 16px"]
  )
})

test("第 5 期 import 项目不同:绑定全部跳过,库照常(试运行)", async () => {
  const { deps, files } = harness()
  const path = await tempFile("library.json", importedFile({ projectId: "p999" }))
  const before = files["CaliperVariables.ts"]

  const result = await execute(["import", path, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as {
    library: { updated: unknown[] }
    bindings: { project: string; changed: unknown[]; skipped: { reason: string }[] }
    notes: string[]
  }
  assert.equal(body.bindings.project, "other")
  assert.deepEqual(body.bindings.changed, [])
  assert.deepEqual(body.bindings.skipped.map(item => item.reason), ["other-project", "other-project"])
  assert.equal(body.library.updated.length, 1)
  assert.match(body.notes[0] ?? "", /another project/)
  assert.equal(files["CaliperVariables.ts"], before)
})

test("第 5 期 import revision 冲突:整批不写(账本也不写)", async () => {
  const { deps, recorded } = harness({ conflictFiles: ["CaliperVariables.ts"] })
  const path = await tempFile("library.json", importedFile())

  const result = await execute(["import", path, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "CONFLICT")
  assert.equal(recorded.writes.includes("CaliperBindings.ts"), false)
})

test("第 5 期:不是 Caliper 文件 → PLAN_INVALID,且不碰 Framer 写入", async () => {
  const { deps, recorded } = harness()
  const path = await tempFile("junk.json", '{"hello":1}')

  const result = await execute(["import", path, "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "PLAN_INVALID")
  assert.deepEqual(recorded.writes, [])
})

test("第 4d 期:import 写库前的 revision 硬闸 —— 现值更大时整批不写", async () => {
  const { deps: base, recorded } = harness()
  // 快照读到的库 revision 0(要写 1),但写前重读已经变成 9(别人刚写过)
  const deps: CliDeps = {
    ...base,
    exec: async (sessionId, source) => {
      if (source.includes(READ_MARKER) && source.includes("CaliperVariables.ts")) {
        return `${READ_MARKER}${JSON.stringify({
          content: documentText({ ...DOC, revision: 9 }),
          exists: true,
          error: null,
        })}`
      }
      return base.exec(sessionId, source)
    },
  }
  const path = await tempFile("library.json", importedFile())

  const result = await execute(["import", path, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "CONFLICT")
  assert.match((result.body as ErrorBody).message, /revision/)
  assert.deepEqual(recorded.writes, [], "整批不写:留底、库、账本都不动")
})

// ── 第 5b 期:项目 id 两边对齐 ────────────────────────────────

test("第 5b 期 export:取不到 getProjectInfo().id 时不写 projectId,并在 warnings 里说明", async () => {
  const { deps } = harness({ projectInfo: { id: null } })
  const dir = await mkdtemp(join(tmpdir(), "caliper-export-"))
  const out = join(dir, "library.json")

  const result = await execute(["export", "--out", out, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as { projectId: string | null; projectUrlId: string; warnings: string[] }
  assert.equal(body.projectId, null)
  assert.equal(body.projectUrlId, "p1")
  assert.equal(body.warnings.length, 1)
  assert.match(body.warnings[0] ?? "", /project id/)

  const written = JSON.parse(await readFile(out, "utf8"))
  assert.equal("projectId" in written, false)
  // 网址 id 仍作为辅助写进去,不参与同项目判断
  assert.equal(written.projectUrlId, "p1")
  // 绑定照常导出,文件仍可读
  assert.equal(written.bindings.entries.length, 2)
})

test("第 5b 期 import:第 5 期 CLI 旧文件(网址 id)在 CLI 里算同一个项目", async () => {
  const { deps } = harness()
  const path = await tempFile("library.json", importedFile({ projectId: "p1" }))

  const result = await execute(["import", path, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as {
    projectId: string
    projectUrlId: string
    bindings: { project: string; added: { slot: string }[]; skipped: unknown[] }
  }
  assert.equal(body.projectId, HASH)
  assert.equal(body.projectUrlId, "p1")
  assert.equal(body.bindings.project, "same")
  assert.deepEqual(body.bindings.added.map(item => item.slot), ["left"])
  assert.deepEqual(body.bindings.skipped, [])
})

test("第 5b 期 import:取不到当前项目 id 时绑定按别的项目跳过,库照常导入并给出 warning", async () => {
  const { deps } = harness({ projectInfo: { id: null } })
  const path = await tempFile("library.json", importedFile())

  const result = await execute(["import", path, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as {
    library: { updated: unknown[] }
    bindings: { project: string; skipped: { reason: string }[] }
    warnings: string[]
  }
  assert.equal(body.bindings.project, "other")
  assert.deepEqual(body.bindings.skipped.map(item => item.reason), ["other-project", "other-project"])
  assert.equal(body.library.updated.length, 1)
  assert.match(body.warnings.join("\n"), /project id/)
})

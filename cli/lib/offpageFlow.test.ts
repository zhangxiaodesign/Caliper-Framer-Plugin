/**
 * 第 4c 期:CLI 侧的 off-page 流程 —— 生成快照程序、带快照绑定 / 同步、confirm。
 *
 * 只模拟 Framer 的那一次 exec;MCP 程序本身在 offpage.test.ts 里用假 api.tree 真跑。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { emptyBindingIndex, serializeBindingIndex, setPendingBindings } from "../../src/core/bindingIndex.ts"
import { parseHistory, serializeHistory, type BatchRecord } from "./history.ts"
import { execute } from "./cli.ts"
import type { CliDeps } from "./framer.ts"
import { OUTPUT_MARKER, type RawSnapshot } from "./scripts.ts"
import { READ_MARKER, WRITE_MARKER } from "./writeScripts.ts"

const T = "2026-11-16T10:15:30.000Z"
const BATCH = "20261116T101530-ab12"
const NODE = "tD9z_hlgS"

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [{ id: "v_space", name: "spacing.24", category: "spacing", values: { "*": 24 } }],
  presets: [],
  retired: [],
})} as const
`

function snapshot(overrides: Partial<RawSnapshot> = {}): RawSnapshot {
  return {
    codeFiles: ["CaliperVariables.ts"],
    codeFileErrors: [],
    document: DOCUMENT,
    index: null,
    nodes: {},
    ...overrides,
  }
}

function payload(value: RawSnapshot): string {
  return `${OUTPUT_MARKER}${JSON.stringify(value)}`
}

function readPayload(content: string | null): string {
  return `${READ_MARKER}${JSON.stringify({ content, exists: content !== null, error: null })}`
}

function writePayload(): string {
  return `${WRITE_MARKER}${JSON.stringify({
    status: "ok",
    current: null,
    readback: null,
    wrote: true,
    detail: null,
  })}`
}

function scriptNext(script: string): string {
  const match = /^const next = (.*)$/m.exec(script)
  assert.ok(match, "write script should contain the next content")
  return JSON.parse(match[1] ?? "null") as string
}

function fakeDeps(outputs: string[]): { deps: CliDeps; scripts: string[] } {
  const scripts: string[] = []
  let call = 0
  return {
    scripts,
    deps: {
      openSession: async () => ({ id: "s1", projectId: "p1" }),
      exec: async (_sessionId: string, script: string) => {
        scripts.push(script)
        const output = outputs[Math.min(call, outputs.length - 1)]
        call += 1
        return output ?? ""
      },
    },
  }
}

const OFFPAGE = { exists: false, offPage: true, name: "Card" }

function snapshotFileText(): string {
  return JSON.stringify({
    format: "caliper-offpage-snapshot",
    version: 1,
    nodes: [
      {
        requestedId: NODE,
        id: NODE,
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "KMqlnuL8x",
        variantName: "Desktop XL",
        isMainVariant: true,
        breakpointName: null,
        values: { padding: "8px", gap: "40px", borderRadius: "16px" },
        framerVariables: [],
      },
      {
        requestedId: NODE,
        id: "GlKuMwr9YtD9z_hlgS",
        name: "Card",
        scope: { id: "SCOPE_COMP", kind: "component", name: "Card" },
        variantId: "GlKuMwr9Y",
        variantName: "Desktop",
        isMainVariant: false,
        breakpointName: null,
        values: { padding: "4px", gap: "32px", borderRadius: "16px" },
        framerVariables: [],
      },
    ],
  })
}

async function withSnapshotFile<T>(body: (path: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "caliper-offpage-"))
  const path = join(directory, "snapshot.json")
  await writeFile(path, snapshotFileText(), "utf8")
  return body(path)
}

test("offpage snapshot:输出可直接在 MCP 里跑的程序,不需要写权限", async () => {
  const { deps, scripts } = fakeDeps([payload(snapshot())])
  const result = await execute(["offpage", "snapshot", NODE, "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as { mode: string; nodeIds: string[]; mcpProgram: string; instructions: string }
  assert.equal(body.mode, "snapshot")
  assert.deepEqual(body.nodeIds, [NODE])
  assert.match(body.mcpProgram, /caliper-offpage-snapshot/)
  assert.match(body.mcpProgram, /getScopeNodeFor/)
  assert.match(body.instructions, /--offpage-snapshot/)
  assert.equal(scripts.length, 1, "只读一次库文件,不碰画布")
})

test("没有快照时 NODE_OFF_PAGE 的提示给出要跑的快照命令", async () => {
  const { deps } = fakeDeps([payload(snapshot({ nodes: { [NODE]: OFFPAGE } }))])
  const result = await execute(["bind", NODE, "gap.vertical", "v_space", "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  const body = result.body as { code: string; hint: string }
  assert.equal(body.code, "NODE_OFF_PAGE")
  assert.match(body.hint, new RegExp(`caliper offpage snapshot ${NODE}`))
})

test("带快照 bind 试运行:副本来自快照,计算和页面图层同一套,标记 offpage", async () => {
  await withSnapshotFile(async path => {
    const { deps } = fakeDeps([payload(snapshot({ nodes: { [NODE]: OFFPAGE } })), readPayload(null)])
    const result = await execute(
      ["bind", NODE, "gap.vertical", "v_space", "--offpage-snapshot", path, "--project", "p1"],
      deps
    )

    assert.equal(result.exitCode, 0)
    const body = result.body as {
      mode: string
      copies: { nodeId: string }[]
      canvas: { nodeId: string; from: string; to: string; offpage?: boolean }[]
    }
    assert.equal(body.mode, "dry-run")
    assert.deepEqual(body.copies.map(copy => copy.nodeId), [NODE, "GlKuMwr9YtD9z_hlgS"])
    assert.deepEqual(
      body.canvas.map(item => [item.nodeId, item.from, item.to, item.offpage]),
      [
        ["GlKuMwr9YtD9z_hlgS", "32px", "24px 32px", true],
        [NODE, "40px", "24px 40px", true],
      ],
      "副本先写、主变体最后;不直接写画布"
    )
  })
})

test("带快照 bind --apply:写账本和留底,返回 MCP 程序而不是直接 exec 画布", async () => {
  await withSnapshotFile(async path => {
    const { deps, scripts } = fakeDeps([
      payload(snapshot({ nodes: { [NODE]: OFFPAGE } })),
      readPayload(null),
      writePayload(),
      writePayload(),
    ])
    const result = await execute(
      ["bind", NODE, "gap.vertical", "v_space", "--offpage-snapshot", path, "--apply", "--project", "p1"],
      deps
    )

    assert.equal(result.exitCode, 0)
    const body = result.body as { mode: string; mcpProgram: string; batchId: string; offpageSnapshot: string }
    assert.equal(body.mode, "applied")
    assert.match(body.batchId, /^\d{8}T\d{6}-[0-9a-z]{4,8}$/)
    assert.match(body.mcpProgram, /caliper-offpage-result/)
    assert.match(body.mcpProgram, new RegExp(body.batchId))
    assert.equal(body.offpageSnapshot, path)
    assert.equal(scripts.length, 4, "库/历史/账本各一次,画布没有走插件 API")
    const history = parseHistory(scriptNext(scripts[2] ?? ""))
    assert.equal(history.batches[0]?.bindings?.[0]?.offpage, true)
  })
})

test("confirm:把 MCP 结果记进该批次留底并汇总,conflict 不重试", async () => {
  const record: BatchRecord = {
    version: 1,
    batchId: BATCH,
    projectId: "p1",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [`bind ${NODE} gap.vertical v_space`],
  }
  const historyText = serializeHistory({ schemaVersion: 1, updatedAt: T, batches: [record] })
  const resultText = JSON.stringify({
    format: "caliper-offpage-result",
    version: 1,
    batchId: BATCH,
    items: [
      { id: NODE, property: "gap", status: "written", before: "40px", after: "24px 40px", readBack: "24px 40px" },
      { id: "GlKuMwr9YtD9z_hlgS", property: "gap", status: "conflict", before: "30px", after: null, readBack: "30px" },
    ],
  })
  const directory = await mkdtemp(join(tmpdir(), "caliper-confirm-"))
  const path = join(directory, "result.json")
  await writeFile(path, resultText, "utf8")

  const { deps, scripts } = fakeDeps([readPayload(historyText), writePayload()])
  const result = await execute(["offpage", "confirm", path, "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as {
    mode: string
    summary: Record<string, number>
    conflicts: string[]
    warnings: string[]
  }
  assert.equal(body.mode, "confirmed")
  assert.deepEqual(body.summary, {
    written: 1,
    unchanged: 0,
    conflict: 1,
    framerVariable: 0,
    missing: 0,
    error: 0,
  })
  assert.deepEqual(body.conflicts, ["GlKuMwr9YtD9z_hlgS gap: conflict"])
  assert.match(body.warnings.join(" "), /not retried/)
  const saved = parseHistory(scriptNext(scripts[1] ?? ""))
  assert.equal(saved.batches[0]?.offpage?.items[0]?.status, "written")
  assert.equal(saved.batches[0]?.offpage?.items[1]?.status, "conflict")
})

test("confirm:批次不存在报 HISTORY_NOT_FOUND,不写文件", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caliper-confirm-"))
  const path = join(directory, "result.json")
  await writeFile(
    path,
    JSON.stringify({ format: "caliper-offpage-result", version: 1, batchId: BATCH, items: [] }),
    "utf8"
  )
  const { deps, scripts } = fakeDeps([readPayload(null)])
  const result = await execute(["offpage", "confirm", path, "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  assert.equal((result.body as { code: string }).code, "HISTORY_NOT_FOUND")
  assert.equal(scripts.length, 1)
})

test("sync 带快照:off-page 副本的同步项标记 offpage,画布交给程序", async () => {
  const index = setPendingBindings(
    emptyBindingIndex("0.0.0-cli"),
    [
      {
        nodeId: NODE,
        property: "padding",
        slot: "top",
        variable: "v_space",
        batchId: BATCH,
        at: T,
      },
    ],
    T
  )
  const indexText = serializeBindingIndex(index)

  await withSnapshotFile(async path => {
    const { deps } = fakeDeps([
      payload(snapshot({ index: indexText })),
      payload(snapshot({ index: indexText, nodes: { [NODE]: OFFPAGE } })),
      readPayload(null),
    ])
    const result = await execute(
      ["sync", "--offpage-snapshot", path, "--project", "p1"],
      deps
    )

    assert.equal(result.exitCode, 0)
    const body = result.body as {
      mode: string
      sync: { items: { nodeId: string; status: string; offpage?: boolean }[] }
      bindings: { canvas: { nodeId: string; offpage?: boolean }[] }
    }
    assert.equal(body.mode, "dry-run")
    const item = body.sync.items.find(candidate => candidate.nodeId === NODE)
    assert.equal(item?.status, "write")
    assert.equal(item?.offpage, true)
    assert.ok(body.bindings.canvas.some(canvas => canvas.nodeId === NODE && canvas.offpage === true))
  })
})

test("undo:批次里的 off-page 项输出反向程序", async () => {
  const record: BatchRecord = {
    version: 1,
    batchId: BATCH,
    projectId: "p1",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [`bind ${NODE} gap.vertical v_space`],
    bindings: [
      {
        nodeId: "GlKuMwr9YtD9z_hlgS",
        property: "gap",
        slot: "vertical",
        beforeVariable: null,
        afterVariable: "v_space",
        beforePending: null,
        afterPending: {
          nodeId: "GlKuMwr9YtD9z_hlgS",
          property: "gap",
          slot: "vertical",
          variable: "v_space",
          batchId: BATCH,
          at: T,
        },
        canvasBefore: "32px",
        canvasAfter: "24px 32px",
        offpage: true,
      },
    ],
  }
  const index = setPendingBindings(
    emptyBindingIndex("0.0.0-cli"),
    [
      {
        nodeId: "GlKuMwr9YtD9z_hlgS",
        property: "gap",
        slot: "vertical",
        variable: "v_space",
        batchId: BATCH,
        at: T,
      },
    ],
    T
  )
  const historyText = serializeHistory({ schemaVersion: 1, updatedAt: T, batches: [record] })
  const { deps } = fakeDeps([
    readPayload(historyText),
    readPayload(null),
    payload(snapshot({ index: serializeBindingIndex(index) })),
    readPayload(null),
    readPayload(historyText),
    writePayload(),
    writePayload(),
  ])

  const result = await execute(["undo", BATCH, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as { mcpProgram?: string }
  assert.match(body.mcpProgram ?? "", /caliper-offpage-result/)
  assert.match(body.mcpProgram ?? "", /"expected":"24px 32px"/)
  assert.match(body.mcpProgram ?? "", /"next":"32px"/)
  assert.equal((body.mcpProgram ?? "").match(/"id":/g)?.length, 1, "只恢复这一笔 off-page 画布")
})

test("确认后的结果文件能再次读取(整段 MCP 结果)", async () => {
  const record: BatchRecord = {
    version: 1,
    batchId: BATCH,
    projectId: "p1",
    createdAt: T,
    kind: "apply",
    undoes: null,
    revisionBefore: 0,
    revisionAfter: 0,
    before: {},
    after: {},
    operations: [],
  }
  const historyText = serializeHistory({ schemaVersion: 1, updatedAt: T, batches: [record] })
  const directory = await mkdtemp(join(tmpdir(), "caliper-confirm-"))
  const path = join(directory, "mcp-result.json")
  await writeFile(
    path,
    JSON.stringify({
      output: {
        result: {
          format: "caliper-offpage-result",
          version: 1,
          batchId: BATCH,
          items: [{ id: NODE, property: "gap", status: "written", before: "40px", after: "24px", readBack: "24px" }],
        },
      },
    }),
    "utf8"
  )
  // 文件确实可读 —— 避免测试只依赖内存字符串
  assert.match(await readFile(path, "utf8"), /output/)

  const { deps } = fakeDeps([readPayload(historyText), writePayload()])
  const result = await execute(["offpage", "confirm", path, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  assert.equal((result.body as { summary: { written: number } }).summary.written, 1)
})

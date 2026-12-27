import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { execute } from "./cli.ts"
import type { ErrorBody } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import { CONTROL_HISTORY_FILE, HISTORY_FILE, findBatch, parseHistory, serializeHistory, emptyHistory } from "./history.ts"
import { OUTPUT_MARKER, type RawSnapshot } from "./scripts.ts"
import { READ_MARKER, WRITE_MARKER } from "./writeScripts.ts"
import { CANVAS_MARKER, PAIRING_MARKER } from "./bindScripts.ts"
import { CONTROL_READ_MARKER, CONTROL_WRITE_MARKER } from "./controlScripts.ts"
import type { WriteReport } from "./write.ts"
import type { BindReport } from "./bindFlow.ts"

const DOC = {
  schema: 4,
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
    { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  ],
  variables: [
    { id: "v_space", name: "spacing.16", category: "spacing", values: { "*": 16 } },
    { id: "v_other", name: "space.section", category: "spacing", values: { desktop: 24 } },
    { id: "v_radius", name: "radius.8", category: "radius", values: { "*": 8 } },
  ],
  presets: [],
  retired: [],
}

function documentText(doc: unknown = DOC): string {
  return `// header\nexport const caliper = ${JSON.stringify(doc)} as const\n`
}

function indexText(nodes: Record<string, unknown>, pending?: unknown[]): string {
  return `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-11-11T00:00:00.000Z",
    fullScanAt: "2026-11-11T00:00:00.000Z",
    pluginVersion: "1.0.1",
    nodes,
    ...(pending ? { pending } : {}),
  })} as const`
}

interface FakeOptions {
  document?: string | null
  index?: string | null
  history?: string | null
  nodes?: RawSnapshot["nodes"]
  /** 写脚本的行为;返回 stdout,或抛错模拟断线 */
  onWrite?: (next: string, fileName: string) => string
  /** 只读读回脚本的行为 */
  onRead?: (fileName: string) => string
  onCanvas?: (source: string) => string
  /** 控件只读脚本返回的实例记录 */
  controls?: Record<string, unknown>
  /** 控件写脚本的行为 */
  onControlWrite?: (source: string) => string
  pairing?: { id: string; originalId?: string | null; isReplica?: boolean; isBreakpoint?: boolean }[]
}

function fakeDeps(options: FakeOptions = {}): {
  deps: CliDeps
  calls: string[]
  files: Map<string, string | null>
} {
  const calls: string[] = []
  const files = new Map<string, string | null>([
    ["CaliperVariables.ts", options.document === undefined ? documentText() : options.document],
    ["CaliperBindings.ts", options.index ?? null],
    [HISTORY_FILE, options.history ?? null],
  ])
  const nodes = options.nodes ?? {}
  const pairing = options.pairing ?? []

  const deps: CliDeps = {
    openSession: async () => ({ id: "s1", projectId: "p1" }),
    exec: async (_sessionId, source) => {
      if (source.includes(CONTROL_READ_MARKER)) {
        calls.push("control-read")
        return `${CONTROL_READ_MARKER}${JSON.stringify({ instances: options.controls ?? {}, errors: [] })}`
      }
      if (source.includes(CONTROL_WRITE_MARKER)) {
        calls.push("control-write")
        if (options.onControlWrite) return options.onControlWrite(source)
        return `${CONTROL_WRITE_MARKER}${JSON.stringify({ items: [] })}`
      }
      if (source.includes(PAIRING_MARKER)) {
        calls.push("pairing")
        return `${PAIRING_MARKER}${JSON.stringify({
          nodes: pairing.map(node => ({
            id: node.id,
            originalId: node.originalId ?? null,
            isReplica: node.isReplica === true,
            isBreakpoint: node.isBreakpoint === true,
          })),
          errors: [],
        })}`
      }
      if (source.includes(CANVAS_MARKER)) {
        calls.push("canvas")
        if (options.onCanvas) return options.onCanvas(source)
        return `${CANVAS_MARKER}${JSON.stringify({ items: [] })}`
      }
      if (source.includes(WRITE_MARKER)) {
        const match = /^const fileName = (.*)$/m.exec(source)
        const nextMatch = /^const next = (.*)$/m.exec(source)
        assert.ok(match && nextMatch, "write script should carry the file name and next content")
        const fileName = JSON.parse(match[1]) as string
        const next = JSON.parse(nextMatch[1]) as string
        calls.push(`write:${fileName}`)
        if (options.onWrite) return options.onWrite(next, fileName)
        files.set(fileName, next)
        return `${WRITE_MARKER}${JSON.stringify({ status: "ok", current: null, readback: next, wrote: true, detail: null })}`
      }
      if (source.includes(READ_MARKER)) {
        const match = /^const fileName = (.*)$/m.exec(source)
        const fileName = match ? (JSON.parse(match[1]) as string) : ""
        calls.push(`read:${fileName}`)
        if (options.onRead) return options.onRead(fileName)
        const content = files.get(fileName) ?? null
        return `${READ_MARKER}${JSON.stringify({ content, exists: content !== null, error: null })}`
      }
      calls.push("snapshot")
      const snapshot: RawSnapshot = {
        codeFiles: [...files.keys()],
        codeFileErrors: [],
        document: files.get("CaliperVariables.ts") ?? null,
        index: files.get("CaliperBindings.ts") ?? null,
        nodes,
      }
      return `${OUTPUT_MARKER}${JSON.stringify(snapshot)}`
    },
  }
  return { deps, calls, files }
}

function historyRecord(files: Map<string, string | null>, batchId: string) {
  const content = files.get(HISTORY_FILE) ?? null
  assert.ok(content, "the history file should have been written")
  const record = findBatch(parseHistory(content), batchId)
  assert.ok(record, `batch ${batchId} should be in CaliperHistory.ts`)
  return record
}

async function planFile(payload: unknown): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "caliper-plan-"))
  const file = path.join(dir, "plan.json")
  await writeFile(file, JSON.stringify(payload))
  return file
}

test("写命令默认 dry-run:只读一次,不写文件、不留底", async () => {
  const { deps, calls, files } = fakeDeps()
  const result = await execute(
    ["variables", "create", "--category", "spacing", "--value", "24", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "dry-run")
  assert.equal(body.batchId, null)
  assert.equal(body.changes.length, 1)
  assert.equal(body.created[0]?.name, "spacing.24")
  assert.match(body.canvasHint ?? "", /sync/i)
  assert.deepEqual(calls, ["snapshot"])
  assert.equal(files.get(HISTORY_FILE), null)
})

test("--apply:先写历史、再写库并读回确认", async () => {
  const { deps, calls, files } = fakeDeps()
  const result = await execute(
    ["variables", "create", "--category", "spacing", "--value", "24", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "applied")
  assert.ok(body.batchId)
  assert.match(body.undoHint ?? "", /caliper undo/)
  assert.deepEqual(calls, [
    "snapshot",
    // 第 4d 期:写库前重读现值,做 revision 硬闸
    "read:CaliperVariables.ts",
    `read:${HISTORY_FILE}`,
    `write:${HISTORY_FILE}`,
    "write:CaliperVariables.ts",
  ])

  const record = historyRecord(files, body.batchId!)
  assert.equal(record.kind, "apply")
  assert.equal(record.revisionBefore, 0)
  assert.equal(record.revisionAfter, 1)
  assert.equal(record.after[body.created[0]!.id]?.values["*"], 24)
})

test("试运行到写入之间别人改了库 → CONFLICT,列出对方改了什么", async () => {
  const changed = { ...DOC, variables: [{ ...DOC.variables[0]!, name: "spacing.renamed" }, DOC.variables[1]!] }
  const { deps } = fakeDeps({
    onWrite: (_next, fileName) =>
      `${WRITE_MARKER}${JSON.stringify({
        status: fileName === "CaliperVariables.ts" ? "conflict" : "ok",
        current: fileName === "CaliperVariables.ts" ? documentText(changed) : null,
        readback: null,
        wrote: false,
        detail: null,
      })}`,
  })
  const result = await execute(
    ["variables", "set", "v_space", "--value", "20", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody & { conflict: { changed: { id: string; fields: string[] }[] } }
  assert.equal(body.ok, false)
  assert.equal(body.code, "CONFLICT")
  assert.deepEqual(body.conflict.changed, [{ id: "v_space", name: "spacing.renamed", fields: ["name"] }])
})

test("断线后读回已是预期内容 → 算成功,不重写", async () => {
  let nextContent = ""
  const { deps, calls } = fakeDeps({
    onWrite: (next, fileName) => {
      if (fileName === HISTORY_FILE) {
        return `${WRITE_MARKER}${JSON.stringify({ status: "ok", current: null, readback: next, wrote: true, detail: null })}`
      }
      nextContent = next
      throw new Error("connection lost")
    },
    onRead: fileName =>
      `${READ_MARKER}${JSON.stringify({
        content: fileName === "CaliperVariables.ts" ? nextContent : null,
        exists: fileName === "CaliperVariables.ts",
        error: null,
      })}`,
  })
  const result = await execute(
    ["variables", "set", "v_space", "--value", "20", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "applied")
  assert.equal(body.recovered, true)
  assert.deepEqual(calls, [
    "snapshot",
    "read:CaliperVariables.ts",
    `read:${HISTORY_FILE}`,
    `write:${HISTORY_FILE}`,
    "write:CaliperVariables.ts",
    "read:CaliperVariables.ts",
  ])
})

test("断线后读回不是预期内容 → UNKNOWN_WRITE_STATE", async () => {
  const { deps } = fakeDeps({
    onWrite: (next, fileName) => {
      if (fileName === HISTORY_FILE) {
        return `${WRITE_MARKER}${JSON.stringify({ status: "ok", current: null, readback: next, wrote: true, detail: null })}`
      }
      throw new Error("connection lost")
    },
    onRead: fileName =>
      fileName === "CaliperVariables.ts"
        ? `${READ_MARKER}${JSON.stringify({ content: documentText(), exists: true, error: null })}`
        : `${READ_MARKER}${JSON.stringify({ content: null, exists: false, error: null })}`,
  })
  const result = await execute(
    ["variables", "set", "v_space", "--value", "20", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody & { batchId: string }
  assert.equal(body.code, "UNKNOWN_WRITE_STATE")
  assert.ok(body.batchId)
})

test("删除保护:索引里有绑定时拒绝,不写", async () => {
  const { deps, calls } = fakeDeps({ index: indexText({ n1: { gap: ["v_space"] } }) })
  const result = await execute(
    ["variables", "delete", "v_space", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.code, "DELETE_IN_USE")
  assert.match(body.message, /v_space/)
  assert.deepEqual(calls, ["snapshot"])
})

test("usage 命令:索引有节点时读两次,给出图层和引用", async () => {
  const { deps, calls } = fakeDeps({
    index: indexText({ n1: { gap: ["v_space"] } }),
    nodes: { n1: { exists: true, name: "Card", breakpointName: "Desktop", values: null, isReplica: false, isBreakpoint: false } },
  })
  const result = await execute(["variables", "usage", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as { variables: { id: string; layers: unknown[] }[] }
  assert.deepEqual(calls, ["snapshot", "snapshot"])
  assert.equal(body.variables.find(variable => variable.id === "v_space")?.layers.length, 1)
})

test("usage 命令把待合流条目盖在索引上,并标明待合流", async () => {
  const pending = [
    { nodeId: "n2", property: "gap", slot: "vertical", variable: "v_space", batchId: "20261111T101530-ab12", at: "2026-11-11T10:15:30.000Z" },
  ]
  const { deps } = fakeDeps({
    index: indexText({ n1: { gap: ["v_other"] } }, pending),
    nodes: { n2: { exists: true, name: "Card", breakpointName: "Desktop", values: null } },
  })
  const result = await execute(["variables", "usage", "--id", "v_space", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as { variables: { id: string; pending: boolean; layers: { nodeId: string }[] }[]; pendingBindings: number }
  assert.equal(body.pendingBindings, 1)
  const entry = body.variables.find(variable => variable.id === "v_space")
  assert.equal(entry?.pending, true)
  assert.deepEqual(entry?.layers.map(layer => layer.nodeId), ["n2"])
})

test("undo:按项目历史试运行,再撤销成新的一批", async () => {
  const batchId = "20261111T101530-ab12"
  const history = serializeHistory({
    ...emptyHistory(),
    batches: [
      {
        version: 1,
        batchId,
        projectId: "p1",
        createdAt: "2026-11-11T10:15:30.000Z",
        kind: "apply",
        undoes: null,
        revisionBefore: 0,
        revisionAfter: 1,
        before: { v_space: { name: "spacing.16", category: "spacing", values: { "*": 12 } } },
        after: { v_space: { name: "spacing.16", category: "spacing", values: { "*": 16 } } },
        operations: ["variables.set v_space"],
      },
    ],
  })

  const dry = fakeDeps({ history })
  const dryResult = await execute(["undo", batchId, "--project", "p1"], dry.deps)
  assert.equal(dryResult.exitCode, 0)
  const dryBody = dryResult.body as WriteReport
  assert.equal(dryBody.mode, "dry-run")
  assert.deepEqual(dryBody.changes[0]?.to, 12)

  const applied = fakeDeps({ history })
  const appliedResult = await execute(["undo", batchId, "--apply", "--project", "p1"], applied.deps)
  assert.equal(appliedResult.exitCode, 0)
  const appliedBody = appliedResult.body as WriteReport
  assert.equal(appliedBody.mode, "applied")
  assert.ok(appliedBody.batchId)
  assert.notEqual(appliedBody.batchId, batchId)

  const undoRecord = historyRecord(applied.files, appliedBody.batchId!)
  assert.equal(undoRecord.kind, "undo")
  assert.equal(undoRecord.undoes, batchId)
  assert.equal(undoRecord.before.v_space?.values["*"], 16)
  assert.equal(undoRecord.after.v_space?.values["*"], 12)
})

test("undo 找不到批次时报 HISTORY_NOT_FOUND", async () => {
  const { deps, calls } = fakeDeps()
  const result = await execute(["undo", "20261111T101530-ab12", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "HISTORY_NOT_FOUND")
  assert.deepEqual(calls, [`read:${HISTORY_FILE}`, `read:${CONTROL_HISTORY_FILE}`])
})

test("apply <plan.json>:多条改名一批完成,失败时整批不写", async () => {
  const file = await planFile({
    operations: [
      { op: "variables.rename", id: "v_space", name: "space.card" },
      { op: "variables.rename", id: "v_other", name: "space.hero" },
    ],
  })
  const { deps, calls } = fakeDeps()
  const result = await execute(["apply", file, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.renames.length, 2)
  assert.deepEqual(calls, [
    "snapshot",
    "read:CaliperVariables.ts",
    `read:${HISTORY_FILE}`,
    `write:${HISTORY_FILE}`,
    "write:CaliperVariables.ts",
  ])

  const badPlan = await planFile({
    operations: [
      { op: "variables.rename", id: "v_space", name: "space.card" },
      { op: "variables.delete", id: "v_missing" },
    ],
  })
  const failing = fakeDeps()
  const failed = await execute(["apply", badPlan, "--apply", "--project", "p1"], failing.deps)
  assert.equal(failed.exitCode, 1)
  assert.equal((failed.body as ErrorBody).code, "VARIABLE_NOT_FOUND")
  assert.deepEqual(failing.calls, ["snapshot"])
})

test("库文件坏掉时拒绝写", async () => {
  const { deps, calls } = fakeDeps({ document: "not a caliper file" })
  const result = await execute(
    ["variables", "set", "v_space", "--value", "20", "--apply", "--project", "p1"],
    deps
  )
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "LIBRARY_UNREADABLE")
  assert.deepEqual(calls, ["snapshot"])
})

test("rename 与 scale 也默认试运行,不写文件", async () => {
  const rename = fakeDeps()
  const renamed = await execute(["variables", "rename", "v_space", "space.card", "--project", "p1"], rename.deps)
  assert.equal(renamed.exitCode, 0)
  assert.equal((renamed.body as WriteReport).mode, "dry-run")
  assert.deepEqual(rename.calls, ["snapshot"])

  const scale = fakeDeps()
  const scaled = await execute(["scale", "set", "--base", "4", "--project", "p1"], scale.deps)
  assert.equal(scaled.exitCode, 0)
  const body = scaled.body as WriteReport
  assert.equal(body.mode, "dry-run")
  assert.match(body.notes.join(" "), /Scale base/)
  assert.deepEqual(scale.calls, ["snapshot"])
})

test("scale set / convert 执行后写回,并把名字一起更新", async () => {
  const scaledDoc = {
    ...DOC,
    variables: [{ id: "v_space", name: "spacing.16", category: "spacing", values: { "*": 16 } }],
  }
  const set = fakeDeps({ document: documentText(scaledDoc) })
  const setResult = await execute(["scale", "set", "--base", "4", "--apply", "--project", "p1"], set.deps)
  assert.equal(setResult.exitCode, 0)
  assert.equal((setResult.body as WriteReport).mode, "applied")

  const refs = fakeDeps({ document: documentText({ ...scaledDoc, scale: { base: 4 } }) })
  const refsResult = await execute(["scale", "convert", "--to", "refs", "--apply", "--project", "p1"], refs.deps)
  assert.equal(refsResult.exitCode, 0)
  const refsBody = refsResult.body as WriteReport
  assert.deepEqual(refsBody.changes[0]?.to, { ref: "scale", step: 4 })
  assert.deepEqual(refsBody.renames[0], { variableId: "v_space", from: "spacing.16", to: "space.4", reason: "auto" })
})

test("delete --force 在有绑定时仍执行,并点名用途", async () => {
  const { deps, calls } = fakeDeps({ index: indexText({ n1: { gap: ["v_space"] } }) })
  const result = await execute(
    ["variables", "delete", "v_space", "--force", "--apply", "--project", "p1"],
    deps
  )
  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "applied")
  assert.ok(body.deleted.some(item => item.id === "v_space"))
  assert.deepEqual(calls, [
    "snapshot",
    "read:CaliperVariables.ts",
    `read:${HISTORY_FILE}`,
    `write:${HISTORY_FILE}`,
    "write:CaliperVariables.ts",
  ])
})

// ─────────────────────────────────────────────────────────────
// 第 3c 期:bind / unbind
// ─────────────────────────────────────────────────────────────

const PAIRING = [
  { id: "n_desktop", originalId: null, isReplica: false },
  { id: "n_tablet", originalId: "n_desktop", isReplica: true },
  { id: "n_phone", originalId: "n_desktop", isReplica: true },
  { id: "n_other", originalId: null, isReplica: false },
]

function bindNodes(): RawSnapshot["nodes"] {
  return {
    n_desktop: {
      exists: true,
      name: "Card",
      breakpointName: "Desktop",
      hasLayout: true,
      values: { padding: "16px", gap: "16px", borderRadius: null , sticky: null},
      originalId: null,
      isReplica: false,
      isBreakpoint: false,
    },
    n_tablet: {
      exists: true,
      name: "Card",
      breakpointName: "Tablet",
      hasLayout: true,
      values: { padding: "16px", gap: "16px", borderRadius: null , sticky: null},
      originalId: "n_desktop",
      isReplica: true,
      isBreakpoint: false,
    },
    n_phone: {
      exists: true,
      name: "Card",
      breakpointName: "Phone",
      hasLayout: true,
      values: { padding: "16px", gap: "16px", borderRadius: null , sticky: null},
      originalId: "n_desktop",
      isReplica: true,
      isBreakpoint: false,
    },
    n_other: {
      exists: true,
      name: "Other",
      breakpointName: "Desktop",
      hasLayout: true,
      values: { padding: null, gap: null, borderRadius: null , sticky: null},
      originalId: null,
      isReplica: false,
      isBreakpoint: false,
    },
  }
}

test("bind 试运行:一个逻辑图层的三个断点副本一起算,不写任何文件", async () => {
  const { deps, calls, files } = fakeDeps({
    nodes: bindNodes(),
    pairing: PAIRING,
    index: indexText({}),
  })
  const result = await execute(
    ["bind", "n_desktop", "gap.vertical", "v_other", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as BindReport
  assert.equal(body.mode, "dry-run")
  assert.equal(body.batchId, null)
  assert.deepEqual(body.copies.map(copy => copy.nodeId), ["n_desktop", "n_tablet", "n_phone"])
  // desktop = 24(v_other 只在 Desktop 有值,其它断点沿继承链也解析成 24)
  assert.deepEqual(body.canvas.map(item => item.px), [24, 24, 24])
  assert.deepEqual(calls, ["snapshot", "pairing", "snapshot", `read:${HISTORY_FILE}`])
  assert.equal(files.get("CaliperBindings.ts"), indexText({}))
  assert.equal(files.get(HISTORY_FILE), null)
})

test("bind --apply:先写历史,再写待合流条目,再写画布;账本可被 CLI 读到", async () => {
  const canvasCalls: string[] = []
  const { deps, calls, files } = fakeDeps({
    nodes: bindNodes(),
    pairing: PAIRING,
    index: indexText({}),
    onCanvas: source => {
      canvasCalls.push(source)
      return `${CANVAS_MARKER}${JSON.stringify({
        items: [
          { nodeId: "n_desktop", property: "gap", status: "ok", current: "16px", readback: "24px", detail: null },
          { nodeId: "n_tablet", property: "gap", status: "ok", current: "16px", readback: "24px", detail: null },
          { nodeId: "n_phone", property: "gap", status: "ok", current: "16px", readback: "24px", detail: null },
        ],
      })}`
    },
  })
  const result = await execute(
    ["bind", "n_desktop", "gap.vertical", "v_other", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as BindReport
  assert.equal(body.mode, "applied")
  assert.ok(body.batchId)
  assert.deepEqual(calls, [
    "snapshot",
    "pairing",
    "snapshot",
    `read:${HISTORY_FILE}`,
    `write:${HISTORY_FILE}`,
    "write:CaliperBindings.ts",
    "canvas",
  ])

  const index = parseHistoryContent(files.get("CaliperBindings.ts"))
  assert.equal(index.pending.length, 3)
  assert.deepEqual(index.pending.map(entry => entry.variable), ["v_other", "v_other", "v_other"])
  assert.equal(index.pending[0]?.batchId, body.batchId)

  // 画布脚本一次写三个副本,期望值是计划时看到的原值
  assert.equal(canvasCalls.length, 1)
  assert.match(canvasCalls[0]!, /"next":"24px 16px"/)

  const record = historyRecord(files, body.batchId!)
  assert.equal(record.bindings?.length, 3)
  assert.equal(record.bindings?.[0]?.canvasBefore, "16px")
  assert.equal(record.bindings?.[0]?.canvasAfter, "24px 16px")
})

test("bind 分类不匹配 → CATEGORY_MISMATCH,不写", async () => {
  const { deps, calls } = fakeDeps({ nodes: bindNodes(), pairing: PAIRING, index: indexText({}) })
  const result = await execute(
    ["bind", "n_desktop", "gap.vertical", "v_radius", "--apply", "--project", "p1"],
    deps
  )
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "CATEGORY_MISMATCH")
  assert.equal(calls.includes("write:CaliperBindings.ts"), false)
})

test("bind 的分量写法错误 → INVALID_VALUE,不碰 Framer", async () => {
  const { deps, calls } = fakeDeps()
  const result = await execute(
    ["bind", "n1", "gap.middle", "v_space", "--project", "p1"],
    deps
  )
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "INVALID_VALUE")
  assert.deepEqual(calls, [])
})

test("unbind --apply 写墓碑条目,不写画布", async () => {
  const { deps, calls, files } = fakeDeps({ nodes: bindNodes(), pairing: PAIRING, index: indexText({}) })
  const result = await execute(["unbind", "n_desktop", "gap.vertical", "--apply", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as BindReport
  assert.equal(body.canvas.length, 0)
  assert.equal(calls.includes("canvas"), false)
  const index = parseHistoryContent(files.get("CaliperBindings.ts"))
  assert.deepEqual(index.pending.map(entry => entry.variable), [null, null, null])
})

test("bindings get 把待合流条目盖在索引上,并标 pending", async () => {
  const pending = [
    { nodeId: "n1", property: "gap", slot: "vertical", variable: "v_other", batchId: "20261111T101530-ab12", at: "2026-11-11T10:15:30.000Z" },
  ]
  const { deps } = fakeDeps({
    index: indexText({ n1: { gap: ["v_space"] } }, pending),
    nodes: { n1: { exists: true, name: "Card", breakpointName: "Desktop", values: { padding: null, gap: "24px", borderRadius: null , sticky: null} } },
  })
  const result = await execute(["bindings", "get", "n1", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as { pendingCount: number; bindings: { slot: string; variableId: string; pending?: boolean }[] }
  assert.equal(body.pendingCount, 1)
  assert.equal(body.bindings[0]?.variableId, "v_other")
  assert.equal(body.bindings[0]?.pending, true)
})

test("undo 恢复待合流条目:删掉本批条目、把条目还原成上一批的", async () => {
  const batchId = "20261111T101530-ab12"
  const previous = {
    nodeId: "n1",
    property: "gap" as const,
    slot: "vertical",
    variable: "v_space",
    batchId: "20261110T101530-aaaa",
    at: "2026-11-10T10:15:30.000Z",
  }
  const after = { ...previous, variable: "v_other", batchId, at: "2026-11-11T10:15:30.000Z" }
  const history = serializeHistory({
    ...emptyHistory(),
    batches: [
      {
        version: 1,
        batchId,
        projectId: "p1",
        createdAt: "2026-11-11T10:15:30.000Z",
        kind: "apply",
        undoes: null,
        revisionBefore: 0,
        revisionAfter: 0,
        before: {},
        after: {},
        operations: ["bind n1 gap.vertical v_other"],
        bindings: [
          {
            nodeId: "n1",
            property: "gap",
            slot: "vertical",
            beforeVariable: "v_space",
            afterVariable: "v_other",
            beforePending: previous,
            afterPending: after,
            canvasBefore: "16px",
            canvasAfter: "24px",
          },
        ],
      },
    ],
  })
  const { deps, calls, files } = fakeDeps({
    history,
    index: indexText({ n1: { gap: ["v_space"] } }, [after]),
    onCanvas: () =>
      `${CANVAS_MARKER}${JSON.stringify({
        items: [{ nodeId: "n1", property: "gap", status: "ok", current: "24px", readback: "16px", detail: null }],
      })}`,
  })

  const result = await execute(["undo", batchId, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  assert.equal(calls.includes("write:CaliperBindings.ts"), true)
  assert.equal(calls.includes("canvas"), true)
  assert.equal(calls.includes("write:CaliperVariables.ts"), false, "纯绑定批次不该改写库文件")

  const index = parseHistoryContent(files.get("CaliperBindings.ts"))
  assert.equal(index.pending?.[0]?.variable, "v_space")
  assert.equal(index.pending?.[0]?.batchId, "20261110T101530-aaaa")
})

test("apply 计划里的 bind 操作与变量改动一起算、一起写", async () => {
  const file = await planFile({
    operations: [
      { op: "variables.set", id: "v_space", value: "20" },
      { op: "bind", node: "n_desktop", target: "gap.vertical", variable: "v_other" },
    ],
  })
  const { deps, calls, files } = fakeDeps({
    nodes: bindNodes(),
    pairing: PAIRING,
    index: indexText({}),
    onCanvas: () =>
      `${CANVAS_MARKER}${JSON.stringify({
        items: [
          { nodeId: "n_desktop", property: "gap", status: "ok", current: "16px", readback: "24px", detail: null },
          { nodeId: "n_tablet", property: "gap", status: "ok", current: "16px", readback: "24px", detail: null },
          { nodeId: "n_phone", property: "gap", status: "ok", current: "16px", readback: "24px", detail: null },
        ],
      })}`,
  })
  const result = await execute(["apply", file, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "applied")
  assert.deepEqual(calls, [
    "snapshot",
    "read:CaliperControls.ts",
    "snapshot",
    "pairing",
    "snapshot",
    "read:CaliperVariables.ts",
    `read:${HISTORY_FILE}`,
    `write:${HISTORY_FILE}`,
    "write:CaliperVariables.ts",
    "write:CaliperBindings.ts",
    "canvas",
  ])
  const index = parseHistoryContent(files.get("CaliperBindings.ts"))
  assert.equal(index.pending?.length, 3)
  const record = historyRecord(files, body.batchId!)
  assert.equal(record.bindings?.length, 3)
})

// ─────────────────────────────────────────────────────────────
// 第 4d 期:面板合流之后也能撤销
// ─────────────────────────────────────────────────────────────

const MERGED_BATCH = "20261111T101530-ab12"
const MERGED_AT = "2026-11-11T10:15:30.000Z"

/** 一批 bind 的留底:账本里已经没有了(面板已合进图层) */
function mergedBindHistory(options: { canvasBefore?: string | null; canvasAfter?: string | null } = {}) {
  const after = {
    nodeId: "n1",
    property: "gap" as const,
    slot: "vertical",
    variable: "v_other",
    batchId: MERGED_BATCH,
    at: MERGED_AT,
  }
  return serializeHistory({
    ...emptyHistory(),
    batches: [
      {
        version: 1,
        batchId: MERGED_BATCH,
        projectId: "p1",
        createdAt: MERGED_AT,
        kind: "apply",
        undoes: null,
        revisionBefore: 0,
        revisionAfter: 0,
        before: {},
        after: {},
        operations: ["bind n1 gap.vertical v_other"],
        bindings: [
          {
            nodeId: "n1",
            property: "gap",
            slot: "vertical",
            beforeVariable: null,
            afterVariable: "v_other",
            beforePending: null,
            afterPending: after,
            canvasBefore: options.canvasBefore === undefined ? "16px" : options.canvasBefore,
            canvasAfter: options.canvasAfter === undefined ? "24px 16px" : options.canvasAfter,
          },
        ],
      },
    ],
  })
}

test("第 4d 期:undo 在面板合流之后写反向条目,并把画布写回批前值", async () => {
  // 账本里没有这一批的条目了,索引里是这批写入的值(面板合进去之后写的)
  const { deps, calls, files } = fakeDeps({
    history: mergedBindHistory(),
    index: indexText({ n1: { gap: ["v_other"] } }),
  })

  const result = await execute(["undo", MERGED_BATCH, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "applied")
  assert.deepEqual(body.skipped, [])
  assert.equal(calls.includes("write:CaliperVariables.ts"), false, "纯绑定批次不该改写库文件")
  assert.equal(calls.includes("write:CaliperBindings.ts"), true, "要写反向待合流条目")
  assert.equal(calls.includes("canvas"), true, "绑定已合流也要恢复画布")

  const index = parseHistoryContent(files.get("CaliperBindings.ts"))
  assert.deepEqual(
    index.pending.map(entry => [
      entry.variable,
      entry.baseline === undefined ? "<absent>" : entry.baseline,
      entry.batchId,
    ]),
    [[null, "v_other", body.batchId]],
    "反向条目:变量回到批前的 null,基线是这批写入的值"
  )

  // 撤销自己也留底(前 / 后对调),undo 的 undo 才有东西可撤
  const undoRecord = historyRecord(files, body.batchId!)
  assert.equal(undoRecord.kind, "undo")
  assert.equal(undoRecord.undoes, MERGED_BATCH)
  assert.deepEqual(
    undoRecord.bindings?.map(item => [
      item.beforeVariable,
      item.afterVariable,
      item.canvasBefore,
      item.canvasAfter,
      item.afterPending === null ? "<none>" : item.afterPending.variable,
    ]),
    [["v_other", null, "24px 16px", "16px", null]]
  )
})

test("第 7 期:undo 被更新的待合流条目盖住 → 整批拒绝,库 / 账本 / 画布都不写,点名新批次", async () => {
  const batchId = "20261111T101530-ab12"
  const at = "2026-11-11T10:15:30.000Z"
  const own = { nodeId: "n1", property: "gap" as const, slot: "vertical", variable: "v_other", batchId, at }
  const newer = {
    ...own,
    variable: "v_space",
    batchId: "20261111T110000-ffff",
    at: "2026-11-11T11:00:00.000Z",
  }
  const history = serializeHistory({
    ...emptyHistory(),
    batches: [
      {
        version: 1,
        batchId,
        projectId: "p1",
        createdAt: at,
        kind: "apply",
        undoes: null,
        revisionBefore: 0,
        revisionAfter: 1,
        // 库也一起改了:被拒时连库都不许动
        before: { v_space: { name: "spacing.16", category: "spacing", values: { "*": 12 } } },
        after: { v_space: { name: "spacing.16", category: "spacing", values: { "*": 16 } } },
        operations: ["bind n1 gap.vertical v_other"],
        bindings: [
          {
            nodeId: "n1",
            property: "gap",
            slot: "vertical",
            beforeVariable: null,
            afterVariable: "v_other",
            beforePending: null,
            afterPending: own,
            canvasBefore: "16px",
            canvasAfter: "24px",
          },
        ],
      },
    ],
  })
  const { deps, calls, files } = fakeDeps({
    history,
    index: indexText({ n1: { gap: ["v_other"] } }, [newer]),
  })

  const result = await execute(["undo", batchId, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 1)
  const body = result.body as { ok: boolean; code: string; mode: string; reasons: string[] }
  assert.equal(body.ok, false)
  assert.equal(body.code, "CONFLICT")
  assert.equal(body.mode, "rejected")
  assert.match(body.reasons[0] ?? "", /a newer pending change \(batch 20261111T110000-ffff\)/)

  assert.equal(calls.some(call => call.startsWith("write:")), false, "库和账本一个字都不写")
  assert.equal(calls.includes("canvas"), false, "画布也不写")
  assert.equal(files.get(HISTORY_FILE), history, "撤销批次没有落进历史")
})

test("第 4d 期:undo 遇到后来被改过的绑定 → conflict,点名不写", async () => {
  // 索引里已经不是这批写入的值(人后来换了绑定),也没有待合流条目
  const { deps, calls } = fakeDeps({
    history: mergedBindHistory({ canvasBefore: null, canvasAfter: null }),
    index: indexText({ n1: { gap: ["v_space"] } }),
  })

  const result = await execute(["undo", MERGED_BATCH, "--apply", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "no-changes")
  assert.match(body.skipped[0]?.reason ?? "", /someone changed it after this batch/)
  assert.equal(calls.includes("write:CaliperBindings.ts"), false, "不写反向条目")
  assert.equal(calls.includes("write:CaliperVariables.ts"), false)
  assert.equal(calls.includes("canvas"), false)
})

test("第 4d 期:undo 的 undo 把绑定和画布推回这批之后的状态,再撤一次回到原状", async () => {
  const first = fakeDeps({
    history: mergedBindHistory(),
    index: indexText({ n1: { gap: ["v_other"] } }),
  })
  const firstResult = await execute(["undo", MERGED_BATCH, "--apply", "--project", "p1"], first.deps)
  const undoBatch = (firstResult.body as WriteReport).batchId!

  // 面板把反向条目合流掉之后:账本没有条目,节点上没有绑定
  const second = fakeDeps({
    document: first.files.get("CaliperVariables.ts"),
    index: indexText({}),
    history: first.files.get(HISTORY_FILE),
  })
  const secondResult = await execute(["undo", undoBatch, "--apply", "--project", "p1"], second.deps)
  assert.equal(secondResult.exitCode, 0)
  assert.equal((secondResult.body as WriteReport).mode, "applied")
  const secondIndex = parseHistoryContent(second.files.get("CaliperBindings.ts"))
  assert.deepEqual(
    secondIndex.pending.map(entry => [entry.variable, entry.baseline === undefined ? "<absent>" : entry.baseline]),
    [["v_other", null]],
    "撤销的撤销把绑定写回去"
  )
  assert.equal(second.calls.includes("canvas"), true, "画布也要回到这批之后的值")

  // 再撤一次 → 回到没有绑定
  const secondUndoBatch = (secondResult.body as WriteReport).batchId!
  const third = fakeDeps({
    document: second.files.get("CaliperVariables.ts"),
    index: indexText({ n1: { gap: ["v_other"] } }),
    history: second.files.get(HISTORY_FILE),
  })
  const thirdResult = await execute(["undo", secondUndoBatch, "--apply", "--project", "p1"], third.deps)
  assert.equal(thirdResult.exitCode, 0)
  assert.equal((thirdResult.body as WriteReport).mode, "applied")
  const thirdIndex = parseHistoryContent(third.files.get("CaliperBindings.ts"))
  assert.deepEqual(
    thirdIndex.pending.map(entry => [entry.variable, entry.baseline === undefined ? "<absent>" : entry.baseline]),
    [[null, "v_other"]]
  )
})

// 索引原文 → 结构化(测试自己解析,不复制 core 逻辑)
function parseHistoryContent(content: string | null | undefined) {
  assert.ok(content, "expected CaliperBindings.ts to be written")
  const start = content.indexOf("{")
  const end = content.lastIndexOf("}")
  return JSON.parse(content.slice(start, end + 1)) as {
    nodes: Record<string, Record<string, (string | number | null)[]>>
    pending: {
      nodeId: string
      property: string
      slot: string
      variable: string | null
      batchId: string
      at: string
      /** 第 4a / 4d 期:反向条目的基线 */
      baseline?: string | null
    }[]
  }
}

// ─────────────────────────────────────────────────────────────
// 第 4d 期 C:写库前的 revision 硬闸
// ─────────────────────────────────────────────────────────────

test("第 4d 期:新 revision 不大于文件现值 → CONFLICT,整批不写", async () => {
  // 快照里是 revision 0(要写 1),写前重读已经变成 5 —— 别人刚写过
  const { deps, calls } = fakeDeps({
    onRead: fileName => {
      if (fileName === "CaliperVariables.ts") {
        return `${READ_MARKER}${JSON.stringify({
          content: documentText({ ...DOC, revision: 5 }),
          exists: true,
          error: null,
        })}`
      }
      return `${READ_MARKER}${JSON.stringify({ content: null, exists: false, error: null })}`
    },
  })

  const result = await execute(
    ["variables", "create", "--category", "spacing", "--value", "24", "--apply", "--project", "p1"],
    deps
  )
  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "CONFLICT")
  assert.match((result.body as ErrorBody).message ?? "", /revision/)
  assert.equal(calls.includes("write:CaliperVariables.ts"), false)
  assert.equal(calls.includes(`write:${HISTORY_FILE}`), false, "整批不写,连留底也不写")
})

// ─────────────────────────────────────────────────────────────
// 路线图 B2:改组名 —— 试运行 / 一批写入 / caliper undo 往返
// ─────────────────────────────────────────────────────────────

/** 写出去的库文件原文 → 结构化(测试自己解析,不复制 core 逻辑) */
function parseDocumentContent(content: string | null | undefined): {
  variables: { id: string; name: string; category: string }[]
} {
  assert.ok(content, "expected CaliperVariables.ts to be written")
  const start = content.indexOf("{")
  const end = content.lastIndexOf("}")
  return JSON.parse(content.slice(start, end + 1)) as {
    variables: { id: string; name: string; category: string }[]
  }
}

test("路线图 B2:rename-group 试运行列出每个改名,不写文件", async () => {
  const { deps, calls, files } = fakeDeps()
  const result = await execute(
    ["variables", "rename-group", "spacing", "space", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  const body = result.body as WriteReport
  assert.equal(body.mode, "dry-run")
  assert.equal(body.batchId, null)
  assert.deepEqual(body.renames, [
    { variableId: "v_space", from: "spacing.16", to: "space.16", reason: "requested" },
  ])
  assert.equal(body.changes.length, 0)
  assert.deepEqual(calls, ["snapshot"])
  assert.equal(files.get(HISTORY_FILE), null)
  assert.equal(files.get("CaliperVariables.ts"), documentText(), "dry run 一个字节都不写")
})

test("路线图 B2:rename-group --apply 一批写入,一个 batch id,undo 能整批撤回", async () => {
  const first = fakeDeps()
  const applied = await execute(
    ["variables", "rename-group", "spacing", "space", "--apply", "--project", "p1"],
    first.deps
  )
  assert.equal(applied.exitCode, 0)
  const body = applied.body as WriteReport
  assert.equal(body.mode, "applied")
  assert.ok(body.batchId)
  assert.equal(body.renames.length, 1)

  const written = parseDocumentContent(first.files.get("CaliperVariables.ts"))
  assert.equal(written.variables.find(variable => variable.id === "v_space")?.name, "space.16")

  const record = historyRecord(first.files, body.batchId!)
  assert.equal(record.kind, "apply")
  assert.equal(record.after.v_space?.name, "space.16", "历史留底记改名后名字")
  assert.deepEqual(record.operations, ["variables.rename v_space → space.16"])

  const second = fakeDeps({
    document: first.files.get("CaliperVariables.ts"),
    history: first.files.get(HISTORY_FILE),
  })
  const undone = await execute(["undo", body.batchId!, "--apply", "--project", "p1"], second.deps)
  assert.equal(undone.exitCode, 0)
  const undoBody = undone.body as WriteReport
  assert.equal(undoBody.mode, "applied")
  const restored = parseDocumentContent(second.files.get("CaliperVariables.ts"))
  assert.equal(restored.variables.find(variable => variable.id === "v_space")?.name, "spacing.16")
})

test("路线图 B2:rename-group 撞上组外名字 → INVALID_VALUE,整批不写", async () => {
  const colliding = {
    ...DOC,
    variables: [
      ...DOC.variables,
      { id: "v_taken", name: "space.16", category: "spacing", values: { "*": 16 } },
    ],
  }
  const { deps, calls, files } = fakeDeps({ document: documentText(colliding) })
  const result = await execute(
    ["variables", "rename-group", "spacing", "space", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.code, "INVALID_VALUE")
  assert.match(body.message, /space\.16/)
  assert.match(body.message, /Nothing was changed/)
  assert.deepEqual(calls, ["snapshot"], "拒绝发生在任何写之前")
  assert.equal(files.get("CaliperVariables.ts"), documentText(colliding))
})

const CONTROL_INSTANCES = {
  main: {
    id: "main",
    exists: true,
    name: "Card",
    originalId: null,
    isReplica: false,
    breakpointName: "Desktop",
    pagePath: "/page",
    controls: { B_4UPsru0: { type: "number", title: "Gap", value: 16, reference: false } },
    error: null,
  },
}

test("F3 回归:apply --plan 的控件绑定把 controlType 传给写脚本", async () => {
  let controlWriteSource = ""
  const { deps, calls } = fakeDeps({
    index: indexText({}),
    controls: CONTROL_INSTANCES,
    onControlWrite: source => {
      controlWriteSource = source
      return `${CONTROL_WRITE_MARKER}${JSON.stringify({
        items: [
          { index: 0, nodeId: "main", controlKey: "B_4UPsru0", status: "written", current: "16", readback: "24", detail: null },
        ],
      })}`
    },
  })
  const file = await planFile({
    operations: [{ op: "bind", node: "main", target: "control.B_4UPsru0", variable: "v_other" }],
  })
  const result = await execute(["apply", file, "--apply", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  assert.ok(calls.includes("control-write"), calls.join(",") + JSON.stringify(result.body))
  // 没有 controlType 时真实写脚本会报 conflict；这里反过来证明字段被透传。
  assert.match(controlWriteSource, /"controlType":"number"/)
  const body = result.body as BindReport
  assert.equal(body.mode, "applied")
})

test("F6 回归:账本写失败不能报成功（退出码非零，画布不继续写）", async () => {
  const { deps, calls } = fakeDeps({
    nodes: bindNodes(),
    pairing: PAIRING,
    index: indexText({}),
    onWrite: (_next, fileName) =>
      fileName === "CaliperBindings.ts"
        ? `${WRITE_MARKER}${JSON.stringify({
            status: "permission",
            current: null,
            readback: null,
            wrote: false,
            detail: "denied by test",
          })}`
        : `${WRITE_MARKER}${JSON.stringify({ status: "ok", current: null, readback: _next, wrote: true, detail: null })}`,
  })
  const result = await execute(
    ["bind", "n_desktop", "gap.vertical", "v_other", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal((body as { ok?: boolean }).ok, false)
  assert.match(String(body.message), /ledger|permission|denied/i, JSON.stringify(body))
  assert.equal(calls.includes("canvas"), false, "账本失败后不得继续写画布")
})

test("F9 回归:账本合并输给对方的 pending 时，本批画布项不写", async () => {
  const mineKey = "gap\u0000vertical"
  const theirs = indexText(
    {},
    [
      {
        nodeId: "n_desktop",
        property: "gap",
        slot: "vertical",
        variable: "v_other",
        batchId: "theirs",
        at: "2099-01-01T00:00:00.000Z",
      },
    ]
  )
  let ledgerWrites = 0
  let canvasSource = ""
  const { deps, files } = fakeDeps({
    nodes: bindNodes(),
    pairing: PAIRING,
    index: indexText({}),
    onCanvas: source => {
      canvasSource = source
      return `${CANVAS_MARKER}${JSON.stringify({ items: [] })}`
    },
    onWrite: (next, fileName) => {
      if (fileName !== "CaliperBindings.ts") {
        files.set(fileName, next)
        return `${WRITE_MARKER}${JSON.stringify({ status: "ok", current: null, readback: next, wrote: true, detail: null })}`
      }
      ledgerWrites += 1
      if (ledgerWrites === 1) {
        return `${WRITE_MARKER}${JSON.stringify({
          status: "conflict",
          current: theirs,
          readback: null,
          wrote: false,
          detail: null,
        })}`
      }
      files.set(fileName, next)
      return `${WRITE_MARKER}${JSON.stringify({ status: "ok", current: null, readback: next, wrote: true, detail: null })}`
    },
  })
  const result = await execute(
    ["bind", "n_desktop", "gap.vertical", "v_other", "--apply", "--project", "p1"],
    deps
  )

  assert.equal(result.exitCode, 0)
  assert.ok(mineKey, "sanity")
  const body = result.body as BindReport
  assert.equal(canvasSource.includes('"nodeId":"n_desktop"'), false, canvasSource)
  assert.equal(body.warnings.some(line => line.includes("did not write that canvas value")), true)
})

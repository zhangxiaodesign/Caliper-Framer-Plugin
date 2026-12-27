import { test } from "node:test"
import assert from "node:assert/strict"

import { execute } from "./cli.ts"
import { CliError, type ErrorBody } from "./errors.ts"
import type { CliDeps, SessionInfo } from "./framer.ts"
import type { AuditBody, BindingsGetBody, StatusBody } from "./report.ts"
import { OUTPUT_MARKER, type RawSnapshot } from "./scripts.ts"

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [{ id: "v_space", name: "spacing.16", category: "spacing", values: { "*": 16 } }],
  presets: [],
  retired: [],
})} as const
`

function indexText(nodes: Record<string, unknown>): string {
  return `export const caliperBindings = ${JSON.stringify({
    schemaVersion: 1,
    updatedAt: "2026-11-09T10:00:00.000Z",
    fullScanAt: "2026-11-09T10:00:00.000Z",
    pluginVersion: "1.0.1",
    nodes,
  })} as const
`
}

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

function fakeDeps(
  execOutputs: string[],
  openSession: (projectId: string) => Promise<SessionInfo> = async () => ({ id: "s1", projectId: "p1" })
): {
  deps: CliDeps
  calls: string[]
} {
  const calls: string[] = []
  return {
    calls,
    deps: {
      openSession,
      exec: async (sessionId: string) => {
        calls.push(sessionId)
        const output = execOutputs[Math.min(calls.length - 1, execOutputs.length - 1)]
        return output ?? ""
      },
    },
  }
}

test("help 不需要 session,也不跑 exec", async () => {
  const { deps, calls } = fakeDeps([])
  const result = await execute(["--help"], deps)
  assert.equal(result.exitCode, 0)
  assert.equal((result.body as { ok: boolean }).ok, true)
  assert.equal(calls.length, 0)
})

test("status 走 session 匹配 + 一次 exec", async () => {
  const { deps, calls } = fakeDeps([payload(snapshot())])
  const result = await execute(["status", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as StatusBody
  assert.equal(body.ok, true)
  assert.equal(body.sessionId, "s1")
  assert.equal(body.variables.count, 1)
  assert.equal(body.indexComplete, false)
  assert.deepEqual(calls, ["s1"])
})

test("openSession 打不开项目时给可执行的下一步", async () => {
  const { deps } = fakeDeps([], async () => {
    throw new CliError(
      "SESSION_NOT_FOUND",
      "No Framer session is connected to project p1.",
      "Open the project through Framer MCP (open_project) and retry."
    )
  })
  const result = await execute(["status", "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.ok, false)
  assert.equal(body.code, "SESSION_NOT_FOUND")
  assert.match(body.hint ?? "", /open_project/)
})

test("exec 输出坏 JSON 时以 BAD_EXEC_OUTPUT 退出", async () => {
  const { deps } = fakeDeps(["not the marker"])
  const result = await execute(["variables", "list", "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  assert.equal((result.body as ErrorBody).code, "BAD_EXEC_OUTPUT")
})

test("bindings get 在索引缺失时报 INDEX_MISSING", async () => {
  const { deps } = fakeDeps([
    payload(
      snapshot({
        nodes: {
          n1: { exists: true, name: "Card", breakpointName: "Desktop", values: { padding: "16px", gap: null, borderRadius: null , sticky: null} },
        },
      })
    ),
  ])
  const result = await execute(["bindings", "get", "n1", "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.code, "INDEX_MISSING")
  assert.match(body.hint ?? "", /Sync site/)
})

test("bindings get 正常返回绑定和画布值", async () => {
  const index = indexText({ n1: { padding: ["v_space"] } })
  const { deps } = fakeDeps([
    payload(
      snapshot({
        index,
        nodes: {
          n1: { exists: true, name: "Card", breakpointName: "Desktop", hasLayout: true, values: { padding: "16px", gap: null, borderRadius: null , sticky: null} },
        },
      })
    ),
  ])
  const result = await execute(["bindings", "get", "n1", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  const body = result.body as BindingsGetBody
  assert.equal(body.indexed, true)
  assert.equal(body.bindings.length, 1)
  const binding = body.bindings[0]
  assert.ok(binding && binding.kind === "variable")
  assert.equal(binding.variableName, "spacing.16")
  assert.equal(binding.resolvedPx, 16)
})

test("audit 先读索引再按索引里的节点跑第二次只读 exec", async () => {
  const { deps, calls } = fakeDeps([
    payload(snapshot({ index: indexText({ n1: { padding: ["v_space"] } }) })),
    payload(
      snapshot({
        index: indexText({ n1: { padding: ["v_space"] } }),
        nodes: {
          n1: { exists: true, name: "Card", breakpointName: "Desktop", values: { padding: "20px", gap: null, borderRadius: null , sticky: null} },
        },
      })
    ),
  ])

  const result = await execute(["audit", "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as AuditBody
  assert.deepEqual(calls, ["s1", "s1"])
  assert.equal(body.summary.nodesChecked, 1)
  assert.equal(body.summary.drift, 1)
  assert.equal(body.drift[0]?.canvasPx, 20)
  assert.equal(body.drift[0]?.expectedPx, 16)
})

test("audit 在索引缺失时只跑一次 exec,并明确说明没东西可审", async () => {
  const { deps, calls } = fakeDeps([payload(snapshot())])
  const result = await execute(["audit", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  assert.equal(calls.length, 1)
  const body = result.body as AuditBody
  assert.equal(body.indexComplete, false)
  assert.ok(body.note)
})

test("未知命令不碰 Framer,直接给 USAGE", async () => {
  const { deps, calls } = fakeDeps([])
  const result = await execute(["bind", "n1", "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.code, "USAGE")
  assert.equal(calls.length, 0)
})

test("status 索引完整时多跑一次 exec,带上逻辑图层覆盖率", async () => {
  const first = snapshot({ index: indexText({ nodeA: { padding: ["v_space"] } }) })
  const second = snapshot({
    index: first.index,
    nodes: {
      nodeA: {
        exists: true,
        name: "Card",
        breakpointName: "Desktop",
        values: { padding: "16px", gap: null, borderRadius: null , sticky: null},
        originalId: null,
        isReplica: false,
        isBreakpoint: false,
      },
    },
  })
  const { deps, calls } = fakeDeps([payload(first), payload(second)])
  const result = await execute(["status", "--project", "p1"], deps)

  assert.equal(result.exitCode, 0)
  assert.equal(calls.length, 2)
  const body = result.body as StatusBody
  assert.equal(body.indexComplete, true)
  assert.deepEqual(body.coverage, { boundLayers: 1, totalLayers: 1, ratio: 1 })
})

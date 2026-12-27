/**
 * `caliper scale suggest` 的计算层与参数闸门。
 *
 * 只读命令:输出 recommended / candidates,有推荐时给一条试运行形式的
 * nextCommand;已设规则的库不给建议;`--apply` 明确拒绝。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { parseArgs } from "./args.ts"
import { CliError } from "./errors.ts"
import { buildScaleSuggest } from "./report.ts"
import type { RawSnapshot } from "./scripts.ts"

const BREAKPOINTS = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

function document(variables: unknown[], scale?: unknown): string {
  return `// header
export const caliper = ${JSON.stringify({
  schema: scale === undefined ? 4 : 5,
  breakpoints: BREAKPOINTS,
  variables,
  presets: [],
  retired: [],
  ...(scale === undefined ? {} : { scale }),
})} as const
`
}

function snapshot(variables: unknown[], scale?: unknown): RawSnapshot {
  return {
    codeFiles: ["CaliperVariables.ts"],
    codeFileErrors: [],
    document: document(variables, scale),
    index: null,
    nodes: {},
  }
}

const UNSET_VARIABLES = [
  { id: "s.8", name: "spacing.8", category: "spacing", values: { "*": 8 } },
  { id: "s.16", name: "spacing.16", category: "spacing", values: { desktop: 16 } },
  { id: "s.24", name: "spacing.24", category: "spacing", values: { "*": 24 } },
  { id: "s.12", name: "spacing.12", category: "spacing", values: { "*": 12 } },
]

test("scale suggest:没设规则 → 推荐 + 候选 + 试运行形式的 nextCommand", () => {
  const body = buildScaleSuggest({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot(UNSET_VARIABLES),
  })

  assert.equal(body.scale, null)
  assert.equal(body.total, 4)
  assert.deepEqual(body.recommended, { base: 4, covered: 4, total: 4, ratio: 1 })
  assert.equal(body.candidates?.length, 6)
  assert.deepEqual(
    (body.candidates ?? []).map(candidate => candidate.base),
    [8, 6, 5, 4, 3, 2]
  )
  assert.equal(body.candidates?.find(candidate => candidate.base === 8)?.covered, 3)
  assert.equal(body.nextCommand, "caliper scale set --base 4 --project p1")
  assert.ok(!/--apply/.test(body.nextCommand ?? ""), "nextCommand 是试运行形式,不带 --apply")
})

test("scale suggest:已设规则 → 只报当前基准和说明,不建议、不给 nextCommand", () => {
  const body = buildScaleSuggest({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot(UNSET_VARIABLES, { base: 8 }),
  })

  assert.deepEqual(body.scale, { base: 8 })
  assert.equal(body.recommended, null)
  assert.equal("candidates" in body, false)
  assert.equal("nextCommand" in body, false)
  assert.ok(typeof body.note === "string" && body.note.length > 0, "应有一句说明")
})

test("scale suggest:没设规则但值太少 / 覆盖率不够 → recommended null 且有说明", () => {
  const body = buildScaleSuggest({
    projectId: "p1",
    sessionId: "s1",
    snapshot: snapshot([
      { id: "s.7", name: "spacing.7", category: "spacing", values: { "*": 7 } },
      { id: "s.9", name: "spacing.9", category: "spacing", values: { "*": 9 } },
      { id: "s.11", name: "spacing.11", category: "spacing", values: { "*": 11 } },
    ]),
  })

  assert.equal(body.recommended, null)
  assert.equal("nextCommand" in body, false)
  assert.match(body.note ?? "", /80%/)
})

test("scale suggest:参数解析成只读命令", () => {
  assert.deepEqual(parseArgs(["scale", "suggest", "--project", "p1"]), {
    command: { kind: "scale-suggest" },
    projectId: "p1",
    offpageSnapshot: null,
  })
})

test("scale suggest:拒绝 --apply", () => {
  assert.throws(
    () => parseArgs(["scale", "suggest", "--apply", "--project", "p1"]),
    (error: unknown) =>
      error instanceof CliError && error.code === "USAGE" && /read-only/.test(error.message)
  )
})

test("scale suggest:多余参数报 USAGE", () => {
  assert.throws(
    () => parseArgs(["scale", "suggest", "extra", "--project", "p1"]),
    (error: unknown) => error instanceof CliError && error.code === "USAGE"
  )
})

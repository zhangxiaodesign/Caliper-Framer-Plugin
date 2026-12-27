import { test } from "node:test"
import assert from "node:assert/strict"
import { collectCoverage, type CoverageReader } from "./coverageService.ts"
import type { CanvasRootKind } from "../core/canvasRoot.ts"
import type { CoverageNode } from "../core/coverage.ts"
import { emptyDocument } from "../core/types.ts"

const doc = { ...emptyDocument(), variables: [{ id: "space", name: "Space", category: "spacing" as const, values: { "*": 24 } }] }
const frame = (id: string, bp: string, originalId: string | null = null): CoverageNode => ({
  id, breakpointId: bp, breakpointName: bp, originalId, isReplica: originalId !== null,
  isBreakpoint: false, hasLayout: true,
  values: { padding: "24px 0px 0px 0px", gap: "0px", borderRadius: "0px", sticky: null },
  bindings: [{ property: "padding", slot: "top", variable: "space" }],
})
const primary = frame("card", "desktop")
const phone = frame("card-phone", "phone", "card")
function reader(nodes: CoverageNode[], rootKind: CanvasRootKind = "web-page"): CoverageReader<CoverageNode> {
  return { rootId: async () => "page-a", rootKind: async () => rootKind, frames: async () => nodes,
    isBreakpoint: node => node.isBreakpoint, describe: async node => node }
}

/** supported-root 回归:数字必须和以前一样从 coverage 里取,只是多了 status 外壳。 */
async function okCoverage(nodes: CoverageNode[], rootKind: CanvasRootKind = "web-page") {
  const result = await collectCoverage(doc, reader(nodes, rootKind))
  assert.equal(result.status, "ok")
  if (result.status !== "ok") throw new Error("unreachable")
  return result.coverage
}

test("collector counts only supplied current-root members and retains layoutless peers", async () => {
  const input = reader([primary, phone])
  assert.equal((await okCoverage([primary, phone])).bound, 1)
  input.frames = async () => [primary, { ...phone, hasLayout: false }]
  const result = await collectCoverage(doc, input)
  assert.equal(result.status, "ok")
  if (result.status !== "ok") throw new Error("unreachable")
  assert.equal(result.coverage.total, 1)
  assert.equal(result.coverage.bound, 0)
  assert.ok(result.coverage.issues.some(issue => issue.nodeId === phone.id && issue.reason === "missing-slot"))
})
test("empty breakpoint container contributes required physical id without entering total", async () => {
  const coverage = await okCoverage([primary, phone, { ...frame("tablet", "tablet"), isBreakpoint: true }])
  assert.equal(coverage.total, 1)
  assert.equal(coverage.bound, 0)
  assert.ok(coverage.issues.some(issue => issue.breakpointId === "tablet" && issue.reason === "missing-breakpoint"))
})
test("navigation during collection rejects mixed-page results", async () => {
  const input = reader([primary, phone]); let calls = 0
  input.rootId = async () => calls++ === 0 ? "page-a" : "page-b"
  await assert.rejects(collectCoverage(doc, input), /page changed/)
})
test("binding read failure rejects coverage instead of silently marking a layer complete", async () => {
  const input = reader([primary, phone])
  input.describe = async node => { if (node === phone) throw new Error("read failed"); return node }
  await assert.rejects(collectCoverage(doc, input), /read failed/)
})

test("frame enumeration failure rejects coverage instead of accepting a partial page", async () => {
  const input = reader([primary, phone])
  input.frames = async () => { throw new Error("child traversal failed") }
  await assert.rejects(collectCoverage(doc, input), /child traversal failed/)
})

// S6:UnknownNode 画布根(Page Template)不可枚举,必须显式报 unsupported,
// 不得进入枚举去伪造成合法的 0/0。
test("unsupported canvas root reports unsupported-root without enumerating", async () => {
  const input = reader([primary, phone], "unknown")
  let framesCalled = false
  input.frames = async () => { framesCalled = true; return [primary, phone] }
  const result = await collectCoverage(doc, input)
  assert.deepEqual(result, { status: "unsupported-root", rootKind: "unknown" })
  assert.equal(framesCalled, false, "unsupported root 不许做无意义的页面枚举")
})

// 空结果是合法的 supported 结果,必须与 unsupported 区分。
test("empty valid result stays ok with 0/0 and is distinct from unsupported", async () => {
  const result = await collectCoverage(doc, reader([]))
  assert.equal(result.status, "ok")
  if (result.status !== "ok") throw new Error("unreachable")
  assert.deepEqual({ bound: result.coverage.bound, total: result.coverage.total }, { bound: 0, total: 0 })
  assert.equal(result.rootKind, "web-page")
})

// ComponentNode 根必须仍然走正常采集。
test("component canvas root remains supported", async () => {
  const result = await collectCoverage(doc, reader([primary], "component"))
  assert.equal(result.status, "ok")
  if (result.status !== "ok") throw new Error("unreachable")
  assert.equal(result.rootKind, "component")
  assert.equal(result.coverage.bound, 1)
})

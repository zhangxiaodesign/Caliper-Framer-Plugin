import { test } from "node:test"
import assert from "node:assert/strict"
import { calculateCoverage, type CoverageNode } from "./coverage.ts"
import type { CaliperDocument } from "./types.ts"

const doc: CaliperDocument = {
  schema: 1, presets: [],
  breakpoints: [
    { id: "desktop", name: "Desktop", order: 1000, isPrimary: true },
    { id: "phone", name: "Phone", order: 400, isPrimary: false },
  ],
  variables: [
    { id: "space", name: "Space", category: "spacing", values: { desktop: 24, phone: 8 } },
    { id: "other", name: "Other", category: "spacing", values: { "*": 24 } },
  ],
}
function node(id: string, overrides: Partial<CoverageNode> = {}): CoverageNode {
  return {
    id, originalId: null, isReplica: false, isBreakpoint: false, hasLayout: true,
    breakpointId: "bp-desktop", breakpointName: "Desktop",
    values: { padding: "24px 0px 0px 0px", gap: "0px", borderRadius: "0px", sticky: null },
    bindings: [{ property: "padding", slot: "top", variable: "space" }],
    ...overrides,
  }
}
const primary = () => node("card")
const replica = (overrides: Partial<CoverageNode> = {}) => node("card-phone", {
  originalId: "card", isReplica: true, breakpointId: "bp-phone", breakpointName: "Phone", ...overrides,
})
const count = (nodes: CoverageNode[], bps = ["bp-desktop", "bp-phone"], document = doc) => calculateCoverage(nodes, bps, document)

test("native pair is one fully bound layer despite different responsive values or canvas drift", () => {
  const result = count([primary(), replica()])
  assert.equal(result.total, 1)
  assert.equal(result.bound, 1)
  assert.deepEqual(result.slots, { total: 2, bound: 2 })
  assert.deepEqual(result.issues, [])
})
test("an unbound or literal corresponding slot makes the group incomplete", () => {
  for (const bindings of [[], [{ property: "padding" as const, slot: "top" as const, value: 24 }]]) {
    const result = count([primary(), replica({ bindings })])
    assert.equal(result.bound, 0)
    assert.equal(result.slots.bound, 1)
    assert.ok(result.issues.some(issue => issue.reason === "unbound-slot"))
  }
})
test("different variable ids are incomplete even if their values match", () => {
  const result = count([primary(), replica({ bindings: [{ property: "padding", slot: "top", variable: "other" }] })])
  assert.equal(result.bound, 0)
  assert.ok(result.issues.some(issue => issue.reason === "different-variable"))
})
test("missing physical breakpoint and missing primary are diagnosed by id", () => {
  const missingBreakpoint = count([primary(), replica()], ["bp-desktop", "bp-phone", "another-phone"])
  assert.equal(missingBreakpoint.bound, 0)
  assert.ok(missingBreakpoint.issues.some(issue => issue.breakpointId === "another-phone"))
  const missingPrimary = count([replica()])
  assert.equal(missingPrimary.bound, 0)
  assert.ok(missingPrimary.issues.some(issue => issue.reason === "missing-primary"))
})
test("a singleton falls back without inventing pairing from names", () => {
  const result = count([primary(), node("unrelated")])
  assert.equal(result.total, 2)
  assert.equal(result.bound, 2)
  assert.equal(result.issues.filter(issue => issue.reason === "isolated-layer").length, 2)
  assert.deepEqual(count([primary()], ["bp-desktop"]).issues, [])
})
test("zero-only and layoutless layers are excluded, but such peers remain required", () => {
  const zero = { padding: "0px", gap: "0px", borderRadius: "0px", sticky: null }
  assert.equal(count([node("zero", { values: zero }), node("no-layout", { hasLayout: false })]).total, 0)
  assert.equal(count([primary(), replica({ values: zero })]).bound, 1)
  assert.equal(count([primary(), replica({ values: zero, bindings: [] })]).bound, 0)
  assert.equal(count([primary(), replica({ hasLayout: false })]).bound, 0)
})
test("absent and unparseable corresponding properties are diagnosed", () => {
  for (const padding of [null, "auto"]) {
    const result = count([primary(), replica({ values: { padding, gap: "0px", borderRadius: "0px", sticky: null } })])
    assert.equal(result.bound, 0)
    assert.ok(result.issues.some(issue => issue.reason === "missing-slot"))
  }
})
test("deleted or unresolvable variables cannot count as fully bound", () => {
  for (const variables of [[], [{ ...doc.variables[0], values: {} }]]) {
    const result = count([primary(), replica()], undefined, { ...doc, variables })
    assert.equal(result.bound, 0)
    assert.ok(result.issues.some(issue => issue.reason === "invalid-variable"))
  }
})
test("union of non-zero slots requires every corresponding member slot", () => {
  const result = count([primary(), replica({ values: { padding: "24px 12px 0px 0px", gap: "0px", borderRadius: "0px", sticky: null } })])
  assert.equal(result.total, 1)
  assert.equal(result.bound, 0)
  assert.ok(result.issues.some(issue => issue.slot === "padding:right"))
})
test("breakpoint containers are excluded from native logical layer grouping", () => {
  assert.equal(count([node("bp", { isBreakpoint: true })]).total, 0)
})

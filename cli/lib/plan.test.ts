import { test } from "node:test"
import assert from "node:assert/strict"

import { CliError } from "./errors.ts"
import {
  parseCategory,
  parsePlan,
  parseValueToken,
  resolveBreakpointToken,
  toAssignments,
} from "./plan.ts"
import type { LogicalBreakpoint } from "../../src/core/types.ts"

const BREAKPOINTS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
]

test("值写法:数字 / 刻度 / 引用 / off / inherit", () => {
  assert.deepEqual(parseValueToken("24"), { kind: "value", value: 24 })
  assert.deepEqual(parseValueToken("-4"), { kind: "value", value: -4 })
  assert.deepEqual(parseValueToken("0.5"), { kind: "value", value: 0.5 })
  assert.deepEqual(parseValueToken("scale:6"), { kind: "value", value: { ref: "scale", step: 6 } })
  assert.deepEqual(parseValueToken("var:v_abcdef"), {
    kind: "value",
    value: { ref: "variable", id: "v_abcdef" },
  })
  assert.deepEqual(parseValueToken("off"), { kind: "value", value: "off" })
  assert.deepEqual(parseValueToken("inherit"), { kind: "inherit" })
})

test("非法值报 INVALID_VALUE", () => {
  for (const text of ["", "24px", "scale:", "scale:abc", "var:", "delete"]) {
    assert.throws(
      () => parseValueToken(text),
      (error: unknown) => error instanceof CliError && error.code === "INVALID_VALUE",
      `should reject: ${text}`
    )
  }
})

test("断点可以写 id、名字或 *", () => {
  assert.equal(resolveBreakpointToken("desktop", BREAKPOINTS), "desktop")
  assert.equal(resolveBreakpointToken("Tablet", BREAKPOINTS), "tablet")
  assert.equal(resolveBreakpointToken("*", BREAKPOINTS), "*")
  assert.throws(
    () => resolveBreakpointToken("Phone", BREAKPOINTS),
    (error: unknown) => error instanceof CliError && error.code === "BREAKPOINT_NOT_FOUND"
  )
})

test("分类只认已知五种", () => {
  assert.equal(parseCategory("sticky"), "sticky")
  assert.throws(
    () => parseCategory("spacingx"),
    (error: unknown) => error instanceof CliError && error.code === "CATEGORY_NOT_FOUND"
  )
})

test("toAssignments 解析到断点 id,保留 inherit", () => {
  assert.deepEqual(
    toAssignments(
      [
        { breakpoint: "*", valueText: "24" },
        { breakpoint: "Tablet", valueText: "inherit" },
      ],
      BREAKPOINTS
    ),
    [
      { breakpointId: "*", value: 24 },
      { breakpointId: "tablet", inherit: true },
    ]
  )
})

test("计划文件:两种值写法等价,rename / delete / scale 都能解析", () => {
  const ops = parsePlan(
    JSON.stringify({
      operations: [
        { op: "variables.create", name: "space.card", category: "spacing", value: "24", breakpoints: { Tablet: "16" } },
        { op: "set", id: "v_1", values: { "*": "scale:6" } },
        { op: "rename", id: "v_1", name: "space.section" },
        { op: "delete", id: "v_2", force: true },
        { op: "scale.set", base: 4 },
        { op: "scale.convert", to: "refs" },
        { op: "scale.off" },
      ],
    }),
    BREAKPOINTS
  )
  assert.equal(ops.length, 7)
  assert.deepEqual(ops[0], {
    op: "variables.create",
    name: "space.card",
    category: "spacing",
    assignments: [
      { breakpointId: "*", value: 24 },
      { breakpointId: "tablet", value: 16 },
    ],
  })
  assert.equal(ops[1]?.op, "variables.set")
  assert.deepEqual(ops[3], { op: "variables.delete", id: "v_2", force: true })
  assert.deepEqual(ops[4], { op: "scale.set", base: 4 })
})

test("坏计划报 PLAN_INVALID,并指出第几步", () => {
  const cases = [
    "not json",
    JSON.stringify({ ops: [] }),
    JSON.stringify({ operations: [] }),
    JSON.stringify({ operations: [{ op: "variables.set", id: "v_1" }] }),
    JSON.stringify({ operations: [{ op: "variables.create", category: "nope", value: "1" }] }),
    JSON.stringify({ operations: [{ op: "scale.convert", to: "both" }] }),
    JSON.stringify({ operations: [{ op: "variables.delete" }] }),
  ]
  for (const text of cases) {
    assert.throws(
      () => parsePlan(text, BREAKPOINTS),
      (error: unknown) => error instanceof CliError && error.code === "PLAN_INVALID",
      `should reject: ${text}`
    )
  }
})

test("计划可以是一个裸数组", () => {
  const ops = parsePlan(JSON.stringify([{ op: "scale.off" }]), BREAKPOINTS)
  assert.deepEqual(ops, [{ op: "scale.off" }])
})

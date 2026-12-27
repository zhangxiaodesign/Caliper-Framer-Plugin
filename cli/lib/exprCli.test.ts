/**
 * B1:CLI 侧的算式 —— 值写法、存成结构、删除保护、刻度转换、列表输出。
 *
 * 面板 / CLI / 导入共用 core/expression.ts 的解析和 core/valueModel.ts 的解析,
 * 这里只锁 CLI 自己的接线。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { buildBatch, type BatchContext } from "./batch.ts"
import { buildUsageIndex } from "./usage.ts"
import { parsePlan, parseValueToken, toAssignments } from "./plan.ts"
import { buildVariablesList } from "./report.ts"
import { parseBindingIndex } from "../../src/core/bindingIndex.ts"
import { serialize } from "../../src/storage/serialize.ts"
import {
  emptyDocument,
  type CaliperDocument,
  type DesignVariable,
} from "../../src/core/types.ts"

const BREAKPOINTS: CaliperDocument["breakpoints"] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

const VARS: DesignVariable[] = [
  { id: "v_space1", name: "spacing.md", category: "spacing", values: { "*": 16 } },
  { id: "v_gutter", name: "gutter", category: "spacing", values: { "*": 24 } },
]

function doc(variables: DesignVariable[], scale?: number): CaliperDocument {
  return {
    ...emptyDocument(),
    breakpoints: BREAKPOINTS,
    variables,
    ...(scale === undefined ? {} : { scale: { base: scale } }),
  }
}

function context(input: CaliperDocument): BatchContext {
  return {
    usage: buildUsageIndex(input, parseBindingIndex(null, "test")),
    breakpoints: input.breakpoints,
    rand: () => 0.5,
  }
}

test("值写法 =spacing.md*2 → 结构化项(不存字符串)", () => {
  const parsed = parseValueToken("=spacing.md*2", VARS)
  assert.deepEqual(parsed, {
    kind: "value",
    value: { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] },
  })

  const assignments = toAssignments([{ breakpoint: "*", valueText: "= gutter / 2 + 4" }], BREAKPOINTS, VARS)
  assert.deepEqual(assignments, [
    {
      breakpointId: "*",
      value: {
        expr: [
          { coef: 0.5, ref: { ref: "variable", id: "v_gutter" } },
          { coef: 4 },
        ],
      },
    },
  ])
})

test("算式的错误用 CliError 报出来,不写库", () => {
  assert.throws(() => parseValueToken("= nope * 2", VARS), /Invalid expression/)
  assert.throws(() => parseValueToken("= spacing.md +", VARS), /Invalid expression/)
})

test("计划文件里的 \"=...\" 也走同一套解析", () => {
  const ops = parsePlan(
    JSON.stringify({ operations: [{ op: "variables.set", id: "v_space1", value: "=gutter*2" }] }),
    BREAKPOINTS,
    VARS
  )
  assert.deepEqual(ops, [
    {
      op: "variables.set",
      id: "v_space1",
      assignments: [
        {
          breakpointId: "*",
          value: { expr: [{ coef: 2, ref: { ref: "variable", id: "v_gutter" } }] },
        },
      ],
    },
  ])
})

test("variables create / set 把 =... 存成结构,schema 升到 8", () => {
  const created = buildBatch(
    doc(VARS),
    [
      {
        op: "variables.create",
        name: "double",
        category: "spacing",
        assignments: toAssignments([{ breakpoint: "*", valueText: "=spacing.md*2" }], BREAKPOINTS, VARS),
      },
    ],
    context(doc(VARS))
  )
  assert.equal(created.ok, true)
  if (!created.ok) return
  const variable = created.doc.variables.find(item => item.name === "double")
  assert.deepEqual(variable?.values["*"], { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] })
  assert.match(serialize(created.doc), /"schema":8,/)
})

test("删除保护 —— 只被算式引用的 variable 也算在用,要 --force", () => {
  const input = doc([
    ...VARS,
    {
      id: "v_double",
      name: "spacing.double",
      category: "spacing",
      values: { "*": { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] } },
    },
  ])
  const usage = buildUsageIndex(input, parseBindingIndex(null, "test"))
  assert.deepEqual(usage.referencedBy.get("v_space1"), ["v_double"])

  const refused = buildBatch(input, [{ op: "variables.delete", id: "v_space1", force: false }], context(input))
  assert.equal(refused.ok, false)
  if (!refused.ok) {
    assert.equal(refused.code, "DELETE_IN_USE")
    assert.match(refused.message, /spacing\.double/)
  }

  const forced = buildBatch(input, [{ op: "variables.delete", id: "v_space1", force: true }], context(input))
  assert.equal(forced.ok, true)
  if (forced.ok) {
    assert.equal(forced.doc.variables.some(v => v.id === "v_space1"), false)
    assert.match(forced.notes.join("\n"), /still in use/)
  }
})

test("scale convert —— numbers 定格算式里的刻度,refs 明确列进 skipped", () => {
  const input = doc(
    [
      { id: "v_num001", name: "num", category: "spacing", values: { "*": 24 } },
      {
        id: "v_expr01",
        name: "expr",
        category: "spacing",
        values: { "*": { expr: [{ coef: 2, ref: { ref: "scale", step: 6 } }] } },
      },
    ],
    6
  )
  const toRefs = buildBatch(input, [{ op: "scale.convert", to: "refs" }], context(input))
  assert.equal(toRefs.ok, true)
  if (!toRefs.ok) return
  assert.deepEqual(toRefs.doc.variables[0].values["*"], { ref: "scale", step: 4 })
  assert.deepEqual(toRefs.doc.variables[1].values["*"], {
    expr: [{ coef: 2, ref: { ref: "scale", step: 6 } }],
  })
  const refSkip = toRefs.skipped.find(entry => entry.variableId === "v_expr01")
  assert.ok(refSkip)
  assert.match(refSkip?.reason ?? "", /not converted \(expression\): = scale:6 × 2/)

  const toNumbers = buildBatch(input, [{ op: "scale.convert", to: "numbers" }], context(input))
  assert.equal(toNumbers.ok, true)
  if (!toNumbers.ok) return
  // 2 × 6 × 6 = 72:算式里全是刻度 / 常量,定格成纯数字
  assert.equal(toNumbers.doc.variables[1].values["*"], 72)
  assert.deepEqual(toNumbers.changes.map(change => change.variableId), ["v_expr01"])
})

test("variables list 同时给结构和 display 文字", () => {
  const input = doc([
    ...VARS,
    {
      id: "v_double",
      name: "spacing.double",
      category: "spacing",
      values: { desktop: { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] } },
    },
  ])
  const body = buildVariablesList({
    snapshot: { codeFiles: [], codeFileErrors: [], document: serialize(input), index: null, nodes: {} },
  })
  const entry = body.variables.find(item => item.id === "v_double")
  assert.ok(entry)
  assert.deepEqual(entry.values.desktop, { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] })
  assert.equal(entry.display.desktop, "= spacing.md × 2")
  assert.equal(entry.resolved.find(item => item.breakpointId === "desktop")?.value, 32)
})

test("scale off 把算式里的 scale: 项定格,并在 changes 里列出", () => {
  const input = doc(
    [
      {
        id: "v_scaled",
        name: "scaled",
        category: "spacing",
        values: { "*": { expr: [{ coef: 2, ref: { ref: "scale", step: 6 } }] } },
      },
      {
        id: "v_mixed0",
        name: "mixed",
        category: "spacing",
        values: {
          "*": {
            expr: [
              { coef: 1, ref: { ref: "scale", step: 1 } },
              { coef: 1, ref: { ref: "variable", id: "v_gutter" } },
            ],
          },
        },
      },
      ...VARS,
    ],
    4
  )
  const result = buildBatch(input, [{ op: "scale.off" }], context(input))
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.doc.scale, undefined)
  const scaled = result.doc.variables.find(item => item.id === "v_scaled")
  const mixed = result.doc.variables.find(item => item.id === "v_mixed0")
  assert.equal(scaled?.values["*"], 48)
  assert.deepEqual(mixed?.values["*"], {
    expr: [{ coef: 4 }, { coef: 1, ref: { ref: "variable", id: "v_gutter" } }],
  })
  assert.deepEqual(result.changes.map(change => change.variableId).sort(), ["v_mixed0", "v_scaled"])
})

test("CLI 消息用真实库的名字,不退化成 var:<id>", () => {
  const input = doc(
    [
      ...VARS,
      {
        id: "v_double",
        name: "spacing.double",
        category: "spacing",
        values: { "*": { expr: [{ coef: 2, ref: { ref: "variable", id: "v_space1" } }] } },
      },
    ],
    6
  )
  const result = buildBatch(input, [{ op: "scale.convert", to: "refs" }], context(input))
  assert.equal(result.ok, true)
  if (!result.ok) return
  const reason = result.skipped.find(entry => entry.variableId === "v_double")?.reason ?? ""
  assert.match(reason, /spacing\.md × 2/)
  assert.doesNotMatch(reason, /var:v_space1/)
})

test("扇出 7 层 × 16 项 —— variables list 在 200ms 内", () => {
  const variables: DesignVariable[] = [
    { id: "v_leaf", name: "leaf", category: "spacing", values: { "*": 1 } },
  ]
  for (let layer = 0; layer < 7; layer++) {
    const next = variables[variables.length - 1].id
    variables.push({
      id: `v_l${layer}`,
      name: `l${layer}`,
      category: "spacing",
      values: {
        "*": {
          expr: Array.from({ length: 16 }, () => ({
            coef: 1,
            ref: { ref: "variable" as const, id: next },
          })),
        },
      },
    })
  }
  const input = doc(variables)
  const started = performance.now()
  const body = buildVariablesList({
    snapshot: {
      codeFiles: [],
      codeFileErrors: [],
      document: serialize(input),
      index: null,
      nodes: {},
    },
  })
  const elapsed = performance.now() - started
  assert.equal(body.ok, true)
  assert.equal(body.variables.length, 8)
  assert.ok(elapsed < 200, `variables list took ${elapsed.toFixed(1)}ms`)
})

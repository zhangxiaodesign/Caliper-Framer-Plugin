import { test } from "node:test"
import assert from "node:assert/strict"

import type { CaliperDocument, DesignVariable, LogicalBreakpoint, VariableValue } from "./types.ts"
import {
  freezeScaleRule,
  numbersToScaleRefs,
  refsToNumbers,
  resolveVariable,
  withValueAt,
} from "./valueModel.ts"

const BPS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
  { id: "phone", name: "Phone", order: 390, isPrimary: false },
]

function variable(
  id: string,
  values: Record<string, VariableValue>,
  category: DesignVariable["category"] = "spacing"
): DesignVariable {
  return { id, name: id, category, values }
}

function docOf(
  variables: DesignVariable[],
  scale?: { base: number }
): CaliperDocument {
  return { schema: 5, breakpoints: BPS, variables, presets: [], ...(scale ? { scale } : {}) }
}

/** 全库 × 全断点的解析结果签名 —— 转换前后必须一模一样 */
function signature(doc: CaliperDocument): string[] {
  return doc.variables.flatMap(item =>
    doc.breakpoints.map(bp => {
      const r = resolveVariable(doc, item, bp.id)
      const detail =
        r.kind === "value"
          ? `value:${r.value}`
          : r.kind === "length"
            ? `length:${r.value}${r.unit}`
            : r.kind === "fit"
              ? "fit"
              : r.kind === "fill"
                ? "fill"
                : r.kind === "off"
                  ? "off"
                  : `invalid:${r.reason}`
      return `${item.id}@${bp.id}=${detail}`
    })
  )
}

// ── 解析 ─────────────────────────────────────────────────────

test("数字沿用现有逐级继承,不改旧语义", () => {
  const doc = docOf([variable("v_a", { desktop: 80, tablet: 48 })])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "value", value: 80, breakpointId: "desktop",
  })
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "phone"), {
    kind: "value", value: 48, breakpointId: "tablet",
  })
})

test("引用刻度:值 = base × step", () => {
  const doc = docOf([variable("v_a", { desktop: { ref: "scale", step: 6 } })], { base: 4 })
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "value", value: 24, breakpointId: "desktop",
  })
})

test("没有 scale 时刻度引用失效(带原因,不抛错)", () => {
  const doc = docOf([variable("v_a", { desktop: { ref: "scale", step: 6 } })])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "invalid", reason: "no-scale", breakpointId: "desktop",
  })
})

test("引用另一个 variable:按被引用者自己的断点继承规则解析", () => {
  const target = variable("v_target", { desktop: 40, phone: 10 })
  const doc = docOf([target, variable("v_alias", { "*": { ref: "variable", id: "v_target" } })])
  const alias = doc.variables[1]
  assert.equal(resolveVariable(doc, alias, "desktop").kind === "value"
    ? (resolveVariable(doc, alias, "desktop") as { value: number }).value
    : null, 40)
  // tablet 没值 → tablet 走目标自己的继承链(desktop 40)
  assert.equal(
    (resolveVariable(doc, alias, "tablet") as { value: number }).value,
    40
  )
  assert.equal(
    (resolveVariable(doc, alias, "phone") as { value: number }).value,
    10
  )
})

test("引用的 variable 不存在 → 失效 missing-variable", () => {
  const doc = docOf([variable("v_a", { desktop: { ref: "variable", id: "v_gone" } })])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "invalid", reason: "missing-variable", breakpointId: "desktop",
  })
})

test("循环引用 → 失效 cycle,不会死循环", () => {
  const doc = docOf([
    variable("v_a", { "*": { ref: "variable", id: "v_b" } }),
    variable("v_b", { "*": { ref: "variable", id: "v_a" } }),
  ])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "invalid", reason: "cycle", breakpointId: "desktop",
  })
})

test("自己引用自己也算 cycle", () => {
  const doc = docOf([variable("v_a", { "*": { ref: "variable", id: "v_a" } })])
  assert.equal(
    (resolveVariable(doc, doc.variables[0], "desktop") as { reason?: string }).reason,
    "cycle"
  )
})

test("数字类引用 sticky → 失效 type-not-allowed", () => {
  const doc = docOf([
    variable("v_sticky", { "*": 12 }, "sticky"),
    variable("v_a", { "*": { ref: "variable", id: "v_sticky" } }),
  ])
  assert.deepEqual(resolveVariable(doc, doc.variables[1], "desktop"), {
    kind: "invalid", reason: "type-not-allowed", breakpointId: "desktop",
  })
})

test("sticky 可以引用数字类", () => {
  const doc = docOf([
    variable("v_num", { "*": 12 }),
    variable("v_sticky", { "*": { ref: "variable", id: "v_num" } }, "sticky"),
  ])
  assert.deepEqual(resolveVariable(doc, doc.variables[1], "desktop"), {
    kind: "value", value: 12, breakpointId: "desktop",
  })
})

test("\"off\" 解析成 off,并按普通值参与继承", () => {
  const doc = docOf([variable("v_sticky", { desktop: "off" }, "sticky")])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "off", breakpointId: "desktop",
  })
  // phone 没写 → 逐级继承到 desktop 的 off
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "phone"), {
    kind: "off", breakpointId: "desktop",
  })
})

test("数字类出现 off(绕过校验)按 type-not-allowed 失效,不写画布", () => {
  const doc = docOf([variable("v_a", { desktop: "off" })])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "desktop"), {
    kind: "invalid", reason: "type-not-allowed", breakpointId: "desktop",
  })
})

test("整条继承链都没值 → no-value(不是坏数据)", () => {
  const doc = docOf([variable("v_a", {})])
  assert.deepEqual(resolveVariable(doc, doc.variables[0], "phone"), {
    kind: "invalid", reason: "no-value", breakpointId: "phone",
  })
})

// ── 手动改一个断点 ────────────────────────────────────────────

test("手动改一个断点:该档变纯数字,其它断点的引用原样保留", () => {
  const original = variable("v_a", {
    desktop: { ref: "variable", id: "v_base" },
    phone: { ref: "scale", step: 3 },
  })
  const next = withValueAt(original, "tablet", 18)
  assert.equal(next.values.tablet, 18)
  assert.deepEqual(next.values.desktop, { ref: "variable", id: "v_base" })
  assert.deepEqual(next.values.phone, { ref: "scale", step: 3 })
  // 不改入参
  assert.equal(original.values.tablet, undefined)
})

test("清除一格(value null)只删该键,不动引用", () => {
  const original = variable("v_a", { desktop: { ref: "scale", step: 2 }, phone: 8 })
  const next = withValueAt(original, "phone", null)
  assert.equal(next.values.phone, undefined)
  assert.deepEqual(next.values.desktop, { ref: "scale", step: 2 })
})

// ── 转换 ─────────────────────────────────────────────────────

test("数字转引用:整除的转,不能整除的保持数字并列出", () => {
  const doc = docOf(
    [
      variable("v_a", { desktop: 24, tablet: 25, phone: 0 }),
      variable("v_b", { "*": 8 }),
    ],
    { base: 4 }
  )
  const result = numbersToScaleRefs(doc)

  const a = result.doc.variables[0]
  assert.deepEqual(a.values.desktop, { ref: "scale", step: 6 })
  assert.equal(a.values.tablet, 25)
  assert.deepEqual(a.values.phone, { ref: "scale", step: 0 })
  assert.deepEqual(result.doc.variables[1].values["*"], { ref: "scale", step: 2 })

  assert.equal(result.changes.length, 3)
  assert.deepEqual(
    result.skipped.map(entry => `${entry.variableId}@${entry.breakpointId}:${entry.reason}`),
    ["v_a@tablet:not-divisible"]
  )
  // 入参不变
  assert.equal(doc.variables[0].values.desktop, 24)
})

test("没有 scale 时数字一个都不转,全部按 no-scale 列出", () => {
  const doc = docOf([variable("v_a", { desktop: 8, phone: 4 })])
  const result = numbersToScaleRefs(doc)
  assert.equal(result.changes.length, 0)
  assert.equal(result.skipped.length, 2)
  assert.ok(result.skipped.every(entry => entry.reason === "no-scale"))
  assert.deepEqual(result.doc.variables[0].values, { desktop: 8, phone: 4 })
})

test("数字转引用前后,每一个断点解析出的数值相同", () => {
  const doc = docOf(
    [
      variable("v_a", { desktop: 24, tablet: 12, phone: 20 }),
      variable("v_b", { "*": { ref: "variable", id: "v_a" } }),
      variable("v_sticky", { desktop: "off" }, "sticky"),
    ],
    { base: 4 }
  )
  const before = signature(doc)
  const after = numbersToScaleRefs(doc).doc
  assert.deepEqual(signature(after), before)
})

test("引用转数字:每个引用定格成当时结果,off 原样保留", () => {
  const doc = docOf(
    [
      variable("v_num", { desktop: 16, phone: 8 }),
      variable("v_a", {
        desktop: { ref: "scale", step: 3 }, // 12
        tablet: { ref: "variable", id: "v_num" }, // 16(继承目标 desktop)
        phone: 5,
      }),
      variable("v_sticky", { desktop: "off" }, "sticky"),
    ],
    { base: 4 }
  )
  const result = refsToNumbers(doc)
  assert.deepEqual(result.doc.variables[1].values, { desktop: 12, tablet: 16, phone: 5 })
  assert.equal(result.doc.variables[2].values.desktop, "off")
  assert.equal(result.changes.length, 2)
  assert.deepEqual(signature(result.doc), signature(doc))
})

test("引用转数字:解析不了的引用保持原样并列出", () => {
  const doc = docOf([
    variable("v_a", { desktop: { ref: "variable", id: "v_gone" } }),
  ])
  const result = refsToNumbers(doc)
  assert.equal(result.changes.length, 0)
  assert.equal(result.skipped[0].reason, "unresolved")
  assert.deepEqual(result.doc.variables[0].values.desktop, { ref: "variable", id: "v_gone" })
})

test("关掉规则:刻度引用全部定格,scale 删除,别的引用不动", () => {
  const doc = docOf(
    [
      variable("v_num", { "*": 30 }),
      variable("v_a", {
        desktop: { ref: "scale", step: 6 },
        phone: { ref: "variable", id: "v_num" },
      }),
    ],
    { base: 4 }
  )
  const result = freezeScaleRule(doc)
  assert.equal(result.doc.scale, undefined)
  assert.equal(result.doc.variables[1].values.desktop, 24)
  assert.deepEqual(result.doc.variables[1].values.phone, { ref: "variable", id: "v_num" })
  assert.deepEqual(signature(result.doc), signature(doc))
})

test("关掉规则前后解析值相同(纯刻度文档)", () => {
  const doc = docOf([variable("v_a", { desktop: { ref: "scale", step: 7 }, phone: 4 })], { base: 3 })
  const before = signature(doc)
  const result = freezeScaleRule(doc)
  assert.equal(result.doc.scale, undefined)
  assert.deepEqual(signature(result.doc), before)
})

// ── 扇出 / 预算 / 算式里的 scale ─────────────────────────────

test("扇出:7 层 × 每层 16 项,记忆化后一次解析在 200ms 内", () => {
  const variables: DesignVariable[] = [variable("v_leaf", { "*": 1 })]
  for (let layer = 0; layer < 7; layer++) {
    const next = variables[variables.length - 1].id
    const expr = Array.from({ length: 16 }, () => ({
      coef: 1,
      ref: { ref: "variable" as const, id: next },
    }))
    variables.push(variable(`v_l${layer}`, { "*": { expr } }))
  }
  const doc = docOf(variables)
  const root = variables[variables.length - 1]
  const started = performance.now()
  const result = resolveVariable(doc, root, "desktop")
  const elapsed = performance.now() - started
  assert.equal(result.kind, "value")
  assert.ok(elapsed < 200, `resolution took ${elapsed.toFixed(1)}ms`)
})

test("展开预算:单次解析超过 10 万项 → invalid-value,不拖死", () => {
  // 宽扇出但深度只有 6:6,385 个 variable、约 10.2 万次项展开
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`)
  const exprOf = (refs: string[]) => ({
    "*": {
      expr: refs.map(id => ({ coef: 1, ref: { ref: "variable" as const, id } })),
    },
  })
  const bases = ids("v_base", 16).map(id => variable(id, { "*": 1 }))
  const poolIds = ids("v_pool", 2000)
  const pool = poolIds.map(id => variable(id, exprOf(ids("v_base", 16))))
  const level3Ids = ids("v_l3_", 4096)
  const level3 = level3Ids.map((id, i) =>
    variable(id, exprOf(Array.from({ length: 16 }, (_, j) => poolIds[(i * 16 + j) % poolIds.length])))
  )
  const level2Ids = ids("v_l2_", 256)
  const level2 = level2Ids.map((id, i) =>
    variable(id, exprOf(Array.from({ length: 16 }, (_, j) => level3Ids[i * 16 + j])))
  )
  const level1Ids = ids("v_l1_", 16)
  const level1 = level1Ids.map((id, i) =>
    variable(id, exprOf(level2Ids.slice(i * 16, i * 16 + 16)))
  )
  const root = variable("v_root", exprOf(level1Ids))
  const doc = docOf([...bases, ...pool, ...level3, ...level2, ...level1, root])

  const started = performance.now()
  const result = resolveVariable(doc, root, "desktop")
  const elapsed = performance.now() - started
  assert.deepEqual(result, { kind: "invalid", reason: "invalid-value", breakpointId: "desktop" })
  assert.ok(elapsed < 2000, `budget should stop early, took ${elapsed.toFixed(1)}ms`)
})

test("关掉规则:算式里的 scale: 项也定格成常量(混引用时保留算式)", () => {
  const doc = docOf(
    [
      variable("v_gutter", { "*": 10 }),
      variable("v_expr", {
        desktop: { expr: [{ coef: 1, ref: { ref: "scale", step: 6 } }, { coef: 2 }] },
      }),
      variable("v_mixed", {
        desktop: {
          expr: [
            { coef: 2, ref: { ref: "scale", step: 6 } },
            { coef: 1, ref: { ref: "variable", id: "v_gutter" } },
          ],
        },
      }),
      variable("v_plain", {
        desktop: { expr: [{ coef: 2, ref: { ref: "variable", id: "v_gutter" } }] },
      }),
    ],
    { base: 4 }
  )
  const before = signature(doc)
  const result = freezeScaleRule(doc)
  assert.equal(result.doc.scale, undefined)
  assert.equal(result.doc.variables[1].values.desktop, 26)
  assert.deepEqual(result.doc.variables[2].values.desktop, {
    expr: [{ coef: 48 }, { coef: 1, ref: { ref: "variable", id: "v_gutter" } }],
  })
  assert.deepEqual(result.doc.variables[3].values.desktop, {
    expr: [{ coef: 2, ref: { ref: "variable", id: "v_gutter" } }],
  })
  assert.deepEqual(signature(result.doc), before)
  assert.deepEqual(result.changes.map(change => change.variableId).sort(), ["v_expr", "v_mixed"])
})

test("引用转数字:算式里的 scale: 项同样定格,引用项保留", () => {
  const doc = docOf(
    [
      variable("v_gutter", { "*": 5 }),
      variable("v_expr", {
        desktop: {
          expr: [
            { coef: 2, ref: { ref: "scale", step: 3 } },
            { coef: 1, ref: { ref: "variable", id: "v_gutter" } },
          ],
        },
      }),
    ],
    { base: 4 }
  )
  const before = signature(doc)
  const result = refsToNumbers(doc)
  assert.deepEqual(result.doc.variables[1].values.desktop, {
    expr: [{ coef: 24 }, { coef: 1, ref: { ref: "variable", id: "v_gutter" } }],
  })
  assert.deepEqual(signature(result.doc), before)
})

test("数字转引用:算式不转换,逐条列进 skipped(不静默跳过)", () => {
  const doc = docOf([variable("v_expr", { "*": { expr: [{ coef: 1 }] } })], { base: 4 })
  const result = numbersToScaleRefs(doc)
  assert.equal(result.changes.length, 0)
  assert.deepEqual(result.skipped.map(entry => entry.reason), ["expression"])
  assert.deepEqual(result.doc.variables[0].values, { "*": { expr: [{ coef: 1 }] } })
})

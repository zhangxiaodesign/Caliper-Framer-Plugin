/**
 * 刻度「建议基准」—— 只算建议,不设规则。
 *
 * 关键口径:
 * · 参与值 = spacing / radius 分类里存着的有限数字,0 去掉;
 * 引用刻度 / 引用 variable / 带单位 / off 都不是数字,不算。
 * · 候选 8、6、5、4、3、2;推荐 = 覆盖率 ≥ 80% 里**最大**的基准。
 * · 值少于 3 个、或都不到 80% → null。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import type { DesignVariable, VariableCategory, VariableValue } from "./types.ts"
import { suggestScaleBase, suggestValues } from "./scaleSuggest.ts"

function variable(
  id: string,
  category: VariableCategory,
  values: Record<string, VariableValue>
): DesignVariable {
  return { id, name: id, category, values }
}

function spacing(id: string, values: Record<string, VariableValue>): DesignVariable {
  return variable(id, "spacing", values)
}

test("建议基准:全是 4 的倍数、但 8 只覆盖 75% → 推荐 4 而不是 8", () => {
  // 8 / 16 / 24 能被 8 整除,12 不能 → 3/4 = 75%,不到 80%
  const result = suggestScaleBase([
    spacing("s.8", { "*": 8 }),
    spacing("s.16", { "*": 16 }),
    spacing("s.24", { "*": 24 }),
    spacing("s.12", { "*": 12 }),
  ])

  const eight = result.candidates.find(candidate => candidate.base === 8)
  assert.deepEqual(eight, { base: 8, covered: 3, total: 4, ratio: 0.75 })
  assert.deepEqual(result.recommended, { base: 4, covered: 4, total: 4, ratio: 1 })
})

test("建议基准:覆盖率刚好 80% 也算够 → 8", () => {
  const result = suggestScaleBase([
    spacing("s.8", { "*": 8 }),
    spacing("s.16", { "*": 16 }),
    spacing("s.32", { "*": 32 }),
    spacing("s.40", { "*": 40 }),
    spacing("s.12", { "*": 12 }),
  ])

  assert.deepEqual(result.recommended, { base: 8, covered: 4, total: 5, ratio: 0.8 })
})

test("建议基准:库里 18 个值,16 个能被 4 整除、全部能被 2 整除 → 推荐 4(≥80% 里最大)", () => {
  const values = [...Array<number>(16).fill(4), 6, 10]
  const variables = values.map((value, index) => spacing(`s.${index}`, { "*": value }))
  const result = suggestScaleBase(variables)

  assert.equal(result.total, 18)
  const four = result.candidates.find(candidate => candidate.base === 4)
  assert.equal(four?.covered, 16)
  assert.equal(four?.ratio, 16 / 18)
  const two = result.candidates.find(candidate => candidate.base === 2)
  assert.equal(two?.ratio, 1)
  assert.equal(result.recommended?.base, 4)
  assert.equal(Math.round((result.recommended?.ratio ?? 0) * 100), 89)
})

test("建议基准:引用刻度、引用 variable、带单位、关闭、0 都不参与", () => {
  const radiusPercent: VariableValue = { unit: "%", value: 50 }
  const variables = [
    spacing("s.ref.scale", { "*": { ref: "scale", step: 2 } }),
    spacing("s.ref.variable", { "*": { ref: "variable", id: "s.8" } }),
    variable("r.percent", "radius", { "*": radiusPercent }),
    spacing("s.off", { "*": "off" }),
    spacing("s.zero", { "*": 0, tablet: 0 }),
    spacing("s.8", { "*": 8 }),
  ]

  assert.deepEqual(suggestValues(variables), [8])
  const result = suggestScaleBase(variables)
  assert.equal(result.total, 1)
  assert.equal(result.recommended, null, "只剩 1 个值,太少不建议")
})

test("建议基准:只有 spacing / radius 参与,layout / position / size 的像素值不算", () => {
  const variables = [
    variable("l.24", "layout", { "*": 24 }),
    variable("p.24", "position", { "*": 24 }),
    variable("z.24", "size", { "*": 24 }),
    variable("st.24", "sticky", { "*": 24 }),
    spacing("s.24", { "*": 24 }),
    variable("r.8", "radius", { "*": 8 }),
  ]

  assert.deepEqual(suggestValues(variables), [24, 8])
})

test("建议基准:每个断点上各存一份,按值条目计数", () => {
  const variables = [
    spacing("s.responsive", { desktop: 32, tablet: 24, phone: 16 }),
    variable("r.sm", "radius", { "*": 4 }),
  ]

  assert.deepEqual(suggestValues(variables), [32, 24, 16, 4])
  const result = suggestScaleBase(variables)
  assert.equal(result.total, 4)
  // 4 是断点值,32 / 24 / 16 能被 8 整除它不能 → 8 只有 75%;8 不够,4 全中
  assert.equal(result.recommended?.base, 4)
})

test("建议基准:少于 3 个值 → null,候选仍然算出来", () => {
  const result = suggestScaleBase([spacing("s.8", { "*": 8 }), spacing("s.16", { "*": 16 })])

  assert.equal(result.total, 2)
  assert.equal(result.recommended, null)
  assert.equal(result.candidates.length, 6)
  assert.deepEqual(
    result.candidates.map(candidate => candidate.base),
    [8, 6, 5, 4, 3, 2]
  )
})

test("建议基准:都不到 80% → null", () => {
  const result = suggestScaleBase([
    spacing("s.7", { "*": 7 }),
    spacing("s.9", { "*": 9 }),
    spacing("s.11", { "*": 11 }),
  ])

  assert.equal(result.recommended, null)
  // 9 能被 3 整除 → 3 是 1/3;没有任何候选到 80%
  assert.equal(result.candidates.find(candidate => candidate.base === 3)?.covered, 1)
  assert.ok(result.candidates.every(candidate => candidate.ratio < 0.8))
})

test("建议基准:0 去掉之后不够 3 个 → null", () => {
  const result = suggestScaleBase([
    spacing("s.zero", { "*": 0 }),
    spacing("s.8", { "*": 8 }),
    spacing("s.16", { "*": 16 }),
  ])

  assert.equal(result.total, 2)
  assert.equal(result.recommended, null)
})

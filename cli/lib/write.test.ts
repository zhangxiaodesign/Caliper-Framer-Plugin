import { test } from "node:test"
import assert from "node:assert/strict"

import { describeConflict } from "./write.ts"
import { parse, serialize } from "../../src/storage/serialize.ts"
import { documentRevision } from "../../src/core/types.ts"

function doc(variables: unknown[], extra: Record<string, unknown> = {}): string {
  return `export const caliper = ${JSON.stringify({
    schema: 4,
    breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
    variables,
    presets: [],
    retired: [],
    ...extra,
  })} as const\n`
}

test("冲突描述:新增 / 删除 / 改名 / 改值都点名", () => {
  const expected = doc([
    { id: "v_1", name: "a", category: "spacing", values: { "*": 1 } },
    { id: "v_2", name: "b", category: "spacing", values: { "*": 2 } },
    { id: "v_3", name: "c", category: "spacing", values: { "*": 3 } },
  ])
  const current = doc([
    { id: "v_1", name: "a2", category: "spacing", values: { "*": 1 } },
    { id: "v_2", name: "b", category: "spacing", values: { "*": 5 } },
    { id: "v_4", name: "d", category: "spacing", values: { "*": 4 } },
  ])
  const summary = describeConflict(expected, current)
  assert.deepEqual(summary.added, [{ id: "v_4", name: "d" }])
  assert.deepEqual(summary.removed, [{ id: "v_3", name: "c" }])
  assert.deepEqual(summary.changed, [
    { id: "v_1", name: "a2", fields: ["name"] },
    { id: "v_2", name: "b", fields: ["values"] },
  ])
  assert.match(summary.note, /nothing was written/)
})

test("冲突描述:只有 revision / 格式变化时说明库本身没变", () => {
  const variables = [{ id: "v_1", name: "a", category: "spacing", values: { "*": 1 } }]
  const summary = describeConflict(doc(variables), doc(variables, { revision: 9 }))
  assert.deepEqual(summary.changed, [])
  assert.match(summary.note, /formatting or revision/)
})

test("文件不存在与空库比较", () => {
  const summary = describeConflict(null, doc([]))
  assert.equal(summary.expectedPresent, false)
  assert.equal(summary.currentPresent, true)
  assert.deepEqual(summary.added, [])
})

test("重新序列化不改写别的 variable,也不改文件字节", () => {
  const original = serialize({
    schema: 4,
    breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
    variables: [
      { id: "v_1", name: "4", category: "spacing", values: { "*": 4 } },
      { id: "v_2", name: "spacing.24", category: "spacing", values: { desktop: 24 } },
      { id: "v_3", name: "sticky.on", category: "sticky", values: { "*": "off" } },
    ],
    presets: [],
    retired: [{ id: "v_9", name: "old", category: "spacing" }],
  })
  assert.equal(serialize(parse(original).doc), original)
})

test("只改目标 variable + revision,其余变量逐字节不变", () => {
  const original = doc([
    { id: "v_1", name: "4", category: "spacing", values: { "*": 4 } },
    { id: "v_2", name: "spacing.24", category: "spacing", values: { desktop: 24 } },
  ])
  const parsed = parse(original).doc
  const next = {
    ...parsed,
    revision: documentRevision(parsed) + 1,
    variables: parsed.variables.map(variable =>
      variable.id === "v_2" ? { ...variable, values: { desktop: 28 } } : variable
    ),
  }
  const written = serialize(next)
  assert.match(written, /"id":"v_1","name":"4","category":"spacing","values":\{"\*":4\}/)
  assert.match(written, /"revision":1/)
  assert.match(written, /"values":\{"desktop":28\}/)
})

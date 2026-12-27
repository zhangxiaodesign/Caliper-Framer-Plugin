/**
 * 附录:P6 纯逻辑的单测(无宿主环境也能跑)。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { P6_LINE_LENGTH, makeP6Content, withTimeout } from "./probeP6Content.ts"

test("R34 附录:makeP6Content 生成合法 TS(多行注释 + export marker),不超单行上限", () => {
  const content = makeP6Content(64 * 1024)
  // 合法、可编译的最小形状:注释 + 一个 export const
  assert.match(content, /^\/\/ Caliper code-file capacity probe\n/)
  assert.match(content, /export const marker = "CALIPER-P6-65536" as const/)
  // 多行 —— 不能是一行几百万字符
  assert.ok(content.split("\n").length > 50, "内容应该是多行的")
  const longest = Math.max(...content.split("\n").map(l => l.length))
  assert.ok(longest <= P6_LINE_LENGTH, `单行最长 ${longest},超过 ${P6_LINE_LENGTH}`)
  // 大小接近目标(±2%)
  assert.ok(Math.abs(content.length - 64 * 1024) / (64 * 1024) < 0.02)
})

test("R34 附录:8 KB 档也生成有效内容", () => {
  const content = makeP6Content(8 * 1024)
  assert.match(content, /export const marker = "CALIPER-P6-8192" as const/)
  assert.ok(content.length >= 8 * 1024 - 1000)
})

test("R34 附录:withTimeout 超时 reject,不无限等", async () => {
  const never = new Promise<void>(() => {})
  await assert.rejects(() => withTimeout(never, 20), /超时/)
})

test("R34 附录:withTimeout 正常返回不做多余等待", async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 1000), 42)
})

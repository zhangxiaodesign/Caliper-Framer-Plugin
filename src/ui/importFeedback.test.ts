import { test } from "node:test"
import assert from "node:assert/strict"

import { importFromJson } from "../storage/portable.ts"
import { DICT } from "./i18nDict.ts"
import { importFlushOutcome, importParseFeedback } from "./importFeedback.ts"

test("C:导入只有 written 才能进入 success", () => {
  assert.equal(importFlushOutcome("written"), "success")
  assert.notEqual(importFlushOutcome("error"), "success")
  assert.notEqual(importFlushOutcome("no-permission"), "success")
  assert.notEqual(importFlushOutcome("locked"), "success")
})

test("C:busy 只允许重试,其余持久化失败各走一种错误反馈", () => {
  assert.equal(importFlushOutcome("skipped-busy"), "retry")
  assert.equal(importFlushOutcome("locked"), "status-error")
  assert.equal(importFlushOutcome("no-permission"), "controller-error")
  assert.equal(importFlushOutcome("error"), "controller-error")
})

test("导入解析失败使用独立文案并保留解析原因", () => {
  for (const text of ["{broken", "null", "42", '"text"']) {
    const parsed = importFromJson(text)
    assert.equal(parsed.doc, null)
    const feedback = importParseFeedback(parsed.error)
    assert.equal(feedback.code, text === "{broken" ? "err.importBadJson" : "err.importInvalidFormat")
    if (text === "{broken") assert.equal(feedback.vars?.detail, parsed.error?.vars?.detail)
    for (const dict of Object.values(DICT)) {
      assert.ok(dict[feedback.code])
      assert.notEqual(dict[feedback.code], dict[parsed.error!.code])
    }
  }
})

test("导入失败保留明确的文件错误,未知原因仍有完整反馈", () => {
  for (const text of ['{"format":"other"}', '{}']) {
    const parsed = importFromJson(text)
    assert.equal(parsed.doc, null)
    assert.deepEqual(importParseFeedback(parsed.error), parsed.error)
  }
  assert.deepEqual(importParseFeedback(null), { code: "err.importInvalidFormat" })
  assert.deepEqual(importParseFeedback({ code: "err.noData" }), { code: "err.importInvalidFormat" })
})

test("malformed variables 进入用户可见反馈,而不是 uncaught rejection", () => {
  const malformed = JSON.stringify({
    format: "caliper",
    schema: 3,
    exportedAt: "2026-08-02T00:00:00.000Z",
    document: { schema: 3, breakpoints: [], variables: [null], presets: [] },
  })
  const parsed = importFromJson(malformed)
  assert.equal(parsed.doc, null, "malformed 不许产出可合并文档")
  assert.equal(parsed.error?.code, "err.malformedVariables")

  const feedback = importParseFeedback(parsed.error)
  assert.equal(feedback.code, "err.importInvalidFormat")
  for (const dict of Object.values(DICT)) {
    assert.ok(dict[feedback.code], "反馈文案必须在每种语言里都有")
    assert.ok(dict["err.malformedVariables"], "结构损坏文案必须在每种语言里都有")
  }
})

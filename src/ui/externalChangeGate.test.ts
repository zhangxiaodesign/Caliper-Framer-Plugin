/**
 * 第 3c 期回归:面板刚打开、没有外部改动时不该报
 * `Variables updated outside this panel`(11-11 真机发现)。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { gateExternalDocument } from "./externalChangeGate.ts"

const BASE = {
  initialLoadDone: true,
  writtenByUs: false,
  content: "export const caliper = {}",
  inspected: "export const caliper = {}",
}

test("回归:首次加载完成前到达的回调 → defer,不判外部改动", () => {
  assert.equal(gateExternalDocument({ ...BASE, initialLoadDone: false }), "defer")
})

test("回归:加载时读到的同一份内容再次回调 → skip(打开面板的误报就出在这里)", () => {
  assert.equal(gateExternalDocument(BASE), "skip")
})

test("自己刚写出去的回声 → skip", () => {
  assert.equal(gateExternalDocument({ ...BASE, writtenByUs: true, inspected: "other" }), "skip")
})

test("真的外部改动 → process", () => {
  assert.equal(
    gateExternalDocument({ ...BASE, content: "export const caliper = { changed: true }" }),
    "process"
  )
})

test("从没处理过任何内容(首次回调且加载已完成)→ process", () => {
  assert.equal(gateExternalDocument({ ...BASE, inspected: null }), "process")
})

test("文件被删(content null)且从没处理过 → process(交给上层走删除分支)", () => {
  assert.equal(gateExternalDocument({ ...BASE, content: null, inspected: "x" }), "process")
})

import { test } from "node:test"
import assert from "node:assert/strict"

import { undoShortcut } from "./undoShortcut.ts"

const base = { key: "z", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

test("Cmd+Z 撤销,Shift+Cmd+Z 重做;Windows 的 Ctrl+Z 同样处理", () => {
  assert.equal(undoShortcut({ ...base, metaKey: true }, null), "undo")
  assert.equal(undoShortcut({ ...base, metaKey: true, shiftKey: true }, null), "redo")
  assert.equal(undoShortcut({ ...base, ctrlKey: true }, null), "undo")
  assert.equal(undoShortcut({ ...base, ctrlKey: true, shiftKey: true }, null), "redo")
})

test("没有修饰键 / 别的键 / 带 Alt 一律不拦", () => {
  assert.equal(undoShortcut(base, null), null)
  assert.equal(undoShortcut({ ...base, key: "y", metaKey: true }, null), null)
  assert.equal(undoShortcut({ ...base, metaKey: true, altKey: true }, null), null)
})

test("文本输入框里的 Cmd+Z 不拦(仍是浏览器撤销文字)", () => {
  assert.equal(undoShortcut({ ...base, metaKey: true }, { tagName: "INPUT" }), null)
  assert.equal(undoShortcut({ ...base, metaKey: true }, { tagName: "textarea" }), null)
  assert.equal(undoShortcut({ ...base, metaKey: true }, { tagName: "DIV", isContentEditable: true }), null)
  assert.equal(undoShortcut({ ...base, metaKey: true }, { tagName: "BUTTON" }), "undo")
})

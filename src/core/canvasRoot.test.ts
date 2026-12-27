import { test } from "node:test"
import assert from "node:assert/strict"

import { classifyCanvasRoot, isCoverageRootSupported } from "./canvasRoot.ts"

test("classifyCanvasRoot: 已知画布根各归各类", () => {
  assert.equal(classifyCanvasRoot("WebPageNode"), "web-page")
  assert.equal(classifyCanvasRoot("DesignPageNode"), "design-page")
  assert.equal(classifyCanvasRoot("ComponentNode"), "component")
  assert.equal(classifyCanvasRoot("VectorSetNode"), "vector-set")
})

test("classifyCanvasRoot: UnknownNode 与未知 class 都归 unknown", () => {
  assert.equal(classifyCanvasRoot("UnknownNode"), "unknown")
  assert.equal(classifyCanvasRoot("SomeFutureNode"), "unknown")
  assert.equal(classifyCanvasRoot(""), "unknown")
})

// S6:Page Template 的画布根实测为 UnknownNode —— Coverage 必须报 unsupported。
test("isCoverageRootSupported: 仅 unknown 不支持,其余保持支持", () => {
  assert.equal(isCoverageRootSupported("unknown"), false)
  assert.equal(isCoverageRootSupported("web-page"), true)
  assert.equal(isCoverageRootSupported("design-page"), true)
  assert.equal(isCoverageRootSupported("component"), true)
  assert.equal(isCoverageRootSupported("vector-set"), true)
})

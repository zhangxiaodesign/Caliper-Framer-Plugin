/**
 * 断点配对 walk + 路径法配对 —— 纯逻辑测试。
 * 场景照探针 的镜像树:Desktop / Tablet / Phone 各一棵,同层同路径。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { walkBreakpointFrames, pairByPath, type NodeDescriptor } from "./breakpointPairing.ts"

/** 用嵌套数组搭一棵「Framer 树」 */
interface NodeSpec {
  id: string
  name: string
  isBreakpoint?: boolean
  isFrame?: boolean
  children?: NodeSpec[]
}

function toTree(spec: NodeSpec, deps: Map<string, NodeDescriptor[]>) {
  deps.set(spec.id, (spec.children ?? []).map(c => toTree(c, deps)))
  return {
    id: spec.id,
    name: spec.name,
    isBreakpoint: spec.isBreakpoint ?? false,
    isFrame: spec.isFrame ?? false,
    values: spec.isFrame
      ? { padding: "80px", gap: null, borderRadius: null }
      : { padding: null, gap: null, borderRadius: null },
  }
}

function buildTree(spec: NodeSpec) {
  const deps = new Map<string, NodeDescriptor[]>()
  toTree(spec, deps)
  return deps
}

/** 页面根:Desktop 与 Phone 两个断点,各含一个 Frame */
const page = (extraPhone = false): NodeSpec => ({
  id: "root",
  name: "Page",
  children: [
    {
      id: "bp-desktop",
      name: "Desktop",
      isBreakpoint: true,
      children: [{ id: "d-hero", name: "Hero", isFrame: true }],
    },
    {
      id: "bp-phone",
      name: "Phone",
      isBreakpoint: true,
      children: [
        { id: "p-hero", name: "Hero", isFrame: true },
        ...(extraPhone ? [{ id: "p-extra", name: "Extra", isFrame: true }] : []),
      ],
    },
  ],
})

test("walk:断点自己不算配对对象,链条从断点归零", async () => {
  const deps = buildTree(page())
  const { breakpoints, frames } = await walkBreakpointFrames("root", {
    getChildren: async id => deps.get(id) ?? [],
  })
  assert.deepEqual(breakpoints.map(b => b.name), ["Desktop", "Phone"])
  // 两个断点下各一个 Frame,path 都是 [0]
  assert.equal(frames.length, 2)
  assert.deepEqual(frames.map(f => f.path), [[0], [0]])
  assert.deepEqual(frames.map(f => f.bpName), ["Desktop", "Phone"])
  assert.equal(frames[0].values.padding, "80px")
})

test("walk:断点外的 Frame 不收集", async () => {
  const tree: NodeSpec = {
    id: "root",
    name: "Page",
    children: [
      { id: "loose", name: "Loose frame", isFrame: true },
      { id: "bp", name: "Desktop", isBreakpoint: true, children: [{ id: "h", name: "Hero", isFrame: true }] },
    ],
  }
  const deps = buildTree(tree)
  const { frames } = await walkBreakpointFrames("root", { getChildren: async id => deps.get(id) ?? [] })
  assert.equal(frames.length, 1)
  assert.equal(frames[0].id, "h")
})

test("pairByPath:同路径跨断点配成一组,独苗进 singles", async () => {
  const deps = buildTree(page(true))
  const { frames } = await walkBreakpointFrames("root", { getChildren: async id => deps.get(id) ?? [] })
  const { pairs, singles } = pairByPath(frames)
  // d-hero 与 p-hero path 都是 [0] → 一组
  assert.equal(pairs.size, 1)
  assert.deepEqual(pairs.get("0")!.map(f => f.id).sort(), ["d-hero", "p-hero"])
  // p-extra path [1] 只在 Phone → singles
  assert.equal(singles.length, 1)
  assert.equal(singles[0].id, "p-extra")
})

test("walk:getChildren 抛错按空处理,不影响其它分支", async () => {
  const deps = buildTree(page())
  const { frames } = await walkBreakpointFrames("root", {
    getChildren: async id => {
      if (id === "bp-desktop") throw new Error("boom")
      return deps.get(id) ?? []
    },
  })
  // desktop 子树读不到 → 只剩 phone 的 frame
  assert.equal(frames.length, 1)
  assert.equal(frames[0].bpName, "Phone")
})

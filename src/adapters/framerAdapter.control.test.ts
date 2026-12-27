/**
 * 复核回归(adapter 读写语义,模块 mock 版):
 * · E1 writeNodeData 取不到节点必须报失败,不许静默成功;
 * · A2 readNodeData 读失败必须抛错,不许返回空底座;
 * · A1 getBindableAnyNode 区分「读失败 / 存在但够不着 / 确认消失」;
 * · E4 恢复层认识控件(controls 键 / setAttributes)。
 *
 * 需要 `--experimental-test-module-mocks`(npm test 已带)。
 */
import { test, mock } from "node:test"
import assert from "node:assert/strict"

type FakeNode = Record<string, unknown> & { id: string }

const state = {
  nodes: new Map<string, FakeNode>(),
  getNodeThrows: null as string | null,
  patches: [] as unknown[],
  root: null as FakeNode | null,
  children: new Map<string, FakeNode[]>(),
  childrenThrows: new Set<string>(),
}

const fakeFramer = {
  getNode: async (id: string) => {
    if (state.getNodeThrows) throw new Error(state.getNodeThrows)
    return state.nodes.get(id) ?? null
  },
  getNodesWithType: async (type: string) =>
    [...state.nodes.values()].filter(node => node.__class === type),
  getCanvasRoot: async () => state.root,
  getChildren: async (id: string) => {
    if (state.childrenThrows.has(id)) throw new Error(`children failed for ${id}`)
    return state.children.get(id) ?? []
  },
  getCodeFiles: async () => [],
  isAllowedTo: () => true,
  createCodeFile: async (name: string, content: string) => ({
    name,
    content,
    setFileContent: async (next: string) => {
      fileStore.set(name, next)
    },
  }),
}

const fileStore = new Map<string, string>()

mock.module("@framer/plugin", {
  namedExports: { framer: fakeFramer, isBreakpoint: () => false },
})

const adapter = await import("./framerAdapter.ts")

function node(id: string, extra: Record<string, unknown> = {}): FakeNode {
  const data: Record<string, string | null> = { "caliper.bindings": null, "caliper.controls": null }
  const base: FakeNode = {
    id,
    name: id,
    __class: "ComponentInstanceNode",
    typedControls: {},
    getPluginData: async (key: string) => {
      if (extra.pluginDataThrows) throw new Error("Node not found")
      return data[key] ?? null
    },
    setPluginData: async (key: string, value: string | null) => {
      data[key] = value
    },
    setAttributes: async (patch: unknown) => {
      state.patches.push(patch)
    },
  }
  return { ...base, ...extra }
}

test("E1 回归:writeNodeData 取不到节点 —— 报失败,不是静默成功", async () => {
  state.nodes.clear()
  await assert.rejects(
    () => adapter.writeNodeData("gone", { bindings: [], links: {}, modes: {}, stash: {}, presetId: null }),
    /not available; nothing was written/
  )
})

test("A2 回归:readNodeData 读失败抛错,不返回空底座", async () => {
  await assert.rejects(
    () => adapter.readNodeData(node("n1", { pluginDataThrows: true }) as never),
    /Node not found/
  )
})

test("A1 回归:getBindableAnyNode 三态 —— 异常向上传、够不着但存在抛错、确认消失才 null", async () => {
  state.nodes.clear()
  state.nodes.set("n1", node("n1"))

  state.getNodeThrows = "boom"
  await assert.rejects(() => adapter.getBindableAnyNode("n1"), /boom/)

  state.getNodeThrows = null
  fakeFramer.getNode = async () => null
  await assert.rejects(() => adapter.getBindableAnyNode("n1"), /exists but is not reachable/)

  state.nodes.clear()
  assert.equal(await adapter.getBindableAnyNode("gone"), null)
  fakeFramer.getNode = async (id: string) => {
    if (state.getNodeThrows) throw new Error(state.getNodeThrows)
    return state.nodes.get(id) ?? null
  }
})

test("E4 回归:restoreNodeBindings 写控件进 caliper.controls;writeCanvasValues 控件走 setAttributes", async () => {
  state.nodes.clear()
  state.patches = []
  const inst = node("inst1", { typedControls: { B_4UPsru0: { type: "number", value: 64 } } })
  state.nodes.set("inst1", inst)

  await adapter.restoreNodeBindings([
    { nodeId: "inst1", property: "control", slot: "B_4UPsru0", variable: "v_ctl" },
  ])
  const written = await adapter.readNodeData(inst as never)
  assert.deepEqual(written.controls, [{ controlKey: "B_4UPsru0", variable: "v_ctl" }])

  await adapter.writeCanvasValues([{ nodeId: "inst1", property: "control", slot: "B_4UPsru0", value: "64" }])
  assert.deepEqual(state.patches, [{ controls: { B_4UPsru0: 64 } }])

  const captured = await adapter.captureNodeStates(["inst1"])
  assert.deepEqual(captured.get("inst1")?.bindings, [
    { property: "control", slot: "B_4UPsru0", variable: "v_ctl" },
  ])
  assert.deepEqual(captured.get("inst1")?.controlCanvas, { B_4UPsru0: "64" })

  // 防抖写入链要在测试结束前排干,否则测试跑完还有异步活动
  await adapter.flushBindingIndex()
  await adapter.flushControlIndex()
})

test("F2 回归:非空但读不懂的 caliper.controls 不被固定属性写回删除", async () => {
  state.nodes.clear()
  const inst = node("inst-bad", { typedControls: { B_4UPsru0: { type: "number", value: 64 } } })
  await (inst.setPluginData as (key: string, value: string | null) => Promise<void>)(
    "caliper.controls",
    "{not-json"
  )
  state.nodes.set("inst-bad", inst)

  const read = await adapter.readNodeData(inst as never)
  assert.equal(read.controlsUnreadable, true)
  assert.deepEqual(read.controls, [])

  // 一次与控件无关的固定属性写回：固定键照写，控件原文必须原样保留
  await adapter.writeNodeData("inst-bad", {
    ...read,
    bindings: [{ property: "gap", slot: "vertical", variable: "v_gap" }],
  })
  const rawControl = await (inst.getPluginData as (key: string) => Promise<string | null>)("caliper.controls")
  assert.equal(rawControl, "{not-json")
  const rawFixed = await (inst.getPluginData as (key: string) => Promise<string | null>)("caliper.bindings")
  assert.match(rawFixed ?? "", /v_gap/)

  await adapter.flushBindingIndex()
  await adapter.flushControlIndex()
})

test("Sync Site 回归:富文本与组件实例也算 Caliper 节点,跨页够不着不当成已删", async () => {
  state.nodes.clear()
  state.getNodeThrows = null
  const text = node("text1", { __class: "TextNode", getText: () => "" })
  const inst = node("inst1", { __class: "ComponentInstanceNode" })
  state.nodes.set("text1", text)
  state.nodes.set("inst1", inst)

  assert.equal(await adapter.getBindableAnyNode("text1"), text)
  assert.equal(await adapter.getBindableAnyNode("inst1"), inst)

  const normalGetNode = fakeFramer.getNode
  fakeFramer.getNode = async () => null
  await assert.rejects(() => adapter.getBindableAnyNode("text1"), /exists but is not reachable/)
  await assert.rejects(() => adapter.getBindableAnyNode("inst1"), /exists but is not reachable/)
  fakeFramer.getNode = normalGetNode

  const unknown = node("unknown1", { __class: "UnknownNode" })
  delete (unknown as { typedControls?: unknown }).typedControls
  state.nodes.set("unknown1", unknown)
  await assert.rejects(() => adapter.getBindableAnyNode("unknown1"), /not a supported Caliper node/)
})

test("Sync Site 回归:整页扫描收 Frame / 富文本 / 组件实例;子树读失败标记不完整", async () => {
  state.nodes.clear()
  state.children.clear()
  state.childrenThrows.clear()
  state.getNodeThrows = null

  const root = node("root", { __class: "WebPageNode" })
  const frame = node("frame1", { __class: "FrameNode", padding: null })
  const text = node("text1", { __class: "TextNode", getText: () => "" })
  const inst = node("inst1", { __class: "ComponentInstanceNode" })
  const stack = node("stack1", { __class: "FrameNode", padding: null })
  const childText = node("text2", { __class: "TextNode", getText: () => "" })
  state.root = root
  state.children.set("root", [frame, text, inst, stack])
  state.children.set("stack1", [childText])

  const full = await adapter.bindableNodesFromCurrentRoot()
  assert.equal(full.complete, true)
  assert.deepEqual(
    full.nodes.map(n => n.id).sort(),
    ["frame1", "inst1", "stack1", "text1", "text2"].sort()
  )

  state.childrenThrows.add("stack1")
  const partial = await adapter.bindableNodesFromCurrentRoot()
  assert.equal(partial.complete, false, "子树读失败不能当成完整扫描")
  assert.deepEqual(partial.failures.map(f => f.parentId), ["stack1"])
  assert.deepEqual(
    partial.nodes.map(n => n.id).sort(),
    ["frame1", "inst1", "stack1", "text1"].sort()
  )
})

test("F8 回归:一个节点读取失败不中止整份 captureNodeStates", async () => {
  state.nodes.clear()
  state.getNodeThrows = null
  const good = node("good", { typedControls: { k: { type: "number", value: 1 } } })
  const bad = node("bad", { pluginDataThrows: true })
  state.nodes.set("good", good)
  state.nodes.set("bad", bad)

  const captured = await adapter.captureNodeStates(["bad", "good"])
  assert.equal(captured.has("bad"), false)
  assert.equal(captured.has("good"), true)

  await adapter.flushBindingIndex()
  await adapter.flushControlIndex()
})

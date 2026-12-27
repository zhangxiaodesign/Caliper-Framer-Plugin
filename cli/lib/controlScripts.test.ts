/**
 * ：控件读写脚本的形状与执行（用假 framer 跑一遍生成的脚本）。
 *
 * 真机脚本不能只测字符串：这里把生成的 JS 放进 AsyncFunction，用最小 fake
 * 验证「读 typedControls / 补断点名 / 写 controls / 读回」这一整条路径。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  buildControlReadScript,
  buildControlWriteScript,
  CONTROL_READ_MARKER,
  CONTROL_WRITE_MARKER,
  parseControlRead,
  parseControlWrite,
} from "./controlScripts.ts"

async function runScript(script: string, framer: unknown): Promise<string> {
  const lines: string[] = []
  const fakeConsole = { log: (line: string) => lines.push(line) }
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<void>
  const fn = new AsyncFunction("framer", "console", script)
  await fn(framer, fakeConsole)
  return lines.join("\n")
}

function control(type: string, value: unknown) {
  return { type, key: "k", title: "Title", value }
}

test("读脚本：只读 API、按页面树补断点名、解析 typedControls", async () => {
  const script = buildControlReadScript()
  assert.doesNotMatch(script, /setAttributes|setPluginData|setCurrentPage/)
  assert.doesNotMatch(script, /applyChanges/)

  const main = {
    id: "main",
    name: "test 1",
    originalId: null,
    isReplica: false,
    typedControls: { B_4UPsru0: control("number", 64), YyuwtPdKq: control("padding", "64px") },
  }
  const replica = {
    id: "rep",
    name: "test 1",
    originalId: "main",
    isReplica: true,
    typedControls: { B_4UPsru0: control("number", 64) },
  }
  const root = { id: "bp-root", name: "Desktop", isBreakpoint: true }
  const page = { id: "page", path: "/page" }
  const framer = {
    getNodesWithType: async (type: string) => {
      if (type === "ComponentInstanceNode") return [main, replica]
      if (type === "WebPageNode") return [page]
      return []
    },
    getChildren: async (id: string) => {
      if (id === "page") return [root]
      if (id === "bp-root") return [main, replica]
      return []
    },
  }
  const stdout = await runScript(script, framer)
  assert.ok(stdout.startsWith(CONTROL_READ_MARKER))
  const parsed = parseControlRead(stdout)
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.instances.main?.breakpointName, "Desktop")
  assert.equal(parsed.instances.rep?.originalId, "main")
  assert.equal(parsed.instances.rep?.isReplica, true)
  assert.deepEqual(parsed.instances.main?.controls.B_4UPsru0, {
    type: "number",
    title: "Title",
    value: 64,
    reference: false,
  })
})

test("写脚本：只写目标控件、保留其它控件、读回成功", async () => {
  const node: {
    id: string
    typedControls: Record<string, { type: string; key: string; title: string; value: unknown }>
    setAttributes: (update: { controls: Record<string, unknown> }) => Promise<unknown>
  } = {
    id: "main",
    typedControls: {
      variant: control("enum", "v1"),
      B_4UPsru0: control("number", 64),
      YyuwtPdKq: control("padding", "64px"),
    },
    setAttributes: async function (update: { controls: Record<string, unknown> }) {
      for (const [key, value] of Object.entries(update.controls)) {
        this.typedControls[key] = { ...this.typedControls[key], value }
      }
      return this
    },
  }
  const framer = { getNodesWithType: async () => [node] }
  const actual = buildControlWriteScript({
    items: [
      { nodeId: "main", controlKey: "B_4UPsru0", expected: "64", next: "48", controlType: "number" },
    ],
    attempts: 1,
    waitMs: 0,
  })
  assert.match(actual, /setAttributes/)
  assert.match(actual, /typedControls/)
  const actualStdout = await runScript(actual, framer)
  assert.ok(actualStdout.startsWith(CONTROL_WRITE_MARKER))
  const parsed = parseControlWrite(actualStdout)
  assert.deepEqual(parsed, [
    {
      nodeId: "main",
      controlKey: "B_4UPsru0",
      status: "written",
      current: "64",
      readback: "48",
      detail: null,
    },
  ])
  assert.equal(node.typedControls.B_4UPsru0.value, 48)
  assert.equal(node.typedControls.YyuwtPdKq.value, "64px")
  assert.equal(node.typedControls.variant.value, "v1")
})

test("写脚本：现值被改过 → conflict，不覆盖", async () => {
  const node = {
    id: "main",
    typedControls: { B_4UPsru0: control("number", 99) },
    setAttributes: async () => {
      throw new Error("should not write")
    },
  }
  const framer = { getNodesWithType: async () => [node] }
  const stdout = await runScript(
    buildControlWriteScript({
      items: [
        { nodeId: "main", controlKey: "B_4UPsru0", expected: "64", next: "48", controlType: "number" },
      ],
      attempts: 1,
      waitMs: 0,
    }),
    framer
  )
  assert.deepEqual(parseControlWrite(stdout), [
    {
      nodeId: "main",
      controlKey: "B_4UPsru0",
      status: "conflict",
      current: "99",
      readback: null,
      detail: "control value changed after the dry run",
    },
  ])
})

test("读取异常 ≠ 空控件:typedControls 读失败记 error,空控件不记(复核回归)", async () => {
  const broken: Record<string, unknown> = { id: "broken", name: "Broken", originalId: null, isReplica: false }
  Object.defineProperty(broken, "typedControls", {
    get() {
      throw new Error("Node not found")
    },
  })
  const empty = { id: "empty", name: "Empty", originalId: null, isReplica: false, typedControls: {} }
  const framer = {
    getNodesWithType: async () => [broken, empty],
    getNode: async () => null,
    getParent: async () => null,
    getChildren: async () => [],
  }
  const output = await runScript(buildControlReadScript(), framer)
  const result = parseControlRead(output)

  assert.match(result.instances.broken?.error ?? "", /controls read failed: Node not found/)
  assert.deepEqual(result.instances.broken?.controls, {})
  assert.equal(result.instances.empty?.error, null)
  assert.deepEqual(result.instances.empty?.controls, {})
})

test("冷读防御:第一次读到空控件的实例重新枚举重读(复核实测的瞬态空读)", async () => {
  let enumerations = 0
  const makeNode = (controls: Record<string, unknown>) => ({
    id: "inst1",
    name: "test 1",
    originalId: null,
    isReplica: false,
    typedControls: controls,
  })
  const framer = {
    // 第一次枚举返回空控件的实例,第二次返回真实控件
    getNodesWithType: async () => {
      enumerations++
      return [enumerations === 1 ? makeNode({}) : makeNode({ B_4UPsru0: { type: "number", title: "Gap", value: 64 } })]
    },
    getNode: async () => null,
    getParent: async () => null,
    getChildren: async () => [],
  }
  const output = await runScript(buildControlReadScript(), framer)
  const result = parseControlRead(output)
  assert.equal(result.instances.inst1?.controls.B_4UPsru0?.value, 64)
  assert.ok(enumerations >= 2)
})

test("S1 回归:冷读重读枚举失败记为读错，不能当成确定空控件", async () => {
  let enumerations = 0
  const node = { id: "inst1", name: "test 1", originalId: null, isReplica: false, typedControls: {} }
  const framer = {
    getNodesWithType: async (type: string) => {
      if (type === "WebPageNode") return []
      enumerations++
      if (enumerations === 2) throw new Error("transient enumeration failure")
      return [node]
    },
    getChildren: async () => [],
  }
  const result = parseControlRead(await runScript(buildControlReadScript(), framer))
  assert.equal(result.instances.inst1?.error !== null, true)
  assert.match(result.instances.inst1?.error ?? "", /reread failed/)
})

test("S1 回归:首次枚举瞬态空结果会重读，不当成项目里没有实例", async () => {
  let enumerations = 0
  const node = { id: "inst1", name: "test 1", originalId: null, isReplica: false, typedControls: { k: { type: "number", title: "Gap", value: 64 } } }
  const framer = {
    getNodesWithType: async (type: string) => {
      if (type === "WebPageNode") return []
      enumerations++
      return enumerations === 1 ? [] : [node]
    },
    getChildren: async () => [],
  }
  const result = parseControlRead(await runScript(buildControlReadScript(), framer))
  assert.equal(result.instances.inst1?.controls.k?.value, 64)
  assert.equal(result.errors.length, 0)
})

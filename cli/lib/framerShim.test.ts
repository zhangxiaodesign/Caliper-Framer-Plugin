import { test } from "node:test"
import assert from "node:assert/strict"

import { buildFramerShim, CALIPER_CAPTURE_VAR } from "./framerShim.ts"

test("shim:每个旧 framer API 都映射到 MCP 的 api.*", () => {
  const shim = buildFramerShim({ projectId: "p1" })
  const mappings: [string, string][] = [
    ["getCodeFiles", "api.components.list()"],
    ["getCodeFiles 读内容", "api.files.read(path)"],
    ["createCodeFile", "api.files.create(path, content)"],
    ["isAllowedTo", "api.getCapabilities()"],
    ["getNode", "api.tree.getNode(id)"],
    ["getParent", "api.tree.getParentNodeFor(id)"],
    ["getNodesWithType", "api.tree.getNodesOfTypes(type)"],
    ["getChildren", "api.tree.serialize(id, { depth: 1 })"],
    ["getChildren 补全完整 Node", "api.tree.getNode(child.id)"],
    ["setAttributes", "api.tree.patch(node.id, attrs)"],
    ["setFileContent", "api.files.write(path, next)"],
    ["控件定义批量预取", "api.controls.components(wanted)"],
    ["控件写入翻译", '"$control__" + String(key)'],
    ["副本别名", "node.$originalId"],
  ]
  for (const [label, expected] of mappings) {
    assert.ok(shim.includes(expected), `shim 应包含 ${label}:${expected}`)
  }
})

test("shim:项目 id 以 JSON 注入,getProjectInfo 返回它", () => {
  const shim = buildFramerShim({ projectId: "projExample123456789" })
  assert.ok(shim.includes('const __caliperProjectId = "projExample123456789"'))
  assert.ok(shim.includes("getProjectInfo() { return { id: __caliperProjectId } }"))
})

test("shim:项目 id 里的引号 / 反斜杠被转义,不会截断字符串", () => {
  const shim = buildFramerShim({ projectId: 'we"ird\\path' })
  // JSON.stringify 的结果可以直接被 JSON.parse 还原
  const match = /const __caliperProjectId = (.+)/.exec(shim)
  assert.ok(match !== null)
  assert.equal(JSON.parse(match![1]), 'we"ird\\path')
})

test("shim:顶层声明 framer,脚本里的裸 framer 靠词法作用域解析(exec worker 无 globalThis)", () => {
  const shim = buildFramerShim({ projectId: "p1" })
  assert.ok(shim.includes("const framer = {"))
  // exec worker 里 globalThis 是 undefined,不能再挂全局
  assert.ok(!shim.includes("globalThis"))
})

test("shim:console 被词法遮蔽并捕获进捕获变量(console 冻结,只能遮蔽)", () => {
  const shim = buildFramerShim({ projectId: "p1" })
  assert.ok(shim.includes(`const ${CALIPER_CAPTURE_VAR} = []`))
  assert.ok(shim.includes("const console = {"))
  for (const method of ["log", "error", "warn"]) {
    assert.ok(shim.includes(`${method}: function (...args) { ${CALIPER_CAPTURE_VAR}.push(`), `应捕获 console.${method}`)
  }
  // 不往真 console 写(MCP 捕获每行截约 2000 字符,长 payload 会断)
  assert.ok(!shim.includes("__caliperRealConsole"))
  assert.ok(!shim.includes("caliper-chunk"))
})

test("shim:版本史如实降级 —— versionId 为 null,getVersions 抛明确错误", () => {
  const shim = buildFramerShim({ projectId: "p1" })
  assert.ok(shim.includes("versionId: null"))
  assert.ok(shim.includes("not available through Framer MCP"))
})

test("shim:api 全局缺失时给出明确错误,而不是 ReferenceError", () => {
  const shim = buildFramerShim({ projectId: "p1" })
  assert.ok(shim.includes('typeof api === "undefined"'))
  assert.ok(shim.includes("run this program through the Framer MCP exec tool"))
})

test("shim:是合法的 JS,顶层 await 语法合法(包进 async 函数做语法检查)", () => {
  const shim = buildFramerShim({ projectId: "p1" })
  // new Function 不允许直接顶层 await;shim 本来就跑在支持顶层 await 的 exec 程序里,
  // 这里只验证语法能解析。
  assert.doesNotThrow(() => {
    new Function("api", `return (async () => { ${shim} })`)
  })
})

// —— 行为测试:用假 api 真跑 shim,验证控件合成 / 别名 / 写入翻译 ——

interface FakeCall { kind: string; args: unknown[] }

function fakeApi(calls: FakeCall[], options: { defsFail?: boolean } = {}) {
  const instance = {
    id: "I1", type: "ComponentInstanceNode", component: "C1", name: "Button",
    $control__gap1: 64, $control__pad1: "64px", $control__var1: "a",
    $originalId: "ORIG", $isReplica: true,
  }
  return {
    getCapabilities: async () => ({ canManageCodeFiles: true }),
    controls: {
      components: async (ids: string[]) => {
        calls.push({ kind: "defs", args: [ids] })
        if (options.defsFail) throw new Error("definition service down")
        return {
          C1: {
            controls: {
              $control__gap1: { type: "number", title: "gap", defaultValue: 64 },
              $control__pad1: { type: "${number}px | ${number}px ${number}px", title: "padding" },
              $control__var1: { type: "enum", title: "variant", options: ["a", "b"] },
            },
          },
        }
      },
    },
    tree: {
      getNode: (id: string) => (id === "I1" ? { ...instance } : id === "F1" ? { id: "F1", type: "FrameNode", gap: "8px" } : null),
      getNodesOfTypes: (type: string) => (type === "ComponentInstanceNode" ? [{ ...instance }] : []),
      getParentNodeFor: (id: string) => (id === "I1" ? { id: "P1", type: "FrameNode" } : null),
      serialize: async () => null,
      patch: (id: string, attrs: Record<string, unknown>) => { calls.push({ kind: "patch", args: [id, attrs] }); return { id } },
    },
    files: { read: async () => ({ source: "{}" }), write: async () => ({}), create: async () => ({}) },
    components: { list: async () => ({ project: { code: { "A.ts": {} } } }) },
  }
}

async function runShimBody(api: unknown, calls: FakeCall[], body: string): Promise<Record<string, unknown>> {
  const shim = buildFramerShim({ projectId: "p1" })
  const fn = new Function("api", "calls", `return (async () => { ${shim}\n${body}\n })()`) as (a: unknown, c: FakeCall[]) => Promise<Record<string, unknown>>
  return fn(api, calls)
}

test("shim 行为:实例节点合成 typedControls(裸键、number/padding 类型、原值)", async () => {
  const calls: FakeCall[] = []
  const r = await runShimBody(fakeApi(calls), calls, `
    const inst = await framer.getNode("I1")
    return { tc: inst.typedControls, name: inst.name }
  `)
  assert.deepEqual(r.tc, {
    gap1: { type: "number", title: "gap", value: 64 },
    pad1: { type: "padding", title: "padding", value: "64px" },
    var1: { type: "enum", title: "variant", value: "a" },
  })
  assert.equal(r.name, "Button")
})

test("shim 行为:originalId / isReplica 从 $ 前缀别名;普通节点不受影响", async () => {
  const calls: FakeCall[] = []
  const r = await runShimBody(fakeApi(calls), calls, `
    const inst = await framer.getNode("I1")
    const frame = await framer.getNode("F1")
    return { originalId: inst.originalId, isReplica: inst.isReplica, frameGap: frame.gap, frameTc: frame.typedControls ?? null }
  `)
  assert.equal(r.originalId, "ORIG")
  assert.equal(r.isReplica, true)
  assert.equal(r.frameGap, "8px")
  assert.equal(r.frameTc, null)
})

test("shim 行为:控件写入翻译成 $control__ 扁平键;普通属性原样 patch", async () => {
  const calls: FakeCall[] = []
  await runShimBody(fakeApi(calls), calls, `
    const inst = await framer.getNode("I1")
    await inst.setAttributes({ controls: { gap1: 32 } })
    await inst.setAttributes({ gap: "16px" })
    return {}
  `)
  const patches = calls.filter(c => c.kind === "patch")
  assert.deepEqual(patches[0].args, ["I1", { $control__gap1: 32 }])
  assert.deepEqual(patches[1].args, ["I1", { gap: "16px" }])
})

test("shim 行为:getNodesWithType 批量预取定义且缓存,不逐节点重复请求", async () => {
  const calls: FakeCall[] = []
  const r = await runShimBody(fakeApi(calls), calls, `
    const a = await framer.getNodesWithType("ComponentInstanceNode")
    const b = await framer.getNode("I1")
    return { tcA: a[0].typedControls.gap1.value, tcB: b.typedControls.gap1.value }
  `)
  assert.equal(r.tcA, 64)
  assert.equal(r.tcB, 64)
  assert.equal(calls.filter(c => c.kind === "defs").length, 1)
})

test("shim 行为:定义读失败时读 typedControls 抛错(脚本的 try/catch 记读错,不误报无控件)", async () => {
  const calls: FakeCall[] = []
  const r = await runShimBody(fakeApi(calls, { defsFail: true }), calls, `
    const inst = await framer.getNode("I1")
    let error = null
    try { const tc = inst.typedControls } catch (e) { error = String(e.message) }
    return { error }
  `)
  assert.match(String(r.error), /controls definition read failed/)
})

test("shim 行为:引用绑定的控件值原样透传(reference 检测交给脚本)", async () => {
  const calls: FakeCall[] = []
  const api = fakeApi(calls)
  const orig = api.tree.getNode
  api.tree.getNode = (id: string) => {
    const node = orig(id)
    if (node && id === "I1") (node as Record<string, unknown>).$control__gap1 = { type: "reference", id: "V1" }
    return node
  }
  const r = await runShimBody(api, calls, `
    const inst = await framer.getNode("I1")
    return { value: inst.typedControls.gap1.value }
  `)
  assert.deepEqual(r.value, { type: "reference", id: "V1" })
})

test("shim 行为:getParent 也包 Proxy(可 setAttributes)", async () => {
  const calls: FakeCall[] = []
  await runShimBody(fakeApi(calls), calls, `
    const parent = await framer.getParent("I1")
    await parent.setAttributes({ gap: "4px" })
    return {}
  `)
  const patches = calls.filter(c => c.kind === "patch")
  assert.deepEqual(patches[0].args, ["P1", { gap: "4px" }])
})

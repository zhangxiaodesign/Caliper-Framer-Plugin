import { test } from "node:test"
import assert from "node:assert/strict"

import { CliError } from "./errors.ts"
import {
  OUTPUT_MARKER,
  buildPageScanScript,
  buildSnapshotScript,
  parsePageScan,
  parseSnapshot,
} from "./scripts.ts"

type AsyncScript = (...args: unknown[]) => Promise<unknown>
type AsyncFunctionConstructor = new (...args: string[]) => AsyncScript
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as AsyncFunctionConstructor

function payload(value: unknown): string {
  return `npm notice something\n${OUTPUT_MARKER}${JSON.stringify(value)}\n`
}

function emptyPayload(): Record<string, unknown> {
  return { codeFiles: [], codeFileErrors: [], document: null, index: null, nodes: {} }
}

test("解析 marker 行,忽略前面 CLI 自己的日志", () => {
  const snapshot = parseSnapshot(
    payload({
      codeFiles: ["CaliperVariables.ts"],
      codeFileErrors: [{ name: "CaliperBindings.ts", message: "boom" }],
      document: "export const caliper = {} as const",
      index: null,
      nodes: { n1: { exists: true, name: "Card", breakpointName: "Desktop", hasLayout: true, values: { padding: "12px", gap: null, borderRadius: null } } },
    })
  )
  assert.equal(snapshot.codeFiles[0], "CaliperVariables.ts")
  assert.equal(snapshot.codeFileErrors[0]?.message, "boom")
  assert.equal(snapshot.nodes.n1?.breakpointName, "Desktop")
  assert.equal(snapshot.nodes.n1?.values?.padding, "12px")
})

test("坏输出报 BAD_EXEC_OUTPUT", () => {
  const bad = [
    "no marker here",
    `${OUTPUT_MARKER}{not json`,
    `${OUTPUT_MARKER}[]`,
    `${OUTPUT_MARKER}${JSON.stringify({ ...emptyPayload(), codeFiles: "nope" })}`,
    `${OUTPUT_MARKER}${JSON.stringify({ ...emptyPayload(), document: 5 })}`,
    `${OUTPUT_MARKER}${JSON.stringify({ ...emptyPayload(), nodes: [] })}`,
  ]
  for (const stdout of bad) {
    assert.throws(
      () => parseSnapshot(stdout),
      (error: unknown) => error instanceof CliError && error.code === "BAD_EXEC_OUTPUT",
      `should reject: ${stdout}`
    )
  }
})

test("生成的脚本只读,并且能在假 framer 上跑出可解析的快照", async () => {
  const script = buildSnapshotScript(["n1", "missing"])
  assert.ok(!/\bsetAttributes\b|setFileContent|createCodeFile|setPluginData|\.remove\(/.test(script))

  const run = new AsyncFunction("framer", "console", script)
  const logged: string[] = []
  const files = [
    { name: "CaliperVariables.ts", content: "export const caliper = {} as const" },
    { name: "CaliperBindings.ts", content: "export const caliperBindings = {} as const" },
  ]
  const nodes: Record<string, Record<string, unknown>> = {
    n1: {
      id: "n1",
      name: "Card",
      padding: "12px",
      gap: null,
      borderRadius: null,
      layout: "stack",
      isBreakpoint: false,
      parentId: "bp",
    },
    bp: { id: "bp", name: "Desktop", isBreakpoint: true },
  }
  const framer = {
    getCodeFiles: async () => files,
    getNode: async (id: string) => nodes[id] ?? null,
    getParent: async (id: string) => {
      const parentId = nodes[id]?.parentId
      return typeof parentId === "string" ? nodes[parentId] ?? null : null
    },
  }

  await run(framer, { log: (value: unknown) => logged.push(String(value)) })
  const snapshot = parseSnapshot(logged.join("\n"))

  assert.deepEqual(snapshot.codeFiles, ["CaliperVariables.ts", "CaliperBindings.ts"])
  assert.equal(snapshot.document, "export const caliper = {} as const")
  assert.equal(snapshot.index, "export const caliperBindings = {} as const")
  assert.deepEqual(snapshot.nodes.n1?.values, {
    padding: "12px",
    gap: null,
    borderRadius: null,
    sticky: null,
    gridState: {
      layout: "stack",
      columnCount: null,
      columnWidthType: null,
      columnWidth: null,
      columnMinWidth: null,
      rowHeightType: null,
      rowHeight: null,
    },
    sizeState: {
      parentIsStack: false,
      width: null,
      height: null,
      maxWidth: null,
      minWidth: null,
      maxHeight: null,
      minHeight: null,
    },
    anchorState: { top: null, right: null, bottom: null, left: null },
  })
  assert.equal(snapshot.nodes.n1?.breakpointName, "Desktop")
  assert.equal(snapshot.nodes.n1?.hasLayout, true)
  assert.equal(snapshot.nodes.missing?.exists, false)
})

test("节点 id 里的引号和反斜杠不会破坏脚本", async () => {
  const nodeId = 'a"b\\c'
  const run = new AsyncFunction("framer", "console", buildSnapshotScript([nodeId]))
  const logged: string[] = []
  const framer = {
    getCodeFiles: async () => [],
    getNode: async () => null,
    getParent: async () => null,
  }
  await run(framer, { log: (value: unknown) => logged.push(String(value)) })
  const snapshot = parseSnapshot(logged.join("\n"))
  assert.equal(snapshot.nodes[nodeId]?.exists, false)
})

test("第 4a 期 原生变量绑定读成 framerVariables,值不冒充字符串", async () => {
  const run = new AsyncFunction("framer", "console", buildSnapshotScript(["n1"]))
  const logged: string[] = []
  const nodes: Record<string, Record<string, unknown>> = {
    n1: {
      id: "n1",
      name: "GlKuMwr9Y",
      padding: { type: "reference", id: "v_native" },
      gap: "24px",
      borderRadius: null,
      layout: "stack",
      isBreakpoint: false,
      parentId: "bp",
    },
    bp: { id: "bp", name: "Desktop", isBreakpoint: true },
  }
  const framer = {
    getCodeFiles: async () => [],
    getNode: async (id: string) => nodes[id] ?? null,
    getParent: async (id: string) => {
      const parentId = nodes[id]?.parentId
      return typeof parentId === "string" ? nodes[parentId] ?? null : null
    },
  }

  await run(framer, { log: (value: unknown) => logged.push(String(value)) })
  const snapshot = parseSnapshot(logged.join("\n"))

  assert.deepEqual(snapshot.nodes.n1?.framerVariables, ["padding"])
  assert.equal(snapshot.nodes.n1?.values?.padding, null)
  assert.equal(snapshot.nodes.n1?.values?.gap, "24px")
})

test("第 4a 期 够不着的节点标 offPage,不冒充「不存在」", () => {
  const snapshot = parseSnapshot(
    payload({
      ...emptyPayload(),
      nodes: { n1: { exists: false, offPage: true, name: "Card" } },
    })
  )
  assert.equal(snapshot.nodes.n1?.offPage, true)
  assert.equal(snapshot.nodes.n1?.name, "Card")
})

test("2'':父级子图层数数的是父级的子图层,不是图层自己的(负责人 11-17 抓到)", async () => {
  const run = new AsyncFunction("framer", "console", buildSnapshotScript(["n1"]))
  const logged: string[] = []
  const nodes: Record<string, Record<string, unknown>> = {
    n1: { id: "n1", name: "Text", padding: "0px", gap: "0px", borderRadius: null, layout: "stack", position: "sticky", top: "40px", isBreakpoint: false, parentId: "col" },
    col: { id: "col", name: "Column", layout: "stack", stackDirection: "vertical", isBreakpoint: false, parentId: "bp" },
    bp: { id: "bp", name: "Phone", isBreakpoint: true },
  }
  const children: Record<string, string[]> = { col: ["n1", "img1", "img2"], n1: ["t1"] }
  const framer = {
    getCodeFiles: async () => [],
    getNode: async (id: string) => nodes[id] ?? null,
    getParent: async (id: string) => {
      const parentId = nodes[id]?.parentId
      return typeof parentId === "string" ? nodes[parentId] ?? null : null
    },
    getChildren: async (id: string) => (children[id] ?? []).map(child => ({ id: child })),
  }
  await run(framer, { log: (value: unknown) => logged.push(String(value)) })
  const snapshot = parseSnapshot(logged.join("\n"))
  assert.equal(snapshot.nodes.n1?.parentLayout?.childCount, 3)
  assert.equal(snapshot.nodes.n1?.parentLayout?.stackDirection, "vertical")
})

// ─────────────────────────────────────────────────────────────
// 整页扫描:buildPageScanScript(只读守卫)与 parsePageScan
// ─────────────────────────────────────────────────────────────

function pagePayload(value: Record<string, unknown>): string {
  return `npm notice something\n${OUTPUT_MARKER}${JSON.stringify({
    codeFiles: [],
    codeFileErrors: [],
    document: null,
    index: null,
    page: null,
    availablePages: [],
    nodes: {},
    ...value,
  })}\n`
}

test("buildPageScanScript 只读:没有任何写 API", () => {
  const script = buildPageScanScript("/portfolio")
  assert.ok(!/\bsetAttributes\b|setFileContent|createCodeFile|setPluginData|\.remove\(/.test(script))
})

test("buildPageScanScript 按 path 找页,断点根不算图层,副本继承断点名", async () => {
  const run = new AsyncFunction("framer", "console", buildPageScanScript("/"))
  const logged: string[] = []
  const nodes: Record<string, Record<string, unknown>> = {
    pg: { id: "pg", name: "Home", path: "/", isBreakpoint: false },
    bpD: { id: "bpD", name: "Desktop", isBreakpoint: true },
    bpT: { id: "bpT", name: "Tablet", isBreakpoint: true },
    n1: { id: "n1", name: "Card", padding: "24px", gap: null, borderRadius: null, layout: "stack", isBreakpoint: false, parentId: "bpD" },
    n2: { id: "n2", name: "Inner", padding: "8px", gap: null, borderRadius: null, layout: "stack", isBreakpoint: false, parentId: "n1" },
    t1: { id: "t1", name: "Card", padding: "16px", gap: null, borderRadius: null, layout: "stack", isBreakpoint: false, parentId: "bpT", originalId: "n1", isReplica: true },
  }
  const children: Record<string, string[]> = {
    pg: ["bpD", "bpT"],
    bpD: ["n1"],
    bpT: ["t1"],
    n1: ["n2"],
    n2: [],
    t1: [],
  }
  const frames = new Set(["n1", "n2", "t1"])
  const framer = {
    getCodeFiles: async () => [
      { name: "CaliperVariables.ts", content: "export const caliper = {} as const" },
    ],
    getNodesWithType: async (type: string) =>
      type === "WebPageNode"
        ? [{ id: "pg", path: "/", name: "Home", isBreakpoint: false }]
        : [...frames].map(id => ({ id })),
    getNode: async (id: string) => nodes[id] ?? null,
    getParent: async (id: string) => {
      const parentId = nodes[id]?.parentId
      return typeof parentId === "string" ? nodes[parentId] ?? null : null
    },
    getChildren: async (id: string) => (children[id] ?? []).map(child => nodes[child] ?? { id: child }),
  }

  await run(framer, { log: (value: unknown) => logged.push(String(value)) })
  const scan = parsePageScan(logged.join("\n"))

  assert.deepEqual(scan.page, { id: "pg", path: "/" })
  assert.deepEqual(scan.document, "export const caliper = {} as const")
  assert.deepEqual(Object.keys(scan.nodes).sort(), ["n1", "n2", "t1"])
  assert.equal(scan.nodes.bpD, undefined)
  assert.equal(scan.nodes.bpT, undefined)
  assert.equal(scan.nodes.n2?.breakpointName, "Desktop")
  assert.equal(scan.nodes.t1?.breakpointName, "Tablet")
  assert.equal(scan.nodes.t1?.originalId, "n1")
  assert.equal(scan.nodes.t1?.isReplica, true)
  assert.equal(scan.nodes.t1?.id, "t1")
  assert.equal(scan.nodes.n1?.values?.padding, "24px")
})

test("buildPageScanScript:页不存在输出 availablePages,path 匹配去前后空白", async () => {
  const run = new AsyncFunction("framer", "console", buildPageScanScript("/portfolio"))
  const logged: string[] = []
  const framer = {
    getCodeFiles: async () => [],
    getNodesWithType: async (type: string) =>
      type === "WebPageNode"
        ? [
            { id: "pg1", path: "/", name: "Home" },
            { id: "pg2", path: " /portfolio ", name: "Work" },
          ]
        : [],
    getNode: async () => null,
    getParent: async () => null,
    getChildren: async () => [],
  }

  await run(framer, { log: (value: unknown) => logged.push(String(value)) })
  const scan = parsePageScan(logged.join("\n"))
  assert.deepEqual(scan.page, { id: "pg2", path: " /portfolio " })
  assert.deepEqual(scan.availablePages, [
    { id: "pg1", path: "/" },
    { id: "pg2", path: " /portfolio " },
  ])
  assert.deepEqual(scan.nodes, {})
})

test("parsePageScan:解析正常输出与 PAGE_NOT_FOUND 输出,坏输出报 BAD_EXEC_OUTPUT", () => {
  const scan = parsePageScan(
    pagePayload({
      page: { id: "pg", path: "/" },
      availablePages: [{ id: "pg", path: "/" }],
      nodes: {
        n1: {
          exists: true,
          name: "Card",
          breakpointName: "Desktop",
          hasLayout: true,
          values: { padding: "12px", gap: null, borderRadius: null },
          originalId: null,
          isReplica: false,
          isBreakpoint: false,
        },
      },
    })
  )
  assert.equal(scan.nodes.n1?.id, "n1")
  assert.equal(scan.nodes.n1?.values?.padding, "12px")

  const missing = parsePageScan(pagePayload({ availablePages: [{ id: "pg", path: "/portfolio" }] }))
  assert.equal(missing.page, null)
  assert.deepEqual(missing.availablePages, [{ id: "pg", path: "/portfolio" }])

  for (const stdout of [
    "no marker here",
    `${OUTPUT_MARKER}{not json`,
    `${OUTPUT_MARKER}${JSON.stringify({ codeFiles: [], codeFileErrors: [], document: null, index: null, page: null, availablePages: [], nodes: [] })}`,
  ]) {
    assert.throws(
      () => parsePageScan(stdout),
      (error: unknown) => error instanceof CliError && error.code === "BAD_EXEC_OUTPUT",
      `should reject: ${stdout}`
    )
  }
})

test("读取失败不冒充空结果:页面枚举失败 / 断点树读取失败都记 scanError(预审 12-02)", async () => {
  // 页面枚举就炸 → scanError,page 仍是 null(但调用方不能当成 PAGE_NOT_FOUND)
  const runPages = new AsyncFunction("framer", "console", buildPageScanScript("/"))
  const loggedPages: string[] = []
  await runPages(
    {
      getCodeFiles: async () => [],
      getNodesWithType: async () => {
        throw new Error("Framer is offline")
      },
      getNode: async () => null,
      getParent: async () => null,
      getChildren: async () => [],
    },
    { log: (value: unknown) => loggedPages.push(String(value)) }
  )
  const enumeration = parsePageScan(loggedPages.join("\n"))
  assert.equal(enumeration.page, null)
  assert.match(enumeration.scanError ?? "", /page enumeration failed: Framer is offline/)

  // 断点树读不出 → scanError 点名哪个断点,已读到的节点保留
  const runTree = new AsyncFunction("framer", "console", buildPageScanScript("/"))
  const loggedTree: string[] = []
  const nodes: Record<string, Record<string, unknown>> = {
    pg: { id: "pg", name: "Home", path: "/", isBreakpoint: false },
    bpD: { id: "bpD", name: "Desktop", isBreakpoint: true },
    n1: { id: "n1", name: "Card", padding: "24px", gap: null, borderRadius: null, layout: "stack", isBreakpoint: false },
  }
  await runTree(
    {
      getCodeFiles: async () => [],
      getNodesWithType: async (type: string) =>
        type === "WebPageNode" ? [{ id: "pg", path: "/", name: "Home" }] : [{ id: "n1" }],
      getNode: async (id: string) => nodes[id] ?? null,
      getParent: async () => null,
      getChildren: async (id: string) => {
        if (id === "pg") return [nodes.bpD]
        if (id === "bpD") throw new Error("tree read blew up")
        return []
      },
    },
    { log: (value: unknown) => loggedTree.push(String(value)) }
  )
  const tree = parsePageScan(loggedTree.join("\n"))
  assert.deepEqual(tree.page, { id: "pg", path: "/" })
  assert.match(tree.scanError ?? "", /breakpoint tree read failed for Desktop: tree read blew up/)
})

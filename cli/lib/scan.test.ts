/**
 * `caliper scan --page` —— 整页只读扫描出 plan.json 草案。
 *
 * 覆盖 BRIEF 的每一条:PAGE_NOT_FOUND / 跨断点配对 / exact 进草案、near 看开关 /
 * target 写法 / parsePlan 往返 / 过滤与 summary / --out 落盘 / 空草案。
 * 推荐与漏改必须来自 core/specCheck.ts —— 这里只验证 CLI 把数据喂对了。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { emptyBindingIndex } from "../../src/core/bindingIndex.ts"
import type { CaliperDocument } from "../../src/core/types.ts"
import { parseArgs } from "./args.ts"
import { execute } from "./cli.ts"
import type { ErrorBody } from "./errors.ts"
import type { CliDeps } from "./framer.ts"
import { parsePlan } from "./plan.ts"
import {
  buildPageScan,
  groupScanLayers,
  targetsFor,
  writeDraftPlanFile,
  type PageScanBody,
} from "./scan.ts"
import { OUTPUT_MARKER, type PageScanNode, type RawPageScan } from "./scripts.ts"

function doc(overrides: Partial<CaliperDocument> = {}): CaliperDocument {
  return {
    schema: 4,
    breakpoints: [
      { id: "desktop-xl", name: "Desktop XL", order: 1440, isPrimary: false },
      { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
      { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
      { id: "phone", name: "Phone", order: 390, isPrimary: false },
    ],
    variables: [],
    presets: [],
    ...overrides,
  }
}

function pageNode(
  id: string,
  opts: {
    breakpointName?: string | null
    padding?: string | null
    gap?: string | null
    borderRadius?: string | null
    originalId?: string | null
    isReplica?: boolean
    exists?: boolean
  } = {}
): PageScanNode {
  return {
    id,
    exists: opts.exists !== false,
    name: `Layer ${id}`,
    breakpointName: opts.breakpointName ?? "Desktop",
    hasLayout: true,
    values: {
      padding: opts.padding ?? null,
      gap: opts.gap ?? null,
      borderRadius: opts.borderRadius ?? null,
      sticky: null,
    },
    framerVariables: [],
    position: null,
    parentLayout: null,
    originalId: opts.originalId ?? null,
    isReplica: opts.isReplica ?? false,
    isBreakpoint: false,
  }
}

function scanOf(
  nodes: PageScanNode[],
  page: { id: string; path: string } | null = { id: "pg", path: "/" }
): RawPageScan {
  const map: Record<string, PageScanNode> = {}
  for (const node of nodes) map[node.id] = node
  return {
    codeFiles: ["CaliperVariables.ts"],
    codeFileErrors: [],
    document: null,
    index: null,
    page,
    availablePages: [{ id: "pg", path: "/" }],
    scanError: null,
    nodes: map,
  }
}

function build(input: {
  doc: CaliperDocument
  nodes: PageScanNode[]
  index?: ReturnType<typeof emptyBindingIndex>
  indexPresent?: boolean
  includeNear?: boolean
  allLayers?: boolean
  planFile?: string | null
}): PageScanBody {
  return buildPageScan({
    projectId: "p1",
    sessionId: "s1",
    doc: input.doc,
    index: input.index ?? emptyBindingIndex("9.9.9"),
    indexPresent: input.indexPresent ?? true,
    scan: scanOf(input.nodes),
    page: { id: "pg", path: "/" },
    includeNear: input.includeNear ?? false,
    allLayers: input.allLayers ?? false,
    planFile: input.planFile ?? null,
  })
}

test("跨断点配对:主断点 + Tablet / Phone 副本按 originalId 合并成一个逻辑图层", () => {
  const groups = groupScanLayers(
    scanOf([
      pageNode("n1", { padding: "24px 0px 0px 0px" }),
      pageNode("t1", { breakpointName: "Tablet", padding: "16px 0px 0px 0px", originalId: "n1", isReplica: true }),
      pageNode("p1", { breakpointName: "Phone", padding: "8px 0px 0px 0px", originalId: "n1", isReplica: true }),
    ])
  )

  assert.equal(groups.length, 1)
  assert.equal(groups[0]?.target?.id, "n1")
  assert.deepEqual(
    groups[0]?.copies.map(copy => copy.id),
    ["n1", "t1", "p1"]
  )

  const body = build({
    doc: doc(),
    nodes: [
      pageNode("n1", { padding: "24px 0px 0px 0px" }),
      pageNode("t1", { breakpointName: "Tablet", padding: "16px 0px 0px 0px", originalId: "n1", isReplica: true }),
      pageNode("p1", { breakpointName: "Phone", padding: "8px 0px 0px 0px", originalId: "n1", isReplica: true }),
    ],
  })
  assert.equal(body.scannedNodes, 3)
  assert.equal(body.scannedLayers, 1)
  assert.deepEqual(body.layers[0]?.node, {
    id: "n1",
    name: "Layer n1",
    breakpointName: "Desktop",
    breakpointId: "desktop",
  })
  assert.deepEqual(
    body.layers[0]?.copies.map(copy => copy.nodeId),
    ["n1", "t1", "p1"]
  )
})

test("exact 进 draftPlan;near 默认不收,--include-near 才收", () => {
  const library = doc({
    variables: [
      { id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 24 } },
    ],
  })
  const nodes = [
    pageNode("n1", { padding: "40px 0px 0px 0px" }),
    pageNode("t1", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "n1", isReplica: true }),
    pageNode("n2", { padding: "41px 0px 0px 0px" }),
    pageNode("t2", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "n2", isReplica: true }),
  ]

  const strict = build({ doc: library, nodes })
  assert.deepEqual(strict.draftPlan.operations, [
    { op: "bind", node: "n1", target: "padding.top", variable: "v_pad" },
  ])
  const nearItem = strict.layers.find(layer => layer.node.id === "n2")?.items[0]
  assert.equal(nearItem?.status, "near")

  const withNear = build({ doc: library, nodes, includeNear: true })
  assert.deepEqual(withNear.draftPlan.operations, [
    { op: "bind", node: "n1", target: "padding.top", variable: "v_pad" },
    { op: "bind", node: "n2", target: "padding.top", variable: "v_pad" },
  ])
})

test("target 写法与 check 的 bindCommands 同款:圆角全分量合并整体 borderRadius,其余逐分量", () => {
  const library = doc({
    variables: [
      { id: "v_pad", name: "space.all", category: "spacing", values: { desktop: 24, tablet: 24 } },
      { id: "v_gap", name: "space.gap", category: "spacing", values: { desktop: 8, tablet: 8 } },
      { id: "v_radius", name: "radius.card", category: "radius", values: { desktop: 8, tablet: 8 } },
    ],
  })
  const body = build({
    doc: library,
    nodes: [
      pageNode("m1", { padding: "24px" }),
      pageNode("m1t", { breakpointName: "Tablet", padding: "24px", originalId: "m1", isReplica: true }),
      pageNode("m2", { gap: "8px" }),
      pageNode("m2t", { breakpointName: "Tablet", gap: "8px", originalId: "m2", isReplica: true }),
      pageNode("m3", { borderRadius: "8px" }),
      pageNode("m3t", { breakpointName: "Tablet", borderRadius: "8px", originalId: "m3", isReplica: true }),
      pageNode("m4", { padding: "24px 0px 0px 0px" }),
      pageNode("m4t", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "m4", isReplica: true }),
    ],
  })

  assert.deepEqual(targetsFor({ property: "padding", slots: ["top", "right", "bottom", "left"] }), [
    "padding.top",
    "padding.right",
    "padding.bottom",
    "padding.left",
  ])
  assert.deepEqual(targetsFor({ property: "gap", slots: ["vertical", "horizontal"] }), [
    "gap.vertical",
    "gap.horizontal",
  ])
  assert.deepEqual(targetsFor({ property: "borderRadius", slots: ["topLeft", "topRight", "bottomRight", "bottomLeft"] }), ["borderRadius"])
  assert.deepEqual(targetsFor({ property: "padding", slots: ["top"] }), ["padding.top"])

  assert.deepEqual(body.draftPlan.operations, [
    { op: "bind", node: "m1", target: "padding.top", variable: "v_pad" },
    { op: "bind", node: "m1", target: "padding.right", variable: "v_pad" },
    { op: "bind", node: "m1", target: "padding.bottom", variable: "v_pad" },
    { op: "bind", node: "m1", target: "padding.left", variable: "v_pad" },
    { op: "bind", node: "m2", target: "gap.vertical", variable: "v_gap" },
    { op: "bind", node: "m2", target: "gap.horizontal", variable: "v_gap" },
    { op: "bind", node: "m3", target: "borderRadius", variable: "v_radius" },
    { op: "bind", node: "m4", target: "padding.top", variable: "v_pad" },
  ])
})

test("draftPlan JSON 经 parsePlan 往返,WriteOp 字段完全匹配;相同 (node, target) 去重", () => {
  const library = doc({
    variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 24 } }],
  })
  const body = build({
    doc: library,
    nodes: [
      pageNode("n1", { padding: "40px 0px 0px 0px" }),
      pageNode("t1", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "n1", isReplica: true }),
    ],
  })

  const ops = parsePlan(JSON.stringify(body.draftPlan), doc().breakpoints, library.variables)
  assert.deepEqual(ops, [{ op: "bind", nodeId: "n1", target: "padding.top", variableId: "v_pad" }])

  const dedup = targetsFor({ property: "padding", slots: ["top"] })
  assert.deepEqual(dedup, ["padding.top"])
  const twice = build({
    doc: library,
    nodes: [
      pageNode("n1", { padding: "40px 0px 0px 0px" }),
      pageNode("t1", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "n1", isReplica: true }),
    ],
    includeNear: true,
  })
  assert.equal(twice.draftPlan.operations.length, 1)
})

test("默认过滤纯已绑 / 无散值图层,--all-layers 保留全部;两种模式 summary 一致", () => {
  const library = doc({
    variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 40 } }],
  })
  const nodes = [
    // 待处理:有推荐空间
    pageNode("n1", { padding: "40px 0px 0px 0px" }),
    // 纯已绑:bound 不算待处理信号
    pageNode("n2", { padding: "40px 0px 0px 0px" }),
    // 无散值:什么都没有
    pageNode("n3"),
  ]
  const index = {
    ...emptyBindingIndex("9.9.9"),
    nodes: { n2: { padding: ["v_pad"] } },
  }

  const slim = build({ doc: library, nodes, index })
  assert.deepEqual(slim.layers.map(layer => layer.node.id), ["n1"])
  assert.equal(slim.scannedLayers, 3)
  assert.equal(slim.summary.layers, 3)

  const full = build({ doc: library, nodes, index, allLayers: true })
  assert.deepEqual(full.layers.map(layer => layer.node.id), ["n1", "n2", "n3"])
  assert.deepEqual(full.summary, slim.summary)
  assert.equal(full.layers.find(layer => layer.node.id === "n2")?.items[0]?.status, "bound")
})

test("--out 落盘 JSON.stringify(draftPlan, null, 2) + 换行;空草案也写出", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caliper-scan-"))
  const path = join(directory, "plan.json")

  const library = doc({
    variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 24 } }],
  })
  const body = build({
    doc: library,
    nodes: [
      pageNode("n1", { padding: "40px 0px 0px 0px" }),
      pageNode("t1", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "n1", isReplica: true }),
    ],
    planFile: path,
  })
  assert.equal(body.planFile, path)
  await writeDraftPlanFile(path, body.draftPlan)
  const text = await readFile(path, "utf8")
  assert.equal(text, JSON.stringify(body.draftPlan, null, 2) + "\n")
  assert.deepEqual(JSON.parse(text), {
    operations: [{ op: "bind", node: "n1", target: "padding.top", variable: "v_pad" }],
  })

  const empty = build({ doc: doc(), nodes: [pageNode("n1", { padding: "40px 0px 0px 0px" })], planFile: path })
  assert.deepEqual(empty.draftPlan, { operations: [] })
  await writeDraftPlanFile(path, empty.draftPlan)
  assert.equal(await readFile(path, "utf8"), JSON.stringify({ operations: [] }, null, 2) + "\n")
})

test("空推荐:draftPlan.operations 为空,命令正常返回 ok:true,notes 提示空计划不能 apply", () => {
  const body = build({ doc: doc(), nodes: [pageNode("n1", { padding: "40px 0px 0px 0px" })] })
  assert.equal(body.ok, true)
  assert.deepEqual(body.draftPlan, { operations: [] })
  assert.ok(body.notes.some(note => /empty plan cannot be fed to `caliper apply`/.test(note)))
})

// ─────────────────────────────────────────────────────────────
// 只读命令接线:PAGE_NOT_FOUND / --out
// ─────────────────────────────────────────────────────────────

const DOCUMENT = `export const caliper = ${JSON.stringify({
  schema: 4,
  breakpoints: [{ id: "desktop", name: "Desktop", order: 1200, isPrimary: true }],
  variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { "*": 40 } }],
  presets: [],
  retired: [],
})} as const
`

const INDEX = `export const caliperBindings = ${JSON.stringify({
  schemaVersion: 1,
  updatedAt: "2026-12-01T10:00:00.000Z",
  fullScanAt: "2026-12-01T10:00:00.000Z",
  pluginVersion: "1.0.1",
  nodes: {},
})} as const
`

function pagePayload(value: Record<string, unknown>): string {
  return `${OUTPUT_MARKER}${JSON.stringify({
    codeFiles: [],
    codeFileErrors: [],
    document: null,
    index: null,
    page: null,
    availablePages: [],
    nodes: {},
    ...value,
  })}`
}

function fakeDeps(outputs: string[]): { deps: CliDeps; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    deps: {
      openSession: async () => ({ id: "s1", projectId: "p1" }),
      exec: async (_sessionId: string, script: string) => {
        calls.push(script)
        return outputs[Math.min(calls.length - 1, outputs.length - 1)] ?? ""
      },
    },
  }
}

test("页面不存在 → PAGE_NOT_FOUND,附可用页面列表", async () => {
  const { deps } = fakeDeps([
    pagePayload({
      availablePages: [
        { id: "pg1", path: "/" },
        { id: "pg2", path: "/portfolio" },
      ],
    }),
  ])
  const result = await execute(["scan", "--page", "/nope", "--project", "p1"], deps)

  assert.equal(result.exitCode, 1)
  const body = result.body as ErrorBody
  assert.equal(body.code, "PAGE_NOT_FOUND")
  assert.match(body.hint ?? "", /\/portfolio \(pg2\)/)
})

test("CLI 接线:scan --page 扫出草案,--out 落盘;整条链只读", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caliper-scan-"))
  const planPath = join(directory, "plan.json")
  const { deps, calls } = fakeDeps([
    pagePayload({
      document: DOCUMENT,
      index: INDEX,
      page: { id: "pg", path: "/" },
      availablePages: [{ id: "pg", path: "/" }],
      nodes: {
        n1: {
          exists: true,
          name: "Card",
          breakpointName: "Desktop",
          hasLayout: true,
          values: { padding: "40px 0px 0px 0px", gap: null, borderRadius: null, sticky: null },
          framerVariables: [],
          error: null,
          originalId: null,
          isReplica: false,
          isBreakpoint: false,
          parentLayout: null,
        },
        t1: {
          exists: true,
          name: "Card",
          breakpointName: "Desktop",
          hasLayout: true,
          values: { padding: "40px 0px 0px 0px", gap: null, borderRadius: null, sticky: null },
          framerVariables: [],
          error: null,
          originalId: "n1",
          isReplica: true,
          isBreakpoint: false,
          parentLayout: null,
        },
      },
    }),
  ])

  const result = await execute(["scan", "--page", "/", "--out", planPath, "--project", "p1"], deps)
  assert.equal(result.exitCode, 0)
  const body = result.body as PageScanBody
  assert.equal(body.mode, "scan")
  assert.equal(body.readOnly, true)
  assert.deepEqual(body.page, { id: "pg", path: "/" })
  assert.equal(body.indexPresent, true)
  assert.equal(body.scannedNodes, 2)
  assert.equal(body.scannedLayers, 1)
  assert.deepEqual(body.draftPlan.operations, [
    { op: "bind", node: "n1", target: "padding.top", variable: "v_pad" },
  ])
  assert.equal(body.planFile, planPath)
  assert.deepEqual(JSON.parse(await readFile(planPath, "utf8")), body.draftPlan)
  // 只读:只跑了一段采集脚本,没有第二条写命令的 exec
  assert.equal(calls.length, 1)
  assert.ok(!/\bsetAttributes\b|setFileContent|createCodeFile|setPluginData|\.remove\(/.test(calls[0] ?? ""))
})

test("参数:scan 要 --page,--out / --include-near / --all-layers 可选,page 去掉前后空白", () => {
  assert.deepEqual(
    parseArgs(["scan", "--page", " /portfolio ", "--out", "plan.json", "--include-near", "--all-layers", "--project", "p1"]).command,
    { kind: "scan", page: "/portfolio", out: "plan.json", includeNear: true, allLayers: true }
  )
  assert.deepEqual(parseArgs(["scan", "--page", "/", "--project", "p1"]).command, {
    kind: "scan",
    page: "/",
    out: null,
    includeNear: false,
    allLayers: false,
  })
  assert.throws(() => parseArgs(["scan", "--project", "p1"]), /scan requires --page/)
  assert.throws(() => parseArgs(["scan", "--page", "/", "extra", "--project", "p1"]), /Unexpected argument/)
  assert.throws(() => parseArgs(["scan", "--page", "/", "--apply", "--project", "p1"]), /Unknown option: --apply/)
})

test("索引缺失照样给推荐,notes 说明已绑状态读不到", () => {
  const body = build({
    doc: doc({
      variables: [{ id: "v_pad", name: "space.card", category: "spacing", values: { desktop: 40, tablet: 24 } }],
    }),
    nodes: [
      pageNode("n1", { padding: "40px 0px 0px 0px" }),
      pageNode("t1", { breakpointName: "Tablet", padding: "24px 0px 0px 0px", originalId: "n1", isReplica: true }),
    ],
    indexPresent: false,
  })
  assert.equal(body.indexPresent, false)
  assert.deepEqual(body.draftPlan.operations, [
    { op: "bind", node: "n1", target: "padding.top", variable: "v_pad" },
  ])
  assert.match(body.notes[0] ?? "", /CaliperBindings\.ts was not found/)
})

test("写选项不进 scan;--page 缺值报 USAGE", () => {
  assert.throws(
    () => parseArgs(["scan", "--page", "--project", "p1"]),
    (error: unknown) => error instanceof Error && /--page requires a value|scan requires --page/.test(error.message)
  )
})

test("预审 12-02:读取失败报 EXEC_FAILED,不冒充 PAGE_NOT_FOUND / 空库;真空页才 ok", async () => {
  // 页面枚举失败 → EXEC_FAILED
  const failed = fakeDeps([
    pagePayload({ scanError: "page enumeration failed: Framer is offline" }),
  ])
  const failedResult = await execute(["scan", "--page", "/", "--project", "p1"], failed.deps)
  assert.equal(failedResult.exitCode, 1)
  const failedBody = failedResult.body as ErrorBody
  assert.equal(failedBody.code, "EXEC_FAILED")
  assert.match(failedBody.message, /Framer is offline/)

  // 库读取异常 + document 缺失 → EXEC_FAILED,不是空库
  const brokenLibrary = fakeDeps([
    pagePayload({
      codeFileErrors: [{ name: "*", message: "getCodeFiles blew up" }],
      page: { id: "pg", path: "/" },
    }),
  ])
  const libraryResult = await execute(["scan", "--page", "/", "--project", "p1"], brokenLibrary.deps)
  assert.equal(libraryResult.exitCode, 1)
  const libraryBody = libraryResult.body as ErrorBody
  assert.equal(libraryBody.code, "EXEC_FAILED")
  assert.match(libraryBody.message, /CaliperVariables\.ts could not be read/)

  // 真实空页:页在、没有图层 → 正常返回
  const emptyPage = fakeDeps([
    pagePayload({
      document: DOCUMENT,
      index: INDEX,
      page: { id: "pg", path: "/" },
      availablePages: [{ id: "pg", path: "/" }],
    }),
  ])
  const emptyResult = await execute(["scan", "--page", "/", "--project", "p1"], emptyPage.deps)
  assert.equal(emptyResult.exitCode, 0)
  const emptyBody = emptyResult.body as PageScanBody
  assert.equal(emptyBody.ok, true)
  assert.equal(emptyBody.scannedLayers, 0)
  assert.deepEqual(emptyBody.draftPlan, { operations: [] })
})

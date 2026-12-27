/**
 * / —— 绑定传播的结构闸门 + 三条路径的纯逻辑收敛用例。
 *
 * 闸门 A:useCaliper 里所有顶层 `useCallback` 中、
 * 函数体出现 `writeNodeData(` **且**出现 `bindings` 的(写绑定的路径),
 * 必须调用 `applyToPairedGroup(` —— 只堵了 `setBindingScoped` 一条,
 * 预设 / 联动 / 模式切换三条路径漏传,组内同一 property:slot 会绑上不同 variable。
 * 新写路径漏传会在这里红。
 *
 * 闸门形制照 suppressCanvas.test.ts(typescript 包解析 useCaliper.ts,取顶层
 * `const X = useCallback(...)` 的区间)。豁免名单只允许「整页扫描」这一种理由。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import ts from "typescript"

import {
  buildPairingMap,
  pairedNodeIds,
  type NodePairDescriptor,
} from "../core/breakpointOriginalPairing.ts"
import { applyPreset, type Preset } from "../core/presets.ts"
import { replacePropertyBindings } from "../core/modeStash.ts"
import { isVariableBinding, type Binding } from "../core/types.ts"

// 整页扫描路径 —— framesFromCurrentRoot() 天然遍历当前页全部断点下的全部帧,
// 配对组的每个成员都会被独立访问到,再传播就是重复写。
const SWEEPS_WHOLE_PAGE = [
  "unbindVariableOnPage",
  "clearUnresolvedOnPage",
  "clearUnresolvedAllPages",
  "clearAllBindings",
] as const

test("写 bindings 的路径必须走 applyToPairedGroup(结构闸门,AST 扫全部候选)", () => {
  const src = readFileSync(fileURLToPath(new URL("./useCaliper.ts", import.meta.url)), "utf8")
  const sf = ts.createSourceFile("useCaliper.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

  const callbacks: { name: string; body: string }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue
        const init = decl.initializer
        if (
          init &&
          ts.isCallExpression(init) &&
          ts.isIdentifier(init.expression) &&
          init.expression.text === "useCallback"
        ) {
          const fn = init.arguments[0]
          if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
            callbacks.push({
              name: decl.name.text,
              body: src.slice(fn.getStart(sf), fn.getEnd()),
            })
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  // 候选:函数体里出现 writeNodeData( 且出现 bindings 的 —— 写绑定的路径
  const writers = callbacks.filter(
    c => c.body.includes("writeNodeData(") && c.body.includes("bindings")
  )
  assert.ok(
    writers.length >= 4,
    `AST 扫出的写绑定路径数量异常(期望至少 4 条非整页扫描): ${writers.map(w => w.name).join(", ")}`
  )

  // 豁免名单必须是「整页扫描」路径,且必须是真实候选(名单不许空转)
  const writerNames = new Set(writers.map(w => w.name))
  for (const name of SWEEPS_WHOLE_PAGE) {
    assert.ok(
      writerNames.has(name),
      `豁免名单里的 ${name} 不在写 bindings 候选里 —— 名单过时了?`
    )
  }

  for (const { name, body } of writers) {
    if ((SWEEPS_WHOLE_PAGE as readonly string[]).includes(name)) continue
    assert.ok(
      body.includes("applyToPairedGroup("),
      `${name} 写 bindings 但不传播 —— 必须调用 applyToPairedGroup`
    )
  }
})

// ── 三条路径各一个纯逻辑收敛用例 ────────────────────
// 配对映射用 buildPairingMap 造,apply 的输入输出当纯函数测(不需要 Framer 宿主)。
// 三个用例共用的不一致初始态:同一组里 padding:left 绑着三个不同的 variable。

function inconsistentGroup(): { map: Map<string, string[]>; bindings: Record<string, Binding[]> } {
  const map = buildPairingMap([
    { id: "primary", originalId: null, isReplica: false, isBreakpoint: false },
    { id: "tablet", originalId: "primary", isReplica: true, isBreakpoint: false },
    { id: "phone", originalId: "primary", isReplica: true, isBreakpoint: false },
  ])
  const bindings: Record<string, Binding[]> = {
    primary: [{ property: "padding", slot: "left", variable: "varA" }],
    tablet: [{ property: "padding", slot: "left", variable: "varB" }],
    phone: [{ property: "padding", slot: "left", variable: "varC" }],
  }
  return { map, bindings }
}

// 模拟 applyToPairedGroup 的遍历:对「主动节点 + 配对组每个成员」各跑一次 compute
// (processed 去重 —— 多选时主节点和 replica 同时被选中,同一个 peer 不写两遍)
function propagate(
  activeId: string,
  map: Map<string, string[]>,
  bindings: Record<string, Binding[]>,
  compute: (id: string, own: Binding[]) => Binding[]
): void {
  const active: NodePairDescriptor = {
    id: activeId,
    originalId: null,
    isReplica: false,
    isBreakpoint: false,
  }
  const seen = new Set<string>()
  for (const peerId of pairedNodeIds(active, map)) {
    if (seen.has(peerId)) continue
    seen.add(peerId)
    bindings[peerId] = compute(peerId, bindings[peerId])
  }
}

test("usePreset —— 组内不一致,套同一预设后 padding:left 收敛到预设的 variable", () => {
  const { map, bindings } = inconsistentGroup()
  const preset: Preset = {
    id: "preset-card",
    name: "Card",
    bindings: [{ property: "padding", slot: "left", variable: "varA" }],
  }
  propagate("primary", map, bindings, (_id, own) => applyPreset(own, preset))
  // 预设本身就是「每个 slot 绑哪个 variable」的显式清单 —— 每个成员拿到的绑定天然一致
  for (const id of ["primary", "tablet", "phone"]) {
    assert.deepEqual(bindings[id], [{ property: "padding", slot: "left", variable: "varA" }])
  }
})

test("setLinked —— 组内不一致,主动节点的 sourceBinding 铺给整组后收敛", () => {
  const { map, bindings } = inconsistentGroup()
  const property = "padding" as const
  const slots = ["left", "right"] as const
  // sourceBinding 只从主动节点读一次(不许每个 peer 读自己的 source —— 那会各自保留各自的不一致)
  const sourceBinding = bindings.primary.find(b => b.property === property && b.slot === "left")
  if (!sourceBinding || !isVariableBinding(sourceBinding)) {
    throw new Error("test setup: 主动节点必须绑 varA")
  }
  propagate("primary", map, bindings, (_id, own) => {
    const rest = own.filter(b => !(b.property === property && slots.includes(b.slot as typeof slots[number])))
    return [
      ...rest,
      ...slots.map(slot => ({ property, slot, variable: sourceBinding.variable })),
    ]
  })
  for (const id of ["primary", "tablet", "phone"]) {
    assert.deepEqual(bindings[id], [
      { property, slot: "left", variable: "varA" },
      { property, slot: "right", variable: "varA" },
    ])
  }
})

test("setUnifiedMode —— 组内不一致,主动节点的 property 绑定铺给每个 peer 后收敛", () => {
  const { map, bindings } = inconsistentGroup()
  const property = "padding" as const
  // 主动节点按现有逻辑算出最终绑定(无存档 → 保持 data.bindings),
  // 把这份里 property 那几条写进每个 peer(peer 其余 property 原样保留)
  const activePropertyBindings = bindings.primary.filter(b => b.property === property)
  propagate("primary", map, bindings, (id, own) =>
    id === "primary"
      ? own
      : replacePropertyBindings(own, property, activePropertyBindings)
  )
  for (const id of ["primary", "tablet", "phone"]) {
    const left = bindings[id].find(b => b.property === property && b.slot === "left")
    assert.ok(left && isVariableBinding(left), `${id} 的 padding:left 应绑着 variable`)
    assert.equal(left.variable, "varA", `${id} 的 padding:left 应收敛到主动节点的 varA`)
  }
})

// ── 跨断点传播是固定行为,不许再挂开关 ──────

test("跨断点传播是固定行为 —— useCaliper 不许再按偏好取 pairing", () => {
  const src = readFileSync(fileURLToPath(new URL("./useCaliper.ts", import.meta.url)), "utf8")
  assert.ok(!src.includes("readBindAcrossBreakpoints"), "useCaliper 不许再读跨断点开关")
  assert.ok(!/pairing = \w+ \? await/.test(src), "pairing 必须无条件取")
})

test("prefs.ts 不再有 BIND_ACROSS 这个可持久化开关", () => {
  const src = readFileSync(fileURLToPath(new URL("./prefs.ts", import.meta.url)), "utf8")
  assert.ok(!src.includes("BIND_ACROSS"), "prefs.ts 不许再含 BIND_ACROSS(键、读、写三处都要删)")
})

// ── createPresetById 写 presetId 也要整组写 ──────────────────
//
// presetId 是第二份 per-node plugin data(STORAGE_KEYS.nodePreset),同样要服从
// 「配对组内同一份 plugin data 必须整组写」的不变式 —— 但 那条
// AST 闸门只扫 writeNodeData( + bindings,扫不到 writePresetId( 这条独立路径。

test("createPresetById 写 presetId 也必须整组写(AST 结构闸门)", () => {
  const src = readFileSync(fileURLToPath(new URL("./useCaliper.ts", import.meta.url)), "utf8")
  const sf = ts.createSourceFile("useCaliper.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

  const bodies: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.name.text === "createPresetById" &&
          decl.initializer &&
          ts.isCallExpression(decl.initializer) &&
          ts.isIdentifier(decl.initializer.expression) &&
          decl.initializer.expression.text === "useCallback"
        ) {
          const fn = decl.initializer.arguments[0]
          if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
            bodies.push(src.slice(fn.getStart(sf), fn.getEnd()))
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  assert.equal(bodies.length, 1, "应该恰好找到一个 createPresetById 这个 useCallback —— 名字是不是改了?")
  const body = bodies[0]
  assert.ok(
    body.includes("applyToPairedGroup(") && body.includes("writePresetId("),
    "createPresetById 写 presetId 必须整组写"
  )
})

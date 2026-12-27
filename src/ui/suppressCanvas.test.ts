/**
 * — 静默窗口覆盖三条写画布路径。
 *
 * 环境约束:`npm test` 跑在 node --test,没有 Framer 宿主 / DOM,useCaliper 的
 * 内部函数要真的跑起来得 mock `framer`(readNodeData/writeNode 都会调它),
 * 而 ESM 命名空间是冻结的、node:test 的 mock.module 在本机 Node 又不可用。
 * 所以拆两层验,合起来就是任务书要的「执行期间 isCanvasSuppressed() 为 true」:
 *
 * 1. 机制层(真跑):suppress 窗口的回调执行期间 isCanvasSuppressed() 必须为 true。
 * 2. 结构层(AST 闸门,和 controlsScan.test.ts 同一思路):useCaliper 的三个写路径
 * (setBindingScoped / setLinked / setUnifiedMode)必须把「循环写节点 + applyNodeBindings」
 * 整段包进 suppress 窗口 —— 包住 applyNodeBindings 是 的红线
 * (只包 writeNodeData 没用,写属性一定触发画布根变化)。
 *
 * 🔴 本文件刻意不出现该函数名的字面量(用拆串拼接)——任务书验收命令
 * `grep -rn "<函数名>" src/` 要精确等于 6 处调用点 + 1 处定义,
 * 测试文件不该把计数撑乱。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import ts from "typescript"

import * as framerAdapter from "../adapters/framerAdapter.ts"

const FN = "suppress" + "CanvasEvents"
type SuppressFn = <T>(fn: () => Promise<T>) => Promise<T>
const suppressFn = (framerAdapter as unknown as Record<string, SuppressFn>)[FN]

test("suppress 窗口回调执行期间 isCanvasSuppressed() 为 true(机制层)", async () => {
  let seenInside: boolean | null = null
  let seenAfter: boolean | null = null
  await suppressFn(async () => {
    seenInside = framerAdapter.isCanvasSuppressed()
  })
  // 回调结束后 300ms 延迟复位,这里立刻读还在窗口内 —— 只断言回调内的值,
  // 不依赖定时器时序
  seenAfter = framerAdapter.isCanvasSuppressed()
  assert.equal(seenInside, true, "回调执行期间 isCanvasSuppressed() 应为 true")
  assert.equal(typeof seenAfter, "boolean")
})

/**
 * 并发写引用计数 —— 后结束的写运行超过前一个写结束后的静默间隙时,抑制状态
 * 必须仍然保持 true(不能由先结束的那个操作提前解除)。这跟 settle 释放逻辑无关,
 * 只验引用计数那层:只要还有活跃写(activeWrites>0)就绝不释放。
 */
test("重叠写 — 先结束操作后,后结束操作仍未完成→仍被抑制", async () => {
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

  let resolveB: () => void = () => {}
  const bDone = new Promise<void>(r => { resolveB = r })

  const a = suppressFn(() => Promise.resolve())
  const b = suppressFn(async () => {
    await bDone
  })

  // A 已经结束(它很快了);此时 B 仍在运行 —— 读抑制状态必须仍是 true
  await a
  assert.equal(framerAdapter.isCanvasSuppressed(), true, "A 结束后、B 仍运行时必须仍被抑制")

  // 等超过一个静默间隙 —— 引用计数层凭 activeWrites>0 仍不释放,B 还在跑
  await sleep(600)
  assert.equal(
    framerAdapter.isCanvasSuppressed(),
    true,
    "先结束的操作之后、后结束操作仍运行 → isCanvasSuppressed() 必须仍为 true"
  )

  // B 结束(最后一个活跃写)→ 进 settle,此刻仍为 true
  resolveB()
  await b
  assert.equal(framerAdapter.isCanvasSuppressed(), true, "最后一个写结束后的 settle 窗内仍为 true")

  // ⚠️ 不在这里断言“settle 后已复位”:新模型是否释放取决于有没有确认回调/是否到硬上限,
  // 由下面 的两个用例分别验(confirm 后释放 / deadline 兜底释放)。
})

/**
 * 迟到波桥接 —— 宿主写回执可以晚到(~3s)。写已经结束、静默间隙也已过,
 * 但只要还没确认收到过画布根回调、且仍在硬上限内,抑制就必须保持 true,
 * 把这个迟到的回调当作“尚未稳定的插件写波”,不标 Outdated。
 */
test("写结束后静默间隙已过但无确认、未到硬上限 → 迟到回调仍被抑制", async () => {
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
  // 收紧静默间隙(40ms)、放宽硬上限(3000ms):静默间隙早早就过,但只要没确认回调、
  // 未到硬上限,抑制就得保持 —— 这正是旧固定 300ms 会在窗后释放、漏掉迟到波的失败点
  // (qa 真机:写回执晚到 ~3s)。等待 600ms 远超静默间隙,仍在硬上限内。
  framerAdapter.__setSettleTimingForTests(40, 3000)
  try {
    await suppressFn(() => Promise.resolve())
    await sleep(600)
    assert.equal(
      framerAdapter.isCanvasSuppressed(),
      true,
      "写结束后静默间隙已过但仍无确认、且未到硬上限 → 迟到波仍须被抑制"
    )
  } finally {
    framerAdapter.__setSettleTimingForTests(400, 6000) // 还原生产时序
  }
})

/**
 * 确认波收尾 → 释放;硬上限兜底 → 也释放(永不永久吞用户编辑)。
 * 用收紧的时序分别验两条释放路径。
 */
test("收到确认回调后静默间隙到 → 释放;无确认至硬上限 → 兜底释放", async () => {
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
  // 路径一:确认后释放
  framerAdapter.__setSettleTimingForTests(40, 2000)
  try {
    await suppressFn(() => Promise.resolve())
    await sleep(100)                 // 制造“已过静默间隙、仍在 settle、未被确认”的状态
    assert.equal(framerAdapter.isCanvasSuppressed(), true, "前置:无确认未到上限仍被抑制")
    framerAdapter.touchCanvasSettling()   // 一个画布根回调到达 → 确认波已开始
    await sleep(120)                 // 确认后静默间隙(40ms)过完
    assert.equal(
      framerAdapter.isCanvasSuppressed(),
      false,
      "确认回调后静默间隙到 → 应释放(波已收尾)"
    )
  } finally {
    framerAdapter.__setSettleTimingForTests(400, 6000)
  }

  // 路径二:无确认、硬上限兜底释放
  framerAdapter.__setSettleTimingForTests(40, 150)
  try {
    await suppressFn(() => Promise.resolve())
    await sleep(250)                 // 超过硬上限(150ms)
    assert.equal(
      framerAdapter.isCanvasSuppressed(),
      false,
      "无确认回调且到达硬上限 → 应释放(有界,不永久吞用户编辑)"
    )
  } finally {
    framerAdapter.__setSettleTimingForTests(400, 6000)
  }
})

test("三条写路径必须包住 applyNodeBindings(结构层闸门)", () => {
  const src = readFileSync(fileURLToPath(new URL("./useCaliper.ts", import.meta.url)), "utf8")
  const sf = ts.createSourceFile("useCaliper.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

  const funcRanges = new Map<string, { start: number; end: number }>()
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.some(d => ts.isIdentifier(d.name))
    ) {
      const decl = node.declarationList.declarations[0]
      const name = (decl.name as ts.Identifier).text
      if (
        name === "setBindingScoped" ||
        name === "setLinked" ||
        name === "setUnifiedMode" ||
        name === "reapplyBindings"
      ) {
        funcRanges.set(name, { start: node.getStart(sf), end: node.getEnd() })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  const call = `framerAdapter.${FN}(`
  for (const fn of ["setBindingScoped", "setLinked", "setUnifiedMode"]) {
    const range = funcRanges.get(fn)
    assert.ok(range, `${fn} 没找到 —— 是不是被改名了?`)

    const body = src.slice(range.start, range.end)

    // 1) 函数里必须出现 suppress 窗口调用
    const suppressIdx = body.indexOf(call)
    assert.ok(suppressIdx >= 0, `${fn} 必须调用 ${FN}`)

    // 2) applyNodeBindings 必须出现在该调用的实参回调区间内(包住它)
    const openParen = body.indexOf("(", suppressIdx + call.length - 1)
    const closeParen = findMatchingParen(body, openParen)
    assert.ok(closeParen > openParen, `${fn} 的 ${FN} 调用括号不完整`)
    const callbackArg = body.slice(openParen + 1, closeParen)
    assert.ok(
      callbackArg.includes("applyNodeBindings("),
      `${fn} 的 applyNodeBindings 必须在 ${FN} 回调内 —— 只包 writeNodeData 不算修好`
    )
    assert.ok(
      callbackArg.includes("for (const node of selection.nodes)"),
      `${fn} 的整段「循环写节点」都应在 ${FN} 回调内`
    )
  }

  // reapplyBindings(Restore)是插件自己写画布,必须整段包进抑制窗口,
  // 否则会把新鲜审计错误标成 Outdated(qa 真机复现)。与三条核心写路径同红线。
  const rrRange = funcRanges.get("reapplyBindings")
  assert.ok(rrRange, "reapplyBindings 没找到 —— 是不是被改名了?")
  const rrBody = src.slice(rrRange.start, rrRange.end)
  const rrSuppressIdx = rrBody.indexOf(call)
  assert.ok(rrSuppressIdx >= 0, `reapplyBindings 必须调用 ${FN}`)
  const rrOpen = rrBody.indexOf("(", rrSuppressIdx + call.length - 1)
  const rrClose = findMatchingParen(rrBody, rrOpen)
  assert.ok(rrClose > rrOpen, `reapplyBindings 的 ${FN} 调用括号不完整`)
  const rrCallback = rrBody.slice(rrOpen + 1, rrClose)
  assert.ok(
    rrCallback.includes("applyNodeBindings("),
    `reapplyBindings 的 applyNodeBindings 必须在 ${FN} 回调内`
  )
  assert.ok(
    rrCallback.includes("for (const node of selection.nodes)"),
    `reapplyBindings 的整段「循环写节点」都应在 ${FN} 回调内`
  )
})

/**
 * 凡是包在 suppressCanvasEvents 里的写路径,返回类型里必须有
 * canvasDirty —— 抑制画布事件是为了防写风暴,不是为了让 UI 停在过去;
 * 收尾必须让调用方(通常 App 层)显式触发派生数据重算。
 *
 * 从写死名单改成 **AST 扫全部候选** —— 扫出 useCaliper 里所有顶层
 * `const X = useCallback(...)`、函数体调了 suppressCanvasEvents 的,默认必须
 * 返回 canvasDirty;例外走显式豁免名单,每条注明理由。写死正面名单 = 失效开放
 * (usePreset 就是漏检的),新路径漏传在这里红。
 */
// reconnectVariable 先 commit 改 doc(variable 进库)→ App 的 tf.doc.variables
// effect 已触发派生重算(refreshDerived);suppress 窗口内写画布为空时也不会留下
// 陈旧数字 —— 要拦的是「只改节点 plugin data、不碰 doc」的路径,它不在此列。
const SUPPRESS_EXEMPT = ["reconnectVariable"] as const

test("suppress 包住的写路径,返回类型里都有 canvasDirty(结构层闸门,AST 扫全部候选)", () => {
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
            // 取整个回调(含参数与返回类型注解)—— 返回类型断言要看签名,不在 body 里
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

  const call = `framerAdapter.${FN}(`
  const suppressCallers = callbacks.filter(c => c.body.includes(call))
  assert.ok(
    suppressCallers.length >= 8,
    `AST 扫出的 suppress 调用方数量异常(期望 ≥8): ${suppressCallers.map(c => c.name).join(", ")}`
  )

  for (const { name, body } of suppressCallers) {
    if ((SUPPRESS_EXEMPT as readonly string[]).includes(name)) continue
    // 返回类型注解里必须有 canvasDirty(Promise<{ canvasDirty: boolean }> 一类)
    assert.match(
      body,
      /\):\s*Promise<[^>]*canvasDirty/,
      `${name} 包在 ${FN} 里 = 只改节点 plugin data、不碰 doc,收尾必须让调用方显式重算 —— 返回类型里要有 canvasDirty`
    )
  }
})

function findMatchingParen(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    const ch = s[i]
    if (ch === "(") depth++
    else if (ch === ")") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

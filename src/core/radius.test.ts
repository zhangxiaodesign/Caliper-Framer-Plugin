/**
 * 路线图 4a:圆角支持百分比 —— 值模型 / 写画布 / 命名 / 命中显示。
 *
 * 纯函数测试,不碰 framer。CLI 的入口(create / set / bind / export / import)在
 * cli/lib/radius.test.ts。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { expand } from "./cssValue.ts"
import { computeSlotView } from "./slotView.ts"
import { autoVariableName } from "./autoName.ts"
import { computeNodeUpdate } from "./sync.ts"
import { calculateCoverage, type CoverageNode } from "./coverage.ts"
import { numbersToScaleRefs } from "./valueModel.ts"
import {
  RADIUS_SLOTS,
  parseRadiusInput,
  radiusCanvasCorners,
  radiusIndividualBlocked,
  radiusInputParse,
  radiusWriteFor,
  type RadiusTarget,
} from "./radius.ts"
import {
  SCHEMA_VERSION_MAX,
  SCHEMA_VERSION_RADIUS_PERCENT,
  documentHasPercentRadiusValues,
  documentSchema,
  isValueAllowedForCategory,
  type CaliperDocument,
  type DesignVariable,
  type LogicalBreakpoint,
} from "./types.ts"
import { isDesignVariable } from "../storage/validate.ts"
import { parse, serialize } from "../storage/serialize.ts"
import { exportToJson, importFromJson } from "../storage/portable.ts"

const BPS: LogicalBreakpoint[] = [
  { id: "desktop", name: "Desktop", order: 1200, isPrimary: true },
  { id: "tablet", name: "Tablet", order: 810, isPrimary: false },
]

function docOf(variables: DesignVariable[], extra: Partial<CaliperDocument> = {}): CaliperDocument {
  return { schema: 4, breakpoints: BPS, variables, presets: [], ...extra }
}

function allCorners(target: RadiusTarget): Map<string, RadiusTarget> {
  return new Map(RADIUS_SLOTS.map(slot => [slot as string, target]))
}

// ─────────────────────────────────────────────────────────────
// A. 值模型(存储格式)
// ─────────────────────────────────────────────────────────────

test("A:radius 只允许百分比,fr / vh / fit / fill / off 都不是合法圆角", () => {
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, "radius"), true)
  assert.equal(isValueAllowedForCategory({ unit: "fr", value: 1 }, "radius"), false)
  assert.equal(isValueAllowedForCategory({ unit: "vh", value: 100 }, "radius"), false)
  assert.equal(isValueAllowedForCategory("fit", "radius"), false)
  assert.equal(isValueAllowedForCategory("fill", "radius"), false)
  assert.equal(isValueAllowedForCategory("off", "radius"), false)
  // 其它分类不因此放宽
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, "spacing"), false)
  assert.equal(isValueAllowedForCategory({ unit: "fr", value: 1 }, "size"), true)
  // 分类缺失 / 未知照旧放行
  assert.equal(isValueAllowedForCategory({ unit: "%", value: 50 }, undefined), true)
})

test("A:parse / import / 面板共用同一判定 —— 百分比圆角合法,其它单位坏数据", () => {
  const good: DesignVariable = {
    id: "v_radpct",
    name: "radius.50%",
    category: "radius",
    values: { desktop: { unit: "%", value: 50 } },
  }
  assert.equal(isDesignVariable(good), true)
  assert.equal(
    isDesignVariable({ ...good, values: { desktop: { unit: "fr", value: 1 } } }),
    false,
    "parse 入口拒绝 fr 圆角"
  )

  const file = exportToJson(docOf([good]), "2026-11-16T00:00:00.000Z")
  const imported = importFromJson(file)
  assert.equal(imported.error, null)
  assert.deepEqual(imported.doc?.variables[0].values.desktop, { unit: "%", value: 50 })

  const badFile = exportToJson(
    docOf([{ ...good, values: { desktop: { unit: "vh", value: 100 } } as never }]),
    "2026-11-16T00:00:00.000Z"
  )
  const badImport = importFromJson(badFile)
  assert.notEqual(badImport.error, null, "import 入口不静默接受 vh 圆角")
})

test("A:schema —— 有 % 圆角写 7,纯 px 圆角仍是 4 且读写逐字节不变", () => {
  const px = docOf([
    { id: "v_px001", name: "radius.12", category: "radius", values: { desktop: 12 } },
  ])
  assert.equal(documentSchema(px), 4)
  const pxText = serialize(px)
  assert.match(pxText, /"schema":4/)
  assert.equal(serialize(parse(pxText).doc), pxText, "没有新形状时读回再写逐字节相同")

  const pct = docOf([
    { id: "v_pct001", name: "radius.50%", category: "radius", values: { desktop: { unit: "%", value: 50 } } },
  ])
  assert.equal(documentSchema(pct), 7)
  const pctText = serialize(pct)
  assert.match(pctText, /"schema":7/)
  const back = parse(pctText)
  assert.equal(back.status, "ok")
  assert.deepEqual(back.doc.variables[0].values.desktop, { unit: "%", value: 50 })
})

test("A:schema 7 高于上一版的 MAX 6 —— 旧版读到它是 newer-schema 只读,不是判坏清空", () => {
  const pct = docOf([
    { id: "v_pct001", name: "radius.50%", category: "radius", values: { desktop: { unit: "%", value: 50 } } },
  ])
  const text = serialize(pct)
  const written = Number(/"schema":(\d+)/.exec(text)?.[1])
  assert.equal(SCHEMA_VERSION_RADIUS_PERCENT, 7)
  // 最高可读版本由最新一档决定(现在是 8:算式);这条只说明 7 不再是最新版
  assert.ok(SCHEMA_VERSION_MAX >= SCHEMA_VERSION_RADIUS_PERCENT)
  assert.equal(written, 7, "% 圆角库写成 schema 7")
  // 上一版(HEAD)能认的最高版本是 6,它的 parse 只做 `schema > MAX` 比较,
  // 命中就 newer-schema(硬只读、跳过值校验)。真实旧构建实测输出见 REPORT.md。
  assert.ok(written > 6, "必须高于上一版的 MAX 6 才会被旧版当成更新")
})

test("A:% 圆角判定是显式的 —— 只看 radius 分类的百分比值,不靠 size 检测顺带命中", () => {
  const sizePct = docOf([
    { id: "v_size01", name: "size.50%", category: "size", values: { desktop: { unit: "%", value: 50 } } },
  ])
  assert.equal(documentHasPercentRadiusValues(sizePct), false, "size 的 % 不算圆角")
  const radiusPct = docOf([
    { id: "v_pct001", name: "radius.50%", category: "radius", values: { tablet: { unit: "%", value: 50 } } },
  ])
  assert.equal(documentHasPercentRadiusValues(radiusPct), true)
})

// ─────────────────────────────────────────────────────────────
// B. 写画布
// ─────────────────────────────────────────────────────────────

test("B:四角全是 px → 照旧按分量写", () => {
  const decision = radiusWriteFor("0px", allCorners({ kind: "px", value: 12 }))
  assert.deepEqual(decision, { kind: "write", value: "12px", changed: true })
})

test("B:四角都是同一个 % → 写整体 \"50%\"(读回四角都 50%)", () => {
  const decision = radiusWriteFor("0px", allCorners({ kind: "percent", value: 50 }))
  assert.deepEqual(decision, { kind: "write", value: "50%", changed: true })
  assert.deepEqual(expand("borderRadius", "50%"), ["50%", "50%", "50%", "50%"])
  assert.deepEqual(
    radiusCanvasCorners("50%").map(target => target.kind === "percent" && target.value),
    [50, 50, 50, 50]
  )
  // 已经是目标值 → 内容不变(changed=false;调用方仍要显式写一次,见 core/sync.ts)
  assert.deepEqual(radiusWriteFor("50%", allCorners({ kind: "percent", value: 50 })), {
    kind: "write",
    value: "50%",
    changed: false,
  })
})

test("B:只绑一个角到 % → 这个断点不写,点名跳过", () => {
  const decision = radiusWriteFor("0px", new Map([["topLeft", { kind: "percent", value: 50 }]]))
  assert.deepEqual(decision, { kind: "skip", code: "radius.percentNeedsAllCorners" })
})

test("B:% 与 px 混合 → 跳过", () => {
  const decision = radiusWriteFor(
    "0px",
    new Map([
      ["topLeft", { kind: "percent", value: 50 }],
      ["topRight", { kind: "px", value: 12 }],
    ])
  )
  assert.deepEqual(decision, { kind: "skip", code: "radius.percentNeedsAllCorners" })
})

test("B:画布已经是别的 % 时改一个角到 px → 也跳过(四角不全相同)", () => {
  const decision = radiusWriteFor("50%", new Map([["topLeft", { kind: "px", value: 12 }]]))
  assert.deepEqual(decision, { kind: "skip", code: "radius.percentNeedsAllCorners" })
})

test("B:computeNodeUpdate —— 四角绑百分比 variable 写整体;只绑一角记 radiusSkipped", () => {
  const pctDoc = docOf([
    {
      id: "v_pct001",
      name: "radius.50%",
      category: "radius",
      values: { desktop: { unit: "%", value: 50 }, tablet: 12 },
    },
  ])
  const resolves = (id: string) => {
    const variable = pctDoc.variables.find(candidate => candidate.id === id)
    return variable ? { kind: "length" as const, value: 50, unit: "%" as const, breakpointId: "desktop" } : undefined
  }
  const all = RADIUS_SLOTS.map(slot => ({ property: "borderRadius" as const, slot, variable: "v_pct001" }))
  const full = computeNodeUpdate(all, { borderRadius: "16px" }, () => null, undefined, undefined, resolves)
  assert.equal(full.update.borderRadius, "50%")
  assert.equal(full.radiusSkipped.length, 0)

  const one = computeNodeUpdate(
    [all[0]],
    { borderRadius: "16px" },
    () => null,
    undefined,
    undefined,
    resolves
  )
  assert.equal(one.update.borderRadius, undefined, "只绑一角不写画布")
  assert.equal(one.radiusSkipped[0]?.code, "radius.percentNeedsAllCorners")

  // 四角一个都解析不出 → update 为空 + 4 条 unresolved(改前行为),不写当前值
  const gone = RADIUS_SLOTS.map(slot => ({
    property: "borderRadius" as const,
    slot,
    variable: "v_gone",
  }))
  const empty = computeNodeUpdate(gone, { borderRadius: "12px" }, () => null, undefined, undefined, () => null)
  assert.deepEqual(empty.update, {}, "没有可写的值就不返回 attribute")
  assert.equal(empty.unresolved.length, 4)
  assert.equal(empty.radiusSkipped.length, 0)
})

// ─────────────────────────────────────────────────────────────
// C. 命名 / 刻度 / 偏离 / 覆盖率
// ─────────────────────────────────────────────────────────────

test("C:自动命名保留单位,格式和尺寸线一致", () => {
  assert.equal(
    autoVariableName(
      { category: "radius", values: { desktop: { unit: "%", value: 50 }, tablet: 12 } },
      BPS
    ),
    "radius.50%-12"
  )
})

test("C:刻度只作用于 px —— % 原样保留并列 not-px", () => {
  const result = numbersToScaleRefs(
    docOf(
      [
        {
          id: "v_pct001",
          name: "radius.50%",
          category: "radius",
          values: { desktop: { unit: "%", value: 50 }, tablet: 8 },
        },
      ],
      { scale: { base: 4 } }
    )
  )
  assert.deepEqual(result.doc.variables[0].values.desktop, { unit: "%", value: 50 })
  assert.equal(result.skipped[0]?.reason, "not-px")
  assert.deepEqual(result.doc.variables[0].values.tablet, { ref: "scale", step: 2 })
})

test("C:% 值不参与偏离判定(读不出 px 就不标 modified)", () => {
  const view = computeSlotView(
    [
      {
        values: { borderRadius: "50%" },
        bindings: [{ property: "borderRadius", slot: "topLeft", variable: "v_pct001" }],
      },
    ],
    "borderRadius",
    "topLeft",
    () => 50
  )
  assert.equal(view.drifted, false)
})

test("C:覆盖率把 % 圆角当成已绑定的完整槽位", () => {
  const pctDoc = docOf([
    {
      id: "v_pct001",
      name: "radius.50%",
      category: "radius",
      values: { desktop: { unit: "%", value: 50 } },
    },
  ])
  const node: CoverageNode = {
    id: "n_desktop",
    originalId: null,
    isReplica: false,
    isBreakpoint: false,
    hasLayout: true,
    breakpointId: "desktop",
    breakpointName: "Desktop",
    values: { borderRadius: "50%" },
    bindings: RADIUS_SLOTS.map(slot => ({ property: "borderRadius" as const, slot, variable: "v_pct001" })),
  }
  const coverage = calculateCoverage([node], ["desktop"], pctDoc)
  assert.equal(coverage.total, 1)
  assert.equal(coverage.bound, 1)
  assert.equal(coverage.slots.total, 4)
  assert.equal(coverage.slots.bound, 4)
})

test("C:覆盖率 —— 四角都能解析但写不出来的混合百分比不算完整", () => {
  const doc = docOf([
    {
      id: "v_pct001",
      name: "radius.50%",
      category: "radius",
      values: { desktop: { unit: "%", value: 50 } },
    },
    { id: "v_px001", name: "radius.12", category: "radius", values: { desktop: 12 } },
  ])
  const node: CoverageNode = {
    id: "n_desktop",
    originalId: null,
    isReplica: false,
    isBreakpoint: false,
    hasLayout: true,
    breakpointId: "desktop",
    breakpointName: "Desktop",
    values: { borderRadius: "50% 12px 12px 12px" },
    bindings: [
      { property: "borderRadius", slot: "topLeft", variable: "v_pct001" },
      { property: "borderRadius", slot: "topRight", variable: "v_px001" },
      { property: "borderRadius", slot: "bottomRight", variable: "v_px001" },
      { property: "borderRadius", slot: "bottomLeft", variable: "v_px001" },
    ],
  }
  const coverage = calculateCoverage([node], ["desktop"], doc)
  assert.equal(coverage.total, 1)
  assert.equal(coverage.bound, 0, "写不出整体形状 → 不算完整")
  assert.ok(
    coverage.issues.some(issue => issue.reason === "radius.percentNeedsAllCorners"),
    "要给出 issue,不能静默算完整"
  )
})

// ─────────────────────────────────────────────────────────────
// D. 面板输入(统一模式可写 %,分别模式的角格拒绝)
// ─────────────────────────────────────────────────────────────

test("D:圆角输入解析 —— 50% / 24 / 24px,其它不认", () => {
  assert.deepEqual(parseRadiusInput("50%"), { kind: "percent", value: 50 })
  assert.deepEqual(parseRadiusInput("24"), { kind: "px", value: 24 })
  assert.deepEqual(parseRadiusInput("24px"), { kind: "px", value: 24 })
  assert.equal(parseRadiusInput("auto"), null)
  assert.equal(parseRadiusInput(""), null)
})

test("D:统一格接受 %;分别模式的角格给输入错误", () => {
  assert.equal(radiusInputParse("50%", true).kind, "ok")
  assert.equal(radiusInputParse("50%", false).kind, "percent-needs-whole")
  assert.equal(radiusInputParse("12", false).kind, "ok")
  assert.equal(radiusInputParse("nope", true).kind, "invalid")
})

test("D:统一 → 分别 —— 整体百分比被拒绝(不能拆成四角分写)", () => {
  assert.equal(radiusIndividualBlocked("50%"), true, "整体 50% 展开就是四角 50%")
  assert.equal(radiusIndividualBlocked("50% 12px 12px 12px"), true, "四角里还有 % 就不行")
  assert.equal(radiusIndividualBlocked("12px"), false)
  assert.equal(radiusIndividualBlocked("12px 12px 12px 16px"), false)
  assert.equal(radiusIndividualBlocked(null), false)
})

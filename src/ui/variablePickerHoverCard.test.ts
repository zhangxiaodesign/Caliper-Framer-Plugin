/**
 * Variable picker「anchored interactive hover card」的确定性覆盖。
 *
 * 纯几何 / 宽度契约 / dynamic menu-aim triangle(variableDetailCard.ts)直接跑函数;
 * React 接线与「不复制第二套断点语义」用静态闸门钉住 —— 不依赖 Framer 宿主。
 *
 * 覆盖任务书要求的:
 * - 卡片宽度 < picker 宽度,默认约 65–75%;
 * - placement 后左侧保留最小 variable-name browsing lane;
 * - triangle 起点必须是真实 pointer 离开 active row 的位置;
 * - 左/中/右三个 origin 形状不同,且都能保护各自到卡片的合理路径;
 * - 垂直移向相邻 sibling row 很快离开 triangle 并立即切换;
 * - 斜向 card 移动短暂经过 sibling 几何区域仍保持 active;
 * - 越接近 card,前方剩余 triangle 自然收窄;
 * - right/left/top/bottom 各用对应最近边;
 * - card reposition 后旧 triangle 不再生效;
 * - 窄视口 / 8、16 档布局有界,卡片内部滚动;
 * - 断点详情与写入语义复用 BreakpointDetailBar,而不是复制一套。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import {
  BROWSING_LANE_MIN,
  browsingLaneWidth,
  buildSafeTriangle,
  CARD_GAP,
  CARD_MARGIN,
  CLOSE_DELAY_MS,
  distanceToCardEdge,
  isApproachingCard,
  placeCard,
  pointInTriangle,
  pushTrailPoint,
  resolveCardWidth,
  resolveRowHover,
  safeTriangleEdge,
  shouldProtect,
  TRAJECTORY_LIMIT,
  TRIANGLE_LIFETIME_MS,
  triangleArea,
  variableRowClass,
  type Point,
  type Rect,
  type SafeTriangle,
  type TrailPoint,
} from "./variableDetailCard.ts"

const read = (relative: string) =>
  readFileSync(new URL(`./${relative}`, import.meta.url), "utf8")

const list = read("VariablePickerList.tsx")
const breakpointValues = read("breakpointValues.tsx")
const slotCell = read("SlotCell.tsx")
const presetEditor = read("PresetEditor.tsx")
const panel = read("CaliperPanel.tsx")
const css = read("../App.css")

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? ""
}

/** 标准 picker:240px 宽,行 22px 高;宽视口下卡片完全落在 picker 右侧之外。 */
const PICKER: Rect = { left: 30, top: 100, right: 270, bottom: 500 }
const ROW: Rect = { left: 35, top: 200, right: 265, bottom: 222 }
const WIDE = { width: 800, height: 600 }
const NARROW = { width: 300, height: 600 }
/** 宽视口右置卡片几何(placeCard 实测结果)。 */
const CARD: Rect = { left: 276, top: 200, right: 444, bottom: 380 }
const NEAR_EDGE: readonly [Point, Point] = [
  { x: 276, y: 200 },
  { x: 276, y: 380 },
]

/** 用索引当时间戳构造轨迹(纯测试用,只要求与 startedAt / now 同钟)。 */
function trailOf(points: Point[], stepMs = 40): TrailPoint[] {
  return points.map((point, i) => ({ point, t: i * stepMs }))
}

/** 从行左缘斜向卡片近边中点的路径,距离持续缩小。 */
const DIAGONAL: Point[] = [
  { x: 40, y: 211 },
  { x: 99, y: 230.75 },
  { x: 158, y: 250.5 },
  { x: 217, y: 270.25 },
]
/** 同在 triangle 内,但纯纵向浏览 —— 到卡片近边的距离不变。 */
const VERTICAL: Point[] = [
  { x: 210, y: 235 },
  { x: 210, y: 255 },
  { x: 210, y: 275 },
]
/** 先靠近又退回 —— 末点不在最近点上。 */
const BACKOFF: Point[] = [
  { x: 40, y: 211 },
  { x: 99, y: 230.75 },
  { x: 60, y: 220 },
]

// ── 纯逻辑:宽度契约 ─────────────────────────────────────────

test("width 契约:标准 picker 下卡片为 65–75%,且始终窄于 picker", () => {
  for (const pickerWidth of [240, 220, 188, 160]) {
    const picker = { left: 30, top: 100, right: 30 + pickerWidth, bottom: 500 }
    const width = resolveCardWidth({ picker, viewport: WIDE })
    assert.ok(width < pickerWidth, `picker ${pickerWidth} → card ${width} 必须窄于 picker`)
    const ratio = width / pickerWidth
    assert.ok(
      ratio >= 0.65 && ratio <= 0.75,
      `picker ${pickerWidth} → card ${width}(比例 ${ratio.toFixed(3)})必须落在 65–75%`
    )
  }
  // 极窄 picker 只要求「窄于 picker」(min 宽度优先保证可用)
  for (const pickerWidth of [140, 130]) {
    const picker = { left: 30, top: 100, right: 30 + pickerWidth, bottom: 500 }
    assert.ok(resolveCardWidth({ picker, viewport: WIDE }) < pickerWidth)
  }
})

test("browsing lane 宽度:比例 + 下限,且不超过 picker", () => {
  assert.equal(browsingLaneWidth({ left: 0, top: 0, right: 240, bottom: 300 }), 96)
  assert.equal(browsingLaneWidth({ left: 0, top: 0, right: 188, bottom: 300 }), 88)
  assert.equal(browsingLaneWidth({ left: 0, top: 0, right: 100, bottom: 300 }), 88)
  assert.ok(browsingLaneWidth({ left: 0, top: 0, right: 60, bottom: 300 }) <= 60)
})

// ── 纯逻辑:落位 ─────────────────────────────────────────────

test("宽视口落位:优先完全放在 picker 右侧之外,整条名字列可见", () => {
  const width = resolveCardWidth({ picker: PICKER, viewport: WIDE })
  const box = placeCard({ anchor: ROW, picker: PICKER, width, height: 180, viewport: WIDE })

  assert.equal(box.side, "right")
  assert.equal(box.left, PICKER.right + CARD_GAP)
  assert.ok(box.left - PICKER.left >= BROWSING_LANE_MIN, "名字列 lane 完整露出")
  assert.ok(box.rect.right <= WIDE.width - CARD_MARGIN)
  assert.ok(box.width < PICKER.right - PICKER.left)
  assert.deepEqual(box.rect, CARD, "本文件其余 geometric 用例以这个落位为准")
})

test("窄视口落位:叠在 picker 右半,左侧保留 browsing lane,不盖住名字列", () => {
  const width = resolveCardWidth({ picker: PICKER, viewport: NARROW })
  assert.equal(width, 168, "300px 视口仍给到 70% 契约宽度")
  const box = placeCard({ anchor: ROW, picker: PICKER, width, height: 180, viewport: NARROW })

  assert.equal(box.side, "right")
  assert.equal(box.width, 168)
  assert.ok(box.width < PICKER.right - PICKER.left, "卡片必须窄于主列表")
  const lane = box.left - PICKER.left
  assert.ok(lane >= BROWSING_LANE_MIN, `左侧 lane ${lane} 必须 >= ${BROWSING_LANE_MIN}`)
  assert.ok(box.rect.right <= NARROW.width - CARD_MARGIN)
})

test("picker 靠右时翻到 picker 左侧之外,仍然不遮名字列", () => {
  const picker = { left: 500, top: 100, right: 740, bottom: 500 }
  const anchor = { left: 505, top: 200, right: 735, bottom: 222 }
  const width = resolveCardWidth({ picker, viewport: WIDE })
  const box = placeCard({ anchor, picker, width, height: 180, viewport: WIDE })

  assert.equal(box.side, "left")
  assert.ok(box.rect.right <= picker.left - CARD_GAP)
  assert.ok(box.width < picker.right - picker.left)
})

test("16 档高卡片在矮视口被有界收缩,不溢出也不撑高弹层", () => {
  const viewport = { width: 300, height: 320 }
  const picker = { left: 30, top: 20, right: 270, bottom: 300 }
  const anchor = { left: 35, top: 120, right: 265, bottom: 142 }
  const width = resolveCardWidth({ picker, viewport })
  const box = placeCard({ anchor, picker, width, height: 520, viewport })

  assert.ok(box.rect.top >= CARD_MARGIN)
  assert.ok(box.rect.bottom <= viewport.height - CARD_MARGIN)
  assert.ok(box.maxHeight <= viewport.height - CARD_MARGIN * 2)
})

test("极窄视口:侧边与 lane 都放不下时退回上/下放置,卡片仍不越界", () => {
  const viewport = { width: 120, height: 200 }
  const picker = { left: 6, top: 20, right: 114, bottom: 180 }
  const anchor = { left: 10, top: 80, right: 110, bottom: 102 }
  const width = resolveCardWidth({ picker, viewport })
  const box = placeCard({ anchor, picker, width, height: 100, viewport })

  assert.ok(
    box.side === "below" || box.side === "above" || box.side === "overlay",
    `期望竖向 fallback,实际 ${box.side}`
  )
  assert.ok(box.rect.left >= CARD_MARGIN)
  assert.ok(box.rect.right <= viewport.width - CARD_MARGIN)
  assert.ok(box.rect.bottom <= viewport.height - CARD_MARGIN)
})

// ── 纯逻辑:safe triangle(menu-aim) ─────────────────────────

test("triangle 边:right/left/below/above 各自使用面向 active row 的最近边", () => {
  assert.deepEqual(safeTriangleEdge(CARD, "right"), NEAR_EDGE)
  assert.deepEqual(safeTriangleEdge(CARD, "left"), [
    { x: CARD.right, y: CARD.top },
    { x: CARD.right, y: CARD.bottom },
  ])
  assert.deepEqual(safeTriangleEdge(CARD, "below"), [
    { x: CARD.left, y: CARD.top },
    { x: CARD.right, y: CARD.top },
  ])
  assert.deepEqual(safeTriangleEdge(CARD, "above"), [
    { x: CARD.left, y: CARD.bottom },
    { x: CARD.right, y: CARD.bottom },
  ])
  // overlay 没有固定朝向 → 取 origin 最近的一条边
  assert.deepEqual(safeTriangleEdge(CARD, "overlay", { x: 262, y: 290 }), NEAR_EDGE)
  assert.deepEqual(safeTriangleEdge(CARD, "overlay", { x: 360, y: 150 }), [
    { x: CARD.left, y: CARD.top },
    { x: CARD.right, y: CARD.top },
  ])
  assert.deepEqual(safeTriangleEdge(CARD, "overlay", { x: 470, y: 290 }), [
    { x: CARD.right, y: CARD.top },
    { x: CARD.right, y: CARD.bottom },
  ])
  assert.deepEqual(safeTriangleEdge(CARD, "overlay", { x: 360, y: 430 }), [
    { x: CARD.left, y: CARD.bottom },
    { x: CARD.right, y: CARD.bottom },
  ])
})

test("triangle 形状由真实 origin 决定:左/中/右三个 origin 形状不同", () => {
  const origins: Point[] = [
    { x: 40, y: 211 }, // 行左边缘
    { x: 150, y: 211 }, // 行中央
    { x: 260, y: 211 }, // 行右边缘
  ]
  const triangles = origins.map(o => buildSafeTriangle(o, CARD, "right"))

  // apex 就是各自的真实 origin,不是行中心 / 行边缘的固定点
  triangles.forEach((t, i) => assert.deepEqual(t.origin, origins[i]))
  // 同一个 probe 点在左-origin 三角形内,在中/右-origin 三角形外 —— 形状确实不同
  const probe = { x: 100, y: 250 }
  assert.equal(pointInTriangle(probe, triangles[0]), true)
  assert.equal(pointInTriangle(probe, triangles[1]), false)
  assert.equal(pointInTriangle(probe, triangles[2]), false)
})

test("三个 origin 各自到 card 的直线路径都被自己的 triangle 保护", () => {
  const target = { x: 276, y: 290 } // 卡片近边中点
  for (const origin of [
    { x: 40, y: 211 },
    { x: 150, y: 211 },
    { x: 260, y: 211 },
  ]) {
    const triangle = buildSafeTriangle(origin, CARD, "right")
    for (const t of [0.25, 0.5, 0.75]) {
      const p = {
        x: origin.x + (target.x - origin.x) * t,
        y: origin.y + (target.y - origin.y) * t,
      }
      assert.equal(
        pointInTriangle(p, triangle),
        true,
        `origin ${origin.x} → card 的路径在 t=${t} 处必须在 triangle 内`
      )
    }
  }
})

test("垂直移向相邻 sibling row:很快离开 triangle 并立即切换", () => {
  const origin = { x: 150, y: 211 }
  const triangle = buildSafeTriangle(origin, CARD, "right")

  // apex 附近三角形最窄 —— 纵向 6px 就已经出界(不靠扩大 delay)
  for (const dy of [6, 12, 20]) {
    const p = { x: origin.x, y: origin.y + dy }
    assert.equal(pointInTriangle(p, triangle), false, `纵向 ${dy}px 应已离开 triangle`)
  }
  assert.equal(
    resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: false }),
    "sibling",
    "离开 triangle 立即切换,不等延迟"
  )
})

test("trajectory 基础:到卡片近边距离 / 净进展判定", () => {
  assert.equal(distanceToCardEdge({ x: 100, y: 290 }, NEAR_EDGE), 176, "正对近边 → 水平距离")
  assert.equal(
    distanceToCardEdge({ x: 300, y: 100 }, NEAR_EDGE),
    Math.hypot(24, 100),
    "超出近边端点 → 算到端点的距离"
  )

  assert.equal(isApproachingCard([], NEAR_EDGE), false, "没有样本不保护")
  assert.equal(isApproachingCard(trailOf([DIAGONAL[0]]), NEAR_EDGE), false, "单样本不保护")
  assert.equal(isApproachingCard(trailOf(DIAGONAL), NEAR_EDGE), true, "斜向且持续缩距 → 靠近")
  assert.equal(isApproachingCard(trailOf(VERTICAL), NEAR_EDGE), false, "纵向浏览距离不变 → 不靠近")
  assert.equal(isApproachingCard(trailOf(BACKOFF), NEAR_EDGE), false, "退回 → 不靠近")
})

test("斜向 card 且距离持续缩小 → 保持 active", () => {
  const triangle = buildSafeTriangle(DIAGONAL[0], CARD, "right")
  const pointer = DIAGONAL[DIAGONAL.length - 1]
  const trail = trailOf(DIAGONAL)

  assert.equal(pointInTriangle(pointer, triangle), true)
  assert.equal(
    shouldProtect({ pointer, triangle, trail, startedAt: 0, now: 160 }),
    true,
    "triangle + 持续靠近 + 未超 lifetime → 保护"
  )
  assert.equal(resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: true }), "parent")
})

test("斜向 card 移动经过 sibling 几何区域仍保持 active", () => {
  const triangle = buildSafeTriangle(DIAGONAL[0], CARD, "right")
  // 活动行的下一行 y ∈ [224, 246];斜向路径中段正好穿过它
  const siblingRow: Rect = { left: 35, top: 224, right: 265, bottom: 246 }
  const pointer = { x: 99, y: 230.75 }
  assert.ok(
    pointer.y >= siblingRow.top && pointer.y <= siblingRow.bottom,
    "probe 必须落在 sibling 行几何内"
  )
  assert.equal(pointInTriangle(pointer, triangle), true)

  const trail = trailOf([DIAGONAL[0], pointer])
  assert.equal(shouldProtect({ pointer, triangle, trail, startedAt: 0, now: 80 }), true)
  assert.equal(
    resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: true }),
    "parent",
    "斜穿 sibling 几何区域不抢卡片"
  )
})

test("在 triangle 内但转为纵向移动 / 距离不再减小 → 相邻第一行立即切换", () => {
  const triangle = buildSafeTriangle({ x: 150, y: 211 }, CARD, "right")
  const pointer = VERTICAL[VERTICAL.length - 1]

  assert.equal(pointInTriangle(pointer, triangle), true, "pointer 仍在 triangle 内")
  assert.equal(
    shouldProtect({ pointer, triangle, trail: trailOf(VERTICAL), startedAt: 0, now: 200 }),
    false,
    "轨迹不再朝卡片靠近 → 不再保护,即使还在 triangle 内"
  )
  assert.equal(
    resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: false }),
    "sibling",
    "当前 sibling row 立即接管,不延迟"
  )
})

test("先靠近再转纵向:旧接近样本被时间窗口裁掉后按纵向处理", () => {
  // 真实序列:先斜向靠近,再原地转纵向;轨迹窗口只留最近 120ms
  let trail: TrailPoint[] = []
  for (const sample of [
    { point: { x: 40, y: 211 }, t: 0 },
    { point: { x: 99, y: 230.75 }, t: 150 },
    { point: { x: 210, y: 235 }, t: 300 },
    { point: { x: 210, y: 255 }, t: 380 },
    { point: { x: 210, y: 275 }, t: 460 },
  ]) {
    trail = pushTrailPoint(trail, sample)
  }
  const triangle = buildSafeTriangle({ x: 40, y: 211 }, CARD, "right")
  const pointer = { x: 210, y: 275 }
  assert.equal(pointInTriangle(pointer, triangle), true)
  assert.equal(
    shouldProtect({ pointer, triangle, trail, startedAt: 200, now: 460 }),
    false,
    "窗口内只剩纵向样本 → 立即交给 sibling"
  )
})

test("pointer 徘徊在旧 triangle 内超过 lifetime → sibling 可切换", () => {
  const triangle = buildSafeTriangle(DIAGONAL[0], CARD, "right")
  const pointer = DIAGONAL[DIAGONAL.length - 1]
  const trail = trailOf(DIAGONAL)

  assert.equal(
    shouldProtect({ pointer, triangle, trail, startedAt: 1000, now: 1000 + TRIANGLE_LIFETIME_MS }),
    true,
    "lifetime 边界内仍保护"
  )
  assert.equal(
    shouldProtect({ pointer, triangle, trail, startedAt: 1000, now: 1000 + TRIANGLE_LIFETIME_MS + 1 }),
    false,
    "超时后 stale protection 失效"
  )
  assert.equal(
    resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: false }),
    "sibling",
    "超时只让 sibling 正常切换,不引入 delayed hover"
  )
})

test("正常快速 row→card 路径不因 lifetime / progress gate 回归", () => {
  // 真实节奏:0/60/130/200ms,持续斜向靠近;轨迹窗口只留最近 120ms
  let trail: TrailPoint[] = []
  for (const sample of [
    { point: DIAGONAL[0], t: 0 },
    { point: DIAGONAL[1], t: 60 },
    { point: DIAGONAL[2], t: 130 },
    { point: DIAGONAL[3], t: 200 },
  ]) {
    trail = pushTrailPoint(trail, sample)
  }
  const triangle = buildSafeTriangle(DIAGONAL[0], CARD, "right")
  const pointer = DIAGONAL[3]

  assert.equal(
    shouldProtect({ pointer, triangle, trail, startedAt: 0, now: 200 }),
    true,
    "快速路径必须仍然受保护"
  )
  assert.equal(resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: true }), "parent")
})

test("轨迹窗口:按时间裁剪 + 数量上限", () => {
  let trail = pushTrailPoint([], { point: { x: 0, y: 0 }, t: 0 })
  trail = pushTrailPoint(trail, { point: { x: 1, y: 0 }, t: 50 })
  assert.equal(trail.length, 2)
  trail = pushTrailPoint(trail, { point: { x: 2, y: 0 }, t: 130 })
  assert.deepEqual(trail.map(s => s.t), [50, 130], "窗口外的旧样本必须被裁掉")

  let long: TrailPoint[] = []
  for (let i = 0; i < 40; i++) {
    long = pushTrailPoint(long, { point: { x: i, y: 0 }, t: i * 5 })
  }
  assert.ok(long.length <= TRAJECTORY_LIMIT, "样本数必须有上限")
  assert.equal(long[long.length - 1].t, 195)
})

test("越接近 card,前方剩余 triangle 自然收窄(面积单调减小)", () => {
  const origin = { x: 40, y: 211 }
  const target = { x: 276, y: 290 }
  const triangle = buildSafeTriangle(origin, CARD, "right")

  const remainingAreas = [0.25, 0.5, 0.75].map(t => {
    const p = {
      x: origin.x + (target.x - origin.x) * t,
      y: origin.y + (target.y - origin.y) * t,
    }
    assert.equal(pointInTriangle(p, triangle), true, "剩余 triangle 的顶点仍在原 triangle 内")
    return triangleArea({ origin: p, edge: triangle.edge })
  })

  assert.ok(
    remainingAreas[0] > remainingAreas[1] && remainingAreas[1] > remainingAreas[2],
    `剩余面积必须单调收窄,实际 ${remainingAreas.join(" > ")}`
  )
})

test("card reposition 后旧 triangle 不再生效,新 triangle 用新边", () => {
  const origin = { x: 40, y: 211 }
  const oldTriangle = buildSafeTriangle(origin, CARD, "right")
  const moved: Rect = { left: 276, top: 260, right: 444, bottom: 440 }
  const newTriangle = buildSafeTriangle(origin, moved, "right")

  const stalePoint = { x: 200, y: 205 }
  assert.equal(pointInTriangle(stalePoint, oldTriangle), true, "旧 triangle 曾保护这个点")
  assert.equal(pointInTriangle(stalePoint, newTriangle), false, "reposition 后旧保护失效")

  const trail = trailOf([origin, stalePoint])
  assert.equal(
    shouldProtect({ pointer: stalePoint, triangle: oldTriangle, trail, startedAt: 0, now: 100 }),
    true
  )
  assert.equal(
    shouldProtect({ pointer: stalePoint, triangle: newTriangle, trail, startedAt: 0, now: 100 }),
    false,
    "几何换了以后同一个点不再受保护"
  )
  assert.equal(resolveRowHover({ activeId: "parent", hoveredId: "sibling", protect: false }), "sibling")

  // 新卡片的进入路径仍受新 triangle 保护
  const onNewPath = { x: 158, y: 280.5 }
  assert.equal(pointInTriangle(onNewPath, newTriangle), true)
  assert.equal(
    shouldProtect({
      pointer: onNewPath,
      triangle: newTriangle,
      trail: trailOf([origin, onNewPath]),
      startedAt: 0,
      now: 160,
    }),
    true
  )
})

test("resolveRowHover 状态机:同行走/空 active/protect 缺省都按预期", () => {
  assert.equal(resolveRowHover({ activeId: "a", hoveredId: "a", protect: false }), "a")
  assert.equal(resolveRowHover({ activeId: null, hoveredId: "b", protect: false }), "b")
  assert.equal(resolveRowHover({ activeId: "a", hoveredId: "b", protect: true }), "a")
  assert.equal(resolveRowHover({ activeId: "a", hoveredId: "b", protect: false }), "b")

  // 退化 triangle(面积为 0)不许吞掉 sibling hover
  const degenerate: SafeTriangle = { origin: { x: 276, y: 200 }, edge: NEAR_EDGE }
  assert.equal(triangleArea(degenerate), 0)
  assert.equal(pointInTriangle({ x: 150, y: 211 }, degenerate), false)
})

// ── 纯逻辑:active row 视觉状态 ───────────────────────────────

test("row 高亮:activeId row 获得 active-preview,切换/关闭/键盘路径一致", () => {
  // activeId row 高亮(不依赖 :hover —— 指针进卡片后 class 仍在)
  assert.equal(
    variableRowClass({ variableId: "a", activeId: "a", boundId: null }),
    "picker-item active-preview"
  )
  // sibling 不高亮
  assert.equal(variableRowClass({ variableId: "b", activeId: "a", boundId: null }), "picker-item")

  // 切换 active variable → 只有新 row 高亮
  const highlighted = ["a", "b", "c"].filter(id =>
    variableRowClass({ variableId: id, activeId: "b", boundId: "a" }).includes("active-preview")
  )
  assert.deepEqual(highlighted, ["b"], "同一时刻只允许一个 active-preview")

  // card 关闭(activeId=null)→ preview 全部移除;bound 的既有 on 不受影响
  assert.equal(
    variableRowClass({ variableId: "a", activeId: null, boundId: "a" }),
    "picker-item on",
    "关闭后 preview 必须消失,既有 bound 状态保留"
  )

  // bound + 正在预览同一行 → 两个语义同时存在,优先级不互相覆盖
  assert.equal(
    variableRowClass({ variableId: "a", activeId: "a", boundId: "a" }),
    "picker-item on active-preview"
  )

  // 键盘路径与 pointer 路径同源(focus 只是设置 activeId)
  assert.equal(
    variableRowClass({ variableId: "c", activeId: "c", boundId: null }),
    "picker-item active-preview"
  )
  assert.ok(
    !variableRowClass({ variableId: "a", activeId: "c", boundId: null }).includes("active-preview")
  )
})

// ── 静态接线:共享组件 + 宽度契约 + triangle ─────────────────

test("hover card:三处 picker 都走共享 VariablePickerList,底部共享详情条已移除", () => {
  for (const [name, source] of [
    ["SlotCell", slotCell],
    ["PresetEditor", presetEditor],
    ["PresetVariablePicker", panel],
  ] as const) {
    assert.ok(source.includes("<VariablePickerList"), `${name} 必须复用共享 hover-card 列表`)
    assert.ok(!source.includes("<BreakpointDetailBar"), `${name} 不得再挂旧的底部共享详情条`)
  }
  assert.ok(!css.includes(".slot-picker > .picker-detail"), "旧详情条样式必须已删除")
})

test("hover card:卡片内容复用 BreakpointDetailBar,不复制第二套断点语义", () => {
  assert.ok(list.includes('from "./breakpointValues.tsx"'), "共享列表必须消费现有断点渲染件")
  assert.ok(list.includes("<BreakpointDetailBar"), "卡片内容必须是 BreakpointDetailBar")
  assert.ok(list.includes("layoutVariables={variables}"), "网格宽度仍由全候选决定,不各算一套")

  assert.ok(!list.includes("resolveVariableValue"), "共享列表不得自己解析断点值")
  assert.ok(!list.includes("breakpointValues("), "共享列表不得自己计算断点值")
  assert.ok(!list.includes("decideValueWrite"), "写入决策仍留在 BreakpointDetailBar")

  assert.ok(breakpointValues.includes("decideValueWrite"), "就地编辑仍走 decideValueWrite")
  assert.ok(breakpointValues.includes("writeKeyForBreakpoint"), "写入键仍走 writeKeyForBreakpoint")
  assert.ok(/onSetValue\(activeVariable\.id/.test(list), "卡片的 onSetValue 必须落到当前 variable")
})

test("hover card:宽度契约与 browsing lane 接线在位", () => {
  assert.ok(list.includes("resolveCardWidth("), "卡片宽度必须走宽度契约,不许写死")
  assert.ok(list.includes("closest(\".popover\")"), "宽度契约的参照必须是 picker 面板")
  assert.ok(list.includes("width: box.width"), "内联宽度必须来自落位结果")
  assert.ok(list.includes("card.style.width ="), "先按契约宽度定住卡片再量高度")

  const card = rule(".variable-detail-card")
  assert.ok(card, "找不到 .variable-detail-card 规则")
  assert.ok(!/width:\s*240px/.test(card), "卡片不得再写死 240px,它必须明显窄于主列表")
  assert.match(card, /max-width:\s*calc\(100vw\s*-/, "极窄视口仍要有 max-width 兜底")
})

test("hover card:safe triangle 由真实 pointer origin + 卡片当前边驱动,无固定保护带", () => {
  assert.ok(list.includes("buildSafeTriangle("), "必须走 dynamic menu-aim triangle")
  assert.ok(list.includes("shouldProtect("), "保护判定必须经过 shouldProtect")
  assert.ok(list.includes("resolveRowHover("), "必须用 triangle 做 hover-intent 决策")
  assert.ok(!list.includes("buildCorridor"), "旧的固定矩形 corridor 必须已删除")

  // origin = 指针真实离开 active row 的位置(不是 row center / row edge 固定点)
  assert.ok(list.includes("id: variable.id,"), "tracking 必须绑定行 id")
  assert.ok(list.includes("origin: point,") && list.includes("point = { x: e.clientX, y: e.clientY }"))
  assert.ok(list.includes("if (activeId === variable.id)"), "只有离开 active row 才记录 origin")

  // 进入卡片 = triangle tracking 结束;card reposition 后从当前 rect 现算
  assert.ok(list.includes("triangleTracking.current = null"), "进入卡片/焦点切换结束 tracking")
  assert.ok(
    list.includes("card.getBoundingClientRect(), sideRef.current"),
    "边必须每次从卡片当前 rect + 当前 placement 现算"
  )
})

test("hover card:trajectory progress + 有界 lifetime 接线在位", () => {
  assert.ok(list.includes("pushTrailPoint("), "pointer samples 必须进轨迹窗口")
  assert.ok(list.includes("onMouseMove={handleListMove}"), "列表 mousemove 必须采样")
  assert.ok(list.includes("startedAt: now,"), "tracking 必须记录起始时间")
  assert.ok(list.includes("now,") && list.includes("trail: tracking.trail"), "判定必须带上轨迹与当前时间")

  // 只有 active 还是 triangle author 时才应用保护(防止同帧 stale 保护)
  assert.ok(list.includes("prev === activeId ? protect : false"))
  // 无法判定时默认不保护,resolveRowHover 走 sibling 分支,不加 delay
  assert.ok(list.includes("let protect = false"), "默认必须是不保护")
})

test("hover card:active row 高亮由 activeId 推导,离开 row / 进卡片 / 键盘都保持", () => {
  // class 必须来自语义函数,而不是 :hover 或 pointerInCard
  assert.ok(
    list.includes("variableRowClass({ variableId: variable.id, activeId, boundId })"),
    "row class 必须由 variableRowClass(activeId) 推导"
  )
  assert.ok(!list.includes('"active-preview"'), "组件不得自己拼 active-preview 字面量")

  // 只有关闭路径清 activeId —— 离开 row / 进入卡片都不清
  assert.equal((list.match(/setActiveId\(null\)/g) ?? []).length, 1, "只有关闭路径清 activeId")
  const leave = list.slice(list.indexOf("const handleRowLeave"), list.indexOf("const handleRowFocus"))
  assert.ok(!leave.includes("setActiveId"), "指针离开 active row 不清 activeId")
  const cardEnter = list.slice(
    list.indexOf("onMouseEnter={() => {"),
    list.indexOf("onMouseLeave={() =>")
  )
  assert.ok(!cardEnter.includes("setActiveId"), "指针进入卡片不清 activeId(只结束 triangle tracking)")
  assert.ok(cardEnter.includes("triangleTracking.current = null"), "进卡片只结束 triangle tracking")

  // 键盘 focus 打开卡片同样设置 activeId → 同一套高亮
  const focus = list.slice(list.indexOf("const handleRowFocus"), list.indexOf("const isInsideCardOrList"))
  assert.ok(focus.includes("setActiveId(variable.id)"), "keyboard 路径必须同步 activeId")
})

test("hover card:active-preview 复用 hover 底色,不压既有行状态", () => {
  const hover = rule(".picker-item:hover:not(:disabled)")
  const preview = rule(".picker-item.active-preview:not(:disabled)")
  assert.ok(preview, "找不到 .picker-item.active-preview 规则")

  const background = (r: string) => r.match(/background:\s*([^;]+);/)?.[1]?.trim()
  assert.ok(background(hover), "hover 规则必须有底色")
  assert.equal(
    background(preview),
    background(hover),
    "preview 必须复用 hover 的同一底色 token,不新增重样式"
  )
  assert.ok(!/color:/.test(preview), "preview 不得改字色 —— bound(.on) 的 selected 字色优先")
  assert.ok(!/font-weight:/.test(preview), "preview 不得改字重")
})

test("hover card:交互与关闭接线完整", () => {
  assert.ok(list.includes("placeCard("), "必须用碰撞感知落位")
  assert.ok(list.includes("CLOSE_DELAY_MS"), "离开后必须有有界延迟关闭")
  assert.ok(CLOSE_DELAY_MS > 0 && CLOSE_DELAY_MS <= 500, "关闭延迟必须有界")
  assert.ok(list.includes("maxHeight: box.maxHeight"), "卡片高度上界必须来自落位计算")

  assert.ok(list.includes("pointerInCard"), "指针是否停在卡片里必须被记录")
  assert.ok(
    list.includes("triangleTracking.current = null") && list.includes("cancelClose()"),
    "焦点进入卡片取消关闭并结束 tracking"
  )
  assert.ok(list.includes("isInsideCardOrList"), "焦点行/卡片之间移动不得触发关闭")

  assert.ok(list.includes("onMouseEnter={handleRowEnter("))
  assert.ok(list.includes("onFocus={handleRowFocus("))
  assert.ok(list.includes("onMouseLeave={handleRowLeave(variable)}"))
})

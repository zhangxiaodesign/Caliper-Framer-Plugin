/**
 * Variable picker「anchored interactive hover card」的几何与 hover-intent 纯逻辑。
 *
 * 背景:旧的断点详情条常驻弹层底部、跟着 hover 的 variable 行走。从高亮行移动
 * 到底部详情条必然横穿中间的兄弟行,兄弟行会先把 hover 抢走 —— 这是交互模型的
 * 冲突,不是裁切 bug。改成「贴着 variable 行的浮动详情卡」后,指针可以从行直接
 * 走进卡片,不需要经过底部区域。
 *
 * 这里不碰任何断点语义(resolveVariableValue / breakpointValues 一律不在这里算),
 * 只负责六件可单测的事:
 * resolveCardWidth 卡片宽度契约(picker 的 65–75%,不超过主列表,给名字列让位)
 * placeCard 碰撞感知的卡片落位(优先 picker 右侧,始终给左侧名字列留 lane)
 * buildSafeTriangle 标准 dynamic menu-aim triangle(取代固定矩形/hover lane 分区)
 * shouldProtect 在 triangle 之上再叠 trajectory progress + 有界 lifetime
 * resolveRowHover 进入另一行时该不该切换当前卡片
 * variableRowClass 行的视觉状态 class(activated preview 不依赖 :hover)
 *
 * 🔴 宽度与落位是同一个契约:卡片必须明显窄于主 picker,并在左侧留出一条可上下
 * 浏览 variable 名字的 lane —— 用户沿这条 lane 移动就能切换其它 variable。
 *
 * 🔴 safe corridor 只保护 *进入路径*:origin = 指针真实离开 active row 的位置,
 * base = 卡片面向该行的最近边两个端点。不再有固定矩形 / 固定宽度保护带。
 */

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export type CardSide = "right" | "left" | "below" | "above" | "overlay"

/** 卡片和锚点行 / picker 之间留的缝 */
export const CARD_GAP = 6
/** 离视口边缘至少留这么多,免得贴死 */
export const CARD_MARGIN = 6
/** 离开行 + 卡片后延迟这么久才关闭 —— 给指针在 safe triangle 内移动留出时间 */
export const CLOSE_DELAY_MS = 220
/** 竖向 fallback(极窄视口)时,低于这个可用高度就不值得贴边,改用覆盖式并自身滚动 */
export const MIN_VERTICAL_AVAIL = 64

/** 轨迹窗口:只看最近这么多毫秒的 pointer samples。 */
export const TRAJECTORY_WINDOW_MS = 120
/** 轨迹窗口的最多样本数(防高刷新率把数组撑大)。 */
export const TRAJECTORY_LIMIT = 12
/** 「总体在靠近卡片」要求的最小净进展(px)。 */
export const MIN_PROGRESS_PX = 2
/** 容许的微小回退(px)—— 末样本必须基本停在最近点上。 */
export const REGRESSION_TOL_PX = 2
/**
 * triangle protection 的最大有效窗口(ms)—— 仅 stale-protection safety cap。
 * 超时后 sibling hover 正常切换;切换本身永远不延迟。
 */
export const TRIANGLE_LIFETIME_MS = 400

/** 卡片默认宽度 = picker 宽度 × 该比例(65–75% 区间的中值)。 */
export const CARD_WIDTH_RATIO = 0.7
/** 卡片宽度的合理上/下限(px)。 */
export const CARD_MAX_WIDTH = 200
export const CARD_MIN_WIDTH = 120
/** 硬下限:为了保住左侧名字列,允许缩到的最小宽度。 */
export const CARD_HARD_MIN_WIDTH = 96
/** 左侧 variable-name browsing lane:占 picker 宽度比例 + 下限(px)。 */
export const BROWSING_LANE_RATIO = 0.4
export const BROWSING_LANE_MIN = 88

export interface CardBox {
  side: CardSide
  left: number
  top: number
  width: number
  maxHeight: number
  /** 卡片最终的可视矩形 */
  rect: Rect
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(v, hi))
}

/**
 * 左侧 variable-name browsing lane 的宽度 —— 卡片左边缘最远只能走到
 * `picker.left + lane`,再往左就把名字列盖住了。
 */
export function browsingLaneWidth(picker: Rect): number {
  const pickerWidth = picker.right - picker.left
  const wanted = Math.round(pickerWidth * BROWSING_LANE_RATIO)
  return Math.min(pickerWidth, Math.max(BROWSING_LANE_MIN, wanted))
}

/**
 * 卡片宽度契约:默认 picker 宽度的 70%,限制在 120–200px;
 * 视口不够宽时以视口为准;真的放不下侧边时允许缩到硬下限 96px,
 * 但只在「这样能保住名字列 lane」时才这么做。
 */
export function resolveCardWidth(args: {
  picker: Rect
  viewport: Size
  margin?: number
  gap?: number
}): number {
  const margin = args.margin ?? CARD_MARGIN
  const gap = args.gap ?? CARD_GAP
  const maxW = Math.max(0, args.viewport.width - margin * 2)
  const pickerWidth = args.picker.right - args.picker.left
  const wanted = Math.min(
    maxW,
    Math.min(CARD_MAX_WIDTH, Math.max(CARD_MIN_WIDTH, Math.round(pickerWidth * CARD_WIDTH_RATIO)))
  )

  // 右侧 / 左侧完全在 picker 之外 —— 名字列本来就全可见,直接给默认宽度。
  if (args.picker.right + gap + wanted <= args.viewport.width - margin) return wanted
  if (args.picker.left - gap - wanted >= margin) return wanted

  // 叠在 picker 右半:左侧让出 lane,剩下的宽度全给卡片(可低于合理下限,但不低于硬下限)。
  const available = args.viewport.width - margin - (args.picker.left + browsingLaneWidth(args.picker))
  if (available >= CARD_HARD_MIN_WIDTH) return Math.max(0, Math.min(wanted, available))

  // 极窄视口:退回竖向 fallback,宽度只受视口约束。
  return wanted
}

/**
 * 碰撞感知落位。宽度已由 resolveCardWidth 决定,这里只决定放哪:
 *
 * 1. picker 右侧之外 —— 整条名字列完全可见(首选);
 * 2. picker 左侧之外 —— 同样完全可见(右侧真放不下时);
 * 3. 叠在 picker 右半,左边缘停在名字列 lane 之后 —— 保住 browsing lane;
 * 4. 极窄视口:行的上方 / 下方(最后手段,必要时覆盖式),卡片内部滚动。
 *
 * 落位只决定卡片几何;hover 保护由 buildSafeTriangle 用「真实指针离开行的位置 +
 * 卡片面向行的那条边」动态给出,与这里的分支无关。不变量:返回的 rect 永远落在
 * 视口 margin 内。
 */
export function placeCard(args: {
  anchor: Rect
  picker: Rect
  width: number
  height: number
  viewport: Size
  margin?: number
  gap?: number
}): CardBox {
  const margin = args.margin ?? CARD_MARGIN
  const gap = args.gap ?? CARD_GAP
  const vw = args.viewport.width
  const vh = args.viewport.height
  const maxW = Math.max(0, vw - margin * 2)
  const w = Math.min(Math.max(args.width, 0), maxW)
  const h = Math.min(Math.max(args.height, 0), Math.max(0, vh - margin * 2))
  const lane = browsingLaneWidth(args.picker)

  const box = (side: CardSide, left: number, top: number, maxHeight: number): CardBox => {
    const bound = Math.max(0, maxHeight)
    return {
      side,
      left,
      top,
      width: w,
      maxHeight: bound,
      rect: { left, top, right: left + w, bottom: top + Math.min(h, bound) },
    }
  }

  const clampTop = (t: number) => clamp(t, margin, vh - margin - h)

  // 1) 右侧完全在 picker 之外。
  if (args.picker.right + gap + w <= vw - margin) {
    const left = args.picker.right + gap
    const top = clampTop(args.anchor.top)
    return box("right", left, top, vh - margin - top)
  }

  // 2) 左侧完全在 picker 之外。
  if (args.picker.left - gap - w >= margin) {
    const left = args.picker.left - gap - w
    const top = clampTop(args.anchor.top)
    return box("left", left, top, vh - margin - top)
  }

  // 3) 叠在 picker 右半 —— 左边缘停在 browsing lane 之后,名字列保持可见可操作。
  const overlayLeft = args.picker.left + lane
  if (vw - margin - overlayLeft >= w) {
    const top = clampTop(args.anchor.top)
    return box("right", overlayLeft, top, vh - margin - top)
  }

  // 4) 极窄视口:退到行的上方 / 下方;两侧都放不下可用卡片才覆盖式。
  const left = clamp(args.anchor.left, margin, Math.max(margin, vw - margin - w))
  const spaceBelow = Math.max(0, vh - margin - (args.anchor.bottom + gap))
  const spaceAbove = Math.max(0, args.anchor.top - gap - margin)
  const space = Math.max(spaceBelow, spaceAbove)
  if (space < h && space < MIN_VERTICAL_AVAIL) {
    const top = clampTop(args.anchor.top)
    return box("overlay", left, top, vh - margin - top)
  }
  if (spaceBelow >= spaceAbove) {
    return box("below", left, args.anchor.bottom + gap, Math.min(h, spaceBelow))
  }
  const aboveHeight = Math.min(h, spaceAbove)
  return box("above", left, Math.max(margin, args.anchor.top - gap - aboveHeight), aboveHeight)
}

// ── 标准 dynamic menu-aim triangle ───────────────────────────
//
// 固定矩形 / 固定 lane 保护带的问题是它和「从行走向卡片」的实际路径无关:
// 要么保护太多(整列),要么太窄(斜向路径被兄弟行切断)。标准做法是每次
// 指针真离开 active row 时,用**当时的真实 pointer 位置**作 apex,配上卡片
// 面向该行那条边的两个端点,构成一个三角形;指针在三角形内就暂时不切。
// 三角形随指针靠近卡片自然收窄(前方剩余区域变小),不需要加 delay 或大保护带。

export interface SafeTriangle {
  /** 指针真实离开 active row 时的位置 —— 不能是 row center / row edge 的固定点 */
  origin: Point
  /** 卡片面向 active row 的那条边(两个端点) */
  edge: readonly [Point, Point]
}

/** 覆盖式放置没有明确朝向时,取 origin 最近的那条边。 */
function nearestEdge(card: Rect, p: Point): [Point, Point] {
  const dl = Math.abs(p.x - card.left)
  const dr = Math.abs(card.right - p.x)
  const dt = Math.abs(p.y - card.top)
  const db = Math.abs(card.bottom - p.y)
  const min = Math.min(dl, dr, dt, db)
  if (min === dl) return [{ x: card.left, y: card.top }, { x: card.left, y: card.bottom }]
  if (min === dr) return [{ x: card.right, y: card.top }, { x: card.right, y: card.bottom }]
  if (min === dt) return [{ x: card.left, y: card.top }, { x: card.right, y: card.top }]
  return [{ x: card.left, y: card.bottom }, { x: card.right, y: card.bottom }]
}

/**
 * 卡片面向 active row 的那条边:
 * right → 左边缘(左上 + 左下)
 * left → 右边缘(右上 + 右下)
 * below → 上边缘(卡片在行下方)
 * above → 下边缘(卡片在行上方)
 * overlay → origin 最近的一条边
 */
export function safeTriangleEdge(card: Rect, side: CardSide, origin?: Point): [Point, Point] {
  switch (side) {
    case "right":
      return [{ x: card.left, y: card.top }, { x: card.left, y: card.bottom }]
    case "left":
      return [{ x: card.right, y: card.top }, { x: card.right, y: card.bottom }]
    case "below":
      return [{ x: card.left, y: card.top }, { x: card.right, y: card.top }]
    case "above":
      return [{ x: card.left, y: card.bottom }, { x: card.right, y: card.bottom }]
    case "overlay":
      return origin ? nearestEdge(card, origin) : [{ x: card.left, y: card.top }, { x: card.right, y: card.top }]
  }
}

export function buildSafeTriangle(origin: Point, card: Rect, side: CardSide): SafeTriangle {
  return { origin, edge: safeTriangleEdge(card, side, origin) }
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

export function triangleArea(t: SafeTriangle): number {
  const [a, b] = t.edge
  return Math.abs(cross(t.origin, a, b)) / 2
}

/**
 * 三角形包含判定(含边界)。退化三角形(area ≈ 0)一律返回 false ——
 * 不让一个没有面积的形状把所有 sibling hover 都吞掉。
 *
 * 注意:containment 只是保护的必要条件之一;是否继续保护还要看轨迹是否
 * 仍在朝卡片靠近 + 是否超过 lifetime(见 shouldProtect)。
 */
export function pointInTriangle(p: Point, t: SafeTriangle): boolean {
  if (triangleArea(t) < 1e-6) return false
  const [a, b] = t.edge
  const d1 = cross(t.origin, a, p)
  const d2 = cross(a, b, p)
  const d3 = cross(b, t.origin, p)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

/**
 * 进入某一行时的目标卡片决策。
 *
 * - 进入的就是当前行 → 保持当前行;
 * - `protect === true`(shouldProtect 的结论)→ 保持当前卡片;
 * - 否则(离开 triangle / 轨迹不再靠近 / 超过 lifetime)→ 按新行**立即**切换,
 * 不加 delay。
 */
export function resolveRowHover(args: {
  activeId: string | null
  hoveredId: string
  /** shouldProtect(...) 的结果 —— true 才继续保护当前 active */
  protect: boolean
}): string {
  const { activeId, hoveredId, protect } = args
  if (activeId === null || activeId === hoveredId) return hoveredId
  return protect ? activeId : hoveredId
}

// ── 轨迹进展 + 有界 lifetime ─────────────────────────────────
//
// 只靠「指针还在 triangle 内」不够稳:指针沿 variable rows 上下浏览时,静态
// triangle 在很多 x 上仍然覆盖相邻行,表现为「进入相邻 row 却没切换」。
// 这里再叠两道判定,但都不改变 triangle 几何、也不延迟 sibling 切换:
// 1) trajectory progress —— 最近窗口内到卡片近边的距离必须总体在缩小;
// 2) bounded lifetime —— tracking 最多有效 400ms,作为 stale-protection 兜底。

export interface TrailPoint {
  point: Point
  /** 采样时间(ms,与 shouldProtect 的 startedAt / now 同一时钟) */
  t: number
}

/** 追加一个 pointer sample,并按时间窗口 + 数量上限裁剪。 */
export function pushTrailPoint(
  trail: readonly TrailPoint[],
  sample: TrailPoint,
  windowMs = TRAJECTORY_WINDOW_MS,
  limit = TRAJECTORY_LIMIT
): TrailPoint[] {
  const cutoff = sample.t - windowMs
  const next = trail.filter(s => s.t >= cutoff)
  next.push(sample)
  return next.length > limit ? next.slice(next.length - limit) : next
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1)
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** 指针到卡片近边(segment)的距离。 */
export function distanceToCardEdge(p: Point, edge: readonly [Point, Point]): number {
  return distanceToSegment(p, edge[0], edge[1])
}

/**
 * 最近窗口内是否「总体持续朝卡片靠近」:
 * - 至少两个样本;
 * - 首样本到末样本的净进展 >= MIN_PROGRESS_PX;
 * - 末样本基本停在窗口内的最近点上(不回头)。
 * 纯纵向浏览时距离基本不变 → false。
 */
export function isApproachingCard(
  trail: readonly TrailPoint[],
  edge: readonly [Point, Point]
): boolean {
  if (trail.length < 2) return false
  const distances = trail.map(s => distanceToCardEdge(s.point, edge))
  const first = distances[0]
  const last = distances[distances.length - 1]
  if (first - last < MIN_PROGRESS_PX) return false
  return last - Math.min(...distances) <= REGRESSION_TOL_PX
}

/**
 * 该不该继续保护当前 active:
 * 在 triangle 内 + 未超 lifetime + 轨迹仍在朝卡片靠近。
 * 三个条件缺一 → sibling hover 立即接管(不延迟切换)。
 */
export function shouldProtect(args: {
  pointer: Point
  triangle: SafeTriangle
  trail: readonly TrailPoint[]
  /** tracking 开始时的时间戳 */
  startedAt: number
  now: number
  lifetime?: number
}): boolean {
  if (!pointInTriangle(args.pointer, args.triangle)) return false
  if (args.now - args.startedAt > (args.lifetime ?? TRIANGLE_LIFETIME_MS)) return false
  return isApproachingCard(args.trail, args.triangle.edge)
}

// ── row 视觉状态 ─────────────────────────────────────────────
//
// 行高亮必须由状态推导,不能依赖 :hover —— hover card 打开、指针已经进卡片
// (或在卡片内滚动/编辑)之后,active row 仍要高亮,用户才能确认卡片属于哪个
// variable。视觉上复用现有 hover 底色,不新增重样式。

/**
 * 共享 picker 行 class:
 * on = 已绑定 / 已选中的 variable(既有语义)
 * active-preview = hover card 当前预览的 variable(activeId)
 * 两者可以同时存在;card 关闭(activeId=null)时 preview 自动消失,
 * bound / 冲突等既有状态优先级不受影响。
 */
export function variableRowClass(args: {
  variableId: string
  activeId: string | null
  boundId: string | null
}): string {
  return [
    "picker-item",
    args.boundId === args.variableId ? "on" : "",
    args.activeId === args.variableId ? "active-preview" : "",
  ]
    .filter(Boolean)
    .join(" ")
}

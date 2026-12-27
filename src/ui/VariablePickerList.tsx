/**
 * 共享的 variable 选择列表 + anchored interactive hover card。
 *
 * 三处 picker 共用这一份(Layer SlotCell / PresetEditor / + Add property):
 * 之前它们各自在弹层底部放一条共用断点详情条、跟着 hover 行走;从高亮行移向
 * 底部详情必然横穿兄弟行,兄弟行抢走 hover,详情内容就换了 —— 交互模型冲突。
 *
 * 现在改成:行 hover/focus → 贴着该行弹出详情卡;指针经安全走廊进入卡片保持
 * 同一 variable;故意进入走廊外的另一行才切换;离开行 + 卡片后延迟关闭;焦点
 * 进入卡片不关闭。
 *
 * 卡片内容仍然复用 BreakpointDetailBar —— 断点解析 / 就地编辑只有这一套语义,
 * 这里只负责「谁在何时弹出 + 弹在哪里」。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import type { DesignVariable, LogicalBreakpoint, VariableValue } from "../core/types.ts"
import type { ResolveContext } from "../core/valueModel.ts"
import { BreakpointDetailBar, VariableLadder } from "./breakpointValues.tsx"
import { conflictingBreakpointId, detailSelectionInfo } from "./variableValueSummary.ts"
import {
  buildSafeTriangle,
  CLOSE_DELAY_MS,
  placeCard,
  pushTrailPoint,
  resolveCardWidth,
  resolveRowHover,
  shouldProtect,
  variableRowClass,
  type CardBox,
  type CardSide,
  type Point,
  type TrailPoint,
} from "./variableDetailCard.ts"

export interface VariablePickerListProps {
  /** size 格子:值可以带单位 / fit / fill / off(D) */
  sizeMode?: boolean
  variables: readonly DesignVariable[]
  breakpoints: readonly LogicalBreakpoint[]
  /** 当前选中图层 / 预设所在的断点;跨断点或没选中传 null */
  breakpointId: string | null
  selectionMixed: boolean
  /** 当前已绑定 / 已选的 variable id —— `.on` 与冲突着色只给它 */
  boundId?: string | null
  /** 绑定值在画布上已偏离 —— 只有绑定变量显示冲突档 */
  drifted?: boolean
  /** 详情网格宽度对齐用的当前数值 */
  layoutValue?: string | number | null
  onSelect: (variableId: string) => void
  /** 就地编辑断点值;不传 = 卡片只读(Preset 侧) */
  onSetValue?: (variableId: string, breakpointId: string, value: VariableValue | null) => void
  /** 滚动列表里 variable 行之前的固定项(如 Unbind) */
  children?: ReactNode
  /**
   * 键盘高亮(算式框里 ↑↓ / 首项高亮)—— 只是视觉高亮,不改 hover card 的 activeId。
   * 不传 = 没有键盘高亮,行为与原来完全一样。
   */
  keyboardId?: string | null
  /** 第 3a 期:跟引用 / scale 用 */
  doc?: ResolveContext | null
}

export function VariablePickerList({
  variables,
  breakpoints,
  breakpointId,
  selectionMixed,
  boundId = null,
  drifted = false,
  layoutValue,
  onSelect,
  onSetValue,
  children,
  doc,
  sizeMode = false,
  keyboardId = null,
}: VariablePickerListProps) {
  const { ladderCurrentId, selection } = detailSelectionInfo(breakpointId, selectionMixed, breakpoints)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [box, setBox] = useState<CardBox | null>(null)
  /** 详情卡内是否正在编辑 —— 编辑中钉住卡片,不关闭 */
  const [isEditing, setIsEditing] = useState(false)

  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const cardRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const sideRef = useRef<CardSide>("right")
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 指针是否停在卡片里 —— 编辑提交会让输入框卸载、焦点掉到 body,不能因此关卡片 */
  const pointerInCard = useRef(false)
  /**
   * menu-aim triangle tracking:
   * origin = 指针**真实**离开 active row 那一刻的位置(triangle apex)
   * startedAt = tracking 起始时间(lifetime safety cap 用)
   * trail = 最近窗口的 pointer samples(trajectory progress 用)
   * `id` 固定它属于哪一行,状态过期时自动作废。
   */
  const triangleTracking = useRef<{
    id: string
    origin: Point
    startedAt: number
    trail: TrailPoint[]
  } | null>(null)

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])

  const scheduleClose = useCallback(() => {
    // 编辑中钉住卡片,不关闭
    if (isEditing) return
    cancelClose()
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null
      triangleTracking.current = null
      setActiveId(null)
    }, CLOSE_DELAY_MS)
  }, [cancelClose, isEditing])

  useEffect(() => cancelClose, [cancelClose])

  /** tracking 期间记录 pointer samples(只进 ref,不触发渲染)。 */
  const handleListMove = (e: React.MouseEvent) => {
    const tracking = triangleTracking.current
    if (!tracking) return
    tracking.trail = pushTrailPoint(tracking.trail, {
      point: { x: e.clientX, y: e.clientY },
      t: performance.now(),
    })
  }

  const handleRowEnter = (variable: DesignVariable) => (e: React.MouseEvent) => {
    // 编辑中钉住卡片,不切换变量
    if (isEditing) return
    cancelClose()
    const pointer = { x: e.clientX, y: e.clientY }
    const now = performance.now()
    const tracking = triangleTracking.current
    const card = cardRef.current
    let protect = false
    if (tracking && card && tracking.id === activeId) {
      // 几何每次现算 → card reposition / resize 后旧 triangle 自然失效。
      const triangle = buildSafeTriangle(tracking.origin, card.getBoundingClientRect(), sideRef.current)
      tracking.trail = pushTrailPoint(tracking.trail, { point: pointer, t: now })
      protect = shouldProtect({
        pointer,
        triangle,
        trail: tracking.trail,
        startedAt: tracking.startedAt,
        now,
      })
    }
    setActiveId(prev =>
      resolveRowHover({
        activeId: prev,
        hoveredId: variable.id,
        // 只有 active 还是 triangle author 时才应用保护,防止同帧内 stale 保护。
        protect: prev === activeId ? protect : false,
      })
    )
  }

  /** 指针离开 active row 的瞬间 —— 记录真实位置作为 triangle apex,并开始 tracking。 */
  const handleRowLeave = (variable: DesignVariable) => (e: React.MouseEvent) => {
    if (activeId === variable.id) {
      const point = { x: e.clientX, y: e.clientY }
      const now = performance.now()
      triangleTracking.current = {
        id: variable.id,
        origin: point,
        startedAt: now,
        trail: [{ point, t: now }],
      }
    }
    scheduleClose()
  }

  const handleRowFocus = (variable: DesignVariable) => () => {
    cancelClose()
    // 键盘是显式切换:旧 triangle 不再有意义。
    triangleTracking.current = null
    setActiveId(variable.id)
  }

  const isInsideCardOrList = (node: EventTarget | null): boolean => {
    if (!(node instanceof Node)) return false
    return Boolean(cardRef.current?.contains(node) || listRef.current?.contains(node))
  }

  const handleRowBlur = (e: React.FocusEvent) => {
    if (isInsideCardOrList(e.relatedTarget)) return
    scheduleClose()
  }

  const handleCardBlur = (e: React.FocusEvent) => {
    if (isInsideCardOrList(e.relatedTarget)) return
    // 输入框提交后就地卸载 → 焦点掉到 body。指针还在卡片里就不能关,
    // 否则 hover 着编辑一次,卡片会在 220ms 后自己消失。
    if (pointerInCard.current) return
    scheduleClose()
  }

  /** 重新量锚点行 / picker / 卡片,给出宽度契约与碰撞感知落位。 */
  const reposition = useCallback(() => {
    if (activeId === null) {
      setBox(null)
      return
    }
    const row = rowRefs.current.get(activeId)
    const card = cardRef.current
    const list = listRef.current
    if (!row || !card || !list) return
    // 宽度契约的参照是 picker 面板本身(而不是行)——
    // 卡片必须明显窄于主列表,并给左侧名字列让出 browsing lane。
    const picker = (list.closest(".popover") ?? list).getBoundingClientRect()
    const anchor = row.getBoundingClientRect()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const width = resolveCardWidth({ picker, viewport })
    // 先按契约宽度定住卡片,再量高度 —— 高度取决于换行宽度,顺序不能反。
    card.style.width = `${width}px`
    const frame = Math.max(0, card.offsetHeight - card.clientHeight)
    const height = card.scrollHeight + frame
    const placed = placeCard({ anchor, picker, width, height, viewport })
    sideRef.current = placed.side
    setBox(placed)
  }, [activeId])

  useLayoutEffect(() => {
    reposition()
  }, [reposition])

  // 列表滚动时锚点行会移动 —— 卡片跟着重新落位,不留在原地。
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    list.addEventListener("scroll", reposition, { passive: true })
    return () => list.removeEventListener("scroll", reposition)
  }, [reposition])

  // 键盘高亮跟着候选走 —— 列表过滤后高亮项可能被滚出视野
  useEffect(() => {
    if (keyboardId === null) return
    rowRefs.current.get(keyboardId)?.scrollIntoView({ block: "nearest" })
  }, [keyboardId])

  const activeVariable = activeId !== null ? variables.find(v => v.id === activeId) ?? null : null

  const cardStyle: React.CSSProperties = box
    ? {
        position: "fixed",
        top: box.top,
        left: box.left,
        width: box.width,
        maxHeight: box.maxHeight,
      }
    : { position: "fixed", top: 0, left: 0, visibility: "hidden" }

  return (
    <>
      <div className="picker-options" ref={listRef} onMouseMove={handleListMove}>
        {children}
        {variables.map(variable => (
          <button
            key={variable.id}
            ref={el => {
              if (el) rowRefs.current.set(variable.id, el)
              else rowRefs.current.delete(variable.id)
            }}
            // hover card 打开期间 active row 保持高亮 —— 语义 class,不依赖 :hover,
            // 指针进卡片后仍能确认卡片属于哪个 variable。
            className={`${variableRowClass({ variableId: variable.id, activeId, boundId })}${variable.id === keyboardId ? " kb-active" : ""}`}
            // 保住输入框焦点 —— 否则 blur 会抢在 click 前面把弹层关掉
            onMouseDown={e => e.preventDefault()}
            onClick={() => onSelect(variable.id)}
            onMouseEnter={handleRowEnter(variable)}
            onFocus={handleRowFocus(variable)}
            onMouseLeave={handleRowLeave(variable)}
            onBlur={handleRowBlur}
          >
            <span className="picker-variable-name" title={variable.name}>{variable.name}</span>
            {/* 生效阶梯:每档一位、当前档不透明 + 600 */}
            <VariableLadder
              variable={variable}
              breakpoints={breakpoints}
              currentBreakpointId={ladderCurrentId}
              doc={doc}
              sizeMode={sizeMode}
              conflictBreakpointId={conflictingBreakpointId(
                variable,
                boundId,
                selection,
                drifted,
                breakpoints
              )}
            />
          </button>
        ))}
      </div>

      {activeVariable && breakpoints.length > 0 && (
        <div
          ref={cardRef}
          className="variable-detail-card"
          style={cardStyle}
          // hover / focus 都停在卡片里就不许关;离开行 + 卡片才延迟关闭。
          // 指针/焦点进入卡片 = triangle tracking 结束。
          onMouseEnter={() => {
            pointerInCard.current = true
            triangleTracking.current = null
            cancelClose()
          }}
          onMouseLeave={() => { pointerInCard.current = false; scheduleClose() }}
          onFocus={() => {
            triangleTracking.current = null
            cancelClose()
          }}
          onBlur={handleCardBlur}
        >
          {/* key = variable.id:切变量时重置就地编辑草稿,不串档 */}
          <BreakpointDetailBar
            key={activeVariable.id}
            layoutVariables={variables}
            layoutValue={layoutValue}
            variable={activeVariable}
            breakpoints={breakpoints}
            selection={selection}
            doc={doc}
            sizeMode={sizeMode}
            conflictBreakpointId={conflictingBreakpointId(
              activeVariable,
              boundId,
              selection,
              drifted,
              breakpoints
            )}
            onSetValue={
              onSetValue
                ? (bp, value) => onSetValue(activeVariable.id, bp, value)
                : undefined
            }
            onEditingChange={setIsEditing}
          />
        </div>
      )}
    </>
  )
}

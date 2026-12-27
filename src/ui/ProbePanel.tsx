import { framer, useIsAllowedTo, type CanvasNode } from "@framer/plugin"
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react"
import {
  probeP1,
  probeP3,
  probeP4,
  probeP5,
  probeP6,
  probeP7,
  probeP8,
  probeP11,
  probeP12,
  probeP13,
  probeP14,
  probeP15,
  probeP15BreakpointPairing,
  probeP16Replica,
  probeP17HostPageContext,
  probeP9Mark,
  probeP9Check,
  toMarkdown,
  type ProbeResult,
} from "../probes"
import { useI18n } from "./useI18n.ts"
import { IconArrowLeft } from "./Icons.tsx"
import {
  fixtureCapture,
  fixtureInject,
  fixtureReadBack,
  fixtureRestore,
  fixtureTargetReport,
} from "../fixtureInject.ts"
import { subscribeOverflowHits, getOverflowHits } from "../devOverflowStore.ts"
import { subscribeCanvasLog, getCanvasLogs, type CanvasLogEntry } from "../devCanvasLog.ts"

/**
 * 探针 UI 样式内联在这里。
 *
 * 原因:探针是 DEV 专属,生产构建里 ProbePanel 整棵被 `import.meta.env.DEV`
 * 摇掉,但 App.css 的静态 `.probe` 样式会留在生产包里,`grep dist/` 撞「probe」。
 * 内联后,样式跟着组件一起摇掉 —— 生产构建探针彻底零命中。
 */
const PROBE_CSS = `
.probe {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 0 15px 15px 15px;
  height: 100%;
  gap: 12px;
  overflow-y: auto;
}
.probe section { display: flex; flex-direction: column; gap: 6px; }
.probe h3 {
  display: flex; align-items: center; gap: 8px; margin: 0;
  font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em;
  color: var(--framer-color-text-tertiary);
}
.probe .grid { display: grid; grid-template-columns: 1fr; gap: 4px; }
.probe button { text-align: left; }
.probe-back {
  display: inline-flex; align-items: center; gap: 4px; margin-bottom: 8px; padding: 0 8px;
  border: 1px solid var(--framer-color-divider); border-radius: 4px;
  background: var(--framer-color-bg); color: var(--framer-color-text);
  font-size: 12px; font-weight: 500; height: 24px;
}
.probe .hint { margin: 0; font-size: 11px; color: var(--framer-color-text-tertiary); }
.probe .overflow-list {
  margin: 0; padding: 6px; background: var(--framer-color-bg-secondary);
  border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px; line-height: 1.4; word-break: break-all; overflow-x: auto;
}
.probe .canvas-log {
  margin: 0; padding: 6px; background: var(--framer-color-bg-secondary);
  border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px; line-height: 1.5; word-break: break-all;
}
.probe .warn { color: var(--framer-color-text-warning, #d97706); }
.probe .link {
  margin-left: auto; padding: 0; border: none; background: none; width: auto; height: auto;
  color: var(--framer-color-tint); cursor: pointer; font-size: 11px;
  text-transform: none; letter-spacing: normal;
}
.probe .result { border-left: 2px solid var(--framer-color-divider); padding: 4px 0 4px 8px; font-size: 11px; }
.probe .result.pass { border-left-color: #10b981; }
.probe .result.fail { border-left-color: #ef4444; }
.probe .result.manual { border-left-color: #f59e0b; }
.probe .result.skip { border-left-color: var(--framer-color-divider); opacity: 0.6; }
.probe .result summary { cursor: pointer; line-height: 1.4; }
.probe .result pre {
  margin: 6px 0 0; padding: 6px; background: var(--framer-color-bg-secondary);
  border-radius: 4px; font-size: 10px; line-height: 1.45;
  white-space: pre-wrap; word-break: break-word;
}
`

function useSelection() {
  const [selection, setSelection] = useState<CanvasNode[]>([])
  useEffect(() => framer.subscribeToSelection(setSelection), [])
  return selection
}

interface ProbeButton {
  label: string
  /** 可选 onProgress —— 逐档回报中间结果(不要等全部跑完) */
  run: (onProgress?: (result: ProbeResult) => void) => Promise<ProbeResult>
  /** 会修改当前项目 */
  writes: boolean
  /** 需要先选中图层 */
  needsSelection: boolean
}

/**
 * V2 —— 300px 横向溢出检查。直接查插件自己的 DOM,不需要浏览器 devtools。
 * 每个页面切到之后各点一次,四页都 pass 才算过(任务书 的脚本)。
 */
function domOverflowCheck(): ProbeResult {
  const W = document.documentElement.clientWidth
  const hits = [...document.querySelectorAll("*")]
    .map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.right > W + 0.5 || r.left < -0.5)
    .map(
      ({ el, r }) =>
        `${el.tagName.toLowerCase()}.${el.className || "(no class)"}  left=${Math.round(r.left)} right=${Math.round(r.right)} (视口 ${W})`
    )
  return {
    id: "V2",
    question: `当前页面 ${W}px 视口下的横向溢出`,
    status: hits.length === 0 ? "pass" : "fail",
    answer:
      hits.length === 0
        ? `无溢出(视口 ${W}px)—— 四个页面各切一遍、各跑一次`
        : `${hits.length} 个元素溢出 —— 把 detail 贴进回报`,
    detail: hits.join("\n") || undefined,
  }
}

const PROBES: ProbeButton[] = [
  { label: "V2 · 300px 溢出检查(切页各跑一次)", run: async () => domOverflowCheck(), writes: false, needsSelection: false },
  { label: "P3 · 找所属断点", run: probeP3, writes: false, needsSelection: true },
  { label: "P4 · 列出全部断点", run: probeP4, writes: false, needsSelection: false },
  { label: "P8 · 全量扫描耗时", run: probeP8, writes: false, needsSelection: false },
  { label: "P11 · 解剖读不到的节点", run: probeP11, writes: false, needsSelection: false },
  { label: "P12 · 是不是跨页面寻址不到", run: probeP12, writes: false, needsSelection: false },
  { label: "P13 · 能否切页面(会跳页,跑完切回)", run: probeP13, writes: false, needsSelection: false },
  { label: "P15 · Dump theme variables", run: probeP15, writes: false, needsSelection: false },
  { label: "P15-BP · 断点配对(路径/名字)", run: probeP15BreakpointPairing, writes: false, needsSelection: false },
  { label: "P16-REPLICA · 原生 originalId/isReplica", run: probeP16Replica, writes: false, needsSelection: false },
  { label: "P17-HOST · 面板页/pending 实例页/plugin data(会短暂切页,跑完回原位)", run: probeP17HostPageContext, writes: false, needsSelection: false },
  { label: "S5 fixture · capture 配对组基线", run: fixtureCapture, writes: false, needsSelection: true },
  { label: "S5 fixture · read-back 校验", run: fixtureReadBack, writes: false, needsSelection: false },
  { label: "S5 target · 只读 Coverage 报告(可复制)", run: fixtureTargetReport, writes: false, needsSelection: false },
  { label: "P1 · padding 形状 / 写单边", run: probeP1, writes: true, needsSelection: true },
  { label: "P5 · plugin data 上限", run: probeP5, writes: true, needsSelection: false },
  { label: "P6 · code file 容量阶梯(8K/64K/256K/1M)", run: probeP6, writes: true, needsSelection: false },
  { label: "P7 · undo 步数", run: () => probeP7(10), writes: true, needsSelection: false },
  { label: "P14 · 跨页同步能否一次撤销", run: probeP14, writes: true, needsSelection: false },
  { label: "S5 fixture · inject D/T/P 不同 variable", run: fixtureInject, writes: true, needsSelection: false },
  { label: "S5 fixture · restore 逐字节恢复", run: fixtureRestore, writes: true, needsSelection: false },
  { label: "P9a · 打标(然后 Cmd+D)", run: probeP9Mark, writes: true, needsSelection: true },
  { label: "P9b · 验副本", run: probeP9Check, writes: true, needsSelection: true },
]

export function ProbePanel({
  onBack,
  resetSelfCheck,
  bindingSelfCheck,
}: {
  onBack?: () => void
  /**
   * DEV「Reset 自检」—— 真实跑一次 Reset,把四个判定值打出来:
   * flushResult / libraryCleared / reloadedStatus / variables.length。
   * 由 App 层传入(它才有 tf),这里是纯按钮 + 结果记录。
   */
  resetSelfCheck?: () => Promise<ProbeResult>
  /**
   * 绑定一致性自检 —— 扫当前页配对组,列出组内绑定不一致的图层。
   * 只读不写;由 App 层传入(它才有 variable 库),这里是纯按钮 + 结果记录。
   */
  bindingSelfCheck?: () => Promise<ProbeResult>
}) {
  const { t } = useI18n()
  const selection = useSelection()
  const canWrite = useIsAllowedTo("Node.setAttributes")
  const canCreateCodeFile = useIsAllowedTo("createCodeFile")
  // P9 走的是节点级 plugin data,和 setAttributes 是两个不同的权限
  const canSetNodeData = useIsAllowedTo("Node.setPluginData")
  const canSetProjectData = useIsAllowedTo("setPluginData")

  const [results, setResults] = useState<ProbeResult[]>([])
  const [running, setRunning] = useState<string | null>(null)
  // 点击后立刻显示「已开始」+ 已用秒数;结果出现后自动滚到结果处
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const resultsRef = useRef<HTMLElement | null>(null)
  const overflowHits = useSyncExternalStore(subscribeOverflowHits, getOverflowHits)
  const canvasLogs = useSyncExternalStore(subscribeCanvasLog, getCanvasLogs)

  useEffect(() => {
    if (running === null) return
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [running])

  const elapsed = startedAt === null ? 0 : Math.max(0, (now - startedAt) / 1000)

  const record = useCallback((result: ProbeResult) => {
    // 同一个探针重跑就覆盖,不堆重复
    setResults(prev => [...prev.filter(r => r.id !== result.id), result])
  }, [])

  // 结果更新后自动滚到结果区
  useEffect(() => {
    if (results.length > 0 && resultsRef.current) {
      resultsRef.current.scrollIntoView({ block: "nearest" })
    }
  }, [results])

  const run = useCallback(
    async (probe: ProbeButton) => {
      setRunning(probe.label)
      setStartedAt(Date.now())
      setNow(Date.now())
      try {
        record(await probe.run(record))
      } catch (e) {
        record({
          id: probe.label.split(" ")[0],
          question: probe.label,
          status: "fail",
          answer: `探针本身抛错: ${e instanceof Error ? e.message : String(e)}`,
        })
      } finally {
        setRunning(null)
        setStartedAt(null)
      }
    },
    [record]
  )

  const runReadOnly = useCallback(async () => {
    for (const probe of PROBES.filter(p => !p.writes)) {
      if (probe.needsSelection && selection.length !== 1) continue
      await run(probe)
    }
  }, [run, selection.length])

  const copyReport = useCallback(async () => {
    const sorted = [...results].sort((a, b) => a.id.localeCompare(b.id))
    await navigator.clipboard.writeText(toMarkdown(sorted))
    await framer.notify(t("io.copied"), { variant: "success" })
  }, [results, t])

  const targetResult = results.find(r => r.id === "S5-TARGET")

  const copyTargetReport = useCallback(async () => {
    if (!targetResult) return
    await navigator.clipboard.writeText(targetResult.detail ?? targetResult.answer)
    await framer.notify(t("io.copied"), { variant: "success" })
  }, [targetResult, t])

  return (
    <main className="probe">
      <style>{PROBE_CSS}</style>
      <section>
        <h3>Overflow</h3>
        {overflowHits.length === 0 ? (
          <p className="hint">No overflow detected.</p>
        ) : (
          <div className="overflow-list">
            {overflowHits.map((hit, i) => (
              <div key={i}>{hit}</div>
            ))}
          </div>
        )}
      </section>
      <section>
        <h3>Canvas events</h3>
        {canvasLogs.length === 0 ? (
          <p className="hint">No canvas-root events logged yet.</p>
        ) : (
          <div className="canvas-log">
            {canvasLogs.map((e: CanvasLogEntry, i) => (
              <div key={i}>
                {e.at} · suppressed={String(e.suppressed)} · hasAudit={String(e.hasAudit)}
              </div>
            ))}
          </div>
        )}
      </section>
      {onBack && (
        <button className="probe-back" onClick={onBack}>
          <IconArrowLeft width={14} height={14} />
          Back
        </button>
      )}
      <p className="hint">
        选中 <b>{selection.length}</b> 个图层
        {!canWrite && <span className="warn"> · 无写权限,写入类探针会失败</span>}
      </p>

      <section>
        <h3>只读</h3>
        <button className="framer-button-primary" onClick={runReadOnly} disabled={running !== null}>
          全部跑一遍
        </button>
        {bindingSelfCheck && (
          <button
            className="probe-grid-btn"
            onClick={() =>
              void run({
                label: "绑定一致性自检(扫当前页,只读)",
                run: bindingSelfCheck,
                writes: false,
                needsSelection: false,
              })
            }
            disabled={running !== null}
          >
            绑定一致性自检
          </button>
        )}
        <div className="grid">
          {PROBES.filter(p => !p.writes).map(p => (
            <button
              key={p.label}
              className="probe-grid-btn"
              onClick={() => run(p)}
              disabled={running !== null || (p.needsSelection && selection.length !== 1)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>
          会修改项目 <span className="warn">建议在副本项目里跑</span>
        </h3>
        {resetSelfCheck && (
          <button
            className="probe-grid-btn"
            onClick={() => void run({ label: "Reset 自检", run: resetSelfCheck, writes: true, needsSelection: false })}
            disabled={running !== null}
          >
            Reset 自检(真实跑一次 Reset 并重读)
          </button>
        )}
        <div className="grid">
          {PROBES.filter(p => p.writes).map(p => {
            // 每个探针用的是不同的 API,权限也不同 —— 不能一律用 setAttributes 兜
            const blocked = p.label.startsWith("S5")
              ? !canSetNodeData
              : p.label.startsWith("P6")
                ? !canCreateCodeFile
                : p.label.startsWith("P5")
                  ? !canSetProjectData
                  : p.label.startsWith("P9")
                    ? !canSetNodeData
                    : !canWrite
            return (
              <button
                key={p.label}
                className="probe-grid-btn"
                onClick={() => run(p)}
                disabled={
                  running !== null || blocked || (p.needsSelection && selection.length !== 1)
                }
              >
                {p.label}
              </button>
            )
          })}
        </div>
      </section>

      {running && (
        <p className="hint">
          已开始:跑 <b>{running}</b> 中… 已用 {elapsed.toFixed(1)}s
        </p>
      )}

      {results.length > 0 && (
        <section ref={resultsRef}>
          <h3>
            结果 ({results.length})
            <button className="link" onClick={copyReport}>
              复制报告
            </button>
            {targetResult && (
              <button className="link" onClick={copyTargetReport}>
                复制 target 报告
              </button>
            )}
          </h3>
          {[...results]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map(r => (
              <details key={r.id} className={`result ${r.status}`}>
                <summary>
                  <b>{r.id}</b> {r.answer}
                </summary>
                {r.detail && <pre>{r.detail}</pre>}
              </details>
            ))}
        </section>
      )}
    </main>
  )
}

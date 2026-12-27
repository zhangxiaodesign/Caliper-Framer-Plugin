/**
 * Outdated 标记的纯判定逻辑。
 *
 * 画布根变化的回调分三种情况:
 * - 订阅后的第一次回调只是基线,永远不置 Outdated;
 * - 插件自己写画布时处在静默窗口,只更新断点基线,不置 Outdated;
 * - 其余情况且当前有审计结果才置 Outdated。
 *
 * 放 core/ 是为了让它在不依赖 @framer/plugin 的 Node 单测里直接跑。
 */
export function shouldMarkAuditOutdated(opts: {
  suppressed: boolean
  first: boolean
  hasAudit: boolean
}): boolean {
  if (opts.first || opts.suppressed || !opts.hasAudit) return false
  return true
}

/**
 * 一个节点在审计时刻点的画布状态,参与 Outdated 对账。
 *
 * 除 padding/gap/radius 的 css 值外,还含**绑定槽状态** —— Audit/Coverage 的
 * freshness 同时取决于绑定(alreadyBound / Coverage 按槽位计数)。用户解除/改绑 variable
 * 而数值恰好不变时,光比 css 会漏判,必须把 property:slot → variable/literal identity 也带上。
 */
export interface AuditNodeState {
  /** 审计关心的三种属性 css 值 */
  css: Partial<Record<import("./cssValue.ts").FusedProperty, string | null>>
  /** 绑定槽签名:property:slot → variable/literal identity(排序后的稳定串) */
  bindings: string
}

/** 一次审计时刻点的画布内容指纹:nodeId → 该节点的 css 值 + 绑定槽状态。 */
export type AuditFingerprint = ReadonlyMap<string, AuditNodeState>

/**
 * 生成节点的绑定槽稳定签名(literal identity 用 value;variable 用 id)。
 * 排序保证无关于绑定顺序的等值比较。独立成纯函数便于单测。 */
export function auditBindingSignature(
  bindings: readonly (import("./types.ts").Binding)[]
): string {
  const parts = bindings.map(b =>
    "variable" in b
      ? `${b.property}:${b.slot}=v:${b.variable}`
      : `${b.property}:${b.slot}=L:${b.value}`
  )
  parts.sort()
  return parts.join("|")
}

/**
 * 判断两次指纹是否一致(画布审计内容有没有真的变)。
 *
 * 规则:只要**任意一个节点**的任一 css 属性值或绑定槽签名对不上,就算变了;全部一致才
 * 算没变。用这个替代「每个无来源 canvas-root 回调都当用户编辑」的时间猜测:插件自身写
 * 画布触发的迟到回执,画布内容与绑定都没变,指纹也不变 → 不标 Outdated。
 */
export function auditContentChanged(
  prev: AuditFingerprint,
  next: AuditFingerprint
): boolean {
  // 逐一对比 next 里每个节点的当前状态
  for (const [nodeId, cur] of next) {
    const prevState = prev.get(nodeId)
    if (!prevState) return true
    if (prevState.bindings !== cur.bindings) return true
    for (const prop of Object.keys(cur.css) as import("./cssValue.ts").FusedProperty[]) {
      if (prevState.css[prop] !== cur.css[prop]) return true
    }
  }
  // 反向:prev 有而 next 没有的节点(节点被删、出了当前页)也算变了
  for (const [nodeId, prevState] of prev) {
    const cur = next.get(nodeId)
    if (!cur) return true
    if (prevState.bindings !== cur.bindings) return true
    for (const prop of Object.keys(prevState.css) as import("./cssValue.ts").FusedProperty[]) {
      if (cur.css[prop] !== prevState.css[prop]) return true
    }
  }
  return false
}

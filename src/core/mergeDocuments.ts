/**
 * 第 2 期:三方合并(base / local / remote)—— 纯函数,可单测。
 *
 * 场景:面板内存里是 `local`,上次和文件同步时是 `base`,文件现在是 `remote`。
 * 同一个对象两边都动过、且改得不一样时,**取 remote(已经落盘的一方)**并把名字
 * 记进 `conflicts`,由状态条点名 —— 不自动覆盖、也不静默丢掉任何一边。
 *
 * 规则:
 * - `variables` / `presets` 按 id 逐项整体比较(不拆字段):
 * 只有一边改 → 取改的那边;两边改成一样 → 取它;
 * 两边改得不同 → 取 remote + 冲突;
 * 一边删、另一边没动 → 删;一边删、另一边改 → 冲突,取 remote。
 * - `breakpoints` 及其它字段:只有一边改取那边,两边都改取 remote。
 * - `retired` 是只增清单:按 id 求并集,同 id 保留 remote 的条目。
 * - `schema` 按合并后的内容定:全是数字写 4,出现引用 / `"off"` / `scale` 写 5
 * (不跟着 remote 降级,也不把纯数字文档升成 5)。
 * - `core/types.ts` 还没列出的字段也必须原样带走(不认识的键按上面同一条规则合并)。
 *
 * `revision` 不在合并结果里做递增:结果带 remote 的 revision,由写盘方 +1
 * (见 storage/reconcile.ts)。比较一律用「不相等」,不做大小比较。
 */

import {
  SCHEMA_VERSION,
  documentRevision,
  documentSchema,
  type CaliperDocument,
  type RetiredEntry,
} from "./types.ts"

/** 一条冲突 —— 名字给状态条点名用 */
export interface MergeConflict {
  kind: "variable" | "preset"
  id: string
  name: string
}

export interface MergeResult {
  merged: CaliperDocument
  conflicts: MergeConflict[]
}

/** 按结构比较(键序无关)。文档里全是 JSON 数据,不需要处理 Map / 循环引用。 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== typeof b) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  if (typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>
    const right = b as Record<string, unknown>
    const leftKeys = Object.keys(left)
    if (leftKeys.length !== Object.keys(right).length) return false
    return leftKeys.every(
      key => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key])
    )
  }
  return false
}

interface Keyed {
  id: string
  name?: string
}

/**
 * 按 id 合并一组对象。
 *
 * 返回值按「local 中出现的顺序 → remote 新增的 → base 里剩下的」排列,
 * 这样用户在面板里看到的顺序不会因为一次外部改动被整体打乱。
 */
function mergeById<T extends Keyed>(
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[]
): { items: T[]; conflicts: { id: string; name: string }[] } {
  const byBase = new Map(base.map(item => [item.id, item]))
  const byLocal = new Map(local.map(item => [item.id, item]))
  const byRemote = new Map(remote.map(item => [item.id, item]))

  const order = new Map<string, number>()
  for (const item of [...local, ...remote, ...base]) {
    if (!order.has(item.id)) order.set(item.id, order.size)
  }

  const decisions = new Map<string, T | null>()
  const conflicts: { id: string; name: string }[] = []

  for (const id of order.keys()) {
    const b = byBase.get(id)
    const l = byLocal.get(id)
    const r = byRemote.get(id)

    if (deepEqual(l, r)) {
      // 两边一样(含两边都删、两边新增成一样)
      decisions.set(id, l ?? null)
    } else if (deepEqual(b, l)) {
      // 只有 remote 改了(含 remote 新增 / remote 删除)
      decisions.set(id, r ?? null)
    } else if (deepEqual(b, r)) {
      // 只有 local 改了
      decisions.set(id, l ?? null)
    } else {
      // 两边都改且不同 —— 保留已落盘的一方,点名
      decisions.set(id, r ?? null)
      conflicts.push({
        id,
        name: r?.name ?? l?.name ?? b?.name ?? id,
      })
    }
  }

  const items: T[] = []
  for (const id of order.keys()) {
    const decided = decisions.get(id)
    if (decided !== undefined && decided !== null) items.push(decided)
  }
  return { items, conflicts }
}

/**
 * `retired` 按 id 求并集 —— 只增清单,任何一边都不许通过「取另一边」把条目删掉。
 * 同 id 以 remote 为准(已经落盘的记录)。
 */
function mergeRetired(
  base: readonly RetiredEntry[] | undefined,
  local: readonly RetiredEntry[] | undefined,
  remote: readonly RetiredEntry[] | undefined
): RetiredEntry[] {
  const byRemote = new Map((remote ?? []).map(entry => [entry.id, entry]))
  const byLocal = new Map((local ?? []).map(entry => [entry.id, entry]))
  const byBase = new Map((base ?? []).map(entry => [entry.id, entry]))

  const order = new Map<string, number>()
  for (const entry of [...(local ?? []), ...(remote ?? []), ...(base ?? [])]) {
    if (!order.has(entry.id)) order.set(entry.id, order.size)
  }

  const out: RetiredEntry[] = []
  for (const id of order.keys()) {
    const entry = byRemote.get(id) ?? byLocal.get(id) ?? byBase.get(id)
    if (entry) out.push(entry)
  }
  return out
}

/** 逐字段合并 —— base 不知道的键也要带上(不丢未列出的字段) */
function mergeFields(
  base: CaliperDocument,
  local: CaliperDocument,
  remote: CaliperDocument
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const keys = new Set<string>([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ])

  for (const key of keys) {
    if (
      key === "variables" ||
      key === "presets" ||
      key === "retired" ||
      key === "schema" ||
      key === "revision"
    )
      continue
    const b = (base as unknown as Record<string, unknown>)[key]
    const l = (local as unknown as Record<string, unknown>)[key]
    const r = (remote as unknown as Record<string, unknown>)[key]
    if (deepEqual(l, r)) out[key] = l
    else if (deepEqual(b, l)) out[key] = r
    else if (deepEqual(b, r)) out[key] = l
    else out[key] = r
  }
  return out
}

export function mergeDocuments(
  base: CaliperDocument,
  local: CaliperDocument,
  remote: CaliperDocument
): MergeResult {
  const variables = mergeById(base.variables ?? [], local.variables ?? [], remote.variables ?? [])
  const presets = mergeById(base.presets ?? [], local.presets ?? [], remote.presets ?? [])

  const merged = {
    ...mergeFields(base, local, remote),
    // 合并结果按**内容**定版本:全是数字仍写 4,出现引用 / "off" / scale 才写 5。
    // 不能固定写 remote 的版本 —— remote 是旧版时会把新形状降级。
    schema: SCHEMA_VERSION,
    variables: variables.items,
    presets: presets.items,
    retired: mergeRetired(base.retired, local.retired, remote.retired),
    // 合并结果以 remote 的版本号为基础;真正落盘时再 +1
    revision: documentRevision(remote),
  } as unknown as CaliperDocument
  merged.schema = documentSchema(merged)

  const conflicts: MergeConflict[] = [
    ...variables.conflicts.map(entry => ({ kind: "variable" as const, ...entry })),
    ...presets.conflicts.map(entry => ({ kind: "preset" as const, ...entry })),
  ]

  return { merged, conflicts }
}

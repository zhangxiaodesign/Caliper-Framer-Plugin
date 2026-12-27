/**
 * 第 2 期:写前比对 + 外部改动判定 —— 纯函数,不碰 framer / React,可单测。
 *
 * 为什么要单独一层:persistenceController 只该管「队列 + 单飞」,
 * useCaliper 只该管「把结果同步给 React」。比较规则放这里,两边都不重复写。
 *
 * **判断只看内容,不看 revision**:
 * 任何没有推进 revision 的写入(手改文件、旧版插件、CLI、两个写者从同一个 N 各自写)
 * 都不能被当成「没人写过」。`revision` 只决定写盘时的新值(remote + 1)。
 */

import { deepEqual, mergeDocuments, type MergeConflict } from "../core/mergeDocuments.ts"
import { documentRevision, documentSchema, emptyDocument, type CaliperDocument } from "../core/types.ts"
import { parse } from "./serialize.ts"

/** 写前重读失败 / 不可合并的原因 */
export type RemoteFailureReason = "corrupt" | "newer-schema" | "older-schema" | "unreadable"

/** 文件读回来的状态 —— 解析失败 / 文件被删都算不可写 */
export type RemoteDocument =
  | { ok: true; doc: CaliperDocument }
  | { ok: false; reason: "older-schema"; revision: number }
  | { ok: false; reason: "corrupt" | "newer-schema" | "unreadable" }

export interface PreparedWrite {
  /** 真正要写进文件的文档(revision 已递增) */
  doc: CaliperDocument
  /** 文件被外部推进过,写的是三方合并结果 */
  merged: boolean
  conflicts: MergeConflict[]
}

/** `retired` 缺失与空数组在语义上相同(revision 同理,但这里单独处理) */
function withDefaults(doc: CaliperDocument): Record<string, unknown> {
  return {
    ...(doc as unknown as Record<string, unknown>),
    // 第 3a 期:schema 按内容算 —— 内存里的值可能还没重算(刚加了引用),
    // 不能因此把「同一份内容」判成外部改动。
    schema: documentSchema(doc),
    retired: doc.retired ?? [],
  }
}

/** 去掉 revision 后的文档 ——— 内容比较的唯一入口 */
function withoutRevision(doc: CaliperDocument): Record<string, unknown> {
  const { revision, ...rest } = withDefaults(doc)
  void revision
  return rest
}

/**
 * 两份文档内容是否相同 —— **忽略 revision**。
 *
 * 只比「相等 / 不相等」,不做大小比较(旧版插件保存会把 revision 整个丢掉)。
 */
export function sameDocumentContent(a: CaliperDocument, b: CaliperDocument): boolean {
  return deepEqual(withoutRevision(a), withoutRevision(b))
}

/**
 * 回调里的文档是不是本插件刚写出去的那份回声 —— **含 revision** 深度相等。
 *
 * 不能比原文:Framer 可能改写格式;也不能只比 revision:两个写者同时从 N 写到 N+1 时,
 * 对方的写入会被误当回声吃掉。只认「解析后的文档和我们最近一次写出的一模一样」。
 */
export function isOwnWriteEcho(
  remote: CaliperDocument,
  lastWritten: CaliperDocument | null
): boolean {
  if (lastWritten === null) return false
  return deepEqual(withDefaults(remote), withDefaults(lastWritten))
}

/** base 里已经有要保护的数据(variable 或 preset) */
function hasLibraryData(doc: CaliperDocument | null): boolean {
  if (!doc) return false
  return (doc.variables?.length ?? 0) > 0 || (doc.presets?.length ?? 0) > 0
}

/**
 * 把「写前重读到的原文」解释成可写 / 不可写。
 *
 * P0-1:空内容只有在 base 也没有数据时才算首次使用;base 有 variable / preset 时
 * 按 corrupt 处理 —— 绝不能把「文件被清空」当成「所有 id 都被删了」再合并回空库。
 */
export function interpretRemoteContent(
  content: string | null,
  opts: { docExists: boolean; base: CaliperDocument | null }
): RemoteDocument {
  if (content === null) {
    // 第一次用(库文件还没建)按空库当基线;文件被删了就不写(不能凭空重建别人的文件)
    if (!opts.docExists) return { ok: true, doc: emptyDocument() }
    return { ok: false, reason: "unreadable" }
  }

  if (content.trim().length === 0) {
    if (!hasLibraryData(opts.base)) return { ok: true, doc: emptyDocument() }
    return { ok: false, reason: "corrupt" }
  }

  const parsed = parse(content)
  if (parsed.status === "corrupt") return { ok: false, reason: "corrupt" }
  if (parsed.status === "newer-schema") return { ok: false, reason: "newer-schema" }
  // 有内容但找不到对象字面量 —— 同样不能拿空库覆盖
  if (parsed.status === "empty") return { ok: false, reason: "unreadable" }
  // 旧版文件不进合并(会把 schema 降级 / 把库读空);保存时不写,走 existing older-schema 提示
  if (parsed.status === "older-schema") {
    return { ok: false, reason: "older-schema", revision: documentRevision(parsed.doc) }
  }
  return { ok: true, doc: parsed.doc }
}

/**
 * 第 4d 期:revision 硬闸 —— 写出去的版本号必须**大于**写前重读到的现值。
 *
 * 合并路径本来就在现值上 +1;这里再兜一次底,防止以后某个分支漏掉递增。
 * 版本号倒退会让「比较后写入」把别人的改动误判成没改,所以宁可就地重编号,
 * 也绝不写一个不大于现值的 revision。
 */
export function withForwardRevision(remote: CaliperDocument, doc: CaliperDocument): CaliperDocument {
  const current = documentRevision(remote)
  return documentRevision(doc) > current ? doc : { ...doc, revision: current + 1 }
}

/**
 * 决定这次保存写什么。
 *
 * - 文件内容等于 base(忽略 revision)→ 没有别人改过,直接写本地,revision + 1
 * - 内容不等 → 三方合并后写 remote.revision + 1
 *
 * `base` 为 null(还没和文件同步过)时按「remote 就是 base」处理:
 * 本地改动全部保留,文件里读到的现状当作基线。正常流程里 reload 已经设好 base,
 * 这条只是兜底,不制造「凭空覆盖」。
 */
export function prepareDocumentWrite(
  base: CaliperDocument | null,
  local: CaliperDocument,
  remote: CaliperDocument
): PreparedWrite {
  const remoteRevision = documentRevision(remote)

  if (base !== null && sameDocumentContent(base, remote)) {
    return {
      doc: { ...local, revision: remoteRevision + 1 },
      merged: false,
      conflicts: [],
    }
  }

  const mergedFrom = mergeDocuments(base ?? remote, local, remote)
  return {
    doc: { ...mergedFrom.merged, revision: remoteRevision + 1 },
    merged: true,
    conflicts: mergedFrom.conflicts,
  }
}

/**
 * P2-9:外部回调处理期间又到的回调 —— 本轮结束后按**最新一份**补跑一次。
 *
 * `pending.current` 由调用方在忙时写入;这里每轮开始清空,处理完看有没有新的一份,
 * 有就再跑一轮(最多两轮)。补跑期间再来的第三次不排队,等下一次真实回调。
 */
export async function replayLatest<T>(
  first: T,
  pending: { current: T | null },
  apply: (value: T) => Promise<void>
): Promise<void> {
  let current = first
  for (let run = 0; run < 2; run++) {
    pending.current = null
    await apply(current)
    const next = pending.current
    if (next === null) return
    current = next
  }
  pending.current = null
}

export type ExternalChangeDecision =
  | { kind: "ignore" }
  /** 内存里没有未保存改动 —— 直接换成文件里的版本 */
  | { kind: "reload"; doc: CaliperDocument }
  /** 有未保存改动 —— 合并后再落盘 */
  | { kind: "merge"; doc: CaliperDocument; conflicts: MergeConflict[] }

/**
 * 外部改动采纳后,比较基线(base)该设成什么(`null` = 不动,等写盘成功再由
 * controller 把 base 设为实际写出的文档)。
 *
 * P1-5:merge 且能写时**必须**返回 null —— 提前把 base 设成 remote,
 * 会在合并结果被体积闸门拒绝时让下一次保存绕过合并、直接覆盖别人的改动。
 * 没权限时内存已经换成这份,base 跟着走,下一轮回调不把它当外部改动。
 */
export function baseAfterExternalChange(
  decision: ExternalChangeDecision,
  opts: { memory: CaliperDocument; canWrite: boolean }
): CaliperDocument | null {
  if (decision.kind === "reload") return decision.doc
  if (decision.kind === "ignore") return null
  return opts.canWrite ? null : opts.memory
}

/**
 * 订阅到代码文件变化时该做什么。
 *
 * 只按内容判断:
 * - remote 内容等于 local → ignore(自己回声 / 无变化)
 * - 有未保存改动,且 remote 内容等于 base → ignore(别人写回了和基线一样的内容)
 * - 没有未保存改动 → reload
 * - 有未保存改动 → merge
 */
export function decideExternalChange(input: {
  base: CaliperDocument
  local: CaliperDocument
  remote: CaliperDocument
  hasUnsavedChanges: boolean
}): ExternalChangeDecision {
  const { base, local, remote } = input
  if (sameDocumentContent(remote, local)) return { kind: "ignore" }
  if (input.hasUnsavedChanges && sameDocumentContent(remote, base)) return { kind: "ignore" }

  if (!input.hasUnsavedChanges) return { kind: "reload", doc: remote }

  const merged = mergeDocuments(base, local, remote)
  return { kind: "merge", doc: merged.merged, conflicts: merged.conflicts }
}

/**
 * 恢复路线图 B2:改组名 —— 纯函数,不碰 framer / React / 文件。
 *
 * 组 = variable 名第一个点之前的部分(和 `variableGrouping.namespaceOf` 同一判据)。
 * 改组名 = 组里每个 variable 的前缀整段换掉(`spacing.md` → `space.md`),
 * 只改库里的名字;绑定按 variable id 记,画布不动。
 *
 * 一批要么全改、要么不改:
 * · `to` 不合法 / 组里没有 variable / 撞上**组外**已有名字 → 整批拒绝,
 * 报出原因(撞名时列出撞到的名字),调用方一个字都不许写;
 * · 组内名字之间的重复不新造冲突(整段换前缀,后缀原样保留)。
 *
 * 自动名:这里**不另写判定** —— 改完名字是否还算「自动格式」由 `autoName.ts`
 * 的 `isAutoVariableName`(即 `name === autoVariableName(...)`)决定,和单个改名
 * 同一条规则:新名字恰好等于按值算出的自动名就继续随值变,否则从此算用户改过名。
 */

import { NAME_MAX, type DesignVariable, type VariableCategory } from "./types.ts"

export interface GroupRenameRequest {
  /** 现在的组名(名字第一个点之前的部分) */
  from: string
  /** 新组名;首尾空白会去掉,中间不许有空白 / 点 */
  to: string
  /** 给了就只改这一分类里的组 */
  category?: VariableCategory
}

export interface GroupRenameChange {
  id: string
  from: string
  to: string
}

export type GroupRenameErrorCode =
  /** from 为空 */
  | "EMPTY_FROM"
  /** from 含点 —— 组只有一层,点之前才是组名 */
  | "FROM_HAS_DOT"
  | "EMPTY_TO"
  | "TO_HAS_WHITESPACE"
  | "TO_HAS_DOT"
  /** to 本身或改出来的某个名字超过 NAME_MAX */
  | "TO_TOO_LONG"
  | "FROM_EQUALS_TO"
  /** 这个组里没有 variable(或该分类里没有) */
  | "EMPTY_GROUP"
  /** 新名字和组外已有名字撞名 —— 整批拒绝 */
  | "NAME_COLLISION"

export type GroupRenamePlan =
  | {
      ok: true
      /** 规整后的新组名(等于要写进视图记忆的那个 namespace) */
      to: string
      /** 每个 variable 的新名字;按名字排好,CLI 试运行照这个顺序列 */
      changes: GroupRenameChange[]
    }
  | { ok: false; code: GroupRenameErrorCode; message: string; names?: string[] }

/** 组名 → 名字前缀(`spacing` → `spacing.`) */
function prefixOf(namespace: string): string {
  return `${namespace}.`
}

/** 名字是否属于这个组 —— 第一个点之前整段相等 */
export function belongsToGroup(name: string, namespace: string): boolean {
  return name.startsWith(prefixOf(namespace))
}

/** 列表 / 视图记忆里二层子组的 key(`category:namespace`) */
export function groupViewMemoryKey(category: VariableCategory, namespace: string): string {
  return `${category}:${namespace}`
}

/**
 * 改完组名后把「组展开态」跟到新组名。
 *
 * 返回要写的视图记忆条目(通常 0 或 1 条):
 * · 旧 key 没有显式记忆 → 不写 —— 新组没有记忆时默认也是展开;
 * · 有显式记忆 → 把那个值原样写到 `category:新组名`。旧 key 留着不碍事
 * (组名换了以后再也不会有组叫旧名字)。
 */
export function migrateGroupViewMemory(
  open: Readonly<Record<string, boolean>>,
  category: VariableCategory,
  from: string,
  to: string
): { key: string; value: boolean }[] {
  const previous = open[groupViewMemoryKey(category, from)]
  if (previous === undefined) return []
  return [{ key: groupViewMemoryKey(category, to.trim()), value: previous }]
}

function byName(a: GroupRenameChange, b: GroupRenameChange): number {
  return a.to.localeCompare(b.to, undefined, { numeric: true, sensitivity: "base" })
}

/**
 * 算一批改组名。
 *
 * 返回 `ok: true` 时调用方照 `changes` 写库(一次写一批,别逐条写);
 * `ok: false` 时整批不改,`message` / `names` 直接给人和 agent 看。
 */
export function planGroupRename(
  variables: readonly DesignVariable[],
  request: GroupRenameRequest
): GroupRenamePlan {
  const from = request.from
  const to = request.to.trim()

  if (from.trim().length === 0) {
    return { ok: false, code: "EMPTY_FROM", message: "The current group name must not be empty." }
  }
  if (from.includes(".")) {
    return {
      ok: false,
      code: "FROM_HAS_DOT",
      message: `"${from}" is not a group name: groups are the part before the first dot.`,
    }
  }
  if (to.length === 0) {
    return { ok: false, code: "EMPTY_TO", message: "The new group name must not be empty." }
  }
  if (/\s/.test(to)) {
    return {
      ok: false,
      code: "TO_HAS_WHITESPACE",
      message: `The new group name must not contain whitespace: "${to}".`,
    }
  }
  if (to.includes(".")) {
    return {
      ok: false,
      code: "TO_HAS_DOT",
      message: `The new group name must not contain a dot: "${to}" (a dot starts the variable name's suffix).`,
    }
  }
  if (to.length > NAME_MAX) {
    return {
      ok: false,
      code: "TO_TOO_LONG",
      message: `The new group name is longer than ${NAME_MAX} characters.`,
    }
  }
  if (to === from) {
    return { ok: false, code: "FROM_EQUALS_TO", message: `The group is already called "${from}".` }
  }

  const members = variables.filter(
    variable =>
      belongsToGroup(variable.name, from) &&
      (request.category === undefined || variable.category === request.category)
  )
  if (members.length === 0) {
    const scope = request.category === undefined ? "" : ` in the ${request.category} category`
    return {
      ok: false,
      code: "EMPTY_GROUP",
      message: `No variable names start with "${prefixOf(from)}"${scope}.`,
    }
  }

  const changes: GroupRenameChange[] = members.map(variable => ({
    id: variable.id,
    from: variable.name,
    to: to + variable.name.slice(from.length),
  }))

  const tooLong = changes.filter(change => change.to.length > NAME_MAX)
  if (tooLong.length > 0) {
    return {
      ok: false,
      code: "TO_TOO_LONG",
      message: `${tooLong.length} renamed variable(s) would be longer than ${NAME_MAX} characters, e.g. "${tooLong[0]!.to}".`,
      names: tooLong.map(change => change.to),
    }
  }

  // 撞名只看**组外** —— 组内整段换前缀,后缀原样保留,不会新造冲突。
  const memberIds = new Set(changes.map(change => change.id))
  const outside = new Set(
    variables.filter(variable => !memberIds.has(variable.id)).map(variable => variable.name)
  )
  const collisions = changes.map(change => change.to).filter(name => outside.has(name))
  if (collisions.length > 0) {
    const list = [...new Set(collisions)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return {
      ok: false,
      code: "NAME_COLLISION",
      message: `Renaming to "${to}" would collide with existing name(s) outside the group: ${list.join(", ")}. Nothing was changed.`,
      names: list,
    }
  }

  return { ok: true, to, changes: [...changes].sort(byName) }
}

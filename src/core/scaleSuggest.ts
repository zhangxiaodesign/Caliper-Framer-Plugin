/**
 * 刻度规则「建议基准」—— 纯函数,不碰 framer / React。
 *
 * 还没设刻度规则时,拿库里现成的像素值算一个**建议**基准:面板显示、CLI 输出,
 * 人或 Agent 自己决定要不要采用。这里只算,不设、不转换、不写任何东西。
 *
 * 参与的值只有一个来源:`spacing` / `radius` 分类 variable 自己存着的值里,
 * **有限数字**的那些。引用刻度、引用另一个 variable、带单位、`off` 都不是数字,
 * 天然不算 —— 所以不重新写一遍引用解析,也不跟继承去重(继承出来的和上游是同一个数,
 * 能不能整除也一样,不影响比例,只影响「库里几个值」这个计数)。
 */

import type { DesignVariable } from "./types.ts"

/** 候选基准,从大到小;推荐取「覆盖率够高里最大的」 */
export const SUGGEST_BASES = [8, 6, 5, 4, 3, 2] as const

/** 覆盖率门槛:候选值能整除的比例 */
export const SUGGEST_MIN_RATIO = 0.8

/** 太少不建议 —— 两个值凑不出可信的比例 */
export const SUGGEST_MIN_VALUES = 3

export interface ScaleCandidate {
  base: number
  /** 参与的值里能整除这个基准的个数 */
  covered: number
  /** 参与的值总数 */
  total: number
  /** covered / total;没有值时是 0 */
  ratio: number
}

export interface ScaleSuggestResult {
  /** 参与建议的纯像素值个数(0 不算) */
  total: number
  recommended: ScaleCandidate | null
  candidates: ScaleCandidate[]
}

/** 建议只看间距和圆角 —— 其它分类的像素值不该规定间距刻度 */
const SUGGEST_CATEGORIES: ReadonlySet<string> = new Set(["spacing", "radius"])

/**
 * 库里参与建议的像素值,按存储顺序。
 *
 * `Object.values(variable.values)` 就是「每个断点上的值」:具体断点和保留键 `"*"` 都在里面。
 * 只认有限数字 —— 引用、带单位、`off` 的形状都不是 number,不必再判一次;
 * 0 对任何基准都能整除,算进去会把比例抬高,所以去掉。
 */
export function suggestValues(variables: readonly DesignVariable[]): number[] {
  const values: number[] = []
  for (const variable of variables) {
    if (!SUGGEST_CATEGORIES.has(variable.category)) continue
    for (const value of Object.values(variable.values)) {
      if (typeof value !== "number" || !Number.isFinite(value) || value === 0) continue
      values.push(value)
    }
  }
  return values
}

/**
 * 建议基准。
 *
 * - 候选固定 8、6、5、4、3、2,逐个算 covered / total / ratio;
 * - 推荐 = 覆盖率 ≥ 80% 的候选里**最大**的基准(候选表已从大到小,取第一个);
 * - 都不到 80%,或参与的值少于 3 个 → `null`。
 *
 * 返回的 candidates 总是完整的,调用方可以自己展示「8 覆盖 75%」这类细节;
 * 采用与否由人 / Agent 决定。
 */
export function suggestScaleBase(variables: readonly DesignVariable[]): ScaleSuggestResult {
  const values = suggestValues(variables)
  const total = values.length

  const candidates: ScaleCandidate[] = SUGGEST_BASES.map(base => {
    const covered = values.filter(value => value % base === 0).length
    return { base, covered, total, ratio: total === 0 ? 0 : covered / total }
  })

  const recommended =
    total < SUGGEST_MIN_VALUES
      ? null
      : (candidates.find(candidate => candidate.ratio >= SUGGEST_MIN_RATIO) ?? null)

  return { total, recommended, candidates }
}

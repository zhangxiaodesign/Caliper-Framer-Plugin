/**
 * 第 3b 期:按批次撤销 —— 纯函数。
 *
 * 第 6 期起正本在 `src/core/undoPlan.ts`(面板与 CLI 共用);这里只再导出,
 * CLI 的调用点和测试不用改。行为与第 4d 期完全一致。
 */

export { applyUndo } from "../../src/core/undoPlan.ts"
export type { UndoOutcome } from "../../src/core/undoPlan.ts"

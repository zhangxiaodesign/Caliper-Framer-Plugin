import type { CaliperDocument } from "../core/types.ts"
import type { MergeStrategy } from "../storage/portable.ts"

/**
 * :防止撤销导入覆盖后续变量库编辑 —— 回退身份闸门。
 *
 * D5 的一键撤销原来只认「导入成功过」(lastImportRollback 非空)就把导入前的
 * beforeDoc 整份 commit 回去。导入之后、点撤销之前,用户完全可能已经改了库:
 * · 导入后继续编辑 variable;
 * · flush / 绑定写入的异步等待期间编辑(面板这时仍可交互);
 * · 外部改动合流、撤销 / 重做换掉了文档对象。
 * 这时回退会把后续编辑整个盖掉。
 *
 * 判据用**引用同一性**,不用深比较也不用 revision:
 * · 库文档在本项目里从不原地改,只整体换对象 —— 编辑(spread)、解析、
 * 合并、撤销都产出新对象;「当前文档还是导入后那一个对象」严格等价于
 * 「导入之后没有任何编辑 / 合流 / 撤销发生」。
 * · 深比较对最多 900 KB 的库每次 commit 都要全量扫,拖数值时扛不住;
 * · revision 只在落盘时变,判不了「内存里改没改」。
 */

/** 一次成功导入的回退记录。 */
export interface ImportRollbackRecord {
  /** 导入前文档快照 —— 回退要恢复到的目标 */
  beforeDoc: CaliperDocument
  /**
   * merged.doc 的身份:导入成功时库文档的**对象引用**。
   * 🔴 存引用、不要深拷贝 —— 深拷贝出来的副本永远不等于当前 doc,闸门会常关。
   */
  importedDoc: CaliperDocument
  strategy: MergeStrategy
  bindingsApplied: boolean
}

/**
 * 回退记录存在,且当前库文档仍然是导入成功后那一个 —— 回退才可用。
 * current / rollback 任一为 null 都不可用。
 */
export function importRollbackIsCurrent(
  rollback: ImportRollbackRecord | null,
  current: CaliperDocument | null
): boolean {
  return rollback !== null && current !== null && current === rollback.importedDoc
}

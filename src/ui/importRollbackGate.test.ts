/**
 * :防止撤销导入覆盖后续变量库编辑 —— 回退身份闸门的回归。
 *
 * 场景(都发生在「导入成功、回退入口暴露」之后):
 * 1. 后续编辑 —— 导入后用户又改了库,一键撤销不许再盖掉这些编辑;
 * 2. 即时撤销 —— 导入后什么都没动,回退必须仍然可用(即时回退不被误关);
 * 3. 异步竞态 —— flush / 绑定写入还在 await 时用户编辑了,身份已过期。
 *
 * 判据是引用同一性:库文档只整体换对象、从不原地改,所以「换过对象 = 动过库」。
 * 下面用「内容相同但换了对象」来模拟一次编辑 —— 深比较会放过它,引用比较不会。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { emptyDocument, type CaliperDocument, type DesignVariable } from "../core/types.ts"
import {
  importRollbackIsCurrent,
  type ImportRollbackRecord,
} from "./importRollbackGate.ts"

/** 导入成功后的库:一个 variable */
function importedDoc(): CaliperDocument {
  const v: DesignVariable = { id: "var-imported", name: "spacing.page", category: "spacing", values: { "*": 8 } }
  return { ...emptyDocument(), variables: [v] }
}

/** 用户在导入后做了一次编辑:换了对象(哪怕内容看着一样) */
function editedDoc(base: CaliperDocument): CaliperDocument {
  return { ...base }
}

function record(doc: CaliperDocument): ImportRollbackRecord {
  return {
    beforeDoc: { ...emptyDocument() },
    importedDoc: doc,
    strategy: "merge",
    bindingsApplied: false,
  }
}

test("场景 2(即时撤销):导入后库文档没被换过 → 回退可用", () => {
  const doc = importedDoc()
  assert.equal(importRollbackIsCurrent(record(doc), doc), true)
})

test("场景 1(后续编辑):导入后用户编辑过 → 回退不可用,不会被 commit 覆盖", () => {
  const doc = importedDoc()
  const afterEdit = editedDoc(doc)
  assert.equal(importRollbackIsCurrent(record(doc), afterEdit), false)
  // 编辑即使「内容上看不出差别」也必须拦住 —— 判据是对象换没换,不是内容像不像
  const sameContentEdited: CaliperDocument = { ...doc, variables: [...doc.variables] }
  assert.equal(importRollbackIsCurrent(record(doc), sameContentEdited), false)
})

test("场景 3(异步竞态):记录时身份就是 merged.doc,等待期间被换掉 → 判据为假", () => {
  // importDocument 里:record.importedDoc = merged.doc;等待结束后拿 docRef.current 再判
  const mergedDoc = importedDoc()
  const rec = record(mergedDoc)
  // 异步等待期间外部合流 / 编辑换掉了 docRef.current
  const replacedDuringWait = editedDoc(mergedDoc)
  assert.equal(importRollbackIsCurrent(rec, replacedDuringWait), false)
  // 没人动过 → 仍然可用
  assert.equal(importRollbackIsCurrent(rec, mergedDoc), true)
})

test("空值安全:回退记录为 null / 当前文档为 null → 一律不可用", () => {
  const doc = importedDoc()
  assert.equal(importRollbackIsCurrent(null, doc), false)
  assert.equal(importRollbackIsCurrent(record(doc), null), false)
  assert.equal(importRollbackIsCurrent(null, null), false)
})

test("beforeDoc / strategy / bindingsApplied 不影响可用性判定", () => {
  const doc = importedDoc()
  const base = record(doc)
  assert.equal(importRollbackIsCurrent({ ...base, beforeDoc: emptyDocument() }, doc), true)
  assert.equal(importRollbackIsCurrent({ ...base, strategy: "replace" }, doc), true)
  assert.equal(importRollbackIsCurrent({ ...base, bindingsApplied: true }, doc), true)
})

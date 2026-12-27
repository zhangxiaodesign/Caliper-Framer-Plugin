import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const here = path.dirname(fileURLToPath(import.meta.url))
const settingsSrc = readFileSync(path.join(here, "SettingsPanel.tsx"), "utf8")
const useCaliperSrc = readFileSync(path.join(here, "useCaliper.ts"), "utf8")
const permissionsSrc = readFileSync(path.join(here, "../core/permissions.ts"), "utf8")

describe("D5: Import JSON auto decision dialog & safe rollback gates", () => {
  it("validates picked JSON file with importFromJson before opening Merge/Replace dialog", () => {
    assert.match(settingsSrc, /const handleFileSelect\s*=\s*async/)
    assert.match(settingsSrc, /const parsed\s*=\s*importFromJson\(content\)/)
    assert.match(settingsSrc, /if\s*\(!parsed\.doc\)/)
    assert.match(settingsSrc, /setFileDecisionDialog\(\{/)
    assert.match(settingsSrc, /title=\{t\("io\.fileDecisionTitle"\)\}/)
  })

  it("wraps disabled Merge and Replace buttons in span with io.importDisabledHint ", () => {
    const matches = settingsSrc.match(/<span title=\{!hasText \? t\("io\.importDisabledHint"\) : undefined\}>/g)
    assert.equal(matches?.length, 2, "Both Merge and Replace disabled tooltips must be carried by outer span")
  })

  it("snapshots beforeDoc prior to import commit and exposes guarded undoLastImport", () => {
    assert.match(useCaliperSrc, /const beforeDoc: CaliperDocument\s*=/)
    // 起记录体改成带 merged.doc 身份的对象,再经身份判据才落 state
    assert.match(useCaliperSrc, /setLastImportRollback\(record\)/)
    assert.match(useCaliperSrc, /const undoLastImport\s*=\s*useCallback/)
    assert.match(useCaliperSrc, /ensureAllowed\("library\.import"\)/)
    assert.match(useCaliperSrc, /if\s*\(libraryCleared\)\s*setLastImportRollback\(null\)/)
    assert.match(permissionsSrc, /undoLastImport:\s*"library\.import"/)
  })

  it("renders rollback bar only when lastImportRollback is present and does not duplicate button label", () => {
    assert.match(settingsSrc, /tf\.lastImportRollback\s*!==\s*null/)
    assert.match(settingsSrc, /className="io-rollback-row"/)
    assert.match(settingsSrc, /tf\.lastImportRollback\.strategy === "replace" \? "io\.replace" : "io\.merge"/)
  })
})

describe("t-93w4b: 撤销导入不得覆盖后续变量库编辑（身份闸门接线）", () => {
  it("记录回退时钉住 merged.doc 身份，且异步等待期间库被换掉就不记录", () => {
    // 记录体里必须带 importedDoc: merged.doc（引用，不是深拷贝）
    assert.match(useCaliperSrc, /const record: ImportRollbackRecord = \{/)
    assert.match(useCaliperSrc, /importedDoc: merged\.doc,/)
    // 记录前先拿 docRef.current（异步等待后的最新值）过同一判据，过期就不记
    assert.match(useCaliperSrc, /if \(importRollbackIsCurrent\(record, docRef\.current\)\) \{\s*setLastImportRollback\(record\)/s)
  })

  it("场景 1（后续编辑）：暴露的 lastImportRollback 渲染时派生，库文档一换入口就撤回", () => {
    // 返回值里的 lastImportRollback 必须是「当前 doc 仍是导入后那个对象」才暴露
    assert.match(
      useCaliperSrc,
      /lastImportRollback: importRollbackIsCurrent\(lastImportRollback, doc\) \? lastImportRollback : null,/
    )
  })

  it("场景 3（异步竞态）：undoLastImport 执行时用 docRef.current 再查一次才许 commit", () => {
    assert.match(
      useCaliperSrc,
      /if \(!importRollbackIsCurrent\(lastImportRollback, docRef\.current\)\) \{\s*setLastImportRollback\(null\)\s*return false\s*\}/s
    )
    // 复查必须在 commit(beforeDoc) 之前
    const guard = useCaliperSrc.indexOf("importRollbackIsCurrent(lastImportRollback, docRef.current)")
    const commitBefore = useCaliperSrc.indexOf("if (!commit(beforeDoc)) return false")
    assert.ok(guard !== -1 && commitBefore !== -1 && guard < commitBefore, "身份复查必须先于 commit(beforeDoc)")
  })

  it("场景 2（即时撤销）：权限守卫与即时落盘保留，未被身份闸门削弱", () => {
    // 权限守卫仍在
    assert.match(useCaliperSrc, /ensureAllowed\("library\.import"\)/)
    // 即时回退仍在：commit(beforeDoc) 后取消防抖、立刻 flush
    assert.match(useCaliperSrc, /if \(!commit\(beforeDoc\)\) return false/)
    assert.match(useCaliperSrc, /clearTimeout\(persistTimer\.current\)/)
  })
})

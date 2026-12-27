import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

/**
 * 路线图 B2:面板改组名的源码闸门 —— 双击才进编辑、单击仍开合、不加新按钮、
 * 一次提交走一批写库。行为层的纯逻辑在 core/groupRename.test.ts。
 */
const panel = readFileSync(new URL("./CaliperPanel.tsx", import.meta.url), "utf8")
const useCaliper = readFileSync(new URL("./useCaliper.ts", import.meta.url), "utf8")

function subgroupSource(): string {
  const start = panel.indexOf("function VariableSubgroup(")
  assert.ok(start > 0, "VariableSubgroup 仍在")
  const end = panel.indexOf("function ChipSelect(", start)
  assert.ok(end > start, "VariableSubgroup 后面是 ChipSelect")
  return panel.slice(start, end)
}

test("单击仍是原生 summary 开合,双击才进编辑", () => {
  const source = subgroupSource()
  assert.ok(source.includes("<details"), "分组仍是 <details>")
  assert.ok(
    source.includes("onToggle={e => onToggle(e.currentTarget.open)}"),
    "开合仍由 details 的 onToggle 记录"
  )
  assert.ok(source.includes("<CollapsibleHeader as=\"summary\""), "非编辑态仍用共享折叠头")
  assert.match(source, /onDoubleClick=\{e => \{/, "双击才进编辑")
  assert.ok(source.includes("setDraft(namespace)"), "双击把标题换成输入框草稿")
  assert.ok(!source.includes("onClick={() => setDraft"), "不许单击进编辑")
  assert.ok(
    source.includes("summary.parentElement !== e.currentTarget"),
    "只认本组自己的 summary,双击组里的 variable 行不带出组改名"
  )
})

test("只读 / 无权限时双击无效(和单个改名同一禁用条件)", () => {
  const source = subgroupSource()
  assert.match(source, /if \(disabled \|\| draft !== null\) return/, "禁用时双击不进入编辑")
  assert.match(source, /disabled=\{disabled\}/, "输入框继承同一个 disabled")
  assert.ok(source.includes("readOnlyTitle"), "沿用现有的只读原因 title")
})

test("回车提交,Esc / 失焦取消", () => {
  const source = subgroupSource()
  assert.match(source, /e\.key === "Enter"/)
  assert.match(source, /e\.key === "Escape"/)
  assert.match(source, /onBlur=\{\(\) => setDraft\(null\)\}/)
  assert.ok(source.includes('className="rename"'), "复用现有 rename 输入样式类")
})

test("编辑态点输入框不再开合分组", () => {
  const source = subgroupSource()
  assert.ok(source.includes("onClick={e => e.preventDefault()}"), "编辑态吞掉 summary 的原生开合")
})

test("不加新按钮 / 新行 —— 组头里只有一个输入框", () => {
  const source = subgroupSource()
  assert.equal((source.match(/<button/g) ?? []).length, 0, "VariableSubgroup 里不许出现按钮")
  assert.equal((source.match(/<input/g) ?? []).length, 1, "只有那一个就地改名输入框")
  assert.ok(!source.includes("lib-row"), "不许加新行")
})

test("提交走 useCaliper.renameGroup,一次写一批", () => {
  const start = useCaliper.indexOf("const renameGroup = async (")
  assert.ok(start > 0, "renameGroup 仍在")
  const end = useCaliper.indexOf("/** 设某个断点下的值", start)
  const body = useCaliper.slice(start, end)
  assert.ok(body.includes("planGroupRename("), "先算计划(纯函数)")
  assert.ok(body.includes('ensureAllowed("library.updateVariable")'), "和改值 / 单个改名同一权限")
  assert.equal((body.match(/await commit\(/g) ?? []).length, 1, "一次 commit = 一个批次")
  assert.ok(!body.includes("updateVariable("), "不许逐条调用单个改名")
  assert.ok(body.includes("if (!written) return { ok: false, code: \"WRITE_FAILED\" }"))
})

test("成功后组展开记忆跟到新组名;失败只写状态条不改库", () => {
  const start = panel.indexOf("const renameSubgroup = async")
  assert.ok(start > 0, "renameSubgroup 仍在")
  const end = panel.indexOf("const renderVariable", start)
  const body = panel.slice(start, end)
  assert.ok(body.includes("tf.renameGroup("), "面板走同一个写库入口")
  assert.ok(body.includes("migrateGroupViewMemory("), "视图记忆键一起迁")
  assert.ok(body.includes("if (!result.ok)"), "失败分支存在")
  assert.ok(body.indexOf("tf.setStatus(") < body.indexOf("migrateGroupViewMemory("), "先判失败再写记忆")
  assert.ok(!body.includes("updateVariable("), "不许绕过 planGroupRename")
})

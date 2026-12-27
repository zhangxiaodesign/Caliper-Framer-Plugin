/**
 * 第 5b 期:面板和 CLI 用同一个项目 id 来源。
 *
 * 起因:面板用 `getProjectInfo().id`(哈希),CLI 导出写 `--project` 的网址 id,
 * 同一项目导出再导回,绑定全被当成别的项目跳过。判定逻辑的行为测试在
 * `src/storage/portable.test.ts` 和 `cli/lib/exchange.test.ts`;这里锁住面板侧
 * 的接线,避免再换回别的 id 来源。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8")
const adapter = read("../adapters/framerAdapter.ts")
const useCaliper = read("./useCaliper.ts")

test("第 5b 期:面板的 getProjectId 取自 getProjectInfo().id", () => {
  const start = adapter.indexOf("export async function getProjectId")
  assert.ok(start >= 0, "getProjectId 应该还在适配层")
  const body = adapter.slice(start, adapter.indexOf("}", start) + 1)
  assert.match(body, /framer\.getProjectInfo\(\)/)
  assert.match(body, /info\.id/)
})

test("第 5b 期:面板导出和导入绑定都用 getProjectId,不传网址 id", () => {
  const exportStart = useCaliper.indexOf("const exportDocument")
  assert.ok(exportStart >= 0, "exportDocument 应该还在")
  const exportRegion = useCaliper.slice(exportStart, useCaliper.indexOf("}, [])", exportStart))
  assert.match(exportRegion, /framerAdapter\.getProjectId\(\)/)
  assert.match(exportRegion, /projectId,/)

  const applyStart = useCaliper.indexOf("const applyImportedBindings")
  assert.ok(applyStart >= 0, "applyImportedBindings 应该还在")
  const applyRegion = useCaliper.slice(applyStart, useCaliper.indexOf("const importDocument", applyStart))
  assert.match(applyRegion, /framerAdapter\.getProjectId\(\)/)
  assert.match(applyRegion, /projectId,/)
  assert.ok(!applyRegion.includes("projectUrlId"), "面板拿不到网址 id,不该传")
})

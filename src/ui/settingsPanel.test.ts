/**
 * SettingsPanel 结构闸门。
 *
 * qa 走查发现「同步整站前先确认」在 Sync / Confirmations 两个区块**重复**了同一个
 * 偏好开关(五语言都重复),用户会误以为是两个不同开关。已合并成 Confirmations 一节的
 * 单开关。这里用 AST 锁住:SettingsPanel 里 `writeConfirmSync(`(真实调用,非 import)
 * 必须恰好出现 1 处 —— 防止有人再往 Sync 区塞一个同样的开关回去。
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const src = readFileSync(fileURLToPath(new URL("./SettingsPanel.tsx", import.meta.url)), "utf8")

test("SettingsPanel 里确认同步开关只出现一处(合并进 Confirmations)", () => {
  // 包一层 import 的右花括号之后,数真实调用点
  const importEnd = src.indexOf("} from")
  const body = src.slice(importEnd)
  const call = "writeConfirmSync("
  const occurrences = body.split(call).length - 1
  assert.equal(
    occurrences,
    1,
    `writeConfirmSync 真实调用应为 1(合并后只在 Confirmations 一节),实际 ${occurrences}`
  )
})

test("Sync 区块不应再拖一个同步前确认开关(只剩 auto-sync)", () => {
  // Sync 区块从 block-sync 到 block-confirmations 之间,不应出现 settings.confirmSync
  const syncBlockStart = src.indexOf("block-sync")
  const confirmationsStart = src.indexOf("block-confirmations")
  assert.ok(syncBlockStart >= 0 && confirmationsStart > syncBlockStart, "找不到区块边界")
  const syncBlock = src.slice(syncBlockStart, confirmationsStart)
  assert.ok(!syncBlock.includes("settings.confirmSync"), "Sync 区块还残留同步前确认开关(S1)")
  // 但整文件仍有一处 Confirmations 的 settings.confirmSync(合并后保留的那个)
  // 用带右引号的精确串,避免把 confirmSyncHint 的前缀也算进去
  const exact = `t("settings.confirmSync")`
  const whole = src.split(exact).length - 1
  assert.equal(whole, 1, "settings.confirmSync 文案应恰好 1 处")
})

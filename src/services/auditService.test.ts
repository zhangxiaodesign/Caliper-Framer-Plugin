/**
 * 审计的「已绑」判定 —— 纯函数部分(boundVariableSlots)。
 * 字面量槽不是「已绑 variable」,审计不把它算进去。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { boundVariableSlots } from "./auditService.ts"
import type { Binding } from "../core/types.ts"

test("boundVariableSlots: 只把 variable 引用算已绑", () => {
  const bindings: Binding[] = [
    { property: "padding", slot: "top", variable: "spacing.card" },
    { property: "padding", slot: "left", value: 12 }, // 字面量 —— 不算
  ]
  const bound = boundVariableSlots(bindings)
  assert.deepEqual(bound, new Set(["padding:top"]))
})

test("boundVariableSlots: 空绑定 → 空集合", () => {
  assert.deepEqual(boundVariableSlots([]), new Set())
})

/**
 * 库文件(code file)容量估算 —— 写成可重复运行的脚本式测试。
 *
 * 场景:500 个 variable × 5 个断点 + 50 个预设 + 200 条退休记录,
 * 约为规划方估计的重度用户上限的两倍。输出 UTF-8 字节数,供回报比对实测容量。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { serialize } from "./storage/serialize.ts"
import { CODE_FILE_HARD_LIMIT_BYTES } from "./storage/librarySize.ts"
import { SCHEMA_VERSION, type CaliperDocument } from "./core/types.ts"
import { SLOTS, type FusedProperty, type Slot } from "./core/cssValue.ts"

const PROPERTIES = Object.keys(SLOTS) as FusedProperty[]

function heavyDocument(): CaliperDocument {
  const breakpoints = Array.from({ length: 5 }, (_, i) => ({
    id: `bp_${i}`,
    name: ["Phone", "Tablet", "Desktop", "Desktop XL", "Wide"][i],
    order: 400 + i * 400,
    isPrimary: i === 2,
  }))

  const variables = Array.from({ length: 500 }, (_, i) => ({
    // 名字偏长(约 20 字符),贴近真实但偏重度的命名
    id: `v_${i.toString(36).padStart(6, "0")}`,
    name: `spacing.card.section.${i}`,
    category: (i % 2 === 0 ? "spacing" : "radius") as "spacing" | "radius",
    values: Object.fromEntries(breakpoints.map(bp => [bp.id, (i % 24) * 4 + 4])),
  }))

  const presets = Array.from({ length: 50 }, (_, i) => ({
    id: `p_${i.toString(36).padStart(6, "0")}`,
    name: `Preset number ${i}`,
    bindings: PROPERTIES.flatMap(property =>
      (SLOTS[property] as readonly Slot<FusedProperty>[]).map(slot => ({
        property,
        slot,
        variable: `v_${((i + slot.length) % 500).toString(36).padStart(6, "0")}`,
      }))
    ),
    links: { padding: [["top", "bottom"]] },
  }))

  const retired = Array.from({ length: 200 }, (_, i) => ({
    id: `v_r${i.toString(36).padStart(5, "0")}`,
    name: `retired.variable.${i}`,
    category: "spacing" as const,
  }))

  return { schema: SCHEMA_VERSION, breakpoints, variables, presets, retired }
}

test("/ R34 附二:重度库估算(500 variable × 5 断点 + 50 预设 + 200 退休)", () => {
  const doc = heavyDocument()
  const text = serialize(doc)
  const bytes = new TextEncoder().encode(text).length
  // 给规划方看的原始数字(跑到 `node --test src/libraryCapacity.test.ts` 会打印)
  console.log(`[library-capacity] heavy library serialize = ${bytes} B (${(bytes / 1024).toFixed(1)} KB)`)
  assert.ok(bytes > 0)
  // 附二:author 2026-09-23 真机实测 code file 编译后硬上限 = 1,048,576 B(1 MiB)。
  // 紧凑序列化后重度库必须 ≤ 1 MiB 的 16%,给编译外壳与更重的库留余量。
  // 15% → 16%:B4 给 anchor 四条 pin 后,「50 个预设 × 全部属性」的合成重度库
  // 自然多出一档属性;实测仍只占 1 MiB 的 15.5%,离硬上限还很远。
  assert.ok(
    bytes <= CODE_FILE_HARD_LIMIT_BYTES * 0.16,
    `重度库估算 ${bytes} B,超过 1 MiB 的 16%(${Math.round(CODE_FILE_HARD_LIMIT_BYTES * 0.16)} B)`
  )
})

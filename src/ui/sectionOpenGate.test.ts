import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const panel = readFileSync(new URL("./CaliperPanel.tsx", import.meta.url), "utf8")

// 负责人 11-17 真机:尺寸分区点不开 —— 展开状态表漏了 size,open.size 永远是 undefined。
// 每个 LayerSection 用到的 open.<key> 都必须在展开状态表里有一项。
test("Layer 页每个分区的 open.<key> 都在展开状态表里", () => {
  const table = panel.match(/const open: Record<string, boolean> = \{([\s\S]*?)\n {2}\}/)
  assert.ok(table, "找不到展开状态表")
  const keys = new Set([...table[1].matchAll(/^\s*(\w+):/gm)].map(m => m[1]))
  const used = new Set([...panel.matchAll(/open=\{open\.(\w+)\}/g)].map(m => m[1]))
  assert.ok(used.size >= 4)
  for (const key of used) assert.ok(keys.has(key), `展开状态表缺 ${key}`)
})

// 负责人 11-17 真机:尺寸格子全显示「—」—— 选中图层的格子值漏传 sizeState(grid / anchor 都传了)。
test("选中图层的格子值带上 grid / size / anchor 三个独立字段的画布状态", () => {
  const hook = readFileSync(new URL("./useCaliper.ts", import.meta.url), "utf8")
  const line = hook.split("\n").find(l => l.includes("values: { ...snapshot.values"))
  assert.ok(line, "找不到格子值的组装行")
  for (const key of ["gridState", "sizeState", "anchorState"]) {
    assert.ok(line.includes(`${key}: snapshot.${key}`), `格子值缺 ${key}`)
  }
})

// 负责人 11-17 真机:圆角输入 50% 后整个面板一直是「忙碌」,尺寸等格子全被禁用 ——
// setAnchorRaw / setSizeRaw / setRadiusRaw 只 setBusy(true),从不复位。
test("每个打开忙碌状态的写路径都在 finally 里复位", () => {
  const hook = readFileSync(new URL("./useCaliper.ts", import.meta.url), "utf8")
  const on = (hook.match(/setBusy\(true\)/g) ?? []).length
  const off = (hook.match(/setBusy\(false\)/g) ?? []).length
  assert.ok(on > 0)
  assert.equal(off, on, `setBusy(true) ${on} 处,setBusy(false) ${off} 处`)
  for (const name of ["setAnchorRaw", "setSizeRaw", "setRadiusRaw"]) {
    const start = hook.indexOf(`const ${name} = useCallback(`)
    assert.ok(start >= 0, `找不到 ${name}`)
    const body = hook.slice(start, hook.indexOf("\n  )", start))
    assert.match(body, /finally \{[\s\S]*?setBusy\(false\)/, `${name} 的 finally 没复位忙碌`)
  }
})

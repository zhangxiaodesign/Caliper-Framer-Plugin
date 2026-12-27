import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

// 图标必须内联 + currentColor：外链资源不会被 Vite 打进 dist,
// mask 加载失败会退化成实心块
test("no icon references an asset outside the vite root", () => {
  const src = readFileSync(new URL("./ui/Icons.tsx", import.meta.url), "utf8")
  assert.ok(!src.includes("import.meta.url"), "Icons.tsx must not resolve external asset URLs")
  assert.ok(!/maskImage|WebkitMaskImage/.test(src), "Icons.tsx must not use CSS mask for glyphs")
})

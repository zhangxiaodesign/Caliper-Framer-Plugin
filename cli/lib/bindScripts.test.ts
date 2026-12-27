/**
 * 第 3c 期:Framer 脚本的生成与解析。
 *
 * 这里不跑 Framer,只锁住生成脚本里的**顺序和边界**:
 * 已经是目标值算成功(写主断点会连带改副本)、写后必须读回、只写点名的属性。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  CANVAS_MARKER,
  PAIRING_MARKER,
  buildCanvasWriteScript,
  buildPairingScript,
  parseCanvasWrite,
  parsePairing,
} from "./bindScripts.ts"
import { CliError } from "./errors.ts"

test("画布脚本:非 sticky 已经是目标值时先判成功,再判「别人改过」", () => {
  const script = buildCanvasWriteScript({ items: [{ nodeId: "n1", property: "gap", expected: "30px", next: "24px 30px" }] })
  // 非 sticky 分支:目标值判定在冲突判定之前(sticky 有自己的一套,见下面的专项测试)
  const branch = script.indexOf("// 已经是目标值 → 成功,不写")
  const atTarget = script.indexOf("current === item.next", branch)
  const conflict = script.indexOf("canvas value changed after the dry run", branch)
  assert.ok(branch >= 0 && atTarget >= 0 && conflict >= 0)
  assert.ok(atTarget < conflict, "目标值判定必须在冲突判定之前")
  assert.match(script, /setAttributes/)
  assert.match(script, /readback/)
})

test("画布脚本:只写点名的属性,不碰 plugin data、不重试写", () => {
  const script = buildCanvasWriteScript({ items: [] })
  assert.doesNotMatch(script, /setPluginData/)
  assert.equal(script.includes("await node.setAttributes(update)"), true)
  assert.equal(script.split("setAttributes").length - 1, 1, "一批只写一次,没有重试写路径")
})

test("配对脚本:只读元数据,不写任何东西", () => {
  const script = buildPairingScript()
  assert.doesNotMatch(script, /setAttributes|setPluginData|createCodeFile|setFileContent/)
  assert.match(script, /originalId/)
  assert.match(script, /isReplica/)
})

test("parsePairing:过滤坏条目,字段补默认值", () => {
  const stdout = `${PAIRING_MARKER}${JSON.stringify({
    nodes: [
      { id: "n1", originalId: "n0", isReplica: true, isBreakpoint: false },
      { id: "", originalId: null },
      { originalId: "n0" },
      { id: "n2" },
    ],
    errors: [{ id: "x", message: "boom" }, "nope"],
  })}`
  const parsed = parsePairing(stdout)
  assert.deepEqual(parsed.nodes.map(node => node.id), ["n1", "n2"])
  assert.equal(parsed.nodes[0]?.originalId, "n0")
  assert.equal(parsed.nodes[1]?.originalId, null)
  assert.deepEqual(parsed.errors, [{ id: "x", message: "boom" }])
})

test("parseCanvasWrite:未知状态按 error,缺字段补 null", () => {
  const stdout = `${CANVAS_MARKER}${JSON.stringify({
    items: [
      { nodeId: "n1", property: "gap", status: "ok", current: "24px", readback: "24px" },
      { nodeId: "n2", property: "gap", status: "weird" },
      { nope: true },
    ],
  })}`
  const items = parseCanvasWrite(stdout)
  assert.equal(items.length, 2)
  assert.equal(items[0]?.status, "ok")
  assert.equal(items[1]?.status, "error")
  assert.equal(items[1]?.current, null)
})

test("缺标记 → BAD_EXEC_OUTPUT,不静默当成功", () => {
  assert.throws(
    () => parseCanvasWrite("nothing here"),
    (error: unknown) => error instanceof CliError && error.code === "BAD_EXEC_OUTPUT"
  )
})

test("第 4a 期 画布脚本先认 Framer 原生变量,不写", () => {
  const script = buildCanvasWriteScript({
    items: [{ nodeId: "n1", property: "gap", expected: null, next: "24px" }],
  })
  const reference = script.indexOf("isReference(current)")
  const write = script.indexOf("node.setAttributes")
  assert.ok(reference >= 0 && write >= 0)
  assert.ok(reference < write, "原生变量判定必须在写之前")
  assert.match(script, /framer-variable/)
})

test("第 4a 期 配对脚本带目标节点,全局列表缺它时从祖先子树补", () => {
  const script = buildPairingScript("n1")
  assert.match(script, /getNodesWithType/)
  assert.match(script, /getChildren/)
  assert.match(script, /"n1"/)
})

test("parseCanvasWrite:认 framer-variable 状态", () => {
  const stdout = `${CANVAS_MARKER}${JSON.stringify({
    items: [{ nodeId: "n1", property: "gap", status: "framer-variable" }],
  })}`
  assert.equal(parseCanvasWrite(stdout)[0]?.status, "framer-variable")
})

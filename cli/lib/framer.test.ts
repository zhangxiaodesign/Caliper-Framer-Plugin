import { test } from "node:test"
import assert from "node:assert/strict"

import { CliError } from "./errors.ts"
import {
  buildExecProgram,
  execScriptError,
  extractBranchChange,
  extractCapturedOutput,
  formatBranchChangeWarning,
  looksLikeAuthError,
  normalizeExecOutput,
  parseOpenProjectResult,
  resolveMcpRemoteEntry,
} from "./framer.ts"
import { CALIPER_CAPTURE_VAR } from "./framerShim.ts"

test("exec 程序拼接:shim + 脚本 + 尾部 return,顺序不破坏", () => {
  const program = buildExecProgram("p1", "const a = 1\nconsole.log(\"x\")")
  assert.ok(program.includes("const framer = {"), "含 shim")
  assert.ok(program.includes("const a = 1"), "含脚本")
  assert.ok(program.endsWith(`\nreturn { ${CALIPER_CAPTURE_VAR} }`), "尾部追加 return")
  assert.ok(program.indexOf("const a = 1") < program.indexOf(`return { ${CALIPER_CAPTURE_VAR} }`), "return 在脚本之后")
})

test("捕获输出提取:字符串原样,数组拼行,缺失返回 null", () => {
  assert.equal(extractCapturedOutput({ [CALIPER_CAPTURE_VAR]: "CALIPER_JSON:{}" }), "CALIPER_JSON:{}")
  assert.equal(extractCapturedOutput({ [CALIPER_CAPTURE_VAR]: ["a", "b", 3] }), "a\nb")
  assert.equal(extractCapturedOutput({ result: 1 }), null)
  assert.equal(extractCapturedOutput(null), null)
})

test("exec 脚本错误:output.error 如实取出,正常输出返回 null", () => {
  assert.equal(execScriptError({ error: "TypeError: nope", errorType: "script_error" }), "TypeError: nope")
  assert.equal(execScriptError({ output: "CALIPER_JSON:{}", tree: { changedNodeCount: 0 } }), null)
  assert.equal(execScriptError({ error: "" }), null)
  assert.equal(execScriptError({ error: 42 }), null)
})

test("open_project:首行格式解析出会话句柄和项目 id", () => {
  const parsed = parseOpenProjectResult(
    "Opened projExample123456789. Pass session bPGG7B to every tool that works on it.\n\nREADME follows…"
  )
  assert.deepEqual(parsed, { session: "bPGG7B", projectId: "projExample123456789" })
})

test("mcp-remote 入口指向本地锁定包,不走 npx 动态拉取", () => {
  const entry = resolveMcpRemoteEntry()
  assert.match(entry, /node_modules[/\\]mcp-remote[/\\]dist[/\\]proxy\.js$/)
})

test("open_project:句柄和 id 缺失时以 BAD_EXEC_OUTPUT 报错", () => {
  for (const text of ["", "no handle here", "Opened project. Pass session"]) {
    assert.throws(
      () => parseOpenProjectResult(text),
      (error: unknown) =>
        error instanceof CliError && error.code === "BAD_EXEC_OUTPUT",
      `should reject: ${JSON.stringify(text)}`
    )
  }
})

test("exec 输出归一:剥掉每行的 [log] 前缀,其它行原样", () => {
  const raw = [
    "Read-only probe",
    "[log] CALIPER_JSON:{\"a\":1}",
    "[log] line two",
    "plain line",
  ].join("\n")
  assert.equal(
    normalizeExecOutput(raw),
    "Read-only probe\nCALIPER_JSON:{\"a\":1}\nline two\nplain line"
  )
})

test("exec 输出归一:只剥行首前缀,行中间的 [log] 不动", () => {
  assert.equal(normalizeExecOutput("[log] CALIPER_READ:[log] nested"), "CALIPER_READ:[log] nested")
})

test("登录失败识别:auth / sign-in / 401 类文本算,普通 exec 错误不算", () => {
  assert.equal(looksLikeAuthError("Please authenticate by visiting https://…"), true)
  assert.equal(looksLikeAuthError("Authorization required"), true)
  assert.equal(looksLikeAuthError("HTTP 401 unauthorized"), true)
  assert.equal(looksLikeAuthError("Framer exec failed: unknown property \"nope\""), false)
})

test("branchChange:从 exec 输出里取出,没有返回 null", () => {
  assert.equal(extractBranchChange({ result: {} }), null)
  const change = { previousBranch: { id: "main", title: "main" }, activeBranch: { id: "caliper-bind", title: "caliper-bind" } }
  assert.deepEqual(extractBranchChange({ branchChange: change }), change)
  assert.deepEqual(extractBranchChange({ change }), change)
})

test("branchChange 警示文案带上前后分支名", () => {
  const warning = formatBranchChangeWarning({
    previousBranch: { title: "main" },
    activeBranch: { id: "caliper-bind", title: "caliper-bind" },
  })
  assert.match(warning, /"caliper-bind"/)
  assert.match(warning, /"main"/)
  assert.match(warning, /not on main/)
})

test("branchChange:缺分支信息时用占位符,不炸", () => {
  const warning = formatBranchChangeWarning({})
  assert.match(warning, /\?/)
  assert.match(warning, /not on main/)
})

import { test } from "node:test"
import assert from "node:assert/strict"

import {
  READ_MARKER,
  WRITE_MARKER,
  buildReadbackScript,
  buildWriteScript,
  parseReadback,
  parseWriteResult,
} from "./writeScripts.ts"
import { CliError } from "./errors.ts"

type AsyncScript = (...args: unknown[]) => Promise<unknown>
type AsyncFunctionConstructor = new (...args: string[]) => AsyncScript
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as AsyncFunctionConstructor

interface FakeFile {
  name: string
  content: string
  setFileContent(code: string): Promise<unknown>
}

interface FakeFramer {
  getCodeFiles(): Promise<FakeFile[]>
  createCodeFile(name: string, code: string): Promise<FakeFile>
  isAllowedTo?(action: string): boolean
}

async function run(script: string, framer: FakeFramer): Promise<string[]> {
  const logged: string[] = []
  const fakeConsole = { log: (line: string) => logged.push(String(line)) }
  const fn = new AsyncFunction("framer", "console", script)
  await fn(framer, fakeConsole)
  return logged
}

function file(name: string, content: string, onWrite?: (code: string) => void): FakeFile {
  return {
    name,
    content,
    async setFileContent(code: string) {
      this.content = code
      onWrite?.(code)
      return this
    },
  }
}

function plainFramer(files: FakeFile[], options: { allowed?: (action: string) => boolean } = {}): FakeFramer {
  return {
    async getCodeFiles() {
      return files
    },
    async createCodeFile(name: string, code: string) {
      const created = file(name, code)
      files.push(created)
      return created
    },
    isAllowedTo: options.allowed ?? (() => true),
  }
}

test("写脚本:期望一致 → 写入并读回 ok", async () => {
  const write = file("CaliperVariables.ts", "old")
  const framer = plainFramer([write])
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: "old", next: "new", waitMs: 0 }),
    framer
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "ok")
  assert.equal(result.wrote, true)
  assert.equal(result.readback, "new")
  assert.equal(write.content, "new")
})

test("写脚本:现状不同 → conflict,一个字节都不写", async () => {
  const write = file("CaliperVariables.ts", "someone else")
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: "old", next: "new", waitMs: 0 }),
    plainFramer([write])
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "conflict")
  assert.equal(result.current, "someone else")
  assert.equal(result.wrote, false)
  assert.equal(write.content, "someone else")
})

test("写脚本:文件不存在且期望不存在 → createCodeFile", async () => {
  const files: FakeFile[] = []
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: null, next: "fresh", waitMs: 0 }),
    plainFramer(files)
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "ok")
  assert.equal(files[0]?.content, "fresh")
})

test("写脚本:读回滞后几秒,重读后一致", async () => {
  let reads = 0
  let visible = "old"
  const framer: FakeFramer = {
    async getCodeFiles() {
      reads++
      return [
        {
          name: "CaliperVariables.ts",
          content: visible,
          async setFileContent(code: string) {
            // 第一次读回仍是旧值,第二次才看到新内容
            setTimeout(() => {
              visible = code
            }, 0)
            return this
          },
        },
      ]
    },
    async createCodeFile() {
      throw new Error("should not create")
    },
    isAllowedTo: () => true,
  }
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: "old", next: "new", waitMs: 10, attempts: 4 }),
    framer
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "ok")
  assert.ok(reads >= 3, `expected at least 3 reads, got ${reads}`)
})

test("写脚本:读回一直不一致 → readback-mismatch,不重写", async () => {
  let writes = 0
  const framer: FakeFramer = {
    async getCodeFiles() {
      return [
        {
          name: "CaliperVariables.ts",
          content: "old",
          async setFileContent() {
            writes++
            return this
          },
        },
      ]
    },
    async createCodeFile() {
      throw new Error("should not create")
    },
    isAllowedTo: () => true,
  }
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: "old", next: "new", waitMs: 1, attempts: 2 }),
    framer
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "readback-mismatch")
  assert.equal(writes, 1)
})

test("写脚本:没权限时不动文件", async () => {
  const write = file("CaliperVariables.ts", "old")
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: "old", next: "new", waitMs: 0 }),
    plainFramer([write], { allowed: () => false })
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "permission")
  assert.equal(result.wrote, false)
  assert.equal(write.content, "old")
})

test("写脚本:宿主抛错时如实报 error,不重试", async () => {
  const framer: FakeFramer = {
    async getCodeFiles() {
      return [
        {
          name: "CaliperVariables.ts",
          content: "old",
          async setFileContent() {
            throw new Error("connection lost")
          },
        },
      ]
    },
    async createCodeFile() {
      throw new Error("should not create")
    },
    isAllowedTo: () => true,
  }
  const logged = await run(
    buildWriteScript({ fileName: "CaliperVariables.ts", expected: "old", next: "new", waitMs: 0 }),
    framer
  )
  const result = parseWriteResult(logged.join("\n"))
  assert.equal(result.status, "error")
  assert.match(result.detail ?? "", /connection lost/)
})

test("只读读回脚本返回原文", async () => {
  const logged = await run(buildReadbackScript("CaliperVariables.ts"), plainFramer([file("CaliperVariables.ts", "content")]))
  assert.deepEqual(parseReadback(logged.join("\n")), { content: "content", exists: true, error: null })
})

test("标记缺失或坏 JSON 报 BAD_EXEC_OUTPUT", () => {
  assert.throws(
    () => parseWriteResult("nothing"),
    (error: unknown) => error instanceof CliError && error.code === "BAD_EXEC_OUTPUT"
  )
  assert.throws(
    () => parseWriteResult(`${WRITE_MARKER}{oops`),
    (error: unknown) => error instanceof CliError && error.code === "BAD_EXEC_OUTPUT"
  )
  assert.throws(
    () => parseReadback(`${READ_MARKER}{oops`),
    (error: unknown) => error instanceof CliError && error.code === "BAD_EXEC_OUTPUT"
  )
})

test("写脚本只碰代码文件,不碰画布", () => {
  const script = buildWriteScript({ fileName: "CaliperVariables.ts", expected: null, next: "x" })
  assert.ok(!/setAttributes|setPluginData|\.remove\(/.test(script))
  assert.match(script, /setFileContent/)
  assert.match(script, /createCodeFile/)
})

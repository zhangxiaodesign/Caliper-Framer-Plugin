/**
 * 附二:库体积闸门的单测。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  CODE_FILE_HARD_LIMIT_BYTES,
  LIBRARY_REJECT_BYTES,
  LIBRARY_WARN_BYTES,
  checkLibrarySize,
  commitWithSizeGate,
  libraryBytes,
  librarySizeLevel,
} from "./librarySize.ts"
import { serialize, parse } from "./serialize.ts"
import { SCHEMA_VERSION, type CaliperDocument } from "../core/types.ts"

test("R34 附二:阈值边界 —— 699 KB 无提示,701 KB 提示,901 KB 拒绝", () => {
  assert.equal(librarySizeLevel(699 * 1024), "ok")
  assert.equal(librarySizeLevel(700 * 1024), "ok")
  assert.equal(librarySizeLevel(700 * 1024 + 1), "warn")
  assert.equal(librarySizeLevel(701 * 1024), "warn")
  assert.equal(librarySizeLevel(900 * 1024), "warn")
  assert.equal(librarySizeLevel(900 * 1024 + 1), "reject")
  assert.equal(librarySizeLevel(901 * 1024), "reject")
  // 常量本身自洽
  assert.ok(LIBRARY_WARN_BYTES < LIBRARY_REJECT_BYTES)
  assert.ok(LIBRARY_REJECT_BYTES < CODE_FILE_HARD_LIMIT_BYTES)
})

test("R34 附二:序列化是紧凑 JSON(不带缩进)", () => {
  const doc: CaliperDocument = {
    schema: SCHEMA_VERSION,
    breakpoints: [{ id: "bp", name: "Desktop", order: 1200, isPrimary: true }],
    variables: [{ id: "v_aaaaaa", name: "Page", category: "spacing", values: { bp: 8 } }],
    presets: [],
    retired: [],
  }
  const text = serialize(doc)
  assert.ok(!text.includes('\n  "'), "紧凑序列化不该出现缩进后的键")
  // 仍然能读回来
  const { doc: back, status } = parse(text)
  assert.equal(status, "ok")
  assert.equal(back.variables.length, 1)
})

test("R34 附二:checkLibrarySize 返回字节数 + 等级", () => {
  const doc: CaliperDocument = { schema: SCHEMA_VERSION, breakpoints: [], variables: [], presets: [], retired: [] }
  const { bytes, level } = checkLibrarySize(doc)
  assert.equal(bytes, libraryBytes(doc))
  assert.equal(level, "ok")
  assert.ok(bytes < LIBRARY_WARN_BYTES)
})

// ── 拒绝 = 不采纳这次改动,内存保持原样 ─────────────────────────

/** 构造一个序列化后正好是 target 字节的库(用名字长度补齐 —— 序列化层不管名字上限) */
function docOfBytes(target: number, tag: string): CaliperDocument {
  const make = (pad: number): CaliperDocument => ({
    schema: SCHEMA_VERSION,
    breakpoints: [],
    variables: [{ id: "v_aaaaaa", name: tag + "x".repeat(pad), category: "spacing", values: { "*": 8 } }],
    presets: [],
    retired: [],
  })
  const doc = make(target - libraryBytes(make(0)))
  assert.equal(libraryBytes(doc), target)
  return doc
}

/** 模拟 useCaliper 的内存状态 + 持久化控制器 —— 和真实实现走同一个 commitWithSizeGate */
function fakeStore(initial: CaliperDocument) {
  const state = { doc: initial, submitted: [] as CaliperDocument[], rejected: 0, nearFull: null as number | null }
  const commit = (next: CaliperDocument) =>
    commitWithSizeGate(next, {
      apply: accepted => {
        state.doc = accepted
        state.submitted.push(accepted)
      },
      reject: () => {
        state.rejected++
      },
      nearFull: bytes => {
        state.nearFull = bytes
      },
    })
  return { state, commit }
}

test("reload 进来一个接近上限的库,超限改动被拒 → 内存仍是加载进来的库(不是空库)", () => {
  // reload 路径:文档直接来自文件,本会话从没 commit / flush 过
  const loaded = docOfBytes(LIBRARY_REJECT_BYTES - 2048, "loaded")
  const { state, commit } = fakeStore(loaded)

  const tooBig = docOfBytes(LIBRARY_REJECT_BYTES + 1024, "tooBig")
  assert.equal(commit(tooBig), false)

  assert.equal(state.doc, loaded, "内存必须保持加载进来的库")
  assert.ok(state.doc.variables.length > 0, "绝不能回滚成空库")
  assert.equal(state.submitted.length, 0, "被拒的改动不许交给持久化控制器")
  assert.equal(state.rejected, 1)
})

test("还在防抖里的合法改动不会因为下一次被拒而丢掉", () => {
  const { state, commit } = fakeStore({ schema: SCHEMA_VERSION, breakpoints: [], variables: [], presets: [], retired: [] })

  const accepted = docOfBytes(10 * 1024, "ok")
  assert.equal(commit(accepted), true)
  // 还没 flush,紧接着一次超限
  assert.equal(commit(docOfBytes(LIBRARY_REJECT_BYTES + 1024, "tooBig")), false)

  assert.equal(state.doc, accepted, "内存里仍是上一次被接受的版本")
  assert.deepEqual(state.submitted, [accepted], "持久化控制器最终写盘的就是它,和内存一致")
})

test("700 KB 以上照常写入并给出快满提示,回到正常后提示消失", () => {
  const { state, commit } = fakeStore({ schema: SCHEMA_VERSION, breakpoints: [], variables: [], presets: [], retired: [] })
  assert.equal(commit(docOfBytes(LIBRARY_WARN_BYTES + 1024, "warn")), true)
  assert.ok(state.nearFull !== null && state.nearFull > LIBRARY_WARN_BYTES)
  // 说明头变长后,文档骨架本身已超过 1 KB,目标字节数要留出骨架余量
  assert.equal(commit(docOfBytes(4096, "small")), true)
  assert.equal(state.nearFull, null)
})

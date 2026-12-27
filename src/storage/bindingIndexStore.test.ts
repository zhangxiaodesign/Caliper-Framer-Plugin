/**
 * BRIEF 第 1a 期 / 派生索引写入器的行为测试。
 *
 * 覆盖:防抖合并(多次绑定只落一次)、首次使用合并、写入抛错不影响调用方、
 * 超出体积上限跳过、全站替换写 fullScanAt、单节点更新不写 fullScanAt。
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { parseBindingIndex, serializeBindingIndex, setNodeBindings, setNodeState } from "../core/bindingIndex.ts"
import { createBindingIndexStore } from "./bindingIndexStore.ts"
import type { Binding } from "../core/types.ts"

const VERSION = "9.9.9"
const bindings = (slot: "top" | "bottom" = "top"): Binding[] => [
  { property: "padding", slot, variable: "v_k3x9q2" },
]

function fakeIO(initial: string | null = null) {
  const writes: string[] = []
  let content = initial
  return {
    writes,
    get content() {
      return content
    },
    io: {
      read: async () => content,
      write: async (next: string) => {
        writes.push(next)
        content = next
      },
    },
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

test("防抖合并:连续三次绑定,只写一次代码文件", async () => {
  const fake = fakeIO()
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 10 })

  store.recordNode("node-a", bindings("top"))
  store.recordNode("node-b", bindings("bottom"))
  store.recordNode("node-a", bindings("bottom"))

  await sleep(80)
  assert.equal(fake.writes.length, 1, "三次绑定只该落一次文件")
  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(parsed.nodes).sort(), ["node-a", "node-b"])
})

test("flush 立即落盘:同一批变更仍只写一次", async () => {
  const fake = fakeIO()
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })

  store.recordNode("node-a", bindings("top"))
  store.recordNode("node-b", bindings("bottom"))
  await store.flush()
  await store.flush()

  assert.equal(fake.writes.length, 1)
})

test("t-qr56c P2:recordNode 后 readIndex 立刻是节点真相;flush 才写进文件并升 ledgerRevision", async () => {
  const initial = setNodeState(
    { schemaVersion: 1, updatedAt: null, fullScanAt: null, pluginVersion: VERSION, nodes: {} },
    "inst",
    [],
    [{ controlKey: "B_4UPsru0", variable: "v_old" }],
    "2026-12-02T09:00:00.000Z"
  )
  const fake = fakeIO(serializeBindingIndex(initial))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })
  await store.readIndex()

  // 撤销恢复节点绑定 → writeNodeData 调 recordNode；防抖窗口里文件还是旧的
  store.recordNode("inst", [], [{ controlKey: "B_4UPsru0", variable: "v_new" }])
  const memory = await store.readIndex()
  assert.deepEqual(memory.nodes.inst, { "control.B_4UPsru0": ["v_new"] }, "readIndex 必须立刻反映节点真相")
  assert.deepEqual(
    parseBindingIndex(fake.content, VERSION).nodes.inst,
    { "control.B_4UPsru0": ["v_old"] },
    "防抖未到时文件仍是旧节点（这就是负责人看到的时序差）"
  )

  // 撤销收尾立即 flush：文件里的 nodes 与 revision 一起更新
  await store.flush()
  const written = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(written.nodes.inst, { "control.B_4UPsru0": ["v_new"] })
  assert.ok((written.ledgerRevision ?? 0) > (initial.ledgerRevision ?? 0), "写入要升 ledgerRevision")
})

test("首次使用:先读现有文件合并,不覆盖别的节点", async () => {
  const existing = serializeBindingIndex(
    setNodeBindings(
      { schemaVersion: 1, updatedAt: null, fullScanAt: "2026-11-01T00:00:00.000Z", pluginVersion: VERSION, nodes: {} },
      "node-old",
      bindings("top"),
      "2026-11-01T00:00:00.000Z"
    )
  )
  const fake = fakeIO(existing)
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 5 })

  store.recordNode("node-new", bindings("bottom"))
  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(parsed.nodes).sort(), ["node-new", "node-old"])
  assert.equal(parsed.fullScanAt, "2026-11-01T00:00:00.000Z", "单节点更新不动 fullScanAt")
})

test("写索引抛错:recordNode / flush 都不抛,调用方(绑定写入)照常成功", async () => {
  const events: string[] = []
  const store = createBindingIndexStore({
    io: {
      read: async () => null,
      write: async () => {
        throw new Error("ServiceError.UnknownError")
      },
    },
    pluginVersion: VERSION,
    debounceMs: 5,
    log: event => events.push(event),
  })

  assert.doesNotThrow(() => store.recordNode("node-a", bindings("top")))
  await store.flush()
  assert.ok(events.includes("write-failed"), `应记录 write-failed,实际:${events.join(",")}`)
})

test("读现有文件抛错:这次不写(不能拿未知文件内容的空索引覆盖),也不抛", async () => {
  const events: string[] = []
  const writes: string[] = []
  const store = createBindingIndexStore({
    io: {
      read: async () => {
        throw new Error("read failed")
      },
      write: async next => {
        writes.push(next)
      },
    },
    pluginVersion: VERSION,
    debounceMs: 5,
    log: event => events.push(event),
  })

  store.recordNode("node-a", bindings("top"))
  await store.flush()

  // 第 3c-fix 期:读不到文件就不知道账本里有没有 CLI 的待合流条目,
  // 拿内存索引整份写回会把它们覆盖掉 —— 这次先不写,等下次能读到再落盘。
  assert.ok(events.includes("read-failed"))
  assert.equal(writes.length, 0, "读失败时不写,不覆盖未知的文件内容")
})

test("超过代码文件体积上限:跳过写入并记日志,不抛", async () => {
  const events: string[] = []
  const fake = fakeIO()
  const store = createBindingIndexStore({
    io: fake.io,
    pluginVersion: VERSION,
    debounceMs: 5,
    maxBytes: 10,
    log: event => events.push(event),
  })

  store.recordNode("node-a", bindings("top"))
  await store.flush()

  assert.equal(fake.writes.length, 0)
  assert.ok(events.includes("too-large"), `应记录 too-large,实际:${events.join(",")}`)
})

test("全站替换:整体替换节点并写 fullScanAt;单页更新不写", async () => {
  const fake = fakeIO()
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 5 })

  store.recordNode("node-a", bindings("top"))
  await store.flush()
  assert.equal(parseBindingIndex(fake.content, VERSION).fullScanAt, null, "单页 / 单节点不写 fullScanAt")

  store.replaceAll(
    new Map<string, readonly Binding[]>([
      ["node-a", bindings("bottom")],
      ["node-b", bindings("top")],
    ])
  )
  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(parsed.nodes).sort(), ["node-a", "node-b"])
  assert.equal(typeof parsed.fullScanAt, "string")
  assert.equal(parsed.fullScanAt, parsed.updatedAt)

  // 下一次单节点更新仍保留 fullScanAt(它记录的是「最近一次全站扫描」)
  store.recordNode("node-b", [])
  await store.flush()
  const after = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(after.nodes), ["node-a"], "空绑定删条目")
  assert.equal(after.fullScanAt, parsed.fullScanAt)
})

// ─────────────────────────────────────────────────────────────
// 第 3c 期:读账本 / 清待合流条目
// ─────────────────────────────────────────────────────────────

function pendingEntry(nodeId: string, variable = "v_agent") {
  return {
    nodeId,
    property: "gap" as const,
    slot: "vertical",
    variable,
    batchId: "20261111T101530-ab12",
    at: "2026-11-11T10:15:30.000Z",
  }
}

test("readIndex:每次都重读文件(CLI 刚写的条目能看到)", async () => {
  const fake = fakeIO()
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 5 })
  assert.deepEqual((await store.readIndex()).pending, [])

  fake.io.write(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [pendingEntry("n1")] }))
  const fresh = await store.readIndex()
  assert.equal(fresh.pending?.length, 1)
  assert.equal(fresh.pending?.[0]?.nodeId, "n1")
})

test("clearPending:先重读文件再删 —— 不会把 CLI 期间新写的条目一起弄丢", async () => {
  const fake = fakeIO(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [pendingEntry("n1")] }))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 5 })
  await store.readIndex()

  // 面板合流期间 CLI 又写了一条 n2
  fake.io.write(
    serializeBindingIndex({
      ...parseBindingIndex(fake.content, VERSION),
      pending: [pendingEntry("n1"), pendingEntry("n2")],
    })
  )
  store.clearPending([pendingEntry("n1")])
  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(parsed.pending?.map(entry => entry.nodeId), ["n2"])
})

test("clearPending:节点删除不会被磁盘上的旧条目复活", async () => {
  const fake = fakeIO(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), nodes: { n1: { gap: ["v_old"] } } }))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 5 })
  await store.readIndex()

  // 解绑后节点为空 → 内存里删掉这个节点;此时文件还没写
  store.recordNode("n1", [])
  store.clearPending([pendingEntry("n2")])
  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(parsed.nodes), [], "内存里删掉的节点不能被文件里的旧条目复活")
})

// ─────────────────────────────────────────────────────────────
// 第 3c-fix 期:面板写回账本时的两处竞态
// ─────────────────────────────────────────────────────────────

test("flush 写盘前重读文件:防抖窗口里 CLI 写的待合流条目不会被面板的旧索引覆盖", async () => {
  const fake = fakeIO()
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })

  store.recordNode("node-a", bindings("top"))
  // 等面板把节点记进内存(load 完成),防抖还没到期
  await new Promise(resolve => setTimeout(resolve, 0))
  // 这期间 CLI 往账本写了待合流条目(它读回成功,以为绑上了)
  fake.io.write(
    serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [pendingEntry("n1")] })
  )

  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(parsed.nodes), ["node-a"], "人的节点照常写回")
  assert.deepEqual(parsed.pending?.map(entry => entry.nodeId), ["n1"], "CLI 的条目不能被内存里的旧 pending 覆盖")
})

test("flush:面板确认清掉的条目,不会被文件里的旧副本复活", async () => {
  const e1 = pendingEntry("n1")
  const fake = fakeIO(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [e1] }))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })
  await store.readIndex()

  store.recordNode("node-a", bindings("top"))
  store.clearPending([e1])
  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(Object.keys(parsed.nodes), ["node-a"])
  assert.deepEqual(parsed.pending, [], "已确认合流的条目清掉后不能再出现")
})

test("flush:读文件失败时这次不写,不拿内存里的旧 pending 覆盖", async () => {
  const events: string[] = []
  let content: string | null = null
  let failRead = false
  const writes: string[] = []
  const store = createBindingIndexStore({
    io: {
      read: async () => {
        if (failRead) throw new Error("read failed")
        return content
      },
      write: async next => {
        writes.push(next)
        content = next
      },
    },
    pluginVersion: VERSION,
    debounceMs: 1000,
    log: event => events.push(event),
  })

  store.recordNode("node-a", bindings("top"))
  await store.flush()
  assert.equal(writes.length, 1)

  failRead = true
  store.recordNode("node-b", bindings("bottom"))
  await store.flush()

  assert.equal(writes.length, 1, "读不到文件时这次不写 —— 等下次能读到再落盘")
  assert.ok(events.includes("read-failed"), `应记录 read-failed,实际:${events.join(",")}`)
  assert.deepEqual(Object.keys(parseBindingIndex(content, VERSION).nodes), ["node-a"])
})

test("clearPending:同一分量上更新过的条目不会被确认时的旧条目带走", async () => {
  const e1 = pendingEntry("n1", "v_A")
  const fake = fakeIO(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [e1] }))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })
  await store.readIndex()

  // 合流读回确认之后、清理之前,CLI 对同一分量又写了 E2(绑 v_B)
  const e2 = {
    ...e1,
    variable: "v_B",
    batchId: "20261111T111530-cd34",
    at: "2026-11-11T11:15:30.000Z",
  }
  fake.io.write(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [e2] }))

  store.clearPending([e1])
  await store.flush()

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(parsed.pending?.map(entry => entry.variable), ["v_B"], "同分量上的新条目留给下次合流")
})

test("clearPending:条目没被别人改过时照常清掉", async () => {
  const e1 = pendingEntry("n1")
  const fake = fakeIO(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [e1] }))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })
  await store.readIndex()

  store.clearPending([e1])
  await store.flush()

  assert.deepEqual(parseBindingIndex(fake.content, VERSION).pending, [])
})

test("addPending:第 5 期 —— 立刻落盘,和文件里已有的待合流条目并存", async () => {
  const existing = pendingEntry("cli-node", "v_cli")
  const fake = fakeIO(serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [existing] }))
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000 })

  const entry = { ...pendingEntry("imported-node", "v_new"), batchId: "import-1" }
  const written = await store.addPending([entry])
  assert.equal(written, true)

  const parsed = parseBindingIndex(fake.content, VERSION)
  assert.deepEqual(parsed.pending?.map(item => [item.nodeId, item.variable]), [
    ["cli-node", "v_cli"],
    ["imported-node", "v_new"],
  ])
})

test("addPending:超过体积上限时不写并返回 false", async () => {
  const fake = fakeIO()
  const store = createBindingIndexStore({ io: fake.io, pluginVersion: VERSION, debounceMs: 1000, maxBytes: 10 })
  const written = await store.addPending([pendingEntry("n1")])
  assert.equal(written, false)
  assert.equal(fake.writes.length, 0)
})

// ─────────────────────────────────────────────────────────────
// 第 8 期:写完账本后又被别人整份覆盖 → 读回发现并三方合并
// ─────────────────────────────────────────────────────────────

test("第 8 期:面板刚写完就被 CLI 用过期基线整份覆盖 → 读回发现,合并重写,两边条目都在", async () => {
  const cliEntry = pendingEntry("cli-node")
  const baseText = serializeBindingIndex({
    ...parseBindingIndex(null, VERSION),
    nodes: { "node-old": { gap: ["v_old"] } },
  })
  let content = baseText
  let writes = 0
  const io = {
    read: async () => content,
    write: async (next: string) => {
      writes++
      if (writes === 1) {
        // 另一条线(CLI)拿它早先读到的基线整份写:面板刚写的节点不在里面
        const theirs = parseBindingIndex(baseText, VERSION)
        content = serializeBindingIndex({ ...theirs, pending: [cliEntry] })
        return
      }
      content = next
    },
  }

  const store = createBindingIndexStore({ io, pluginVersion: VERSION, debounceMs: 1000 })
  store.recordNode("node-a", bindings("top"))
  await store.flush()

  const parsed = parseBindingIndex(content, VERSION)
  assert.equal(parsed.nodes["node-a"] !== undefined, true, "面板的节点要合并回来")
  assert.equal(parsed.nodes["node-old"] !== undefined, true, "别人原有的节点也不能丢")
  assert.deepEqual(parsed.pending?.map(entry => entry.nodeId), [cliEntry.nodeId], "CLI 的待合流条目不能丢")
  assert.equal(writes, 2, "读回发现被改 → 合并后重写一次")
  assert.equal((parsed.ledgerRevision ?? 0) >= 1, true, "第一次由新代码写入就补上版本号")
})

test("第 8 期:addPending 写完后被覆盖 → 合并重写,双方的待合流条目都在", async () => {
  const mine = pendingEntry("panel-node")
  const theirsEntry = pendingEntry("cli-node")
  let content: string | null = null
  let writes = 0
  const io = {
    read: async () => content,
    write: async (next: string) => {
      writes++
      if (writes === 1) {
        content = serializeBindingIndex({ ...parseBindingIndex(null, VERSION), pending: [theirsEntry] })
        return
      }
      content = next
    },
  }

  const store = createBindingIndexStore({ io, pluginVersion: VERSION, debounceMs: 1000 })
  const ok = await store.addPending([mine])
  assert.equal(ok, true)

  const parsed = parseBindingIndex(content, VERSION)
  assert.deepEqual(
    parsed.pending?.map(entry => entry.nodeId).sort(),
    ["cli-node", "panel-node"],
    "两边新增的条目都要在"
  )
})

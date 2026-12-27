/**
 * 第 4b 期:择闲合流的判定 —— 「有操作推迟、连续 3 秒无操作放行」。
 *
 * 用假时钟 + 假定时器跑,不依赖真实时间,也不碰 framer。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { MERGE_IDLE_MS, createIdleGate } from "./mergeIdleGate.ts"

interface Timer {
  at: number
  fn: () => void
}

/** 假时钟:手动把时间往前推,到点的定时器按时间顺序跑 */
function harness(idleMs = MERGE_IDLE_MS) {
  let t = 0
  let nextId = 1
  const timers = new Map<number, Timer>()
  const gate = createIdleGate({
    idleMs,
    now: () => t,
    setTimeout: (fn, ms) => {
      const id = nextId++
      timers.set(id, { at: t + ms, fn })
      return id
    },
    clearTimeout: handle => {
      timers.delete(handle as number)
    },
  })

  const advance = (ms: number) => {
    const target = t + ms
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      const [id, timer] = due
      timers.delete(id)
      t = timer.at
      timer.fn()
    }
    t = target
  }

  return { gate, advance, now: () => t, timerCount: () => timers.size }
}

test("4b:账本变了,连续 3 秒没人动才写", () => {
  const { gate, advance } = harness()
  let runs = 0
  gate.schedule(() => runs++)

  advance(2999)
  assert.equal(runs, 0, "还差 1 毫秒不能写")
  advance(1)
  assert.equal(runs, 1, "连续 3 秒无操作应放行")
  assert.equal(gate.isWaiting(), false)
})

test("4b:排队期间人又动了 → 从那次操作重新数 3 秒", () => {
  const { gate, advance } = harness()
  let runs = 0
  gate.schedule(() => runs++)

  advance(2000)
  gate.touch() // 人在第 2 秒改了选区 / 画布
  advance(2999)
  assert.equal(runs, 0, "推迟到第 5 秒之前不许写")
  advance(1)
  assert.equal(runs, 1, "最后一次操作后满 3 秒才写")
})

test("4b:一直有操作就一直推迟", () => {
  const { gate, advance } = harness()
  let runs = 0
  gate.schedule(() => runs++)

  for (let i = 0; i < 5; i++) {
    advance(2000)
    gate.touch()
  }
  assert.equal(runs, 0, "连续操作期间一次都不许写")
  advance(3000)
  assert.equal(runs, 1, "停手 3 秒后补写一次")
})

test("4b:账本连续变化只合一次,跑最后排的那一笔", () => {
  const { gate, advance } = harness()
  const order: string[] = []
  gate.schedule(() => order.push("first"))
  advance(1000)
  gate.schedule(() => order.push("second"))
  advance(3000)

  assert.deepEqual(order, ["second"], "连变合成的是一次合流,用最新的那次")
  assert.equal(gate.isWaiting(), false)
})

test("4b:取消后不再跑;排队时按「上一次操作」计时", () => {
  const { gate, advance } = harness()
  let runs = 0
  gate.schedule(() => runs++)
  gate.cancel()
  advance(10_000)
  assert.equal(runs, 0, "取消掉的合流不许补跑")

  // t=10000 有人动;t=11000 账本变 —— 只剩 2 秒要等
  gate.touch()
  assert.equal(gate.msUntilIdle(), 3000)
  advance(1000)
  assert.equal(gate.msUntilIdle(), 2000)
  gate.schedule(() => runs++)
  advance(1999)
  assert.equal(runs, 0)
  advance(1)
  assert.equal(runs, 1, "最后一次操作满 3 秒才写")
})

test("4b:已经空闲超过 3 秒时,账本一变就在下一拍写", () => {
  const { gate, advance } = harness()
  gate.touch() // t=0
  advance(5000)
  assert.equal(gate.msUntilIdle(), 0, "空闲够了 → 可写")

  let runs = 0
  gate.schedule(() => runs++)
  advance(0)
  assert.equal(runs, 1, "空闲够了不用再等")
})

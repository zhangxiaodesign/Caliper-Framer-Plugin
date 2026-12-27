/**
 * 第 4b 期:小条模式的持久化 —— 读写失败时回到完整面板。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { readStripMode, writeStripMode } from "./prefs.ts"

interface FakeStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function withStorage<T>(storage: FakeStorage | null, run: () => T): T {
  const globals = globalThis as unknown as { localStorage?: FakeStorage }
  const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  if (storage) Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
  else delete globals.localStorage
  try {
    return run()
  } finally {
    if (desc) Object.defineProperty(globalThis, "localStorage", desc)
    else delete globals.localStorage
  }
}

function memoryStorage(): FakeStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
}

test("4b:没有 localStorage(读不到)时回到完整面板,写入不抛错", () => {
  withStorage(null, () => {
    assert.equal(readStripMode(), false)
    assert.doesNotThrow(() => writeStripMode(true))
    assert.equal(readStripMode(), false)
  })
})

test("4b:存得下时记住小条模式,关掉重开沿用", () => {
  const storage = memoryStorage()
  withStorage(storage, () => {
    writeStripMode(true)
    assert.equal(storage.map.get("caliper.stripMode"), "true")
    assert.equal(readStripMode(), true)

    writeStripMode(false)
    assert.equal(readStripMode(), false)
  })
})

test("4b:读取抛错(隐私模式)时回到完整面板", () => {
  withStorage(
    {
      getItem: () => {
        throw new Error("storage disabled")
      },
      setItem: () => {},
    },
    () => {
      assert.equal(readStripMode(), false)
    }
  )
})

test("4b:写入抛错时不影响本次会话读数,也不抛给界面", () => {
  const storage = memoryStorage()
  withStorage(
    {
      getItem: key => storage.getItem(key),
      setItem: () => {
        throw new Error("quota exceeded")
      },
    },
    () => {
      assert.doesNotThrow(() => writeStripMode(true))
      assert.equal(readStripMode(), false, "没写进去 → 下次打开仍是完整面板")
    }
  )
})

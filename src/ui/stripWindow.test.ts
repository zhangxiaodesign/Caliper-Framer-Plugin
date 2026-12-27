/**
 * 第 4b 期:showUI 改尺寸有没有真的生效(用户拖过窗口后就不再生效 —— 11-09 探针)。
 */

import { test } from "node:test"
import assert from "node:assert/strict"

import { FULL_HEIGHT, FULL_WIDTH, STRIP_HEIGHT, STRIP_WIDTH, sizeApplied } from "./stripWindow.ts"

test("4b:尺寸正好 / 误差在容忍范围内算生效", () => {
  assert.equal(sizeApplied({ width: STRIP_WIDTH, height: STRIP_HEIGHT }, { width: STRIP_WIDTH, height: STRIP_HEIGHT }), true)
  assert.equal(sizeApplied({ width: 238, height: 24 }, { width: 240, height: 28 }), true)
})

test("4b:窗口还是完整面板大小 → 小条尺寸没生效", () => {
  assert.equal(
    sizeApplied({ width: FULL_WIDTH, height: FULL_HEIGHT }, { width: STRIP_WIDTH, height: STRIP_HEIGHT }),
    false
  )
  // 用户拖过的窗口(探针里 580×529)同样算没生效
  assert.equal(sizeApplied({ width: 580, height: 529 }, { width: STRIP_WIDTH, height: STRIP_HEIGHT }), false)
})

test("4b:比小条还小的实际内容区不算生效(要知道被截了)", () => {
  assert.equal(sizeApplied({ width: 60, height: 24 }, { width: STRIP_WIDTH, height: STRIP_HEIGHT }), false)
})

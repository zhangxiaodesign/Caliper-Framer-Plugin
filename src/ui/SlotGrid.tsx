/**
 * 方框控件的九宫格布局 —— BoxControl(Layer 页)与预设编辑器(PresetEditor)共用。
 *
 * 布局改一处,两边一起变 —— 这是用户 2026-08-13 的要求:Presets 页直接引用
 * Layer 页的结构,不再各抄一份。
 *
 * 只管「格子摆在哪」;每格画什么由调用方通过 renderCell 给。
 */

import type { ReactNode } from "react"

import { ALL_SLOTS, SLOTS, type FusedProperty, type SlotRef } from "../core/cssValue.ts"

export function SlotGrid({
  property,
  renderCell,
}: {
  property: FusedProperty
  /** 画一格:slot 为 ALL_SLOTS 时是中间「统一」格 */
  renderCell: (slot: SlotRef<FusedProperty>, extraClass: string, axis?: string) => ReactNode
}) {
  const slots = SLOTS[property] as readonly SlotRef<FusedProperty>[]
  const cell = (slot: SlotRef<FusedProperty>, extraClass = "", axis?: string) =>
    renderCell(slot, extraClass, axis)

  if (property === "sticky") {
    // 只有一个分量:顶部偏移,不摆九宫格也不给「统一」格
    return <div className="box-row">{cell(slots[0])}</div>
  }

  if (property === "anchor") {
    // 四条 pin 复用四边布局,但没有「统一」格:每条边各自绑(BRIEF E)
    return (
      <div className="box-grid">
        <div className="box-spacer" />
        {cell(slots[0])}
        <div className="box-spacer" />
        {cell(slots[3])}
        <div className="box-spacer" />
        {cell(slots[1])}
        <div className="box-spacer" />
        {cell(slots[2])}
        <div className="box-spacer" />
      </div>
    )
  }

  if (property === "gap") {
    // 水平 · 统一 · 垂直(UI 先 X 后 Y,SLOTS.gap 是 [纵, 横])
    return (
      <div className="box-row">
        {cell(slots[1], "", "X")}
        {cell(ALL_SLOTS, "center")}
        {cell(slots[0], "", "Y")}
      </div>
    )
  }

  if (property === "borderRadius") {
    // 四角环绕中间(SLOTS 顺序 TL TR BR BL)
    return (
      <div className="box-grid">
        {cell(slots[0])}
        <div className="box-spacer" />
        {cell(slots[1])}
        <div className="box-spacer" />
        {cell(ALL_SLOTS, "center")}
        <div className="box-spacer" />
        {cell(slots[3])}
        <div className="box-spacer" />
        {cell(slots[2])}
      </div>
    )
  }

  // 四边环绕中间(SLOTS 顺序 T R B L)
  return (
    <div className="box-grid">
      <div className="box-spacer" />
      {cell(slots[0])}
      <div className="box-spacer" />
      {cell(slots[3])}
      {cell(ALL_SLOTS, "center")}
      {cell(slots[1])}
      <div className="box-spacer" />
      {cell(slots[2])}
      <div className="box-spacer" />
    </div>
  )
}

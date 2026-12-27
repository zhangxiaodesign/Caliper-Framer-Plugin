/**
 * 名字长度上限的纯判据 —— 和组件分开,避免 react-refresh 警告。
 *
 * 🔴 刻意**不用 `maxLength` 悄悄截断用户输入** —— 用户该看到自己输了多少、
 * 为什么不能存,而不是输入被吃掉。
 */
import { NAME_MAX } from "../core/types.ts"

export { NAME_MAX }

/** 名字是否超长(中英文都按 1 个字符算;首尾空白不计) */
export function isNameTooLong(name: string): boolean {
  return name.trim().length > NAME_MAX
}

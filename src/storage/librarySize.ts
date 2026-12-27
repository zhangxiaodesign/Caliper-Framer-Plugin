/**
 * 附二:库文件(code file)写入前的体积闸门。
 *
 * author 2026-09-23 真机实测(code file 硬上限):
 *
 * ```
 * ✅ 64 KB:写 468ms · 逐字节一致
 * ✅ 256 KB:写 452ms · 逐字节一致
 * ❌ 1024 KB 写入失败:ServiceError.UnknownError: file "…" is invalid:
 * uncompressed size is larger than limit (1048576 bytes)
 * ```
 *
 * Framer 编译后的 `.js` 不能超过 **1,048,576 字节(1 MiB)**。序列化是紧凑 JSON 后,
 * 重度库(500 variable × 5 断点 + 50 预设 + 200 退休)约 114 KB,给编译外壳留足余量。
 *
 * 两个阈值收在这里(唯一正本),不许在别处另写数字。
 */

import type { CaliperDocument } from "../core/types.ts"
import { serialize } from "./serialize.ts"

/** 超过它 → 写入照常,但 Library 顶部显示「库快满了」的黄色提示 */
export const LIBRARY_WARN_BYTES = 700 * 1024
/** 超过它 → 拒绝这次写入(内存回滚到上一个已保存版本) */
export const LIBRARY_REJECT_BYTES = 900 * 1024
/** code file 编译后的硬上限 —— author 真机实测,仅作注释与断言依据 */
export const CODE_FILE_HARD_LIMIT_BYTES = 1048576

export type LibrarySizeLevel = "ok" | "warn" | "reject"

/** 纯函数:字节数 → 该不该拒绝 / 该不该提示 */
export function librarySizeLevel(bytes: number): LibrarySizeLevel {
  if (bytes > LIBRARY_REJECT_BYTES) return "reject"
  if (bytes > LIBRARY_WARN_BYTES) return "warn"
  return "ok"
}

/** 完整文件内容(含说明注释与 `export const …` 外壳)的 UTF-8 字节数 */
export function libraryBytes(doc: CaliperDocument): number {
  return new TextEncoder().encode(serialize(doc)).length
}

/** 一次算清:字节数 + 等级 */
export function checkLibrarySize(doc: CaliperDocument): { bytes: number; level: LibrarySizeLevel } {
  const bytes = libraryBytes(doc)
  return { bytes, level: librarySizeLevel(bytes) }
}

/** commitWithSizeGate 的副作用出口 —— 由 useCaliper 注入(真实状态),单测注入假的 */
export interface GatedCommitIO {
  /** 接受:写内存 + 交给持久化控制器 */
  apply: (next: CaliperDocument) => void
  /** 拒绝:只提示(notify + 状态栏)。**不许碰内存里的文档** */
  reject: (bytes: number) => void
  /** 接受后更新「库快满了」提示;null = 不提示 */
  nearFull: (bytes: number | null) => void
}

/**
 * 写入前体积闸门的唯一实现。
 *
 * - 超过 900 KB:**不采纳这次改动** —— 内存保持上一次被接受的版本(含还在防抖里等落盘的
 * 改动),也不交给持久化控制器;返回 false。初版「回滚到上一次落盘的版本」会在
 * reload 之后回滚成空库,下一次保存就把真实的库覆盖掉,所以不再回滚。
 * - 否则照常写入,返回 true。
 *
 * 🔴 调用方必须看返回值:false 时立即停下,不许再改画布(先算、再写,)。
 * 闸门测试 `libraryCommitGate.test.ts` 会扫描返回值有没有被丢掉。
 */
export function commitWithSizeGate(next: CaliperDocument, io: GatedCommitIO): boolean {
  const { bytes, level } = checkLibrarySize(next)
  if (level === "reject") {
    io.reject(bytes)
    return false
  }
  io.nearFull(level === "ok" ? null : bytes)
  io.apply(next)
  return true
}

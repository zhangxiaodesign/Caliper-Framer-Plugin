/**
 * 附录:P6 阶梯探针的纯逻辑 —— 和 framer 解耦,可在无宿主环境单测。
 */

/** 每档超时 */
export const P6_RUNG_TIMEOUT_MS = 60_000

/** 单行字符数上限 —— 不要一行塞几百万字符(Framer 会编译/类型检查) */
export const P6_LINE_LENGTH = 1000

/**
 * 生成合法、对编译器友好的 TypeScript 内容:
 * 多行注释(每行约 1000 字符)+ 末尾一个可逐字节比对的 marker。
 */
export function makeP6Content(bytes: number): string {
  const marker = `CALIPER-P6-${bytes}`
  const header = `// Caliper code-file capacity probe\n// marker: ${marker}\nexport const marker = "${marker}" as const\n`
  const line = "// " + "A".repeat(P6_LINE_LENGTH - 3)
  const needed = Math.max(0, bytes - header.length)
  const body = Array.from({ length: Math.ceil(needed / (P6_LINE_LENGTH + 1)) }, () => line).join("\n")
  return `${header}${body}\n`
}

/** 给一个 promise 加超时 —— 超时就 reject,不无限等 */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`超时(>${Math.round(ms / 1000)}s)`)), ms)
    ),
  ])
}

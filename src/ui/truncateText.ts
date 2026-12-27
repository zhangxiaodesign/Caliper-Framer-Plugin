export type TextRetention = "end" | "start"

/** Fit within the supplied width, preferring complete words at the cut. */
export function truncateText(text: string, maxWidth: number, measure: (text: string) => number, retention: TextRetention = "end"): string {
  if (!text || maxWidth <= 0) return ""
  if (measure(text) <= maxWidth) return text
  const ellipsis = "…"
  if (measure(ellipsis) > maxWidth) return ""
  const chars = Array.from(text)
  const candidate = (count: number) => retention === "end"
    ? ellipsis + chars.slice(chars.length - count).join("")
    : chars.slice(0, count).join("") + ellipsis
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(candidate(mid)) <= maxWidth) lo = mid
    else hi = mid - 1
  }
  const fitted = retention === "end" ? chars.slice(chars.length - lo).join("") : chars.slice(0, lo).join("")
  // CJK characters may break individually; Latin words and numbers stay together when possible.
  const segments = [...text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+|[^\p{L}\p{N}]+/gu)]
  const cut = retention === "end" ? text.length - fitted.length : fitted.length
  if (retention === "end") {
    const boundary = segments.find(part => part.index >= cut && /[\p{L}\p{N}]/u.test(part[0]))
    if (boundary) return ellipsis + text.slice(boundary.index).trimStart()
  } else {
    const boundary = segments.filter(part => part.index + part[0].length <= cut && /[\p{L}\p{N}]/u.test(part[0])).at(-1)
    if (boundary) return text.slice(0, boundary.index + boundary[0].length).trimEnd() + ellipsis
  }
  return candidate(lo)
}

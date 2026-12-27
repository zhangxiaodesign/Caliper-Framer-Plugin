/**
 * 画布根分类 —— 纯逻辑,不 import framer。
 *
 * Coverage 只能从「可枚举的页面树」根递归取帧。Framer 的 `CanvasRootNode`
 * 联合类型里有 `UnknownNode`,它的 `getChildren` 永远返回空 —— 插件 API
 * 版本不认识这个根(例如 Page Template),遍历拿不到任何后代。若不分类,
 * Coverage 会把这种「扫不到」静默算成合法的 `0/0`。
 *
 * 这里只做「认得 / 不认得」的判定:除 `UnknownNode` 外的已知根保持原有行为
 * (普通页 / CMS Detail 页 = WebPageNode,组件定义 = ComponentNode 等)。
 */

export type CanvasRootKind =
  | "web-page"
  | "design-page"
  | "component"
  | "vector-set"
  | "unknown"

/** 把 Framer 节点的 `__class` 字符串映射成 Caliper 的画布根类别。 */
export function classifyCanvasRoot(classKey: string): CanvasRootKind {
  switch (classKey) {
    case "WebPageNode":
      return "web-page"
    case "DesignPageNode":
      return "design-page"
    case "ComponentNode":
      return "component"
    case "VectorSetNode":
      return "vector-set"
    default:
      return "unknown"
  }
}

/**
 * 该画布根是否支持 Coverage 扫描。
 *
 * `unknown`(插件 API 不认识的根)不可枚举,必须显式报 unsupported,
 * 不许伪装成合法的空结果。
 */
export function isCoverageRootSupported(kind: CanvasRootKind): boolean {
  return kind !== "unknown"
}

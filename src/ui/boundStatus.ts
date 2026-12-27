/**
 * 绑定成功后的状态条文案 —— 的三种情况。
 *
 * 以前报的是「绑了哪些断点」(`Bound on Desktop, Tablet and Phone`)。Caliper 默认
 * 就绑全部断点,用户真正想知道的是**绑到了哪个图层**,所以默认句改成图层名;
 * 只有真的没绑上的断点才点名。
 *
 * 纯函数、不 import framer / react —— 调用处只负责把数据凑齐(见 useCaliper 的
 * setBindingScoped),文案选择本身放这里好写测试。
 */

import { joinNames, type Lang, type MessageKey } from "./i18nDict.ts"

export interface BoundStatus {
  key: MessageKey
  vars: Record<string, string | number>
}

/**
 * @param layerName 第一个选中的图层名(多选时以它为代表)
 * @param layerCount 选中的**逻辑图层**数(跨断点副本算 1,见 core/logicalCount.ts)
 * @param missingBps 这个图层不存在的断点名(没有配对图层,所以没绑上;写入失败走错误通知,不走这里)
 */
export function boundStatus(
  lang: Lang,
  layerName: string,
  layerCount: number,
  missingBps: readonly string[]
): BoundStatus {
  if (missingBps.length > 0) {
    return { key: "status.boundToMissing", vars: { name: layerName, bps: joinNames(lang, missingBps) } }
  }
  if (layerCount > 1) {
    return {
      key: "status.boundToMore",
      vars: { name: layerName, n: layerCount - 1, total: layerCount },
    }
  }
  return { key: "status.boundTo", vars: { name: layerName } }
}

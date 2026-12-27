/**
 * 预设摘要的文案组装 —— core 只给覆盖情况,说法在这里定。
 *
 * 放在 ui/ 而不是 core/:core 不该知道界面是什么语言(分层规矩:依赖只能从右往左)。
 */
import type { FusedProperty } from "../core/cssValue.ts"
import { describePreset, type Preset, type PresetCoverage } from "../core/presets.ts"
import type { MessageKey } from "./i18nDict.ts"

const PROPERTY_KEY: Record<FusedProperty, MessageKey> = {
  padding: "property.padding",
  gap: "property.gap",
  borderRadius: "property.radius",
  sticky: "section.sticky",
  grid: "section.grid",
  size: "section.size",
  anchor: "section.anchor",
}

export function presetSummary(
  preset: Preset,
  t: (key: MessageKey, vars?: Record<string, string | number>) => string
): string {
  const parts: PresetCoverage[] = describePreset(preset)
  if (parts.length === 0) return t("preset.emptySummary")
  return parts
    .map(p => {
      const label = t(PROPERTY_KEY[p.property])
      return p.covered === p.total ? label : `${label} (${p.covered}/${p.total})`
    })
    .join(" · ")
}

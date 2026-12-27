/**
 * 共享分段控件 —— 供 BoxControl ModeSeg、LibraryZone、AuditView 共用。
 * 统一 `role="group"`、`aria-pressed`、`type="button"` 与 `.seg` 语义。
 */

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  title?: string
  disabled?: boolean
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  "aria-label": ariaLabel,
  disabled = false,
  className = "seg",
}: {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (next: T) => void
  "aria-label": string
  disabled?: boolean
  className?: string
}) {
  return (
    <div className={className} role="group" aria-label={ariaLabel}>
      {options.map(option => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            className={active ? "on" : ""}
            aria-pressed={active}
            disabled={disabled || option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

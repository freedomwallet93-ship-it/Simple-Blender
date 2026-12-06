/**
 * ui.tsx — small shared UI primitives used across the panels.
 */

import type { ReactNode } from 'react'

export function Section({ title, children, right }: { title: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="section">
      <div className="section-header">
        <span>{title}</span>
        {right}
      </div>
      <div className="section-body">{children}</div>
    </div>
  )
}

interface NumberInputProps {
  value: number
  onChange: (v: number) => void
  step?: number
  min?: number
  max?: number
  label?: string
  className?: string
  /** Called when a drag/edit gesture starts (for undo snapshots). */
  onCommitStart?: () => void
}

/** Compact numeric field with optional per-axis label. */
export function NumberInput({ value, onChange, step = 0.1, min, max, label, className = '', onCommitStart }: NumberInputProps) {
  return (
    <label className={`num-input ${className}`}>
      {label && <span className="num-label">{label}</span>}
      <input
        type="number"
        value={Number.isFinite(value) ? round(value) : 0}
        step={step}
        min={min}
        max={max}
        onFocus={onCommitStart}
        onChange={(e) => {
          const v = parseFloat(e.target.value)
          if (!Number.isNaN(v)) onChange(clamp(v, min, max))
        }}
      />
    </label>
  )
}

/** Vec3 row: X / Y / Z inputs. */
export function Vec3Input({
  value,
  onChange,
  labels = ['X', 'Y', 'Z'],
  step = 0.1,
  onCommitStart,
}: {
  value: [number, number, number]
  onChange: (v: [number, number, number]) => void
  labels?: [string, string, string] | string[]
  step?: number
  onCommitStart?: () => void
}) {
  const set = (i: number, v: number) => {
    const next: [number, number, number] = [...value] as [number, number, number]
    next[i] = v
    onChange(next)
  }
  return (
    <div className="vec3-row">
      {value.map((v, i) => (
        <NumberInput key={i} label={labels[i]} value={v} step={step} onChange={(n) => set(i, n)} onCommitStart={onCommitStart} />
      ))}
    </div>
  )
}

export function ColorInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <label className="color-input">
      {label && <span className="num-label">{label}</span>}
      <input type="color" value={toHex(value)} onChange={(e) => onChange(e.target.value)} />
      <span className="color-hex">{toHex(value)}</span>
    </label>
  )
}

export function SliderInput({
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.01,
  label,
  onCommitStart,
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  label?: string
  onCommitStart?: () => void
}) {
  return (
    <div className="slider-row">
      <span className="slider-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={onCommitStart}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      <span className="slider-value">{value.toFixed(2)}</span>
    </div>
  )
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function SelectInput<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
  label?: string
}) {
  return (
    <label className="select-input">
      {label && <span className="num-label">{label}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function Button({
  children,
  onClick,
  active,
  title,
  variant,
  disabled,
}: {
  children: ReactNode
  onClick?: () => void
  active?: boolean
  title?: string
  variant?: 'primary' | 'danger' | 'ghost'
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className={`btn ${variant ? `btn-${variant}` : ''} ${active ? 'active' : ''}`}
      title={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}

function clamp(v: number, min?: number, max?: number) {
  if (min !== undefined && v < min) return min
  if (max !== undefined && v > max) return max
  return v
}

function round(v: number) {
  return Math.round(v * 10000) / 10000
}

function toHex(color: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color
  // best-effort conversion for named / short colors
  try {
    const c = document.createElement('canvas').getContext('2d')!
    c.fillStyle = color
    return c.fillStyle as string
  } catch {
    return '#ffffff'
  }
}

import { describeDuration } from '@shared/desktop'

export interface HowLongValue {
  minutes: number
  untilStopped: boolean
}

/** How long somebody may use the computer: a slider and, when `until` is there, a tick box for "until I stop it". */
export function HowLong({
  id,
  range,
  value,
  onChange
}: {
  id: string
  range: { min: number; max: number; step: number; until?: number }
  value: HowLongValue
  onChange: (value: HowLongValue) => void
}) {
  const { minutes, untilStopped } = value
  const long = describeDuration(minutes * 60_000)
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <label htmlFor={id} className="w-[120px] shrink-0 text-[13px] text-ink-muted">
          {untilStopped ? 'Until I stop it' : `For ${long}`}
        </label>
        <input
          id={id}
          type="range"
          aria-label={`How long: ${untilStopped ? 'until I stop it' : long}`}
          min={range.min}
          max={range.max}
          step={range.step}
          value={minutes}
          disabled={untilStopped}
          onChange={(e) => onChange({ minutes: Number(e.target.value), untilStopped })}
          className="h-1.5 flex-1 cursor-pointer accent-[var(--c-accent)] disabled:opacity-40"
        />
      </div>
      {range.until !== undefined && (
        <label className="flex items-center gap-2 text-[13px] text-ink-muted">
          <input type="checkbox" checked={untilStopped} onChange={(e) => onChange({ minutes, untilStopped: e.target.checked })} className="accent-[var(--c-accent)]" />
          Until I stop it
          <span className="text-ink-faint">(ends by itself after 5 minutes with nothing done, or 12 hours)</span>
        </label>
      )}
    </div>
  )
}

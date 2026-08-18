/** Formatting shared by the transport bar and the on-map readout, so the two
 *  cannot disagree about what time it is. */

/**
 * UTC wall clock, to the second.
 *
 * The session's time base is UTC end to end — `SESSION_START_MS` in
 * `src/data/session.ts`, NMEA timestamps, the worker's `range`. Rendering local
 * time in one place would silently shift that readout by the viewer's offset
 * and make it disagree with every other number on the page.
 */
export function formatClock(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + 'Z'
}

/** `H:MM:SS` elapsed. Hours are not wrapped at 24: a two-day session reads as
 *  `47:59:59`, which is the question being asked ("how far in am I"). */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** A duration in the largest unit that stays readable — for dropout lengths. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`
  if (ms < 3600_000) return `${Math.round(ms / 60_000)} min`
  return `${(ms / 3600_000).toFixed(1)} h`
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']

/** Course over ground as a 16-point compass label. */
export function formatCompass(deg: number): string {
  if (!Number.isFinite(deg)) return '—'
  const i = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16
  return POINTS[i]
}

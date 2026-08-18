import type { SampleBuffer } from './types'

/** Parser for the logger's accelerometer CSV. The schema is fixed and known:
 *
 *    timestampUTC,timestampLocal,unixTimestamp,timeSource,x,y,z
 *
 *  so this is a hand-rolled split rather than a general CSV library — no quoted
 *  fields or embedded commas exist in this format, and at 1.5M rows the
 *  allocation behaviour of a generic parser matters more than its flexibility.
 */

const COL_UNIX = 2
const COL_TIME_SOURCE = 3
const COL_X = 4
const COL_Y = 5
const COL_Z = 6
const COL_COUNT = 7

export interface ParsedAccelCsv extends SampleBuffer {
  /** Per-sample clock provenance, e.g. 'GNSS' | 'SystemFallback'. Kept as
   *  strings because the set of values is not closed and we only ever compare
   *  for equality when deriving the unreliable-clock bands. */
  timeSource: string[]
}

export function parseAccelCsv(text: string): ParsedAccelCsv {
  const lines = text.split('\n')

  // Skip the header, and tolerate a trailing newline.
  let start = 0
  if (lines.length > 0 && lines[0].startsWith('timestampUTC')) start = 1
  let end = lines.length
  while (end > start && lines[end - 1].trim() === '') end--

  const n = end - start
  const time = new Float64Array(n)
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const z = new Float32Array(n)
  const timeSource: string[] = new Array<string>(n)

  let w = 0
  for (let i = start; i < end; i++) {
    const parts = lines[i].split(',')
    if (parts.length < COL_COUNT) continue

    const t = Number(parts[COL_UNIX])
    if (!Number.isFinite(t)) continue

    time[w] = t
    x[w] = Number(parts[COL_X])
    y[w] = Number(parts[COL_Y])
    z[w] = Number(parts[COL_Z])
    timeSource[w] = parts[COL_TIME_SOURCE]
    w++
  }

  // Malformed rows are dropped rather than fatal, so trim to what we kept.
  if (w !== n) {
    return {
      time: time.subarray(0, w),
      x: x.subarray(0, w),
      y: y.subarray(0, w),
      z: z.subarray(0, w),
      timeSource: timeSource.slice(0, w),
    }
  }

  return { time, x, y, z, timeSource }
}

/** Median inter-sample gap in ms. Median rather than mean because a dropout
 *  mid-recording would drag the mean well off the true sample period. */
export function medianDeltaMs(time: Float64Array): number {
  if (time.length < 2) return 0
  const deltas = new Float64Array(time.length - 1)
  for (let i = 1; i < time.length; i++) deltas[i - 1] = time[i] - time[i - 1]
  deltas.sort()
  return deltas[deltas.length >> 1]
}

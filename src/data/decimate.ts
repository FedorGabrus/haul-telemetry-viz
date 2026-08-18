import type { DecimationMode, SampleBuffer } from './types'

/** The two ways of reducing a window of samples to the ~2-4k points a chart can
 *  actually draw. They are not interchangeable, and which one is right is a
 *  domain question rather than a performance one:
 *
 *  - `minmax` keeps the extremes of every bucket, so a single-sample impact
 *    spike survives. On a haul truck that spike is the signal.
 *  - `lttb` (Largest Triangle Three Buckets) keeps the points that best preserve
 *    the perceived *shape* of the trace. Its textbook weakness is discarding a
 *    lone spike as an outlier.
 *
 *  In practice, inside this pipeline, that weakness does not appear: measured
 *  across zoom levels the two modes return identical peaks. The min/max pyramid
 *  (see pyramid.ts) has already reduced the data before either of these runs, and
 *  it caps the remaining work at roughly 4:1 — a ratio at which LTTB retains
 *  extremes too. Losing spikes to LTTB would require running it on raw samples at
 *  a high reduction ratio, which the pyramid exists to avoid. The choice here is
 *  therefore about the shape of the drawn trace, not about whether the signal
 *  survives.
 *
 *  Both are written against typed arrays and allocate exactly one output buffer.
 */

/** Copies a source index range verbatim. Used when a window is already small
 *  enough that any decimation would be lossy for no reason. */
function passthrough(src: SampleBuffer, i0: number, i1: number): SampleBuffer {
  return {
    time: src.time.slice(i0, i1),
    x: src.x.slice(i0, i1),
    y: src.y.slice(i0, i1),
    z: src.z.slice(i0, i1),
  }
}

/**
 * Min/max decimation. Splits [i0, i1) into `targetPoints / 2` equal buckets and
 * emits two points per bucket — the minimum and the maximum.
 *
 * Two details that matter more than they look:
 *
 * 1. All three axes share one time array (charts want a single x series), but
 *    each axis picks its own min/max samples. The two output slots per bucket
 *    are placed at the bucket's first and last real timestamps, and each axis
 *    decides *which slot* holds its min and which its max based on which
 *    occurred first. Without that ordering step, every bucket would alternate
 *    min-then-max and the trace would render as an artificial sawtooth.
 * 2. Timestamps stay strictly increasing, which every charting library assumes.
 */
function minMaxDecimate(src: SampleBuffer, i0: number, i1: number, targetPoints: number): SampleBuffer {
  const available = i1 - i0
  const bucketCount = Math.max(1, Math.floor(targetPoints / 2))
  const outLen = bucketCount * 2

  const time = new Float64Array(outLen)
  const x = new Float32Array(outLen)
  const y = new Float32Array(outLen)
  const z = new Float32Array(outLen)

  const srcAxes = [src.x, src.y, src.z]
  const outAxes = [x, y, z]

  for (let b = 0; b < bucketCount; b++) {
    const s = i0 + Math.floor((b * available) / bucketCount)
    let e = i0 + Math.floor(((b + 1) * available) / bucketCount)
    if (e <= s) e = s + 1
    if (e > i1) e = i1

    const slotA = b * 2
    const slotB = slotA + 1
    time[slotA] = src.time[s]
    time[slotB] = src.time[e - 1]

    for (let a = 0; a < 3; a++) {
      const col = srcAxes[a]
      let minIdx = s
      let maxIdx = s
      for (let i = s + 1; i < e; i++) {
        const v = col[i]
        if (v < col[minIdx]) minIdx = i
        else if (v > col[maxIdx]) maxIdx = i
      }
      // Emit in the order the extremes actually occurred.
      const first = minIdx <= maxIdx ? minIdx : maxIdx
      const second = minIdx <= maxIdx ? maxIdx : minIdx
      outAxes[a][slotA] = col[first]
      outAxes[a][slotB] = col[second]
    }
  }

  // A single-sample bucket writes the same timestamp twice; nudge duplicates so
  // the series stays strictly increasing.
  for (let i = 1; i < outLen; i++) {
    if (time[i] <= time[i - 1]) time[i] = time[i - 1] + 1e-3
  }

  return { time, x, y, z }
}

/**
 * Largest Triangle Three Buckets.
 *
 * LTTB is defined for a single series, but the three axes have to share one
 * time array. Running it per axis and merging would privilege whichever axis
 * won each bucket, so instead it runs once over the **magnitude**
 * `sqrt(x^2+y^2+z^2)` and the chosen indices are used to gather all three axes.
 * Magnitude is the natural reference here: it is rotation-invariant, so the
 * selection does not change if the logger is mounted at a different angle.
 */
function lttbDecimate(src: SampleBuffer, i0: number, i1: number, targetPoints: number): SampleBuffer {
  const available = i1 - i0
  const outLen = targetPoints

  // Reference series over the query range only — never the whole buffer.
  const ref = new Float64Array(available)
  for (let i = 0; i < available; i++) {
    const j = i0 + i
    const xv = src.x[j]
    const yv = src.y[j]
    const zv = src.z[j]
    ref[i] = Math.sqrt(xv * xv + yv * yv + zv * zv)
  }

  const picked = new Int32Array(outLen)
  picked[0] = 0
  picked[outLen - 1] = available - 1

  // Interior buckets. `every` is fractional so buckets stay evenly spaced.
  const every = (available - 2) / (outLen - 2)
  let a = 0

  for (let i = 0; i < outLen - 2; i++) {
    // Average of the *next* bucket forms the third triangle vertex.
    let avgRangeStart = Math.floor((i + 1) * every) + 1
    let avgRangeEnd = Math.floor((i + 2) * every) + 1
    if (avgRangeEnd > available) avgRangeEnd = available
    if (avgRangeStart >= avgRangeEnd) avgRangeStart = avgRangeEnd - 1

    let avgT = 0
    let avgV = 0
    const avgN = avgRangeEnd - avgRangeStart
    for (let j = avgRangeStart; j < avgRangeEnd; j++) {
      avgT += src.time[i0 + j]
      avgV += ref[j]
    }
    avgT /= avgN
    avgV /= avgN

    const rangeStart = Math.floor(i * every) + 1
    let rangeEnd = Math.floor((i + 1) * every) + 1
    if (rangeEnd > available - 1) rangeEnd = available - 1

    const pointAT = src.time[i0 + a]
    const pointAV = ref[a]

    let maxArea = -1
    let maxAreaIdx = rangeStart
    for (let j = rangeStart; j < rangeEnd; j++) {
      // Twice the triangle area; the constant factor is irrelevant to the argmax.
      const area = Math.abs(
        (pointAT - avgT) * (ref[j] - pointAV) - (pointAT - src.time[i0 + j]) * (avgV - pointAV),
      )
      if (area > maxArea) {
        maxArea = area
        maxAreaIdx = j
      }
    }

    picked[i + 1] = maxAreaIdx
    a = maxAreaIdx
  }

  const time = new Float64Array(outLen)
  const x = new Float32Array(outLen)
  const y = new Float32Array(outLen)
  const z = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const j = i0 + picked[i]
    time[i] = src.time[j]
    x[i] = src.x[j]
    y[i] = src.y[j]
    z[i] = src.z[j]
  }

  return { time, x, y, z }
}

/** Reduce `src[i0, i1)` to at most `targetPoints` points using `mode`. */
export function decimate(
  src: SampleBuffer,
  i0: number,
  i1: number,
  targetPoints: number,
  mode: DecimationMode,
): SampleBuffer {
  const available = i1 - i0
  if (available <= 0) {
    return { time: new Float64Array(0), x: new Float32Array(0), y: new Float32Array(0), z: new Float32Array(0) }
  }
  // LTTB needs at least 3 points to form a triangle; below that, and whenever
  // the window already fits, copying is both cheaper and lossless.
  if (available <= targetPoints || targetPoints < 3) return passthrough(src, i0, i1)

  return mode === 'lttb'
    ? lttbDecimate(src, i0, i1, targetPoints)
    : minMaxDecimate(src, i0, i1, targetPoints)
}

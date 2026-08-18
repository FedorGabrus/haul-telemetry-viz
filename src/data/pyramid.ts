import { decimate } from './decimate'
import type { DecimationMode, SampleBuffer } from './types'

/**
 * A multi-resolution min/max pyramid over one long recording.
 *
 * Without it, every zoom-out would linearly scan the whole buffer: at 1.5M
 * samples that is ~15ms of pure scanning per query, on top of whatever the
 * chart then does, and the "smooth while refetching" question becomes a
 * question about our own scan loop rather than about the chart library.
 *
 * Level 0 is the raw data. Each subsequent level min/max-reduces the previous
 * one 4:1 (buckets of 8 samples, two output points each), so level k holds
 * roughly N / 4^k points and the whole pyramid costs about a third of the raw
 * buffer on top of it.
 *
 * Reducing an already-reduced level is exact for min/max: the minimum of a set
 * of bucket minima is the true minimum. So a zoomed-out envelope drawn from
 * level 4 still shows the real extremes of the underlying samples — an impact
 * spike cannot hide inside the pyramid. (LTTB has no such guarantee, which is
 * the point of offering both.)
 */

const REDUCTION = 4
/** Bucket size that yields REDUCTION:1 given two output points per bucket. */
const BUCKET = REDUCTION * 2
/** Stop once a level is small enough to scan outright. */
const MIN_LEVEL_POINTS = 2048
/** Cap on how many points a query is allowed to scan before decimating. Keeps
 *  per-query cost flat no matter how far out the user zooms. */
const SCAN_BUDGET_FACTOR = 8

export interface Pyramid {
  levels: SampleBuffer[]
  bytes: number
}

const BYTES_PER_POINT = 8 + 4 * 3 // Float64 time + three Float32 axes

function reduce(src: SampleBuffer): SampleBuffer {
  const bucketCount = Math.floor(src.time.length / BUCKET)
  return decimate(src, 0, bucketCount * BUCKET, bucketCount * 2, 'minmax')
}

export function buildPyramid(raw: SampleBuffer): Pyramid {
  const levels: SampleBuffer[] = [raw]
  let bytes = raw.time.length * BYTES_PER_POINT

  let current = raw
  while (current.time.length > MIN_LEVEL_POINTS) {
    const next = reduce(current)
    if (next.time.length === 0 || next.time.length >= current.time.length) break
    levels.push(next)
    bytes += next.time.length * BYTES_PER_POINT
    current = next
  }

  return { levels, bytes }
}

/** First index with `time[i] >= t`. */
function lowerBound(time: Float64Array, t: number): number {
  let lo = 0
  let hi = time.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (time[mid] < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

export interface PyramidQueryResult {
  window: SampleBuffer
  /** Points examined at the chosen level — what the decimator actually saw. */
  sourceCount: number
  /** Which pyramid level served the query. 0 means raw samples. */
  level: number
}

/**
 * Reduce the samples covering [t0, t1] to at most `targetPoints`.
 *
 * Picks the finest level whose point count in range fits the scan budget, then
 * decimates. One extra point is included on each side so the trace runs to the
 * edges of the viewport instead of stopping short of them.
 */
export function queryPyramid(
  pyramid: Pyramid,
  t0: number,
  t1: number,
  targetPoints: number,
  mode: DecimationMode,
): PyramidQueryResult {
  const budget = targetPoints * SCAN_BUDGET_FACTOR

  for (let level = 0; level < pyramid.levels.length; level++) {
    const buf = pyramid.levels[level]
    const i0 = Math.max(0, lowerBound(buf.time, t0) - 1)
    const i1 = Math.min(buf.time.length, lowerBound(buf.time, t1) + 1)
    const count = i1 - i0

    const isCoarsest = level === pyramid.levels.length - 1
    if (count <= budget || isCoarsest) {
      return {
        window: decimate(buf, i0, i1, targetPoints, mode),
        sourceCount: count,
        level,
      }
    }
  }

  // Unreachable: the loop always returns at the coarsest level.
  throw new Error('pyramid has no levels')
}

/**
 * Track geometry helpers: gap splitting, bounds, and LOD simplification.
 *
 * DOM-free — all of this runs in the track worker.
 */

import type { TrackBuffer } from './nmea'

/** Half-open index range `[start, end)` into a `TrackBuffer`. */
export interface TrackSegment {
  start: number
  end: number
}

export interface Bbox {
  minLon: number
  minLat: number
  maxLon: number
  maxLat: number
}

/**
 * One path per contiguous run of fixes.
 *
 * A GPS track is not one line. Every dropout — pit wall, shed, tunnel, receiver
 * reset — is a hole, and a track drawn as a single polyline turns each hole
 * into a straight teleport across the site. That is the most visually obvious
 * wrongness available and it is completely invisible in a 5-minute sample with
 * no dropouts in it.
 *
 * Segments shorter than two fixes are dropped: they cannot be drawn as a line,
 * and deck.gl's `_pathType: 'open'` produces malformed geometry from them
 * without raising anything.
 */
export function splitOnGaps(time: Float64Array, maxGapMs: number): TrackSegment[] {
  const out: TrackSegment[] = []
  const n = time.length
  if (n < 2) return out

  let start = 0
  for (let i = 1; i < n; i++) {
    if (time[i] - time[i - 1] > maxGapMs) {
      if (i - start >= 2) out.push({ start, end: i })
      start = i
    }
  }
  if (n - start >= 2) out.push({ start, end: n })
  return out
}

export function bboxOf(track: TrackBuffer): Bbox {
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  for (let i = 0; i < track.lat.length; i++) {
    const la = track.lat[i]
    const lo = track.lon[i]
    if (la < minLat) minLat = la
    if (la > maxLat) maxLat = la
    if (lo < minLon) minLon = lo
    if (lo > maxLon) maxLon = lo
  }
  return { minLon, minLat, maxLon, maxLat }
}

/** A speed extremum must stand this far clear of its neighbours to be worth
 *  keeping through simplification. Metres per second. */
const SPEED_PROMINENCE_MS = 0.75

/** Metres per degree of latitude. Good enough for a site-sized bounding box. */
const M_PER_DEG = 111_320

export function bboxSpanMetres(b: Bbox): { x: number; y: number } {
  const midLat = ((b.minLat + b.maxLat) / 2) * (Math.PI / 180)
  return {
    x: (b.maxLon - b.minLon) * M_PER_DEG * Math.cos(midLat),
    y: (b.maxLat - b.minLat) * M_PER_DEG,
  }
}

/**
 * Perpendicular distance from `p` to the segment `a`-`b`, in degrees, with
 * longitude scaled so the comparison is roughly isotropic on the ground.
 */
function perpDistanceSq(
  lonP: number,
  latP: number,
  lonA: number,
  latA: number,
  lonB: number,
  latB: number,
  lonScale: number,
): number {
  const ax = lonA * lonScale
  const bx = lonB * lonScale
  const px = lonP * lonScale
  const dx = bx - ax
  const dy = latB - latA
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) {
    const ex = px - ax
    const ey = latP - latA
    return ex * ex + ey * ey
  }
  let t = ((px - ax) * dx + (latP - latA) * dy) / lenSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const cx = ax + t * dx
  const cy = latA + t * dy
  const ex = px - cx
  const ey = latP - cy
  return ex * ex + ey * ey
}

/**
 * Douglas–Peucker over one segment, iterative so a 2-day track cannot blow the
 * stack. Writes kept indices into `keep`.
 *
 * Deliberately *not* the min/max pyramid in `pyramid.ts`. That is a signal
 * reduction: it keeps the extremes of a value column, which is right for an
 * accelerometer strip and would corrugate a road into a zigzag. Geometry needs
 * a geometric reduction.
 */
function douglasPeucker(
  lat: Float64Array,
  lon: Float64Array,
  start: number,
  end: number,
  toleranceSq: number,
  lonScale: number,
  keep: Uint8Array,
): void {
  keep[start] = 1
  keep[end - 1] = 1

  const stack: number[] = [start, end - 1]
  while (stack.length > 0) {
    const last = stack.pop() as number
    const first = stack.pop() as number
    if (last - first < 2) continue

    let maxDistSq = -1
    let maxIndex = -1
    for (let i = first + 1; i < last; i++) {
      const d = perpDistanceSq(
        lon[i],
        lat[i],
        lon[first],
        lat[first],
        lon[last],
        lat[last],
        lonScale,
      )
      if (d > maxDistSq) {
        maxDistSq = d
        maxIndex = i
      }
    }

    if (maxDistSq > toleranceSq && maxIndex > 0) {
      keep[maxIndex] = 1
      stack.push(first, maxIndex, maxIndex, last)
    }
  }
}

export interface SimplifyResult {
  track: TrackBuffer
  segments: TrackSegment[]
}

/**
 * Simplify every segment to `toleranceMetres`, preserving speed extrema.
 *
 * The speed pass matters: a haul truck's interesting moments are where it
 * stops and where it opens up, and pure geometric simplification throws both
 * away because they happen on straight road.
 */
export function simplifyTrack(
  track: TrackBuffer,
  segments: TrackSegment[],
  toleranceMetres: number,
): SimplifyResult {
  const n = track.time.length
  const keep = new Uint8Array(n)

  const midLat = n > 0 ? track.lat[n >> 1] : 0
  const lonScale = Math.cos(midLat * (Math.PI / 180))
  const tolDeg = toleranceMetres / M_PER_DEG
  const tolSq = tolDeg * tolDeg

  for (const seg of segments) {
    douglasPeucker(track.lat, track.lon, seg.start, seg.end, tolSq, lonScale, keep)

    // Keep *prominent* local speed extrema regardless of geometry.
    //
    // The prominence floor is what makes this a filter rather than a no-op. A
    // real 1 Hz track wiggles by a few cm/s every sample, so "is this a local
    // extremum" is true at nearly every index — an unguarded version kept ~50%
    // of the track at every tolerance and the LOD control did nothing.
    for (let i = seg.start + 1; i < seg.end - 1; i++) {
      const s = track.speed[i]
      const prev = track.speed[i - 1]
      const next = track.speed[i + 1]
      const isMax = s > prev && s >= next
      const isMin = s < prev && s <= next
      if (!isMax && !isMin) continue
      if (Math.max(Math.abs(s - prev), Math.abs(s - next)) >= SPEED_PROMINENCE_MS) keep[i] = 1
    }
  }

  let kept = 0
  for (let i = 0; i < n; i++) kept += keep[i]

  const out: TrackBuffer = {
    time: new Float64Array(kept),
    lat: new Float64Array(kept),
    lon: new Float64Array(kept),
    speed: new Float32Array(kept),
    course: new Float32Array(kept),
    alt: new Float32Array(kept),
  }

  const outSegments: TrackSegment[] = []
  let w = 0
  for (const seg of segments) {
    const segStart = w
    for (let i = seg.start; i < seg.end; i++) {
      if (!keep[i]) continue
      out.time[w] = track.time[i]
      out.lat[w] = track.lat[i]
      out.lon[w] = track.lon[i]
      out.speed[w] = track.speed[i]
      out.course[w] = track.course[i]
      out.alt[w] = track.alt[i]
      w++
    }
    if (w - segStart >= 2) outSegments.push({ start: segStart, end: w })
  }

  return { track: out, segments: outSegments }
}

/** First index whose time is >= t. Standard lower bound. */
export function lowerBound(time: Float64Array, t: number): number {
  let lo = 0
  let hi = time.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (time[mid] < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Restrict `segments` to `[t0, t1]`, clipping the segments that straddle the
 * ends. Index ranges only — the caller reads through the same buffers, so
 * nothing is copied.
 */
export function segmentsInRange(
  time: Float64Array,
  segments: TrackSegment[],
  t0: number,
  t1: number,
): TrackSegment[] {
  const out: TrackSegment[] = []
  for (const seg of segments) {
    if (time[seg.end - 1] < t0 || time[seg.start] > t1) continue
    const start = Math.max(seg.start, lowerBound(time, t0))
    const end = Math.min(seg.end, lowerBound(time, t1) + 1)
    if (end - start >= 2) out.push({ start, end })
  }
  return out
}

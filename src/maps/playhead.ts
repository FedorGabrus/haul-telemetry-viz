/**
 * Where the device is at a given instant, resolved once for every adapter.
 *
 * All five panels used to inline `lowerBound(...)` plus a `Math.min` clamp and
 * read `lat`/`lon` straight out of the buffer. That is wrong in a way that only
 * shows up on real multi-day data: `lowerBound` returns the first fix at or
 * after `t`, so while the receiver is in a dropout the marker parks on the
 * **far side of the gap** and looks like a live position. A two-day session has
 * dozens of dropouts; a five-minute sample has none, which is why this survived.
 *
 * So the resolver reports `inGap` and the adapters draw a muted marker for it.
 * The gap is derived from the drawn variant's own `segments` rather than from
 * `LoadedTrack.dropouts`, for two reasons: `splitOnGaps` also discards runs
 * shorter than two fixes, which opens holes that `dropouts` does not list; and
 * each LOD variant carries its own segmentation, so this stays true for the
 * decimated buffer Leaflet draws as well as the full one.
 */

import { lowerBound, type TrackSegment } from '../data/track'
import type { TrackVariant } from '../data/useTrackData'

export interface PlayheadFix {
  /** Index into the *variant's* buffers, not the full-rate track. */
  index: number
  lon: number
  lat: number
  /** Ground speed at the fix, m/s. */
  speed: number
  /** Course over ground, degrees true. */
  headingDeg: number
  /** Timestamp of the fix, epoch ms. Differs from the requested `t` in a gap. */
  timeMs: number
  /** True when `t` fell in a dropout: this is the nearest fix, not a position. */
  inGap: boolean
  /** Length of the dropout `t` fell in, ms. Zero when `inGap` is false. */
  gapMs: number
}

/** The segment containing `index`, or null if it fell in a discarded run. */
function segmentAt(segments: TrackSegment[], index: number): TrackSegment | null {
  for (const seg of segments) {
    if (index >= seg.start && index < seg.end) return seg
  }
  return null
}

/**
 * Resolve the playhead against a variant.
 *
 * Returns null only for an empty track. Callers may pass any `t` — values
 * outside the session clamp to the first or last fix and report `inGap: false`,
 * since being parked at the start is a real position rather than a dropout.
 */
export function resolvePlayhead(variant: TrackVariant, t: number): PlayheadFix | null {
  const { track, segments } = variant
  const n = track.time.length
  if (n === 0 || segments.length === 0) return null

  const first = segments[0]
  const last = segments[segments.length - 1]

  let index = lowerBound(track.time, t)
  if (index >= n) index = n - 1

  let inGap = false
  let gapMs = 0

  if (t <= track.time[first.start]) {
    index = first.start
  } else if (t >= track.time[last.end - 1]) {
    index = last.end - 1
  } else {
    const seg = segmentAt(segments, index)
    if (seg === null) {
      // `index` landed in a run that splitOnGaps discarded. Snap to the last
      // fix that was actually drawn before it.
      const prev = lastSegmentBefore(segments, index)
      const next = firstSegmentAfter(segments, index)
      index = prev ? prev.end - 1 : (next as TrackSegment).start
      inGap = true
      gapMs = prev && next ? track.time[next.start] - track.time[prev.end - 1] : 0
    } else if (index === seg.start && t < track.time[seg.start]) {
      // `t` is before this segment's first fix, i.e. inside the dropout that
      // opened it. Show the last fix on the near side of the gap.
      const prev = lastSegmentBefore(segments, index)
      gapMs = prev ? track.time[seg.start] - track.time[prev.end - 1] : 0
      if (prev) index = prev.end - 1
      inGap = true
    }
  }

  return {
    index,
    lon: track.lon[index],
    lat: track.lat[index],
    speed: track.speed[index],
    headingDeg: track.course[index],
    timeMs: track.time[index],
    inGap,
    gapMs,
  }
}

function lastSegmentBefore(segments: TrackSegment[], index: number): TrackSegment | null {
  let found: TrackSegment | null = null
  for (const seg of segments) {
    if (seg.end <= index) found = seg
    else break
  }
  return found
}

function firstSegmentAfter(segments: TrackSegment[], index: number): TrackSegment | null {
  for (const seg of segments) {
    if (seg.start > index) return seg
  }
  return null
}

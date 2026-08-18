/**
 * The one place a `TrackBuffer` becomes GPU-ready arrays.
 *
 * Every adapter draws from here rather than deriving its own. If each one
 * packed its own buffers, "same data, same pipeline" would quietly stop being
 * true and the frame-time comparison would stop meaning anything.
 *
 * The array *types* below are not free choices. Each was checked against
 * deck.gl 9.3's source, and each of the three fails **silently** if you get it
 * wrong — no exception, no warning, just subtly wrong output:
 *
 *  - Positions must be `Float64Array`. `PathLayer` declares `vertexPositions`
 *    as `float64`, and `Attribute.setData` only builds the fp64 low-part
 *    companion when it is handed one. Give it a `Float32Array` and the low part
 *    is zero-filled instead: at 138.7° E a float32 ulp is ~1.5-2 m, which shows
 *    up as visible stair-stepping the moment you zoom into a ramp.
 *  - `startIndices` must be `Uint32Array`. deck.gl's own documentation example
 *    uses `Uint16Array`, which wraps silently at 65,535 — and a 2-day session
 *    is ~170,000 vertices.
 *  - Timestamps must be rebased to **seconds** since session start.
 *    `TripsLayer` stores them as float32; epoch milliseconds are ~1.78e12
 *    against a 24-bit mantissa, so they cannot be represented at all. deck.gl's
 *    own example rebases in milliseconds, which is safe only because its sample
 *    trip is minutes long — over two days that leaves a 16 ms quantum, enough
 *    to visibly step a 10 Hz trail.
 */

import type { Feature, FeatureCollection, LineString } from 'geojson'
import type { TrackBuffer } from '../data/nmea'
import type { TrackSegment } from '../data/track'
import { ALTITUDE_DOMAIN, SPEED_DOMAIN, rampAt, type ColorBy } from './palette'

export interface BinaryTrack {
  /** Number of paths. */
  pathCount: number
  /** Total vertices across all paths. */
  vertexCount: number
  /** Interleaved `[lon, lat, ...]`, one pair per vertex. */
  positions: Float64Array
  /** Vertex index at the start of each path, plus a terminating total.
   *  Length is `pathCount + 1`. */
  startIndices: Uint32Array
  /** Seconds since `epochMs`, one per vertex. */
  timestamps: Float32Array
  /** The value `timestamps` is relative to. */
  epochMs: number
}

/**
 * Pack the segments of a track into deck.gl's binary data form.
 *
 * Segments of fewer than two vertices are skipped: `_pathType: 'open'` needs at
 * least two, and produces malformed geometry rather than an error if given one.
 */
export function packTrack(
  track: TrackBuffer,
  segments: TrackSegment[],
  epochMs: number,
): BinaryTrack {
  const usable = segments.filter((s) => s.end - s.start >= 2)

  let vertexCount = 0
  for (const s of usable) vertexCount += s.end - s.start

  const positions = new Float64Array(vertexCount * 2)
  const timestamps = new Float32Array(vertexCount)
  const startIndices = new Uint32Array(usable.length + 1)

  let w = 0
  for (let p = 0; p < usable.length; p++) {
    startIndices[p] = w
    const { start, end } = usable[p]
    for (let i = start; i < end; i++) {
      positions[w * 2] = track.lon[i]
      positions[w * 2 + 1] = track.lat[i]
      timestamps[w] = (track.time[i] - epochMs) / 1000
      w++
    }
  }
  startIndices[usable.length] = w

  return { pathCount: usable.length, vertexCount, positions, startIndices, timestamps, epochMs }
}

/**
 * Normalise the colour source to [0, 1] per vertex.
 *
 * Domains are fixed constants rather than derived from the data, so a colour
 * means the same speed in every panel and in every session.
 */
export function normalisedValue(
  track: TrackBuffer,
  i: number,
  colorBy: ColorBy,
  bounds: { t0: number; t1: number },
): number {
  switch (colorBy) {
    case 'speed':
      return (track.speed[i] - SPEED_DOMAIN[0]) / (SPEED_DOMAIN[1] - SPEED_DOMAIN[0])
    case 'altitude': {
      const a = track.alt[i]
      if (!Number.isFinite(a)) return 0
      return (a - ALTITUDE_DOMAIN[0]) / (ALTITUDE_DOMAIN[1] - ALTITUDE_DOMAIN[0])
    }
    case 'time':
      return (track.time[i] - bounds.t0) / Math.max(1, bounds.t1 - bounds.t0)
    case 'flat':
      return 0.62
  }
}

/**
 * RGBA, one colour per **vertex** — the attribute length matches the position
 * buffer, not the path count.
 *
 * Size 4 rather than 3: `colorFormat` defaults to RGBA, so 4 keeps the vertex
 * stride aligned and stays a legal WebGPU vertex format (`unorm8x3` is not).
 *
 * This is a single pass over one column and lives on the main thread on
 * purpose. Computing it in the worker would mean a transfer round-trip every
 * time the `colorBy` control changes, to save work that costs ~1 ms.
 */
export function packColors(
  track: TrackBuffer,
  segments: TrackSegment[],
  colorBy: ColorBy,
  bounds: { t0: number; t1: number },
): Uint8ClampedArray {
  const usable = segments.filter((s) => s.end - s.start >= 2)
  let vertexCount = 0
  for (const s of usable) vertexCount += s.end - s.start

  const colors = new Uint8ClampedArray(vertexCount * 4)
  let w = 0
  for (const { start, end } of usable) {
    for (let i = start; i < end; i++) {
      const [r, g, b] = rampAt(normalisedValue(track, i, colorBy, bounds))
      colors[w * 4] = r
      colors[w * 4 + 1] = g
      colors[w * 4 + 2] = b
      colors[w * 4 + 3] = 255
      w++
    }
  }
  return colors
}

/**
 * The same track as GeoJSON, chunked so that colour can be data-driven.
 *
 * This exists because MapLibre's `line-gradient` cannot express per-vertex
 * colour — it supports no data-driven styling, bakes to a 256-texel ramp, and
 * restarts `line-progress` at 0 for every line part. Chunking into short
 * constant-colour LineStrings is the shape that actually scales, at the cost of
 * feature count. `chunkSize` is a control so that cost is measurable.
 */
export function toChunkedGeoJson(
  track: TrackBuffer,
  segments: TrackSegment[],
  colorBy: ColorBy,
  bounds: { t0: number; t1: number },
  chunkSize: number,
): FeatureCollection<LineString, { v: number }> {
  const features: Feature<LineString, { v: number }>[] = []

  for (const { start, end } of segments) {
    for (let c = start; c < end - 1; c += chunkSize) {
      // Chunks overlap by one vertex, or the line has a hole at every join.
      const stop = Math.min(c + chunkSize + 1, end)
      const coordinates: [number, number][] = []
      let sum = 0
      for (let i = c; i < stop; i++) {
        coordinates.push([track.lon[i], track.lat[i]])
        sum += normalisedValue(track, i, colorBy, bounds)
      }
      if (coordinates.length < 2) continue
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { v: sum / coordinates.length },
      })
    }
  }

  return { type: 'FeatureCollection', features }
}

/**
 * One MultiLineString per segment, for `line-gradient`.
 *
 * Kept separate from the chunked form because the gradient mode needs the
 * opposite shape: as few features as possible, each carrying its own gradient
 * expression, since progress is per-part.
 */
export function toSegmentLines(
  track: TrackBuffer,
  segments: TrackSegment[],
): FeatureCollection<LineString, { seg: number }> {
  return {
    type: 'FeatureCollection',
    features: segments.map((seg, index) => {
      const coordinates: [number, number][] = []
      for (let i = seg.start; i < seg.end; i++) coordinates.push([track.lon[i], track.lat[i]])
      return {
        type: 'Feature' as const,
        geometry: { type: 'LineString' as const, coordinates },
        properties: { seg: index },
      }
    }),
  }
}

/**
 * A `line-gradient` expression for one segment, sampled to `stops` steps.
 *
 * `mode` is the finding this page exists to measure. MapLibre bakes the
 * gradient into a texture whose width is 256 for an `interpolate` expression
 * and only grows — up to `maxTextureSize` — for a `step` one:
 *
 *     let textureResolution = 256
 *     if (layer.stepInterpolant) {
 *       textureResolution = clamp(nextPowerOfTwo(maxTextureCoverage), 256, maxTextureSize)
 *     }
 *
 * So beyond 256 stops an `interpolate` gradient is paying for resolution it
 * physically cannot show, while `step` keeps resolving. Verified in
 * maplibre-gl 6.4.0, `src/webgl/draw/draw_line.ts:42-52`.
 */
export function gradientExpression(
  track: TrackBuffer,
  seg: TrackSegment,
  colorBy: ColorBy,
  bounds: { t0: number; t1: number },
  stops: number,
  mode: 'interpolate' | 'step',
): unknown[] {
  const n = seg.end - seg.start
  const count = Math.max(2, Math.min(stops, n))

  const sampled: [number, string][] = []
  for (let s = 0; s < count; s++) {
    const progress = s / (count - 1)
    const i = seg.start + Math.round(progress * (n - 1))
    const [r, g, b] = rampAt(normalisedValue(track, i, colorBy, bounds))
    sampled.push([progress, `rgb(${r},${g},${b})`])
  }

  if (mode === 'step') {
    // `step` takes a default output before the first stop, and its first stop
    // must be > 0 — 0 is covered by the default.
    const expr: unknown[] = ['step', ['line-progress'], sampled[0][1]]
    for (let s = 1; s < sampled.length; s++) expr.push(sampled[s][0], sampled[s][1])
    return expr
  }

  const expr: unknown[] = ['interpolate', ['linear'], ['line-progress']]
  for (const [at, color] of sampled) expr.push(at, color)
  return expr
}

/**
 * Deterministic generator for a multi-day GPS track.
 *
 * The geographic twin of `synth.ts`, and it exists for the same reason: the
 * sample session is 300 fixes over 5 minutes, which every map library draws
 * without noticing. Production sessions are 2+ days — ~173k fixes at 1 Hz —
 * and that is the only scale at which the libraries separate.
 *
 * The real trace supplies the *shape* of one haul rather than texture, which is
 * where this differs from the accelerometer generator. Three things the naive
 * version gets wrong:
 *
 *  1. The sample is a point-to-point drive, not a loop. Tiling it head-to-tail
 *     teleports the truck from the tip head back to the loader every lap. One
 *     cycle is the trace forward and then reversed — which is also the truer
 *     story: loaded out, empty back.
 *  2. The truck has to *stop* at both ends. Without dwell it turns on a dime
 *     and the speed ramp never bottoms out.
 *  3. Without a few metres of per-lap lateral jitter every lap overlays
 *     exactly, and the whole overdraw question — the reason the aggregation
 *     layers are on this page — evaporates.
 *
 * Speed and course are differentiated from the positions afterwards rather than
 * modelled alongside them, so they cannot disagree with the geometry they are
 * supposed to describe.
 */

import { CYCLE_MS, LOAD_END, OUTBOUND_END, TIP_END, mulberry32 } from './session'
import type { TrackBuffer } from './nmea'
import type { TimeRange } from './types'

export interface SynthTrackOptions {
  startMs: number
  durationMs: number
  dtMs: number
  seed: number
  /** The real trace. Omit to use the invented haul-road fallback. */
  texture?: TrackBuffer
}

export interface SynthTrackResult {
  track: TrackBuffer
  /** Windows where the receiver produced nothing at all. */
  dropouts: TimeRange[]
}

/** Metres per degree of latitude. */
const M_PER_DEG = 111_320

/** A few metres either side of centre: wide enough that laps do not overlay
 *  exactly, narrow enough that it is still one road. */
const JITTER_M = 3.5

/**
 * A plausible haul road for when there is no session on disk — an arc between
 * two pads, so a fresh clone still shows something with corners in it.
 */
function fallbackShape(rand: () => number): TrackBuffer {
  const n = 300
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const alt = new Float32Array(n)
  const lat0 = -34.7649
  const lon0 = 138.7282
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1)
    const bend = Math.sin(u * Math.PI) * 0.0016
    lat[i] = lat0 - u * 0.0064 + bend * 0.35 + (rand() - 0.5) * 2e-6
    lon[i] = lon0 + u * 0.0056 + bend + (rand() - 0.5) * 2e-6
    alt[i] = 174 + u * 39
  }
  return {
    time: new Float64Array(n),
    lat,
    lon,
    speed: new Float32Array(n),
    course: new Float32Array(n),
    alt,
  }
}

/** Course from a to b, degrees true. */
function bearing(latA: number, lonA: number, latB: number, lonB: number): number {
  const dLat = latB - latA
  const dLon = (lonB - lonA) * Math.cos(((latA + latB) / 2) * (Math.PI / 180))
  const deg = Math.atan2(dLon, dLat) * (180 / Math.PI)
  return deg < 0 ? deg + 360 : deg
}

/** Smoothstep — eases each leg in and out so the truck accelerates and brakes
 *  rather than stepping to speed. */
function ease(u: number): number {
  if (u <= 0) return 0
  if (u >= 1) return 1
  return u * u * (3 - 2 * u)
}

export function synthesiseTrack(opts: SynthTrackOptions): SynthTrackResult {
  const { startMs, durationMs, dtMs, seed } = opts
  const rand = mulberry32(seed)

  const shape = opts.texture && opts.texture.lat.length > 8 ? opts.texture : fallbackShape(rand)
  const shapeLen = shape.lat.length

  const n = Math.floor(durationMs / dtMs)
  const time = new Float64Array(n)
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const speed = new Float32Array(n)
  const course = new Float32Array(n)
  const alt = new Float32Array(n)

  const cycleCount = Math.ceil(durationMs / CYCLE_MS) + 1
  const lapOffset = new Float64Array(cycleCount)
  const lapPace = new Float64Array(cycleCount)
  for (let c = 0; c < cycleCount; c++) {
    lapOffset[c] = (rand() - 0.5) * 2 * JITTER_M
    lapPace[c] = 0.8 + rand() * 0.45
  }

  // Receiver dropouts: roughly one per three cycles, 30-120s. This is what
  // gives gap splitting visible work to do.
  const dropouts: TimeRange[] = []
  for (let c = 0; c < cycleCount; c += 3) {
    const at = startMs + c * CYCLE_MS + rand() * CYCLE_MS
    const len = 30_000 + rand() * 90_000
    if (at + len <= startMs + durationMs) dropouts.push({ t0: at, t1: at + len })
  }

  const lonScale = 1 / Math.cos(shape.lat[shapeLen >> 1] * (Math.PI / 180))

  let w = 0
  let dropIdx = 0

  for (let i = 0; i < n; i++) {
    const t = startMs + i * dtMs

    while (dropIdx < dropouts.length && t > dropouts[dropIdx].t1) dropIdx++
    if (dropIdx < dropouts.length && t >= dropouts[dropIdx].t0 && t <= dropouts[dropIdx].t1) continue

    const elapsed = i * dtMs
    const cycle = Math.floor(elapsed / CYCLE_MS)
    const inCycle = elapsed % CYCLE_MS

    // Where along the haul road, 0 at the loader and 1 at the tip head.
    //
    // The per-lap pace is applied as an exponent on the leg progress rather
    // than as a multiplier. A multiplier lets a slow lap end its return leg
    // short of the loader, and the next cycle then snaps u back to 0 — a
    // one-sample teleport of ~50 m, which differentiates to 50 m/s and puts a
    // 270 km/h spike in a haul-truck speed ramp. Because p is in [0, 1],
    // p ** pace is too, so both endpoints are hit exactly however the lap is
    // paced.
    const pace = lapPace[cycle]
    let u: number
    if (inCycle < LOAD_END) {
      u = 0
    } else if (inCycle < OUTBOUND_END) {
      u = ease(((inCycle - LOAD_END) / (OUTBOUND_END - LOAD_END)) ** pace)
    } else if (inCycle < TIP_END) {
      u = 1
    } else {
      u = 1 - ease(((inCycle - TIP_END) / (CYCLE_MS - TIP_END)) ** pace)
    }

    const pos = u * (shapeLen - 1)
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, shapeLen - 1)
    const frac = pos - i0

    const baseLat = shape.lat[i0] + (shape.lat[i1] - shape.lat[i0]) * frac
    const baseLon = shape.lon[i0] + (shape.lon[i1] - shape.lon[i0]) * frac

    // Offset perpendicular to the road, so jitter reads as lane position rather
    // than as receiver noise.
    const hdg = bearing(shape.lat[i0], shape.lon[i0], shape.lat[i1], shape.lon[i1])
    const perp = (hdg + 90) * (Math.PI / 180)
    const offM = lapOffset[cycle] + (rand() - 0.5) * 0.8

    time[w] = t
    lat[w] = baseLat + (Math.cos(perp) * offM) / M_PER_DEG
    lon[w] = baseLon + ((Math.sin(perp) * offM) / M_PER_DEG) * lonScale
    alt[w] = shape.alt[i0] + (shape.alt[i1] - shape.alt[i0]) * frac
    w++
  }

  // Differentiate speed and course from the positions actually emitted. Doing
  // it here rather than modelling it alongside means the colour ramp can never
  // disagree with the line it is colouring.
  const cosLat = Math.cos(shape.lat[shapeLen >> 1] * (Math.PI / 180))
  for (let i = 0; i < w; i++) {
    const a = i === 0 ? 0 : i - 1
    const b = i === w - 1 ? w - 1 : i + 1
    const dt = (time[b] - time[a]) / 1000
    if (dt <= 0 || a === b) {
      speed[i] = 0
      course[i] = i > 0 ? course[i - 1] : 0
      continue
    }
    const dy = (lat[b] - lat[a]) * M_PER_DEG
    const dx = (lon[b] - lon[a]) * M_PER_DEG * cosLat
    speed[i] = Math.hypot(dx, dy) / dt
    // Below walking pace the direction is receiver noise; hold the last real
    // heading, exactly as the NMEA parser does for an empty course field.
    course[i] = speed[i] > 0.5 ? bearing(lat[a], lon[a], lat[b], lon[b]) : i > 0 ? course[i - 1] : 0
  }

  return {
    track: {
      time: time.subarray(0, w),
      lat: lat.subarray(0, w),
      lon: lon.subarray(0, w),
      speed: speed.subarray(0, w),
      course: course.subarray(0, w),
      alt: alt.subarray(0, w),
    },
    dropouts,
  }
}

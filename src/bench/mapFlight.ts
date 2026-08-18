import { FrameMeter, type FrameStats } from './frameMeter'
import { BenchAbortedError, STALL_TIMEOUT_MS } from './playbackBench'
import { metresPerPixel, projectMetres, unprojectMetres } from '../maps/mercator'
import { MAP_HEIGHT, MAP_WIDTH } from '../maps/palette'
import type { MapView } from '../track/store'

/**
 * A fixed, repeatable camera flight — the geographic sibling of `flightPath.ts`
 * and structured the same way, for the same reason: no two hand-drags are the
 * same shape or speed, so nothing hand-driven can be compared across panels.
 *
 * What this measures is the render path under a moving camera: tile loading,
 * reprojection and re-stroking. It does *not* measure each library's own
 * interaction handling, because driving the camera programmatically bypasses
 * some of it. A manual drag pass is the only check that covers that, and the
 * scorecard says so.
 */

type Leg =
  /** Levels, relative to wherever the flight started. */
  | { kind: 'zoom'; delta: number; ms: number; label: string }
  /** Fractions of the panel's own width and height. See below. */
  | { kind: 'pan'; screensX: number; screensY: number; ms: number; label: string }
  | { kind: 'rotate'; degrees: number; ms: number; label: string }

/**
 * Zoom to one lap, run the haul road, spin, then pull back out.
 *
 * **Pans are in screen fractions, not degrees.** They used to be absolute
 * lon/lat deltas while the zoom was relative to the starting camera, which made
 * the flight's most basic promise false: the same script covered a different
 * distance depending on what the user had left the camera at. At the default
 * fit it worked out to 0.71 screen widths but **1.71 screen heights** in 1.5 s,
 * so the track — a road, not a filled area — mostly left the frame, and the
 * flight read as a lurch. A fraction of the viewport means the same gesture at
 * any zoom, which is the whole point of scripting it.
 */
const FLIGHT: Leg[] = [
  { kind: 'zoom', delta: 2.2, ms: 1200, label: 'zoom to one lap' },
  { kind: 'pan', screensX: 0.45, screensY: -0.45, ms: 1500, label: 'run the haul road' },
  { kind: 'pan', screensX: -0.45, screensY: 0.45, ms: 1500, label: 'and back' },
  { kind: 'rotate', degrees: 120, ms: 1200, label: 'rotate' },
  { kind: 'zoom', delta: -2.2, ms: 1200, label: 'zoom out' },
]

export const MAP_FLIGHT_DURATION_MS = FLIGHT.reduce((sum, leg) => sum + leg.ms, 0)

export interface MapFlightOptions {
  start: MapView
  onFrame: (view: MapView) => void
  signal?: AbortSignal
}

/** Re-exported so `/track` keeps importing its bench pieces from one place.
 *  `MapFlightAbortedError` is the old name and is kept as an alias rather than
 *  renamed at every call site — it is one class either way, which is the part
 *  that matters for `instanceof`. */
export { runPlaybackBench, BenchAbortedError, BenchAbortedError as MapFlightAbortedError } from './playbackBench'
export type { PlaybackBenchOptions } from './playbackBench'

/** Smoothstep, so each leg accelerates and decelerates instead of stepping. */
function ease(t: number): number {
  return t * t * (3 - 2 * t)
}

export function runMapFlight(options: MapFlightOptions): Promise<FrameStats> {
  const { start, onFrame, signal } = options

  return new Promise<FrameStats>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new BenchAbortedError('aborted before start'))
      return
    }

    const meter = new FrameMeter()
    let legIndex = 0
    let legStart = 0
    let legFrom: MapView = { ...start }
    let started = false
    let raf = 0

    let stall: ReturnType<typeof setTimeout> | undefined
    const armStall = () => {
      clearTimeout(stall)
      stall = setTimeout(() => {
        cancelAnimationFrame(raf)
        reject(
          new BenchAbortedError(
            'Animation frames stopped arriving mid-flight — the tab was probably backgrounded. Results discarded.',
          ),
        )
      }, STALL_TIMEOUT_MS)
    }

    const cleanup = () => {
      clearTimeout(stall)
      cancelAnimationFrame(raf)
      signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      cleanup()
      reject(new BenchAbortedError('aborted'))
    }
    signal?.addEventListener('abort', onAbort)

    const targetOf = (leg: Leg, from: MapView): MapView => {
      switch (leg.kind) {
        case 'zoom':
          return { ...from, zoom: Math.max(1, Math.min(22, from.zoom + leg.delta)) }
        case 'pan': {
          // Ground metres per pixel, converted to the equator-scaled Mercator
          // metres `projectMetres` works in — the same conversion the ECharts
          // panel's own drag handler does.
          const cos = Math.cos((from.latitude * Math.PI) / 180)
          const mpp = metresPerPixel(from.zoom, from.latitude) / cos
          const [x, y] = projectMetres(from.longitude, from.latitude)
          const [longitude, latitude] = unprojectMetres(
            x + leg.screensX * MAP_WIDTH * mpp,
            y + leg.screensY * MAP_HEIGHT * mpp,
          )
          return { ...from, longitude, latitude }
        }
        case 'rotate':
          return { ...from, bearing: from.bearing + leg.degrees }
      }
    }

    const frame = (now: number) => {
      if (!started) {
        started = true
        meter.start(now)
        legStart = now
      } else {
        meter.tick(now)
      }
      armStall()

      const leg = FLIGHT[legIndex]
      const to = targetOf(leg, legFrom)
      const t = Math.min(1, (now - legStart) / leg.ms)
      const e = ease(t)

      onFrame({
        longitude: legFrom.longitude + (to.longitude - legFrom.longitude) * e,
        latitude: legFrom.latitude + (to.latitude - legFrom.latitude) * e,
        zoom: legFrom.zoom + (to.zoom - legFrom.zoom) * e,
        bearing: legFrom.bearing + (to.bearing - legFrom.bearing) * e,
        pitch: legFrom.pitch + (to.pitch - legFrom.pitch) * e,
      })

      if (t >= 1) {
        legFrom = to
        legIndex++
        legStart = now
        if (legIndex >= FLIGHT.length) {
          cleanup()
          resolve(meter.stats(now))
          return
        }
      }

      raf = requestAnimationFrame(frame)
    }

    raf = requestAnimationFrame(frame)
  })
}

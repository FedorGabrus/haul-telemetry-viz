import type { TimeRange } from '../data/types'
import { FrameMeter, type FrameStats } from './frameMeter'

/**
 * A fixed, repeatable zoom/pan sequence.
 *
 * Hand-dragging cannot be compared across five panels — no two drags are the
 * same shape or speed. So the flight is scripted: identical range trajectory,
 * identical frame budget, one panel at a time.
 *
 * What this measures is the **render + refetch** path. It does not measure each
 * library's own interaction handling (ECharts' dataZoom, chartjs-plugin-zoom,
 * Plotly's drag, Lightweight Charts' time scale), because driving the range
 * programmatically bypasses some of that code. A manual drag pass is the only
 * check that covers it, and the scorecard says so.
 */

type Leg =
  | { kind: 'zoom'; factor: number; ms: number; label: string }
  | { kind: 'pan'; spans: number; ms: number; label: string }

const FLIGHT: Leg[] = [
  { kind: 'zoom', factor: 0.5, ms: 1200, label: 'zoom in 2x' },
  { kind: 'pan', spans: 0.4, ms: 1500, label: 'pan forward' },
  { kind: 'pan', spans: -0.8, ms: 1500, label: 'pan back' },
  { kind: 'zoom', factor: 4, ms: 1200, label: 'zoom out 4x' },
]

export const FLIGHT_DURATION_MS = FLIGHT.reduce((sum, leg) => sum + leg.ms, 0)

export interface FlightOptions {
  /** Range the flight starts from. */
  start: TimeRange
  /** Hard limits — the full extent of the dataset. */
  bounds: TimeRange
  /** Called once per frame with the range to display. */
  onFrame: (range: TimeRange) => void
  signal?: AbortSignal
}

/** Thrown when the flight cannot produce meaningful numbers. */
export class FlightAbortedError extends Error {}

/** If no animation frame arrives within this long, something has stopped the
 *  clock and the run is dead rather than slow. */
const STALL_TIMEOUT_MS = 3000

function clampToBounds(center: number, span: number, bounds: TimeRange): TimeRange {
  const maxSpan = bounds.t1 - bounds.t0
  const s = Math.min(span, maxSpan)
  let t0 = center - s / 2
  if (t0 < bounds.t0) t0 = bounds.t0
  if (t0 + s > bounds.t1) t0 = bounds.t1 - s
  return { t0, t1: t0 + s }
}

/**
 * Runs the flight, resolving with its frame statistics.
 *
 * Zoom interpolates geometrically rather than linearly — a linear span ramp
 * reads as accelerating then stalling, which would put the frame cost in the
 * wrong place along the timeline.
 */
export function runFlight({ start, bounds, onFrame, signal }: FlightOptions): Promise<FrameStats> {
  // A hidden tab does not just slow rAF down, it stops delivering frames
  // altogether — the run would sit there forever, and any numbers it did produce
  // would describe a page nobody was looking at.
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return Promise.reject(
      new FlightAbortedError(
        'The tab must be visible to benchmark: browsers stop delivering animation frames to hidden tabs.',
      ),
    )
  }

  return new Promise((resolve, reject) => {
    const meter = new FrameMeter()
    let center = (start.t0 + start.t1) / 2
    let span = start.t1 - start.t0

    let legIndex = 0
    let legStart = 0
    let legFromCenter = center
    let legFromSpan = span
    let started = false
    let raf = 0

    // Watchdog: covers the tab being backgrounded mid-flight, which would
    // otherwise leave the run pending forever and the UI stuck in "running".
    // Not `number`: deck.gl drags Node's globals into the app's type scope,
    // which makes setTimeout return a Timeout. This idiom is correct in both
    // environments and is already what useDataWindow.ts uses.
    let stall: ReturnType<typeof setTimeout> | undefined
    const armStall = () => {
      clearTimeout(stall)
      stall = setTimeout(() => {
        cancelAnimationFrame(raf)
        reject(
          new FlightAbortedError(
            'Animation frames stopped arriving mid-flight — the tab was probably backgrounded. Results discarded.',
          ),
        )
      }, STALL_TIMEOUT_MS)
    }

    const finish = (now: number) => {
      clearTimeout(stall)
      cancelAnimationFrame(raf)
      resolve(meter.stats(now))
    }

    const step = (now: number) => {
      armStall()
      if (!started) {
        started = true
        meter.start(now)
        legStart = now
      } else {
        meter.tick(now)
      }

      if (signal?.aborted) {
        finish(now)
        return
      }

      const leg = FLIGHT[legIndex]
      const t = Math.min(1, (now - legStart) / leg.ms)

      if (leg.kind === 'zoom') {
        span = legFromSpan * Math.pow(leg.factor, t)
      } else {
        center = legFromCenter + leg.spans * legFromSpan * t
      }

      onFrame(clampToBounds(center, span, bounds))

      if (t >= 1) {
        legIndex++
        if (legIndex >= FLIGHT.length) {
          finish(now)
          return
        }
        legStart = now
        legFromCenter = center
        legFromSpan = span
      }

      raf = requestAnimationFrame(step)
    }

    armStall()
    raf = requestAnimationFrame(step)
  })
}

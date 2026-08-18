import { FrameMeter, type FrameStats } from './frameMeter'

/**
 * Sweep a playhead across a session at speed and measure the frames.
 *
 * Lifted out of `bench/mapFlight.ts` when the audio view needed it. It was
 * always generic over `t0/t1/rate/onFrame` — nothing in it is geographic — but
 * importing it from there would have dragged `maps/mercator.ts` and
 * `maps/palette.ts` into the audio route's chunk, and the whole reason the
 * routes are lazy is that neither should pay for the other's dependencies.
 *
 * A separate bench from any camera or zoom flight because it stresses a
 * different path: nothing moves except the playhead, so the waveform (or the
 * tiles, or the projection) is static and what is being measured is purely the
 * cost of moving one cursor.
 */

/** Thrown when a run cannot produce meaningful numbers. Shared by the playback
 *  bench and the map flight, so `instanceof` has one answer — two error classes
 *  for one condition is how a caught error becomes an uncaught one. */
export class BenchAbortedError extends Error {}

/** No animation frame within this long means the clock has stopped — the run is
 *  dead rather than slow. Backgrounding the tab is the usual cause. */
export const STALL_TIMEOUT_MS = 3000

export interface PlaybackBenchOptions {
  /** Session extent. Epoch ms on the track page, seconds on the audio page —
   *  the bench never interprets these, it only interpolates between them. */
  t0: number
  t1: number
  /** How much session time passes per wall-clock second. */
  rate: number
  durationMs: number
  onFrame: (playhead: number) => void
  signal?: AbortSignal
}

export function runPlaybackBench(options: PlaybackBenchOptions): Promise<FrameStats> {
  const { t0, t1, rate, durationMs, onFrame, signal } = options

  return new Promise<FrameStats>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new BenchAbortedError('aborted before start'))
      return
    }

    const meter = new FrameMeter()
    let started = false
    let startedAt = 0
    let raf = 0

    let stall: ReturnType<typeof setTimeout> | undefined
    const armStall = () => {
      clearTimeout(stall)
      stall = setTimeout(() => {
        cancelAnimationFrame(raf)
        reject(new BenchAbortedError('Animation frames stopped arriving. Results discarded.'))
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

    const frame = (now: number) => {
      if (!started) {
        started = true
        meter.start(now)
        startedAt = now
      } else {
        meter.tick(now)
      }
      armStall()

      const elapsed = now - startedAt
      const t = t0 + ((elapsed / 1000) * rate) % Math.max(1, t1 - t0)
      onFrame(t)

      if (elapsed >= durationMs) {
        cleanup()
        resolve(meter.stats(now))
        return
      }
      raf = requestAnimationFrame(frame)
    }

    raf = requestAnimationFrame(frame)
  })
}

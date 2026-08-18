/** Frame-time statistics for one benchmark run.
 *
 *  Note what is absent: average FPS. A mean hides exactly the thing being
 *  judged — a run that drops four 200ms frames out of 300 still averages a
 *  comfortable 55fps while feeling broken. p95 and the count of long frames are
 *  what correspond to "does this feel smooth".
 */
export interface FrameStats {
  frames: number
  p50Ms: number
  p95Ms: number
  maxMs: number
  /** Frames longer than JANK_THRESHOLD_MS — visible hitches, not jitter. */
  jankFrames: number
  durationMs: number
}

export const JANK_THRESHOLD_MS = 50

/** Accumulates inter-frame deltas. Deliberately not a React hook: a hook would
 *  have to re-render to expose its value, and re-rendering mid-measurement is
 *  the one thing that would corrupt the measurement. */
export class FrameMeter {
  private deltas: number[] = []
  private last = 0
  private startedAt = 0

  start(now: number) {
    this.deltas = []
    this.last = now
    this.startedAt = now
  }

  tick(now: number) {
    const delta = now - this.last
    this.last = now
    // The first rAF after start() carries scheduling noise rather than render
    // cost, and a zero delta means two callbacks in one frame.
    if (delta > 0) this.deltas.push(delta)
  }

  stats(now: number): FrameStats {
    const sorted = [...this.deltas].sort((a, b) => a - b)
    const n = sorted.length
    const at = (q: number) => (n === 0 ? 0 : sorted[Math.min(n - 1, Math.floor(q * n))])

    return {
      frames: n,
      p50Ms: at(0.5),
      p95Ms: at(0.95),
      maxMs: n === 0 ? 0 : sorted[n - 1],
      jankFrames: sorted.filter((d) => d > JANK_THRESHOLD_MS).length,
      durationMs: now - this.startedAt,
    }
  }
}

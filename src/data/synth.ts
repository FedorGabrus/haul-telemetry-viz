import type { SampleBuffer, TimeRange } from './types'

/**
 * Deterministic generator for a multi-day accelerometer trace.
 *
 * The sample sessions on disk are ~11 minutes / 2675 rows, which is already
 * inside the 2-4k points a chart draws. Nothing gets downsampled, so every
 * library looks equally smooth and the performance question cannot be answered
 * at all. Production sessions are 2+ days, so that is what the harness has to
 * feed the charts.
 *
 * Rather than invent a signal, this tiles the *real* trace as texture: the real
 * x/y/z are mean-removed and replayed at a per-regime gain, so the noise
 * character, axis cross-correlation and general shape stay authentic. On top of
 * that go the things that make the comparison interesting — duty-cycle regimes,
 * single-sample impact spikes, and clock-degradation windows.
 *
 * Everything is driven by a seeded PRNG. Two runs with the same seed produce
 * byte-identical data, which is what makes benchmark numbers comparable.
 */

/** mulberry32 — small, fast, good enough distribution for signal texture. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Duty cycle of a haul truck, as far as an accelerometer can tell. */
type Regime = 'idle' | 'haul' | 'dump'

const REGIME_GAIN: Record<Regime, number> = {
  idle: 0.06, // engine at rest; barely above sensor noise
  haul: 1.0, // loaded travel over uneven ground — the real trace's own level
  dump: 2.4, // tipping and body slam
}

const CYCLE_MS = 20 * 60 * 1000
const IDLE_END = 5 * 60 * 1000
const HAUL_END = 17 * 60 * 1000

function regimeAt(offsetInCycle: number): Regime {
  if (offsetInCycle < IDLE_END) return 'idle'
  if (offsetInCycle < HAUL_END) return 'haul'
  return 'dump'
}

export interface SynthResult {
  buffer: SampleBuffer
  /** Windows where the logger fell back to the system clock. Long enough to be
   *  visible as shaded bands — the real file's own SystemFallback prefix is
   *  ~1.1s out of 11 minutes, which would render as a hairline. */
  clockGaps: TimeRange[]
}

export interface SynthOptions {
  startMs: number
  durationMs: number
  dtMs: number
  seed: number
  /** Real trace to use as texture. Omit for a fresh clone with no data/. */
  texture?: SampleBuffer
}

/** Mean-removed copy of the real trace, so it can be scaled without dragging
 *  the gravity baseline around with it. */
function buildTexture(src: SampleBuffer | undefined, rand: () => number): { x: Float32Array; y: Float32Array; z: Float32Array } {
  if (src && src.time.length > 32) {
    const n = src.time.length
    const out = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n) }
    for (const axis of ['x', 'y', 'z'] as const) {
      const col = src[axis]
      let mean = 0
      for (let i = 0; i < n; i++) mean += col[i]
      mean /= n
      for (let i = 0; i < n; i++) out[axis][i] = col[i] - mean
    }
    return out
  }

  // No real session available — synthesise plausible texture instead so the
  // page still works on a fresh clone.
  const n = 4096
  const out = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n) }
  for (let i = 0; i < n; i++) {
    out.x[i] = (rand() - 0.5) * 0.16
    out.y[i] = (rand() - 0.5) * 0.16
    out.z[i] = (rand() - 0.5) * 0.2
  }
  return out
}

export function synthesise(opts: SynthOptions): SynthResult {
  const { startMs, durationMs, dtMs, seed } = opts
  const n = Math.floor(durationMs / dtMs)
  const rand = mulberry32(seed)

  const tex = buildTexture(opts.texture, rand)
  const texLen = tex.x.length

  const time = new Float64Array(n)
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const z = new Float32Array(n)

  // Per-cycle texture offsets, so the same texture window is not replayed in
  // lockstep with the regime schedule.
  const cycleCount = Math.ceil(durationMs / CYCLE_MS) + 1
  const cycleOffsets = new Int32Array(cycleCount)
  for (let c = 0; c < cycleCount; c++) cycleOffsets[c] = Math.floor(rand() * texLen)

  // Clock degradation: roughly one window every four cycles, 30s-5min long.
  const clockGaps: TimeRange[] = []
  for (let c = 0; c < cycleCount; c += 4) {
    const gapStart = startMs + c * CYCLE_MS + rand() * CYCLE_MS
    const gapLen = 30_000 + rand() * (5 * 60_000 - 30_000)
    if (gapStart + gapLen <= startMs + durationMs) {
      clockGaps.push({ t0: gapStart, t1: gapStart + gapLen })
    }
  }

  // Slow orientation drift — the tray tilts, the truck climbs. Keeps the
  // baseline from being a dead flat line at every zoom level.
  const driftPhaseX = rand() * Math.PI * 2
  const driftPhaseY = rand() * Math.PI * 2
  const driftHz = 1 / (37 * 60 * 1000)

  // Impact spikes: about one per 30s of haul/dump. These are the whole reason
  // min/max decimation exists — LTTB will drop most of them.
  const spikeProbability = dtMs / 30_000

  for (let i = 0; i < n; i++) {
    const t = startMs + i * dtMs
    time[i] = t

    const elapsed = i * dtMs
    const cycle = Math.floor(elapsed / CYCLE_MS)
    const regime = regimeAt(elapsed % CYCLE_MS)
    const gain = REGIME_GAIN[regime]

    const ti = (cycleOffsets[cycle] + i) % texLen

    const drift = Math.sin(2 * Math.PI * driftHz * elapsed + driftPhaseX)
    const drift2 = Math.sin(2 * Math.PI * driftHz * 1.7 * elapsed + driftPhaseY)

    let vx = 0.04 * drift + gain * tex.x[ti]
    let vy = 0.03 * drift2 + gain * tex.y[ti]
    // Gravity dominates z; tilt bleeds a little of it into the horizontal axes.
    let vz = 0.98 + 0.02 * drift + gain * tex.z[ti]

    if (regime !== 'idle' && rand() < spikeProbability) {
      const mag = 0.5 + rand() * 2.0
      const sign = rand() < 0.5 ? -1 : 1
      vx += sign * mag * (0.3 + rand() * 0.7)
      vy += sign * mag * (0.3 + rand() * 0.7)
      vz += sign * mag
    }

    x[i] = vx
    y[i] = vy
    z[i] = vz
  }

  return { buffer: { time, x, y, z }, clockGaps }
}

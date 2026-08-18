/**
 * The one description of "the session" that both synthetic pipelines share.
 *
 * The accelerometer trace and the GPS track are two sensors on the same truck,
 * so if their synthetic timelines disagree the two views describe two different
 * days and nothing can be compared across them. Start, duration, seed and the
 * duty cycle all live here; each generator interprets the cycle in its own
 * domain (see `PHASE` below for where they deliberately differ).
 */

/** Real session epoch — the accelerometer trace's first sample. The GPS log
 *  starts ~6 minutes later; both synths anchor here so the clocks line up. */
export const SESSION_START_MS = Date.parse('2026-08-01T12:19:44.893Z')

/** Default extent of a synthetic session. Production logger sessions are 2+
 *  days, which is the scale the visualisations actually have to survive. */
export const DEFAULT_DURATION_MS = 48 * 3600_000
export const DEFAULT_SEED = 20260801

/** mulberry32 — small, fast, good enough distribution for signal texture.
 *  Two runs with the same seed produce byte-identical data, which is what makes
 *  benchmark numbers comparable. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One load-haul-dump-return cycle. */
export const CYCLE_MS = 20 * 60 * 1000

/** Duty cycle of a haul truck, as far as an accelerometer can tell. */
export type Regime = 'idle' | 'haul' | 'dump'

export const REGIME_GAIN: Record<Regime, number> = {
  idle: 0.06, // engine at rest; barely above sensor noise
  haul: 1.0, // loaded travel over uneven ground — the real trace's own level
  dump: 2.4, // tipping and body slam
}

export const IDLE_END = 5 * 60 * 1000
export const HAUL_END = 17 * 60 * 1000

export function regimeAt(offsetInCycle: number): Regime {
  if (offsetInCycle < IDLE_END) return 'idle'
  if (offsetInCycle < HAUL_END) return 'haul'
  return 'dump'
}

/**
 * The same cycle split geographically.
 *
 * `regimeAt` above has no return leg, because an accelerometer never needed
 * one. A position track does — without it the truck teleports back to the
 * loader every 20 minutes. So the GPS synth splits the identical `CYCLE_MS`
 * four ways, which puts its tip dwell at a different offset from the accel
 * `dump` window.
 *
 * That inconsistency is deliberate and documented rather than papered over:
 * making them agree means adding a fourth phase to the accelerometer generator
 * too, which would move the chart shootout's benchmark baseline.
 */
export type TrackPhase = 'load' | 'outbound' | 'tip' | 'return'

export const LOAD_END = 5 * 60 * 1000
export const OUTBOUND_END = 11 * 60 * 1000
export const TIP_END = 14 * 60 * 1000

export function trackPhaseAt(offsetInCycle: number): TrackPhase {
  if (offsetInCycle < LOAD_END) return 'load'
  if (offsetInCycle < OUTBOUND_END) return 'outbound'
  if (offsetInCycle < TIP_END) return 'tip'
  return 'return'
}

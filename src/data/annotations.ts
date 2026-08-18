import { ANNOTATION_COLOR } from '../charts/palette'
import type { Annotation, TimeRange } from './types'

/**
 * Builds the annotation track the charts have to draw.
 *
 * This is the third thing under test, and the density control is the part that
 * actually discriminates. Two vertical lines are trivial in every library; 575
 * contiguous shaded bands are not, and contiguous is what the real data looks
 * like — mic coverage is gapless, so the bands tile the timeline rather than
 * dotting it.
 */

/** One anchor per this many ms, at each density setting. Chosen so the highest
 *  setting lands on ~576 anchors across a 2-day session (one per 5 minutes). */
export const ANNOTATION_DENSITIES = [2, 50, 576] as const
export type AnnotationDensity = (typeof ANNOTATION_DENSITIES)[number]

export interface AnnotationOptions {
  range: TimeRange
  density: AnnotationDensity
  clockGaps: TimeRange[]
}

/** Real anchors parsed from file_anchors.jsonl. */
export interface MicAnchor {
  file: string
  timeMs: number
}

interface AnchorLine {
  file?: unknown
  wallClockUTC?: unknown
}

/**
 * Parses the logger's `file_anchors.jsonl`.
 *
 * Each line carries both `monotonicSeconds` and `wallClockUTC`. Only the latter
 * is used: on the sample session the two agree exactly (the monotonic delta
 * between the two anchors matches the wall-clock delta to the millisecond), so
 * the extra indirection buys nothing.
 */
export function parseAnchors(text: string): MicAnchor[] {
  const out: MicAnchor[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let parsed: AnchorLine
    try {
      parsed = JSON.parse(trimmed) as AnchorLine
    } catch {
      continue // A truncated final line is normal in an appended-to jsonl.
    }
    const timeMs = Date.parse(String(parsed.wallClockUTC))
    if (!Number.isFinite(timeMs)) continue
    out.push({ file: String(parsed.file ?? 'unknown'), timeMs })
  }
  return out
}

/**
 * Synthesises the annotation set for a window at a given density.
 *
 * Emits, in this order:
 *  - one dashed line per mic segment boundary
 *  - one shaded band per segment *between* consecutive boundaries (so N anchors
 *    produce N-1 contiguous bands, not N sparse ones)
 *  - one shaded band per clock-degradation window
 */
export function buildAnnotations({ range, density, clockGaps }: AnnotationOptions): Annotation[] {
  const out: Annotation[] = []
  const span = range.t1 - range.t0
  if (span <= 0) return out

  const step = span / density
  const boundaries: number[] = []
  for (let i = 0; i <= density; i++) boundaries.push(range.t0 + i * step)

  for (let i = 0; i < boundaries.length; i++) {
    // Segment index is zero-padded to match the logger's own mic-*-NNN.opus naming.
    const label = `mic-${String(i).padStart(3, '0')}.opus`
    out.push({ kind: 'line', t0: boundaries[i], label, color: ANNOTATION_COLOR.line })
  }

  for (let i = 0; i < boundaries.length - 1; i++) {
    // Alternate so adjacent bands are distinguishable where they meet; a
    // gapless single-tone fill would read as one flat wash.
    if (i % 2 === 1) continue
    out.push({
      kind: 'band',
      t0: boundaries[i],
      t1: boundaries[i + 1],
      label: `segment ${i}`,
      color: ANNOTATION_COLOR.band,
    })
  }

  for (const gap of clockGaps) {
    if (gap.t1 < range.t0 || gap.t0 > range.t1) continue
    out.push({
      kind: 'band',
      t0: gap.t0,
      t1: gap.t1,
      label: 'unreliable clock',
      color: ANNOTATION_COLOR.clockGapFill,
    })
  }

  return out
}

/** Annotations overlapping [t0, t1]. Adapters draw only what is in view — the
 *  point of the density control is to stress the drawing, not the filtering. */
export function annotationsInRange(all: Annotation[], t0: number, t1: number): Annotation[] {
  return all.filter((a) => (a.kind === 'band' ? (a.t1 ?? a.t0) >= t0 && a.t0 <= t1 : a.t0 >= t0 && a.t0 <= t1))
}

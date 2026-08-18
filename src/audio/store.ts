/**
 * Frame-rate state for the audio view.
 *
 * Third set, kept separate from the chart page's (`src/sync/cursorStore.ts`) and
 * the track page's (`src/track/store.ts`) for the reason recorded there: what
 * keeps the three views comparable is the shared time base in
 * `src/data/session.ts`, not shared mutable state. Two views fighting over one
 * range is a bug, not a feature.
 */

import { exposeForDebugging } from '../lib/devtools'
import { createStore } from '../lib/store'
import type { TimeRange } from '../data/types'

/**
 * Current playback position, **seconds into the session** rather than epoch ms.
 *
 * Every audio library on the page thinks in seconds-from-zero, because that is
 * what a media element's `currentTime` is. Storing epoch ms here would mean
 * three adapters each converting on both edges, and the one that got it wrong
 * would look like a rendering bug. The transport converts once, at the boundary.
 */
export const playheadStore = createStore<number>(0)

exposeForDebugging('audioPlayheadStore', playheadStore)

/** The visible window, seconds into the session. What zoom and pan move. */
export const rangeStore = createStore<TimeRange>({ t0: 0, t1: 300 })

exposeForDebugging('audioRangeStore', rangeStore)

/** Which panel owns the interaction. Mirrors `activePanelStore` and
 *  `activeMapStore`: while a benchmark runs everything else stops re-rendering,
 *  so idle libraries cannot contaminate the measured one's frame times. */
export const activeAudioStore = createStore<string | null>(null)

export function isAudioActive(panelId: string): boolean {
  const active = activeAudioStore.get()
  return active === null || active === panelId
}

/**
 * The echo guard, same shape as `publishView` on the track page.
 *
 * Every adapter pushes the playhead into its library imperatively, and three of
 * the four libraries answer that by firing their own seek or timeupdate event —
 * which would publish straight back. That is the feedback loop uPlot's
 * `setScale` turned into unbounded drift on `/charts` (README:104-114), and a
 * waveform is more exposed to it than a chart was, because a media element's
 * `timeupdate` fires on its own schedule rather than only when something asked
 * it to move.
 */
export const playheadSourceStore = createStore<string>('')

export function publishPlayhead(source: string, seconds: number): void {
  playheadSourceStore.set(source)
  playheadStore.set(seconds)
}

/** True when the last playhead change came from somebody else — i.e. this panel
 *  should apply it rather than ignore it as its own echo. */
export function playheadIsForeign(panelId: string): boolean {
  return playheadSourceStore.get() !== panelId
}

export const rangeSourceStore = createStore<string>('')

/**
 * How far in anything on this page is allowed to zoom, and why there is a floor
 * at all.
 *
 * peaks.js consumes a waveform whose `samples_per_pixel` was fixed when the data
 * was generated, and `WaveformData.resample` **can only downsample** — asked for
 * a finer scale than it holds it throws `Zoom level N too low, minimum: M`
 * rather than clamping. So a zoom that would be merely blurry for the canvas and
 * uPlot panels is a thrown exception for that one.
 *
 * The floor is set globally rather than per panel on purpose. Below one peaks
 * column per pixel there is no more detail for *any* panel — the extra zoom
 * would be interpolation, not information — so clamping everybody keeps the
 * comparison like-for-like instead of handing two panels a window the third
 * cannot be given. It moves with the resolution control, which is the point of
 * having that control.
 */
let minSpan = 0

export function setMinSpan(seconds: number): void {
  minSpan = Math.max(0, seconds)
}

export function getMinSpan(): number {
  return minSpan
}

/** Apply the floor, holding the window's centre. */
export function clampSpan(range: TimeRange, bounds: TimeRange): TimeRange {
  const outer = bounds.t1 - bounds.t0
  const wanted = range.t1 - range.t0
  const span = Math.min(outer, Math.max(minSpan, wanted))
  if (span === wanted) return range

  const centre = (range.t0 + range.t1) / 2
  let t0 = centre - span / 2
  if (t0 < bounds.t0) t0 = bounds.t0
  if (t0 + span > bounds.t1) t0 = bounds.t1 - span
  return { t0, t1: t0 + span }
}

export function publishRange(source: string, range: TimeRange): void {
  rangeSourceStore.set(source)
  rangeStore.set(range)
}

export function rangeIsForeign(panelId: string): boolean {
  return rangeSourceStore.get() !== panelId
}

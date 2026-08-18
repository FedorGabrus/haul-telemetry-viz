/**
 * Frame-rate state for the track view.
 *
 * Same reasoning as `src/sync/cursorStore.ts`: the camera and the playhead both
 * change every frame, and routing either through React state would re-render
 * the page 60 times a second and make the harness the slowest thing being
 * measured.
 *
 * Kept separate from the chart page's stores so the two views cannot fight over
 * one range. What keeps them comparable is the shared time base in
 * `src/data/session.ts`, not shared mutable state.
 */

import { exposeForDebugging } from '../lib/devtools'
import { createStore } from '../lib/store'

export interface MapView {
  longitude: number
  latitude: number
  zoom: number
  bearing: number
  pitch: number
}

/** Adelaide Hills, where the sample session was recorded. Replaced by a fit to
 *  the real bounding box as soon as the worker reports one. */
export const INITIAL_VIEW: MapView = {
  longitude: 138.7315,
  latitude: -34.7682,
  zoom: 15.2,
  bearing: 0,
  pitch: 0,
}

/**
 * The shared camera.
 *
 * Every adapter reads this on mount and writes to it on user interaction, which
 * is what makes switching libraries a direct A/B: the new panel comes up on the
 * exact frame the old one was showing.
 */
export const viewStore = createStore<MapView>(INITIAL_VIEW)

exposeForDebugging('viewStore', viewStore)

/** Current playback position, epoch ms. */
export const playheadStore = createStore<number>(0)

exposeForDebugging('playheadStore', playheadStore)

/** Which panel owns the interaction right now. Mirrors `activePanelStore` on
 *  the chart page: while a benchmark runs, everything else stops re-rendering
 *  so four idle libraries cannot contaminate the fifth one's frame times. */
export const activeMapStore = createStore<string | null>(null)

export function isMapActive(panelId: string): boolean {
  const active = activeMapStore.get()
  return active === null || active === panelId
}

/**
 * Publish a camera move.
 *
 * `source` is the echo guard. Adapters apply `viewStore` to their map
 * imperatively, which makes the map fire its own move event, which would
 * publish straight back — the same feedback loop the chart page hit with
 * uPlot's `setScale`. Adapters compare the source against their own id and
 * ignore their own echo.
 */
export interface ViewUpdate {
  view: MapView
  source: string
}

export const viewSourceStore = createStore<string>('')

export function publishView(source: string, view: MapView): void {
  viewSourceStore.set(source)
  viewStore.set(view)
}

/** True when the last camera change came from somebody else, i.e. this panel
 *  should apply it rather than ignore it as its own echo. */
export function viewIsForeign(panelId: string): boolean {
  return viewSourceStore.get() !== panelId
}

export function viewsEqual(a: MapView, b: MapView): boolean {
  return (
    Math.abs(a.longitude - b.longitude) < 1e-9 &&
    Math.abs(a.latitude - b.latitude) < 1e-9 &&
    Math.abs(a.zoom - b.zoom) < 1e-6 &&
    Math.abs(a.bearing - b.bearing) < 1e-6 &&
    Math.abs(a.pitch - b.pitch) < 1e-6
  )
}

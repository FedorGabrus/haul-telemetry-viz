import { createStore } from '../lib/store'
import { exposeForDebugging } from '../lib/devtools'
import type { TimeRange } from '../data/types'

/**
 * The two pieces of shared interaction state.
 *
 * Both are plain observable values rather than React state, and both are read
 * imperatively by chart adapters. That is what makes the cursor-sync comparison
 * fair: every library is handed the same timestamp through the same channel at
 * the same moment, and what differs is only how much work it does to draw a
 * crosshair there.
 */

/**
 * Timestamp under the pointer, tagged with the panel that reported it.
 *
 * The tag is not decoration. Several of these libraries report their cursor
 * position through a hook that fires a frame *after* you move it, so a panel
 * that follows the shared cursor will re-report it a moment later — with a
 * slightly different value, because it snaps to its nearest sample. Two panels
 * doing that feed each other indefinitely. A boolean "I am currently applying"
 * guard cannot catch it, since the callback arrives long after the guard clears.
 * Comparing `source` to the panel's own id does, and needs no timing assumptions.
 */
export interface HoverState {
  timeMs: number | null
  /** Panel id that reported this position, or 'none' for the initial state. */
  source: string
}

export const hoverStore = createStore<HoverState>({ timeMs: null, source: 'none' })

/** Report the pointer position from `panelId`. */
export function publishHover(panelId: string, timeMs: number | null) {
  const current = hoverStore.get()
  if (current.timeMs === timeMs && current.source === panelId) return
  hoverStore.set({ timeMs, source: panelId })
}

/** The position `panelId` should move its crosshair to, or undefined if this
 *  update came from `panelId` itself and should be ignored. */
export function hoverForPanel(panelId: string): number | null | undefined {
  const { timeMs, source } = hoverStore.get()
  return source === panelId ? undefined : timeMs
}

/**
 * The range the user is currently looking at.
 *
 * Note what does *not* happen here: nothing subscribes to this with `useStore`
 * at the page level. During a benchmark flight it changes every frame, so page
 * chrome reads it non-reactively at render time and adapters subscribe directly
 * and move their own x-axis. If the page re-rendered on range changes, all five
 * panels would re-render 60 times a second and the flight would be measuring
 * React rather than the charts.
 */
export const rangeStore = createStore<TimeRange>({ t0: 0, t1: 0 })

/** True while a refetch is in flight, i.e. while the painted data no longer
 *  covers `rangeStore`. Applied as a CSS opacity on the panel wrapper rather
 *  than inside any adapter: dimming via each library's own API would charge each
 *  of them a redraw, and an unequal one. */
export const staleStore = createStore<boolean>(false)

/**
 * Id of the panel currently being benchmarked, or null when all panels are live.
 *
 * The flight drives `rangeStore`, and every adapter subscribes to it — so
 * without this gate a benchmark of one library would make all five re-render
 * their axes 60 times a second, and the p95 would describe the whole page rather
 * than the library under test. While a run is active, only the named panel acts
 * on range changes; the others hold their last frame.
 */
export const activePanelStore = createStore<string | null>(null)

/** Whether `panelId` should act on the current range. */
export function isPanelActive(panelId: string): boolean {
  const active = activePanelStore.get()
  return active === null || active === panelId
}

exposeForDebugging('hoverStore', hoverStore)
exposeForDebugging('rangeStore', rangeStore)
exposeForDebugging('staleStore', staleStore)
exposeForDebugging('activePanelStore', activePanelStore)

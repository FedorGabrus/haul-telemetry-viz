import type { ComponentType } from 'react'
import type { LoadedWindow } from '../data/useDataWindow'
import type { Annotation, TimeRange } from '../data/types'

/**
 * The contract every charting library is wrapped in.
 *
 * Its job is to make the five panels genuinely interchangeable, so that the only
 * variable in the comparison is the library. Two design points are load-bearing:
 *
 * **High-frequency state does not arrive as props.** The view range and the
 * shared cursor both change at frame rate, so adapters subscribe to
 * `rangeStore`, `hoverStore` and `staleStore` directly and push into their
 * chart's own imperative API. If those came through props, every range change
 * would re-render all five panels and the harness would dominate the
 * measurement. `viewRange` is passed as a prop only as the value at render time,
 * for initial axis setup.
 *
 * **The two-range contract.** `window.range` is what the painted data covers;
 * `rangeStore` is where the user is. They diverge for exactly as long as a
 * refetch is in flight, and that divergence is the thing under test. Every
 * adapter must handle it the same way: set the x axis to the *view* range, draw
 * the stale data where it actually belongs, let it clip at the edges, and dim it
 * by `STALE_OPACITY`. Adapters that improvise here would turn the comparison
 * into five different staleness treatments.
 */
export interface ChartAdapterProps {
  /** Matches `LibraryPanelDef.id`. Adapters check it against `isPanelActive`
   *  before acting on a range change, so a benchmark of one library does not
   *  drive the other four. */
  panelId: string
  /** Null only before the first window lands. */
  window: LoadedWindow | null
  /** Full extent of the dataset — the outer limit for zoom-out. */
  bounds: TimeRange
  annotations: Annotation[]
  /** When false, the adapter neither publishes nor follows the shared cursor. */
  syncEnabled: boolean
  width: number
  stripHeight: number
  /** Called when the user pans or zooms inside this panel. */
  onRangeChange: (t0: number, t1: number) => void
}

export type CursorSyncKind = 'native' | 'manual' | 'none'
export type AnnotationKindSupport = 'declarative' | 'plugin' | 'hand-drawn'

export interface LibraryCapabilities {
  /** Whether the library ships cross-instance cursor linking, or we wrote it. */
  cursorSync: CursorSyncKind
  annotations: AnnotationKindSupport
  /** Has a built-in overview/scrollbar zoom control. */
  overviewZoom: boolean
  /** Could hold all three axes in one instance and dodge cross-instance sync
   *  entirely. Recorded because otherwise a library that sidesteps the problem
   *  looks like it solved it. */
  canAvoidMultiInstance: boolean
}

export interface LibraryPanelDef {
  id: string
  name: string
  version: string
  Component: ComponentType<ChartAdapterProps>
  capabilities: LibraryCapabilities
  /** Lines of code in the adapter — an objective proxy for "how painful". Filled
   *  in from `wc -l`, not estimated. */
  adapterLoc: number
  /** One-line verdict shown under the panel title. */
  notes: string
}

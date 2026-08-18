import { lazy } from 'react'
import { EChartsPanel } from './echarts/EChartsPanel'
import { UplotPanel } from './uplot/UplotPanel'
import { ChartJsPanel } from './chartjs/ChartJsPanel'
import { LightweightPanel } from './lwc/LightweightPanel'
import type { LibraryPanelDef } from './types'

/** Plotly's cartesian bundle is 1.4 MB even trimmed. Loading it eagerly would
 *  distort first paint for the other four, so the whole panel is split out. */
const PlotlyPanel = lazy(() =>
  import('./plotly/PlotlyPanel').then((m) => ({ default: m.PlotlyPanel })),
)

/** The contenders, in the order they appear on the page.
 *
 *  `adapterLoc` is measured with `wc -l` on the adapter and the support files it
 *  needed, not estimated, and excludes the shared harness (gestures, hover
 *  publishing) that every library gets for free. It is the least arguable number
 *  in the scorecard: it counts what a developer actually had to write to reach
 *  parity, which is what "how painful is this" means in practice.
 */
export const LIBRARIES: LibraryPanelDef[] = [
  {
    id: 'echarts',
    name: 'ECharts',
    version: '6.1.0',
    Component: EChartsPanel,
    capabilities: {
      cursorSync: 'native',
      annotations: 'declarative',
      overviewZoom: true,
      canAvoidMultiInstance: true,
    },
    adapterLoc: 372,
    notes:
      'markLine/markArea are declarative and free. echarts.connect links the three strips natively. But moving the x axis needs a full setOption — the documented {min,max} patch throws — so every range change re-sends the series data.',
  },
  {
    id: 'uplot',
    name: 'uPlot',
    version: '1.6.32',
    Component: UplotPanel,
    capabilities: {
      cursorSync: 'native',
      annotations: 'hand-drawn',
      overviewZoom: false,
      canAvoidMultiInstance: false,
    },
    adapterLoc: 384,
    notes:
      'Consumes typed arrays directly and setScale is genuinely cheap. uPlot.sync is one line — but it only links real pointer moves, not programmatic ones. Annotations do not exist: the 99-line canvas plugin is entirely hand-written. Its x scale also has to be pinned with an explicit range function, or setData silently rescales to the data extent and the setScale hook reports that back as a user pan.',
  },
  {
    id: 'plotly',
    name: 'Plotly',
    version: '3.7.0',
    Component: PlotlyPanel,
    capabilities: {
      cursorSync: 'none',
      annotations: 'declarative',
      overviewZoom: true,
      canAvoidMultiInstance: true,
    },
    adapterLoc: 253,
    notes:
      'The only contender that renders on the GPU (scattergl), and layout.shapes is the tidiest annotation API. Costs 1.4 MB lazy-loaded, and has no cross-instance linking at all.',
  },
  {
    id: 'chartjs',
    name: 'Chart.js',
    version: '4.5.1',
    Component: ChartJsPanel,
    capabilities: {
      cursorSync: 'none',
      annotations: 'plugin',
      overviewZoom: false,
      canAvoidMultiInstance: false,
    },
    adapterLoc: 296,
    notes:
      'chartjs-plugin-annotation is the best annotation API here — lines and bands are the same object. No cursor linking and no crosshair primitive, so both are hand-written; a real time axis also needs a separate date-adapter package.',
  },
  {
    id: 'lwc',
    name: 'Lightweight Charts',
    version: '5.2.1',
    Component: LightweightPanel,
    capabilities: {
      cursorSync: 'manual',
      annotations: 'hand-drawn',
      overviewZoom: false,
      canAvoidMultiInstance: true,
    },
    adapterLoc: 253,
    notes:
      'Fastest here and the smallest bundle, and pleasant to drive imperatively. But it has no shape layer: mic boundaries degrade to series markers pinned to real data points, shaded bands cannot be drawn at all, and its axis labels are UTC-only — close to disqualifying for this use case.',
  },
]

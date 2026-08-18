import { useCallback, useEffect, useMemo, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import {
  AxisPointerComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
// The `esm/` build, not `lib/`: lib is CommonJS, and under Vite's interop its
// default export arrives as a module namespace object rather than the component,
// which React rejects at render time. TypeScript types the two identically, so
// tsc will not catch it.
import ReactEChartsCore from 'echarts-for-react/esm/core'
import type { EChartsType } from 'echarts/core'

import { hoverForPanel, hoverStore, isPanelActive, rangeStore } from '../../sync/cursorStore'
import { AXES, AXIS_LABEL, CHROME, SERIES_COLOR, type AxisKey } from '../palette'
import { attachRangeGestures } from '../gestures'
import { attachHoverPublisher } from '../hover'
import { exposeForDebugging } from '../../lib/devtools'
import type { ChartAdapterProps } from '../types'
import type { Annotation, TimeRange } from '../../data/types'

/**
 * ECharts, three separate instances — one per axis.
 *
 * ECharts could put all three axes in one instance as three `grid`s linked with
 * `axisPointer.link`, sidestepping cross-instance sync entirely. That is a real
 * advantage and is recorded in the panel's capabilities, but building it that way
 * would not answer the question asked, so this matches uPlot's forced structure
 * and uses `echarts.connect` for the linking.
 *
 * Three things about this adapter were not obvious and cost real time:
 *
 * 1. **Moving the x axis costs a full `setOption`.** The cheap patch,
 *    `setOption({xAxis: {min, max}})`, throws: `axis.axisBuilder` is only created
 *    inside `Grid.prototype.resize` during a full update pass, and a partial merge
 *    skips that stage, so `CartesianAxisView.render` dereferences a builder that
 *    was never built. The whole option goes back in on every range change, series
 *    data included. That is a real cost of this library under server-side
 *    windowing, and it belongs in the measurement rather than being hidden.
 * 2. **The instance must come from `onChartReady`, never `getEchartsInstance()`.**
 *    That getter *creates* a chart when it does not find one, so calling it from
 *    an effect can pre-empt echarts-for-react's own initialisation, or hand back
 *    an instance that StrictMode's remount has already disposed — whose `getDom()`
 *    is null and whose registration silently does nothing.
 * 3. **`dataZoom` is unusable here.** It operates on the data the chart holds,
 *    which is only the current window, so it cannot zoom out past it. Gestures
 *    come from the shared handler instead.
 *
 * Imports are tree-shaken rather than `import * from 'echarts'`, so the bundle
 * figure in the scorecard reflects what a real integration would ship.
 */
echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  MarkLineComponent,
  MarkAreaComponent,
  CanvasRenderer,
])

const CONNECT_GROUP = 'accel-echarts'

/** Above this many annotations labels are suppressed. 576 overlapping labels are
 *  unreadable in every library, so the same policy applies to all of them. */
const LABEL_LIMIT = 8

const GRID_LEFT = 56
const GRID_RIGHT = 12

type Pair = [number, number]

function xAxisOption(isLast: boolean, min?: number, max?: number) {
  return {
    type: 'time' as const,
    // Explicit rather than relied upon: `shouldAxisShow` reads this with
    // `getShallow`, so it has to survive every merge.
    show: true,
    min,
    max,
    axisLabel: { show: isLast, color: CHROME.muted, fontSize: 10, hideOverlap: true },
    axisLine: { lineStyle: { color: CHROME.axis } },
    axisTick: { show: isLast },
    splitLine: { show: false },
  }
}

function buildMarkLines(annotations: Annotation[]) {
  const lines = annotations.filter((a) => a.kind === 'line')
  const showLabels = lines.length <= LABEL_LIMIT
  return {
    silent: true,
    symbol: 'none' as const,
    label: showLabels
      ? { show: true, formatter: '{b}', color: CHROME.inkSecondary, fontSize: 10 }
      : { show: false },
    lineStyle: { color: CHROME.inkSecondary, type: 'dashed' as const, width: 1, opacity: 0.7 },
    data: lines.map((a) => ({ xAxis: a.t0, name: a.label })),
  }
}

function buildMarkAreas(annotations: Annotation[]) {
  const bands = annotations.filter((a) => a.kind === 'band')
  return {
    silent: true,
    label: { show: false },
    data: bands.map((a) => [{ xAxis: a.t0, itemStyle: { color: a.color } }, { xAxis: a.t1 ?? a.t0 }]),
  }
}

/** What the parent needs from each strip. `applyRange` is the frame-rate path. */
interface StripHandle {
  chart: EChartsType
  applyRange: (t0: number, t1: number) => void
}

interface StripProps {
  axis: AxisKey
  panelId: string
  data: Pair[]
  annotations: Annotation[]
  width: number
  height: number
  isLast: boolean
  syncEnabled: () => boolean
  bounds: () => TimeRange
  onRangeChange: (t0: number, t1: number) => void
  onRegister: (axis: AxisKey, handle: StripHandle | null) => void
}

/**
 * One axis strip.
 *
 * Per-chart wiring — gestures, publishing the cursor — happens in
 * `onChartReady`, not in an effect. Only cross-strip concerns (`echarts.connect`,
 * applying a range to all three) live in the parent, and those read the registry
 * lazily when an event fires rather than when an effect runs.
 */
function EChartsStrip({
  axis,
  panelId,
  data,
  annotations,
  width,
  height,
  isLast,
  syncEnabled,
  bounds,
  onRangeChange,
  onRegister,
}: StripProps) {
  const option = useMemo(() => {
    // Read non-reactively: the extent belongs in the option (ECharts needs a full
    // option to move the axis) but must not make this memo re-run per frame.
    const view = rangeStore.get()
    const hasView = view.t1 > view.t0
    return {
      // Animation off is mandatory for a fair benchmark: an animated transition
      // spreads one update's cost over many frames and flatters the p95.
      animation: false,
      grid: { left: GRID_LEFT, right: GRID_RIGHT, top: 8, bottom: isLast ? 28 : 8 },
      xAxis: xAxisOption(isLast, hasView ? view.t0 : undefined, hasView ? view.t1 : undefined),
      yAxis: {
        type: 'value' as const,
        show: true,
        name: AXIS_LABEL[axis],
        nameLocation: 'middle' as const,
        nameGap: 38,
        nameTextStyle: { color: CHROME.muted, fontSize: 10 },
        axisLabel: { color: CHROME.muted, fontSize: 10 },
        axisLine: { show: false },
        splitLine: { lineStyle: { color: CHROME.grid, width: 1 } },
        scale: true,
      },
      tooltip: {
        trigger: 'axis' as const,
        axisPointer: { type: 'line' as const },
        confine: true,
      },
      series: [
        {
          type: 'line' as const,
          name: axis,
          data,
          showSymbol: false,
          // We already decimated upstream; ECharts must not do it again.
          progressive: 0,
          lineStyle: { width: 1, color: SERIES_COLOR[axis] },
          itemStyle: { color: SERIES_COLOR[axis] },
          markLine: buildMarkLines(annotations),
          markArea: buildMarkAreas(annotations),
        },
      ],
    }
  }, [axis, data, annotations, isLast])

  const optionRef = useRef(option)
  optionRef.current = option

  /** The live chart plus its listener teardown, replaced whenever ECharts hands
   *  us a new instance (which StrictMode guarantees it will). */
  const attached = useRef<{ chart: EChartsType; detach: () => void } | null>(null)

  const teardown = useCallback(() => {
    attached.current?.detach()
    attached.current = null
    onRegister(axis, null)
  }, [axis, onRegister])

  const onChartReady = useCallback(
    (chart: EChartsType) => {
      teardown()

      const applyRange = (t0: number, t1: number) => {
        if (chart.isDisposed()) return
        chart.setOption(
          { ...optionRef.current, xAxis: xAxisOption(isLast, t0, t1) },
          { lazyUpdate: false, silent: true },
        )
      }

      const dom = chart.getDom()
      // convertFromPixel keeps the pointer-to-time mapping on ECharts' own grid
      // inset, so the zoom pivot and the shared cursor land exactly where the
      // user is pointing.
      //
      // The pixel argument must be a **scalar** here. With an `xAxisIndex` finder
      // ECharts converts along that one axis; hand it a `[x, y]` point and it
      // returns NaN rather than an error, which silently disables both the hover
      // publisher and the zoom pivot. A 2D point needs a `gridIndex` finder.
      const pixelToValue = (offsetX: number) => {
        const ms = chart.convertFromPixel({ xAxisIndex: 0 }, offsetX)
        return typeof ms === 'number' && Number.isFinite(ms) ? ms : null
      }

      const detachGestures = attachRangeGestures({
        element: dom,
        pixelToValue,
        plotWidth: () => dom.getBoundingClientRect().width - GRID_LEFT - GRID_RIGHT,
        getRange: () => rangeStore.get(),
        getBounds: bounds,
        onRange: onRangeChange,
      })
      const detachHover = attachHoverPublisher({
        element: dom,
        panelId,
        pixelToValue,
        enabled: syncEnabled,
      })

      attached.current = {
        chart,
        detach: () => {
          detachHover()
          detachGestures()
        },
      }
      onRegister(axis, { chart, applyRange })
      exposeForDebugging(`echarts.${axis}`, chart)
    },
    [axis, panelId, isLast, bounds, onRangeChange, onRegister, syncEnabled, teardown],
  )

  useEffect(() => teardown, [teardown])

  return (
    <ReactEChartsCore
      echarts={echarts}
      option={option}
      onChartReady={onChartReady}
      // notMerge false + lazyUpdate false: patch the live instance rather than
      // tearing it down. Recreating on every data swap is the single biggest
      // performance trap in echarts-for-react.
      notMerge={false}
      lazyUpdate={false}
      style={{ width, height }}
      opts={{ renderer: 'canvas', width, height }}
    />
  )
}

export function EChartsPanel({
  panelId,
  window: win,
  bounds,
  annotations,
  syncEnabled,
  width,
  stripHeight,
  onRangeChange,
}: ChartAdapterProps) {
  const strips = useRef<Partial<Record<AxisKey, StripHandle>>>({})

  const boundsRef = useRef<TimeRange>(bounds)
  boundsRef.current = bounds
  const onRangeChangeRef = useRef(onRangeChange)
  onRangeChangeRef.current = onRangeChange
  const syncEnabledRef = useRef(syncEnabled)
  syncEnabledRef.current = syncEnabled

  const onRegister = useRef((axis: AxisKey, handle: StripHandle | null) => {
    if (handle) strips.current[axis] = handle
    else delete strips.current[axis]
  }).current

  /** Registered strips that are still usable. Note that ECharts' `isDisposed()`
   *  returns `undefined` rather than `false` for a live instance, so this has to
   *  be a falsy test, not a `=== false` one. */
  const live = useRef(() =>
    AXES.map((axis) => strips.current[axis]).filter(
      (handle): handle is StripHandle => handle !== undefined && !handle.chart.isDisposed(),
    ),
  ).current

  // Series data, rebuilt only when a new window lands. Note the shape cost:
  // ECharts wants [x, y] tuples, so this allocates 3 x N arrays per window where
  // uPlot consumes the typed arrays directly.
  const series = useMemo(() => {
    const out: Record<AxisKey, Pair[]> = { x: [], y: [], z: [] }
    if (!win) return out
    const { time } = win.buffer
    for (const axis of AXES) {
      const col = win.buffer[axis]
      const pairs: Pair[] = new Array<Pair>(time.length)
      for (let i = 0; i < time.length; i++) pairs[i] = [time[i], col[i]]
      out[axis] = pairs
    }
    return out
  }, [win])

  // Link the three strips. This is ECharts' native cross-instance sync: tooltip
  // and axis pointer follow each other for free. Runs after a window lands, by
  // which point onChartReady has fired for all three.
  useEffect(() => {
    const handles = live()
    if (handles.length < AXES.length) return
    for (const { chart } of handles) chart.group = CONNECT_GROUP
    echarts.connect(CONNECT_GROUP)
    return () => {
      echarts.disconnect(CONNECT_GROUP)
    }
  }, [live, win])

  // The frame-rate path.
  useEffect(() => {
    const apply = () => {
      if (!isPanelActive(panelId)) return
      const { t0, t1 } = rangeStore.get()
      if (!(t1 > t0)) return
      for (const handle of live()) handle.applyRange(t0, t1)
    }
    apply()
    return rangeStore.subscribe(apply)
  }, [panelId, live])

  // Follow the shared cursor. echarts.connect links the three strips to each
  // other, so driving the first one moves all three.
  useEffect(() => {
    return hoverStore.subscribe(() => {
      if (!syncEnabledRef.current) return
      const chart = live()[0]?.chart
      if (!chart) return
      const t = hoverForPanel(panelId)
      if (t === undefined) return // Our own report, echoed back.
      if (t === null) {
        chart.dispatchAction({ type: 'hideTip' })
        return
      }
      const px = chart.convertToPixel({ xAxisIndex: 0 }, t)
      if (typeof px !== 'number' || Number.isNaN(px)) return
      chart.dispatchAction({ type: 'showTip', x: px, y: stripHeight / 2 })
    })
  }, [stripHeight, live, panelId])

  const getBounds = useCallback(() => boundsRef.current, [])
  const emitRange = useCallback((t0: number, t1: number) => onRangeChangeRef.current(t0, t1), [])
  const isSyncEnabled = useCallback(() => syncEnabledRef.current, [])

  return (
    <div>
      {AXES.map((axis, i) => (
        <EChartsStrip
          key={axis}
          axis={axis}
          panelId={panelId}
          data={series[axis]}
          annotations={annotations}
          width={width}
          height={stripHeight}
          isLast={i === AXES.length - 1}
          syncEnabled={isSyncEnabled}
          bounds={getBounds}
          onRangeChange={emitRange}
          onRegister={onRegister}
        />
      ))}
    </div>
  )
}

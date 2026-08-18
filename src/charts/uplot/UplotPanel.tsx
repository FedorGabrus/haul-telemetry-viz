import { useCallback, useEffect, useMemo, useRef } from 'react'
import uPlot from 'uplot'
import UplotReact from 'uplot-react'
import 'uplot/dist/uPlot.min.css'

import { hoverForPanel, hoverStore, isPanelActive, rangeStore } from '../../sync/cursorStore'
import { AXES, AXIS_LABEL, CHROME, SERIES_COLOR, type AxisKey } from '../palette'
import { attachRangeGestures } from '../gestures'
import { attachHoverPublisher } from '../hover'
import type { ChartAdapterProps } from '../types'
import type { Annotation, TimeRange } from '../../data/types'
import { annotationPlugin } from './annotationPlugin'

/** uPlot, three instances linked with `uPlot.sync`.
 *
 *  uPlot has no multi-pane mode, so three instances is not a parity choice — it
 *  is the only way to stack x/y/z. That constraint is what the whole comparison
 *  is structured around.
 *
 *  Two things have to be hand-written here that the other libraries provide:
 *  pan/zoom interaction (uPlot ships drag-to-select-zoom only) and annotations
 *  (see annotationPlugin.ts). Everything else is close to free — and the sync,
 *  which is the hard part elsewhere, is one line of config.
 *
 *  uPlot time scales are in **seconds**, so every timestamp crossing this
 *  boundary is divided or multiplied by 1000.
 */

const SYNC_KEY = 'accel-uplot'

/** Cleanup for the listeners we attach in the `ready` hook. uPlot has no
 *  pre-destroy hook, so it is parked on the instance for `onDelete`. */
type WithDetach = uPlot & { __detach?: () => void }

export function UplotPanel({
  panelId,
  window: win,
  bounds,
  annotations,
  syncEnabled,
  width,
  stripHeight,
  onRangeChange,
}: ChartAdapterProps) {
  const charts = useRef<Partial<Record<AxisKey, uPlot>>>({})

  // Read fresh inside the draw hook so annotations can change without
  // rebuilding the chart. uPlot has no reactive option path, and recreating
  // instances would dwarf the cost being measured.
  const annotationsRef = useRef<Annotation[]>(annotations)
  annotationsRef.current = annotations

  const boundsRef = useRef<TimeRange>(bounds)
  boundsRef.current = bounds

  const onRangeChangeRef = useRef(onRangeChange)
  onRangeChangeRef.current = onRangeChange

  // Read per event, so toggling sync does not rebuild the charts.
  const syncEnabledRef = useRef(syncEnabled)
  syncEnabledRef.current = syncEnabled

  // uPlot consumes typed arrays directly — no per-point tuple allocation, which
  // is the main structural difference from ECharts' [x, y] input format.
  const data = useMemo(() => {
    if (!win) {
      const t = new Float64Array(0)
      const v = new Float32Array(0)
      return { x: [t, v] as uPlot.AlignedData, y: [t, v] as uPlot.AlignedData, z: [t, v] as uPlot.AlignedData }
    }
    const seconds = new Float64Array(win.buffer.time.length)
    for (let i = 0; i < seconds.length; i++) seconds[i] = win.buffer.time[i] / 1000
    return {
      x: [seconds, win.buffer.x] as uPlot.AlignedData,
      y: [seconds, win.buffer.y] as uPlot.AlignedData,
      z: [seconds, win.buffer.z] as uPlot.AlignedData,
    }
  }, [win])

  /** Gestures come from the shared handler, same as every other adapter. uPlot's
   *  only built-in gesture is drag-to-select-zoom, which behaves nothing like the
   *  other libraries, so it is switched off in the cursor config below. */
  const attachInteraction = useCallback(
    (u: uPlot) => {
      // u.over is exactly the plot area, so no inset arithmetic is needed.
      const pixelToValue = (offsetX: number) => u.posToVal(offsetX, 'x') * 1000
      const detachGestures = attachRangeGestures({
        element: u.over,
        pixelToValue,
        plotWidth: () => u.over.getBoundingClientRect().width,
        getRange: () => rangeStore.get(),
        getBounds: () => boundsRef.current,
        onRange: (t0, t1) => onRangeChangeRef.current(t0, t1),
      })
      const detachHover = attachHoverPublisher({
        element: u.over,
        panelId,
        pixelToValue,
        enabled: () => syncEnabledRef.current,
      })
      return () => {
        detachGestures()
        detachHover()
      }
    },
    [panelId],
  )

  /**
   * One options object per axis, built once.
   *
   * This memo is the single most important line in the adapter: uplot-react
   * destroys and recreates the chart whenever `options` changes identity, so an
   * inline object would tear down all three instances on every render. The
   * dependency list is therefore exactly the things that genuinely require a
   * rebuild — geometry and sync mode. The view range is deliberately absent; it
   * is applied through `setScale` instead.
   */
  const options = useMemo(() => {
    const build = (axis: AxisKey, isLast: boolean): uPlot.Options => ({
      width,
      height: stripHeight,
      padding: [8, 12, isLast ? 4 : 2, 0],
      cursor: {
        // Native cross-instance linking: one line of config, no runtime cost.
        sync: syncEnabled ? { key: SYNC_KEY, scales: ['x', null] } : undefined,
        // Our drag-to-pan replaces uPlot's drag-to-zoom.
        drag: { x: false, y: false },
      },
      legend: { show: false },
      scales: {
        x: {
          time: true,
          /**
           * The x scale is owned by `rangeStore`, never by the data.
           *
           * This one line is load-bearing. By default uPlot rescales x to the
           * data extent on every `setData`, and `uplot-react` calls `setData`
           * whenever new data arrives. The decimated window is always a little
           * wider than the query (min/max decimation puts points on bucket
           * edges, and the pyramid's buckets straddle the requested range), so
           * each fetch nudged the scale outward, the `setScale` hook reported
           * that nudge as though the user had panned, and the report triggered
           * the next fetch. One flick of the trackpad started a loop that never
           * converged: the window grew about 900 ms per second, forever, with
           * nobody touching anything.
           *
           * Pinning the scale to the store breaks the loop at its source, and it
           * is also what the two-range contract asks for — the axis shows where
           * the user *is*, and stale data clips at the edges rather than
           * stretching to fill.
           */
          range: (_u: uPlot, dataMin: number, dataMax: number): uPlot.Range.MinMax => {
            const { t0, t1 } = rangeStore.get()
            return t1 > t0 ? [t0 / 1000, t1 / 1000] : [dataMin, dataMax]
          },
        },
        y: { auto: true },
      },
      axes: [
        {
          show: isLast,
          stroke: CHROME.muted,
          grid: { show: false },
          ticks: { stroke: CHROME.axis },
          font: '10px system-ui, -apple-system, sans-serif',
        },
        {
          label: AXIS_LABEL[axis],
          labelSize: 34,
          labelFont: '10px system-ui, -apple-system, sans-serif',
          stroke: CHROME.muted,
          grid: { stroke: CHROME.grid, width: 1 },
          ticks: { show: false },
          size: 56,
          font: '10px system-ui, -apple-system, sans-serif',
        },
      ],
      series: [{}, { stroke: SERIES_COLOR[axis], width: 1, points: { show: false } }],
      plugins: [annotationPlugin({ getAnnotations: () => annotationsRef.current })],
      hooks: {
        ready: [
          (u: uPlot) => {
            ;(u as WithDetach).__detach = attachInteraction(u)
            const view = rangeStore.get()
            if (view.t1 > view.t0) u.setScale('x', { min: view.t0 / 1000, max: view.t1 / 1000 })
          },
        ],
        // No setScale hook either, and for the same reason as the missing
        // setCursor one: it cannot tell a user gesture from a consequence of our
        // own writes. uPlot's only native gesture is drag-to-select-zoom, which
        // is switched off in the cursor config above, so nothing inside uPlot
        // legitimately originates a range change any more — every hook call was
        // an echo of something we had just done.
        //
        // No setCursor hook: it fires for programmatic cursor moves as well as
        // real ones, and cannot resolve a data index for the former, so it
        // published nulls that wiped out whatever another panel had just
        // reported. Publishing happens from real pointer events instead — see
        // attachHoverPublisher.
      },
    })

    return { x: build('x', false), y: build('y', false), z: build('z', true) }
  }, [width, stripHeight, syncEnabled, attachInteraction])

  // Imperative range — the frame-rate path.
  useEffect(() => {
    const apply = () => {
      if (!isPanelActive(panelId)) return
      const { t0, t1 } = rangeStore.get()
      if (!(t1 > t0)) return
      for (const axis of AXES) charts.current[axis]?.setScale('x', { min: t0 / 1000, max: t1 / 1000 })
    }
    apply()
    return rangeStore.subscribe(apply)
  }, [panelId])

  // Follow the shared cursor.
  //
  // All three strips are driven explicitly. `uPlot.sync` links them beautifully
  // for real pointer interaction — that is the one line of config it takes — but
  // it does not broadcast a *programmatic* `setCursor`, so driving only the first
  // strip left the other two blank whenever the position came from another
  // library. Worth knowing: native sync covers the mouse, not the API.
  useEffect(() => {
    if (!syncEnabled) return
    return hoverStore.subscribe(() => {
      const t = hoverForPanel(panelId)
      if (t === undefined) return // Our own report, echoed back.
      for (const axis of AXES) {
        const chart = charts.current[axis]
        if (!chart) continue
        if (t === null) chart.setCursor({ left: -10, top: -10 })
        else chart.setCursor({ left: chart.valToPos(t / 1000, 'x'), top: stripHeight / 2 })
      }
    })
  }, [syncEnabled, stripHeight, panelId])

  // Annotations changed without a rebuild, so ask for a repaint.
  useEffect(() => {
    for (const axis of AXES) charts.current[axis]?.redraw(false, false)
  }, [annotations])

  return (
    <div>
      {AXES.map((axis) => (
        <UplotReact
          key={axis}
          options={options[axis]}
          data={data[axis]}
          onCreate={(chart) => {
            charts.current[axis] = chart
          }}
          onDelete={(chart) => {
            ;(chart as WithDetach).__detach?.()
            delete charts.current[axis]
          }}
        />
      ))}
    </div>
  )
}

import { useCallback, useEffect, useMemo, useRef } from 'react'
import createPlotlyComponent from 'react-plotly.js/factory'
import Plotly from 'plotly.js'
import type { Data, Layout, PlotlyHTMLElement, Shape } from 'plotly.js'
import type { Figure } from 'react-plotly.js'

import { hoverForPanel, hoverStore, isPanelActive, rangeStore } from '../../sync/cursorStore'
import { AXES, AXIS_LABEL, CHROME, SERIES_COLOR, type AxisKey } from '../palette'
import { attachRangeGestures } from '../gestures'
import { attachHoverPublisher } from '../hover'
import type { ChartAdapterProps } from '../types'
import type { Annotation, TimeRange } from '../../data/types'

/**
 * Plotly, three separate `scattergl` traces.
 *
 * Plotly is in the lineup for one reason: `scattergl` puts the trace on the GPU,
 * so it is the only contender that will attempt six figures of points without
 * decimation. Everything else about it is heavier — 1.5 MB even trimmed (the full
 * dist is 4.8 MB), so the whole panel is lazy-loaded and does not distort first
 * paint for the other four.
 *
 * `package.json` aliases `plotly.js` to `plotly.js-gl2d-dist-min`, which both
 * satisfies react-plotly.js's peer dependency and keeps `@types/plotly.js`
 * working — no `--legacy-peer-deps`, no `declare module` shim.
 *
 * It has to be the **gl2d** bundle, not the smaller `cartesian` one. The
 * cartesian build does not register the scattergl trace module, and Plotly does
 * not complain: it silently downgrades the trace to SVG `scatter`. The chart
 * looks right, `_fullData[0].type` quietly reads `scatter`, and the entire reason
 * for choosing Plotly has evaporated without a single warning.
 *
 * Annotations are `layout.shapes` — declarative, and the same call shape for a
 * vertical line and a shaded band, which is the nicest annotation API of the five.
 */

/**
 * Built from the factory rather than imported as `react-plotly.js` directly.
 *
 * The default entry point hard-imports `plotly.js/dist/plotly`, a path the
 * partial bundles do not have — so the aliasing trick that satisfies the peer
 * dependency and the types still fails at bundle time. The factory is the
 * documented route for a custom bundle and takes the module we already imported.
 */
const Plot = createPlotlyComponent(Plotly)

const MARGIN = { l: 56, r: 12, t: 8, b: 8 }
const MARGIN_LAST_BOTTOM = 28

/** `Plotly.Fx` ships in the bundle but is missing from @types/plotly.js. It is
 *  the only way to drive the hover layer imperatively, which is what following
 *  the shared cursor requires. */
const fx = (Plotly as unknown as {
  Fx: {
    hover: (gd: PlotlyHTMLElement, event: { xval: number }, subplot: string[]) => void
    unhover: (gd: PlotlyHTMLElement) => void
  }
}).Fx

/** Above this many annotations labels are suppressed — same policy everywhere. */
const LABEL_LIMIT = 8

function buildShapes(annotations: Annotation[]): Partial<Shape>[] {
  return annotations.map((a) =>
    a.kind === 'band'
      ? {
          type: 'rect' as const,
          xref: 'x' as const,
          yref: 'paper' as const,
          x0: a.t0,
          x1: a.t1 ?? a.t0,
          y0: 0,
          y1: 1,
          fillcolor: a.color,
          line: { width: 0 },
          layer: 'below' as const,
        }
      : {
          type: 'line' as const,
          xref: 'x' as const,
          yref: 'paper' as const,
          x0: a.t0,
          x1: a.t0,
          y0: 0,
          y1: 1,
          line: { color: a.color, width: 1, dash: 'dash' as const },
        },
  )
}

function buildAnnotationLabels(annotations: Annotation[]) {
  const lines = annotations.filter((a) => a.kind === 'line')
  if (lines.length > LABEL_LIMIT) return []
  return lines.map((a) => ({
    x: a.t0,
    y: 1,
    xref: 'x' as const,
    yref: 'paper' as const,
    text: a.label,
    showarrow: false,
    xanchor: 'left' as const,
    yanchor: 'top' as const,
    font: { size: 10, color: CHROME.inkSecondary },
  }))
}

export function PlotlyPanel({
  panelId,
  window: win,
  bounds,
  annotations,
  syncEnabled,
  width,
  stripHeight,
  onRangeChange,
}: ChartAdapterProps) {
  const divs = useRef<Partial<Record<AxisKey, PlotlyHTMLElement>>>({})
  const detachers = useRef<Partial<Record<AxisKey, () => void>>>({})

  const boundsRef = useRef<TimeRange>(bounds)
  boundsRef.current = bounds
  const onRangeChangeRef = useRef(onRangeChange)
  onRangeChangeRef.current = onRangeChange
  const syncEnabledRef = useRef(syncEnabled)
  syncEnabledRef.current = syncEnabled

  const data = useMemo(() => {
    const out: Record<AxisKey, Data[]> = { x: [], y: [], z: [] }
    if (!win) return out
    for (const axis of AXES) {
      // Plotly accepts typed arrays at runtime — that is the whole point of the
      // GL path — but @types/plotly.js types x/y as plain arrays, hence the cast.
      const trace = {
        // `scatter` would be the safe choice; scattergl is the reason this
        // library is being evaluated at all.
        type: 'scattergl',
        mode: 'lines',
        x: win.buffer.time,
        y: win.buffer[axis],
        line: { color: SERIES_COLOR[axis], width: 1 },
        hoverinfo: 'skip',
        name: axis,
      } as unknown as Data
      out[axis] = [trace]
    }
    return out
  }, [win])

  const layouts = useMemo(() => {
    const view = rangeStore.get()
    const shapes = buildShapes(annotations)
    const labels = buildAnnotationLabels(annotations)

    const build = (axis: AxisKey, isLast: boolean): Partial<Layout> => ({
      width,
      height: stripHeight,
      margin: { ...MARGIN, b: isLast ? MARGIN_LAST_BOTTOM : MARGIN.b },
      paper_bgcolor: CHROME.surface,
      plot_bgcolor: CHROME.surface,
      showlegend: false,
      // No `transition` block: it only affects Plotly.animate, and relayout —
      // the frame-rate path here — is never animated.
      dragmode: false,
      hovermode: false,
      xaxis: {
        type: 'date',
        range: view.t1 > view.t0 ? [view.t0, view.t1] : undefined,
        showgrid: false,
        showticklabels: isLast,
        tickfont: { size: 10, color: CHROME.muted },
        linecolor: CHROME.axis,
        zeroline: false,
      },
      yaxis: {
        title: { text: AXIS_LABEL[axis], font: { size: 10, color: CHROME.muted } },
        tickfont: { size: 10, color: CHROME.muted },
        gridcolor: CHROME.grid,
        zeroline: false,
      },
      shapes,
      annotations: labels,
    })

    return { x: build('x', false), y: build('y', false), z: build('z', true) }
  }, [annotations, width, stripHeight])

  const onInitialized = useCallback(
    (axis: AxisKey) => (_figure: Readonly<Figure>, element: Readonly<HTMLElement>) => {
      const graphDiv = element as PlotlyHTMLElement
      detachers.current[axis]?.()
      divs.current[axis] = graphDiv

      const pixelToValue = (offsetX: number) => {
        // Plotly exposes the axis objects on the graph div; `p2d` maps a pixel
        // offset *within the plot area* to a data value.
        const xaxis = (graphDiv as unknown as { _fullLayout?: { xaxis?: { p2d?: (p: number) => number } } })
          ._fullLayout?.xaxis
        if (!xaxis?.p2d) return null
        const ms = xaxis.p2d(offsetX - MARGIN.l)
        return Number.isFinite(ms) ? ms : null
      }

      const detachGestures = attachRangeGestures({
        element: graphDiv,
        pixelToValue,
        plotWidth: () => graphDiv.getBoundingClientRect().width - MARGIN.l - MARGIN.r,
        getRange: () => rangeStore.get(),
        getBounds: () => boundsRef.current,
        onRange: (t0, t1) => onRangeChangeRef.current(t0, t1),
      })
      const detachHover = attachHoverPublisher({
        element: graphDiv,
        panelId,
        pixelToValue,
        enabled: () => syncEnabledRef.current,
      })

      detachers.current[axis] = () => {
        detachHover()
        detachGestures()
      }
    },
    [panelId],
  )

  useEffect(() => {
    const current = detachers.current
    return () => {
      for (const detach of Object.values(current)) detach?.()
    }
  }, [])

  // The frame-rate path. relayout on a single axis property is Plotly's cheap
  // update, and unlike ECharts it genuinely is cheap — no series data involved.
  useEffect(() => {
    const apply = () => {
      if (!isPanelActive(panelId)) return
      const { t0, t1 } = rangeStore.get()
      if (!(t1 > t0)) return
      for (const axis of AXES) {
        const div = divs.current[axis]
        if (div) void Plotly.relayout(div, { 'xaxis.range': [t0, t1] })
      }
    }
    apply()
    return rangeStore.subscribe(apply)
  }, [panelId])

  // Follow the shared cursor. Plotly has no cross-instance linking at all, so
  // each of the three strips is driven by hand via the imperative hover API.
  useEffect(() => {
    return hoverStore.subscribe(() => {
      if (!syncEnabledRef.current) return
      const t = hoverForPanel(panelId)
      if (t === undefined) return
      for (const axis of AXES) {
        const div = divs.current[axis]
        if (!div) continue
        // Fx is part of the runtime bundle but absent from @types/plotly.js.
        if (t === null) fx.unhover(div)
        else fx.hover(div, { xval: t }, ['xy'])
      }
    })
  }, [panelId])

  return (
    <div>
      {AXES.map((axis) => (
        <Plot
          key={axis}
          data={data[axis]}
          layout={layouts[axis]}
          config={{ displayModeBar: false, staticPlot: false, responsive: false }}
          onInitialized={onInitialized(axis)}
          style={{ width, height: stripHeight }}
          useResizeHandler={false}
        />
      ))}
    </div>
  )
}

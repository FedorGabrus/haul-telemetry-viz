import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  Chart as ChartJS,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type Chart,
  type ChartOptions,
} from 'chart.js'
import annotationPlugin, { type AnnotationOptions } from 'chartjs-plugin-annotation'
import { Line } from 'react-chartjs-2'

import { hoverForPanel, hoverStore, isPanelActive, rangeStore } from '../../sync/cursorStore'
import { AXES, AXIS_LABEL, CHROME, SERIES_COLOR, type AxisKey } from '../palette'
import { attachRangeGestures } from '../gestures'
import { attachHoverPublisher } from '../hover'
import type { ChartAdapterProps } from '../types'
import type { Annotation, TimeRange } from '../../data/types'

/**
 * Chart.js, three separate instances.
 *
 * Two things worth recording about this one.
 *
 * **The annotation plugin is the best API of the five.** A vertical line and a
 * shaded band are the same object with one extra field, labels come with
 * collision handling built in, and it is all plain declarative config.
 *
 * **There is no cursor sync of any kind.** Chart.js has no concept of linked
 * charts, so all three strips are driven by hand, and the crosshair itself is a
 * twelve-line inline plugin — Chart.js will show a tooltip but has no crosshair
 * primitive.
 *
 * The x axis is `linear` with a formatter rather than `time`, because a real time
 * axis needs a separate date-adapter package (`chartjs-adapter-date-fns` or
 * equivalent) on top of the four already installed. That is itself worth knowing.
 *
 * `chartjs-plugin-zoom` is deliberately not used: like every built-in zoom, it
 * operates on the data the chart holds, which under server-side windowing is only
 * the current window. Gestures come from the shared handler.
 */

/** Draws the shared crosshair. Chart.js has no primitive for this. */
const crosshairPlugin = {
  id: 'sharedCrosshair',
  afterDatasetsDraw(chart: Chart) {
    const t = (chart as Chart & { $crosshair?: number | null }).$crosshair
    if (t == null) return
    const x = chart.scales.x.getPixelForValue(t)
    const { top, bottom } = chart.chartArea
    if (x < chart.chartArea.left || x > chart.chartArea.right) return
    const ctx = chart.ctx
    ctx.save()
    ctx.strokeStyle = CHROME.inkSecondary
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, top)
    ctx.lineTo(x, bottom)
    ctx.stroke()
    ctx.restore()
  },
}

ChartJS.register(
  LineController,
  LineElement,
  PointElement,
  LinearScale,
  Tooltip,
  annotationPlugin,
  crosshairPlugin,
)

const LABEL_LIMIT = 8

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function buildAnnotations(annotations: Annotation[]): Record<string, AnnotationOptions> {
  const showLabels = annotations.filter((a) => a.kind === 'line').length <= LABEL_LIMIT
  const out: Record<string, AnnotationOptions> = {}

  annotations.forEach((a, i) => {
    out[`a${i}`] =
      a.kind === 'band'
        ? {
            type: 'box',
            xMin: a.t0,
            xMax: a.t1 ?? a.t0,
            backgroundColor: a.color,
            borderWidth: 0,
            drawTime: 'beforeDatasetsDraw',
          }
        : {
            type: 'line',
            xMin: a.t0,
            xMax: a.t0,
            borderColor: a.color,
            borderWidth: 1,
            borderDash: [4, 4],
            label: showLabels
              ? {
                  display: true,
                  content: a.label,
                  position: 'start',
                  font: { size: 10 },
                  color: CHROME.inkSecondary,
                  backgroundColor: 'transparent',
                }
              : undefined,
          }
  })

  return out
}

type CrosshairChart = Chart & { $crosshair?: number | null }

export function ChartJsPanel({
  panelId,
  window: win,
  bounds,
  annotations,
  syncEnabled,
  width,
  stripHeight,
  onRangeChange,
}: ChartAdapterProps) {
  const charts = useRef<Partial<Record<AxisKey, CrosshairChart>>>({})
  const detachers = useRef<Partial<Record<AxisKey, () => void>>>({})

  const boundsRef = useRef<TimeRange>(bounds)
  boundsRef.current = bounds
  const onRangeChangeRef = useRef(onRangeChange)
  onRangeChangeRef.current = onRangeChange
  const syncEnabledRef = useRef(syncEnabled)
  syncEnabledRef.current = syncEnabled

  // Chart.js wants {x, y} objects — the same per-point allocation cost as
  // ECharts' tuples, and the opposite of uPlot's typed-array path.
  const datasets = useMemo(() => {
    const out: Record<AxisKey, { x: number; y: number }[]> = { x: [], y: [], z: [] }
    if (!win) return out
    const { time } = win.buffer
    for (const axis of AXES) {
      const col = win.buffer[axis]
      const points = new Array<{ x: number; y: number }>(time.length)
      for (let i = 0; i < time.length; i++) points[i] = { x: time[i], y: col[i] }
      out[axis] = points
    }
    return out
  }, [win])

  const options = useMemo(() => {
    const view = rangeStore.get()
    const hasView = view.t1 > view.t0
    const annotationConfig = buildAnnotations(annotations)

    const build = (axis: AxisKey, isLast: boolean): ChartOptions<'line'> => ({
      responsive: false,
      maintainAspectRatio: false,
      animation: false,
      parsing: false,
      normalized: true,
      // We decimate upstream; Chart.js must not do it again.
      plugins: {
        decimation: { enabled: false },
        legend: { display: false },
        tooltip: { enabled: false },
        annotation: { annotations: annotationConfig },
      },
      scales: {
        x: {
          type: 'linear',
          min: hasView ? view.t0 : undefined,
          max: hasView ? view.t1 : undefined,
          grid: { display: false },
          border: { color: CHROME.axis },
          ticks: {
            display: isLast,
            font: { size: 10 },
            color: CHROME.muted,
            maxRotation: 0,
            autoSkipPadding: 24,
            callback: (value) => timeFormatter.format(Number(value)),
          },
        },
        y: {
          title: { display: true, text: AXIS_LABEL[axis], font: { size: 10 }, color: CHROME.muted },
          grid: { color: CHROME.grid },
          border: { display: false },
          ticks: { font: { size: 10 }, color: CHROME.muted },
        },
      },
      elements: { point: { radius: 0 }, line: { borderWidth: 1, tension: 0 } },
    })

    return { x: build('x', false), y: build('y', false), z: build('z', true) }
  }, [annotations])

  const register = useCallback(
    (axis: AxisKey, chart: CrosshairChart | null) => {
      detachers.current[axis]?.()
      delete detachers.current[axis]
      if (!chart) {
        delete charts.current[axis]
        return
      }
      charts.current[axis] = chart

      const dom = chart.canvas
      const pixelToValue = (offsetX: number) => {
        const value = chart.scales.x.getValueForPixel(offsetX)
        return value !== undefined && Number.isFinite(value) ? value : null
      }

      const detachGestures = attachRangeGestures({
        element: dom,
        pixelToValue,
        plotWidth: () => chart.chartArea.right - chart.chartArea.left,
        getRange: () => rangeStore.get(),
        getBounds: () => boundsRef.current,
        onRange: (t0, t1) => onRangeChangeRef.current(t0, t1),
      })
      const detachHover = attachHoverPublisher({
        element: dom,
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

  // The frame-rate path: mutate the scale and repaint without animation.
  useEffect(() => {
    const apply = () => {
      if (!isPanelActive(panelId)) return
      const { t0, t1 } = rangeStore.get()
      if (!(t1 > t0)) return
      for (const axis of AXES) {
        const chart = charts.current[axis]
        if (!chart?.options.scales?.x) continue
        chart.options.scales.x.min = t0
        chart.options.scales.x.max = t1
        chart.update('none')
      }
    }
    apply()
    return rangeStore.subscribe(apply)
  }, [panelId])

  // Follow the shared cursor. No native linking exists, so every strip gets the
  // value stuffed onto it and repainted.
  useEffect(() => {
    return hoverStore.subscribe(() => {
      if (!syncEnabledRef.current) return
      const t = hoverForPanel(panelId)
      if (t === undefined) return
      for (const axis of AXES) {
        const chart = charts.current[axis]
        if (!chart) continue
        chart.$crosshair = t
        chart.update('none')
      }
    })
  }, [panelId])

  return (
    <div>
      {AXES.map((axis) => (
        <Line
          key={axis}
          ref={(instance) => {
            register(axis, (instance as CrosshairChart | null) ?? null)
          }}
          data={{ datasets: [{ data: datasets[axis], borderColor: SERIES_COLOR[axis] }] }}
          options={options[axis]}
          width={width}
          height={stripHeight}
        />
      ))}
    </div>
  )
}

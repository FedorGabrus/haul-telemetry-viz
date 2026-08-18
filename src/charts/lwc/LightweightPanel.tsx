import { useEffect, useRef } from 'react'
import {
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LineData,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'

import { hoverForPanel, hoverStore, isPanelActive, rangeStore } from '../../sync/cursorStore'
import { AXES, AXIS_LABEL, CHROME, SERIES_COLOR, type AxisKey } from '../palette'
import { attachRangeGestures } from '../gestures'
import { attachHoverPublisher } from '../hover'
import type { ChartAdapterProps } from '../types'
import type { TimeRange } from '../../data/types'

/**
 * TradingView Lightweight Charts, three instances.
 *
 * No React wrapper exists, so this one is imperative from top to bottom: charts
 * are created once in an effect and driven by hand thereafter. That turns out to
 * be pleasant rather than painful, and it is the smallest bundle of the five.
 *
 * The catch is annotations. Lightweight Charts has no shape layer: no vertical
 * line primitive, no shaded region, nothing that spans the price axis. Series
 * markers are the only annotation-shaped thing available, and they attach to data
 * points rather than to arbitrary times, so mic boundaries render as markers on
 * the trace and **bands cannot be drawn at all**. For a chart whose whole job is
 * showing which audio segment and which clock regime a spike falls in, that is
 * close to disqualifying — the scorecard records it as such.
 *
 * Time is in **seconds** here, like uPlot.
 */

const LABEL_LIMIT = 8

interface Strip {
  chart: IChartApi
  series: ISeriesApi<'Line'>
  markers: ISeriesMarkersPluginApi<Time>
  detach: () => void
  /** Guards range and crosshair calls that throw on an empty series. */
  hasData: boolean
}

export function LightweightPanel({
  panelId,
  window: win,
  bounds,
  annotations,
  syncEnabled,
  width,
  stripHeight,
  onRangeChange,
}: ChartAdapterProps) {
  const containers = useRef<Partial<Record<AxisKey, HTMLDivElement | null>>>({})
  const strips = useRef<Partial<Record<AxisKey, Strip>>>({})

  const boundsRef = useRef<TimeRange>(bounds)
  boundsRef.current = bounds
  const onRangeChangeRef = useRef(onRangeChange)
  onRangeChangeRef.current = onRangeChange
  const syncEnabledRef = useRef(syncEnabled)
  syncEnabledRef.current = syncEnabled

  /**
   * Charts are created in an effect keyed on geometry, from container refs.
   *
   * The tempting shape — `ref={el => createChart(el, …)}` — is a trap: the ref
   * callback is a new closure on every render, so React detaches and reattaches
   * it each time and all three charts get destroyed and rebuilt. The rebuilt
   * chart has no data yet, and the next range update hits it with an empty time
   * scale and throws a bare `Error: Value is null` from deep inside the library.
   */
  useEffect(() => {
    for (const [index, axis] of AXES.entries()) {
      const container = containers.current[axis]
      if (!container) continue
      const isLast = index === AXES.length - 1

      const chart = createChart(container, {
        width,
        height: stripHeight,
        layout: {
          background: { type: ColorType.Solid, color: CHROME.surface },
          textColor: CHROME.muted,
          fontSize: 10,
          attributionLogo: false,
        },
        grid: {
          vertLines: { visible: false },
          horzLines: { color: CHROME.grid },
        },
        rightPriceScale: { visible: false },
        leftPriceScale: { visible: true, borderColor: CHROME.axis },
        timeScale: { visible: isLast, borderColor: CHROME.axis, timeVisible: true, secondsVisible: false },
        crosshair: { mode: CrosshairMode.Normal, vertLine: { style: LineStyle.Solid, width: 1 } },
        handleScroll: false,
        handleScale: false,
      })

      const series = chart.addSeries(LineSeries, {
        color: SERIES_COLOR[axis],
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        title: AXIS_LABEL[axis],
        priceScaleId: 'left',
      })
      const markers = createSeriesMarkers(series, [])

      const pixelToValue = (offsetX: number) => {
        const t = chart.timeScale().coordinateToTime(offsetX)
        return typeof t === 'number' ? t * 1000 : null
      }

      const detachGestures = attachRangeGestures({
        element: container,
        pixelToValue,
        plotWidth: () => container.getBoundingClientRect().width,
        getRange: () => rangeStore.get(),
        getBounds: () => boundsRef.current,
        onRange: (t0, t1) => onRangeChangeRef.current(t0, t1),
      })
      const detachHover = attachHoverPublisher({
        element: container,
        panelId,
        pixelToValue,
        enabled: () => syncEnabledRef.current,
      })

      strips.current[axis] = {
        chart,
        series,
        markers,
        detach: () => {
          detachHover()
          detachGestures()
        },
        hasData: false,
      }
    }

    const created = strips.current
    return () => {
      for (const axis of AXES) {
        const strip = created[axis]
        if (!strip) continue
        strip.detach()
        strip.chart.remove()
        delete created[axis]
      }
    }
  }, [panelId, width, stripHeight])

  // Data. Lightweight Charts wants an array of objects with second-resolution
  // timestamps, and rejects duplicate or out-of-order times — min/max decimation
  // emits two points per bucket, so at tight zooms those can collide on the same
  // second and have to be dropped.
  useEffect(() => {
    if (!win) return
    const { time } = win.buffer
    for (const axis of AXES) {
      const strip = strips.current[axis]
      if (!strip) continue
      const col = win.buffer[axis]
      const points: LineData<UTCTimestamp>[] = []
      let lastSecond = -Infinity
      for (let i = 0; i < time.length; i++) {
        const second = Math.floor(time[i] / 1000)
        if (second <= lastSecond) continue
        lastSecond = second
        points.push({ time: second as UTCTimestamp, value: col[i] })
      }
      strip.series.setData(points)
      strip.hasData = points.length > 0
    }
  }, [win])

  // Annotations, such as they are: markers for the boundary lines, nothing for
  // the bands.
  useEffect(() => {
    const lines = annotations.filter((a) => a.kind === 'line')
    const showLabels = lines.length <= LABEL_LIMIT
    const markers: SeriesMarker<Time>[] = lines.map((a) => ({
      time: Math.floor(a.t0 / 1000) as UTCTimestamp,
      position: 'aboveBar',
      color: CHROME.inkSecondary,
      shape: 'arrowDown',
      text: showLabels ? a.label : undefined,
    }))
    for (const axis of AXES) strips.current[axis]?.markers.setMarkers(markers)
  }, [annotations])

  // The frame-rate path.
  useEffect(() => {
    const apply = () => {
      if (!isPanelActive(panelId)) return
      const { t0, t1 } = rangeStore.get()
      if (!(t1 > t0)) return
      for (const axis of AXES) {
        const strip = strips.current[axis]
        // setVisibleRange on a series with no points throws a bare
        // "Error: Value is null" from inside the library, so wait for data.
        if (!strip?.hasData) continue
        strip.chart.timeScale().setVisibleRange({
          from: Math.floor(t0 / 1000) as UTCTimestamp,
          to: Math.ceil(t1 / 1000) as UTCTimestamp,
        })
      }
    }
    apply()
    return rangeStore.subscribe(apply)
  }, [panelId])

  // Follow the shared cursor. v5 can hold three panes in one chart with a single
  // linked crosshair, but that would dodge the cross-instance question this
  // comparison is built around, so each strip is driven explicitly.
  useEffect(() => {
    return hoverStore.subscribe(() => {
      if (!syncEnabledRef.current) return
      const t = hoverForPanel(panelId)
      if (t === undefined) return
      for (const axis of AXES) {
        const strip = strips.current[axis]
        if (!strip?.hasData) continue
        if (t === null) strip.chart.clearCrosshairPosition()
        else strip.chart.setCrosshairPosition(0, Math.floor(t / 1000) as UTCTimestamp, strip.series)
      }
    })
  }, [panelId])

  return (
    <div>
      {AXES.map((axis) => (
        <div
          key={axis}
          ref={(el) => {
            containers.current[axis] = el
          }}
          style={{ width, height: stripHeight }}
        />
      ))}
    </div>
  )
}

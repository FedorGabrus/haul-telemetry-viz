import { useCallback, useEffect, useMemo, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LinesChart, ScatterChart } from 'echarts/charts'
import { GraphicComponent, GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsType } from 'echarts/core'

import { normalisedValue } from '../binary'
import { mercatorMetresPerPixel, projectMetres, unprojectMetres } from '../mercator'
import {
  MAP_CHROME,
  PLAYHEAD_CORE_PX,
  PLAYHEAD_CORE_STROKE_PX,
  PLAYHEAD_RING_PX,
  PLAYHEAD_RING_WIDTH_PX,
  TRACK_WIDTH_PX,
  rampCss,
} from '../palette'
import { resolvePlayhead } from '../playhead'
import type { MapAdapterProps } from '../types'
import { playheadStore, publishView, viewIsForeign, viewStore } from '../../track/store'

/**
 * ECharts — already a dependency, so this panel is nearly free to have.
 *
 * It answers exactly one question: *can one library do both the charts and the
 * track?* The answer is a qualified no, and the reason is the thing worth
 * measuring rather than the thing worth hiding: **there is no basemap.** A
 * cartesian grid in Web Mercator metres draws the geometry correctly and tells
 * you nothing about where the haul road actually is. On a mine site that is the
 * difference between a picture and a map.
 *
 * What it does have, natively and better than anything else here, is
 * `series.effect` — an animated trail along the line with no playhead code at
 * all. Everything else on this page hand-rolls that.
 *
 * Registered through `echarts/core` with only the pieces this panel needs,
 * rather than the full bundle the chart shootout imports.
 */

echarts.use([LinesChart, ScatterChart, GridComponent, TooltipComponent, GraphicComponent, CanvasRenderer])

/** Above this many polylines the built-in trail effect stops being a trail
 *  and becomes a white wash over the whole track. */
const EFFECT_POLYLINE_LIMIT = 250

export function EChartsGeoPanel({ panelId, variant, bounds, colorBy, trailSeconds, width, height }: MapAdapterProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<EChartsType | null>(null)

  // One polyline per colour run, which is the same bucketing compromise Leaflet
  // needs — ECharts' `lines` series colours per line, not per vertex.
  const series = useMemo(() => {
    if (!variant) return []
    const { track: t, segments } = variant
    const BUCKETS = 12
    const buckets: number[][][][] = Array.from({ length: BUCKETS }, () => [])

    for (const seg of segments) {
      let runBucket = -1
      let run: number[][] = []
      for (let i = seg.start; i < seg.end; i++) {
        const u = normalisedValue(t, i, colorBy, bounds)
        const b = Math.max(0, Math.min(BUCKETS - 1, Math.floor(u * BUCKETS)))
        if (b !== runBucket) {
          if (run.length >= 2 && runBucket >= 0) buckets[runBucket].push(run)
          run = run.length > 0 ? [run[run.length - 1]] : []
          runBucket = b
        }
        run.push(projectMetres(t.lon[i], t.lat[i]))
      }
      if (run.length >= 2 && runBucket >= 0) buckets[runBucket].push(run)
    }

    const polylineCount = buckets.reduce((sum, b) => sum + b.length, 0)

    // `series.effect` is the one thing ECharts does natively that every other
    // panel hand-rolls — but it animates one symbol *per polyline*, not one per
    // series. A 5-minute session has a few dozen polylines and the trail reads
    // beautifully; two days has thousands, and the result is a solid white
    // smear that hides the speed colours entirely. So it is enabled only where
    // it actually works, and the panel says which case you are looking at.
    const effectUsable = polylineCount <= EFFECT_POLYLINE_LIMIT

    return buckets
      .map((coords, b) => ({ coords, b }))
      .filter(({ coords }) => coords.length > 0)
      .map(({ coords, b }) => ({
        type: 'lines' as const,
        coordinateSystem: 'cartesian2d' as const,
        polyline: true,
        data: coords.map((c) => ({ coords: c })),
        lineStyle: { color: rampCss((b + 0.5) / BUCKETS), width: TRACK_WIDTH_PX, opacity: 1 },
        effect: effectUsable
          ? {
              show: true,
              period: Math.max(2, trailSeconds / 60),
              trailLength: 0.6,
              symbolSize: 3,
              color: MAP_CHROME.trail,
            }
          : { show: false },
        silent: true,
        progressive: 4000,
      }))
  }, [variant, colorBy, bounds, trailSeconds])

  const polylineCount = useMemo(
    () => series.reduce((sum, s) => sum + s.data.length, 0),
    [series],
  )

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const chart = echarts.init(host, undefined, { renderer: 'canvas' })
    chartRef.current = chart
    return () => {
      chart.dispose()
      chartRef.current = null
    }
  }, [])


  // Sync the renderer to the container after layout.
  //
  // Every one of these libraries measures its container once, at construction,
  // and each panel is mounted inside a Suspense boundary from a lazy chunk — so
  // construction can land before the browser has laid the host div out. Cheap
  // insurance rather than a diagnosed bug: nothing here has been observed to
  // mis-size, but a stale size does not raise, it just paints wrong.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const observer = new ResizeObserver(() => chartRef.current?.resize())
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  /**
   * The marker, as two `graphic` circles in **pixel** space.
   *
   * This panel has no map engine, so the marker is positioned by hand while
   * everything else here is in Web Mercator metres. Two consequences, both of
   * which were bugs:
   *
   *  - Any camera change moves the track out from under a marker that stays
   *    put, so the camera path has to place it too. It used to be placed only
   *    by the playhead path, so a pan or a zoom stranded it in screen space
   *    until the next tick.
   *  - Projecting through `convertToPixel` means asking the chart where a point
   *    *currently* is, which is the wrong answer while the camera is mid-change
   *    and unavailable at all before the first `setOption` builds the axes. The
   *    grid fills the canvas edge to edge, so the same mapping is two lines of
   *    arithmetic off `viewStore` — the very values the axes are set from.
   */
  const playheadGraphic = useCallback(() => {
    if (!variant) return []
    const fix = resolvePlayhead(variant, playheadStore.get())
    if (!fix) return []
    const v = viewStore.get()
    const [cx, cy] = projectMetres(v.longitude, v.latitude)
    const [x, y] = projectMetres(fix.lon, fix.lat)
    const mpp = mercatorMetresPerPixel(v.zoom)
    const px = width / 2 + (x - cx) / mpp
    const py = height / 2 - (y - cy) / mpp
    const colour = fix.inGap ? MAP_CHROME.playheadGap : MAP_CHROME.playhead
    return [
      {
        type: 'circle',
        id: 'playhead-ring',
        z: 100,
        shape: { cx: px, cy: py, r: PLAYHEAD_RING_PX },
        style: { fill: 'transparent', stroke: colour, lineWidth: PLAYHEAD_RING_WIDTH_PX },
      },
      {
        type: 'circle',
        id: 'playhead-core',
        z: 101,
        shape: { cx: px, cy: py, r: PLAYHEAD_CORE_PX },
        style: { fill: colour, stroke: MAP_CHROME.playheadHalo, lineWidth: PLAYHEAD_CORE_STROKE_PX },
      },
    ]
  }, [variant, width, height])

  // Re-render on data or camera change. Unlike the real map panels there is no
  // tile pipeline, so a full setOption is the only lever available.
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !variant) return

    const apply = () => {
      const v = viewStore.get()
      const [cx, cy] = projectMetres(v.longitude, v.latitude)
      // Mercator metres per pixel, because the axes are in Mercator metres.
      // A ground metres-per-pixel here silently drew the whole panel 22% too
      // large — see mercatorMetresPerPixel in ../mercator.
      const mpp = mercatorMetresPerPixel(v.zoom)
      const halfW = (width / 2) * mpp
      const halfH = (height / 2) * mpp

      chart.setOption(
        {
          animation: false,
          grid: { left: 0, right: 0, top: 0, bottom: 0 },
          xAxis: { type: 'value', min: cx - halfW, max: cx + halfW, show: false },
          yAxis: { type: 'value', min: cy - halfH, max: cy + halfH, show: false },
          series,
          // In the same call as the axes, not a second setOption after it: on a
          // scripted camera flight that second call doubled the work on every
          // frame, and it showed up in the camera p95.
          graphic: playheadGraphic(),
        },
        { replaceMerge: ['series'] },
      )
    }

    apply()
    return viewStore.subscribe(() => {
      if (viewIsForeign(panelId)) apply()
    })
  }, [series, variant, width, height, panelId, playheadGraphic])

  // Playhead as a graphic element, so moving it does not touch the series.
  useEffect(() => {
    const move = () => chartRef.current?.setOption({ graphic: playheadGraphic() })
    move()
    return playheadStore.subscribe(move)
  }, [playheadGraphic])

  // Wheel and drag map onto the shared camera by hand — there is no map engine
  // here to do it, which is itself part of the answer.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const v = viewStore.get()
      publishView(panelId, { ...v, zoom: Math.max(1, Math.min(22, v.zoom - e.deltaY * 0.003)) })
    }

    let dragging = false
    let lastX = 0
    let lastY = 0
    const onDown = (e: PointerEvent) => {
      dragging = true
      lastX = e.clientX
      lastY = e.clientY
      host.setPointerCapture(e.pointerId)
    }
    const onMoveP = (e: PointerEvent) => {
      if (!dragging) return
      const v = viewStore.get()
      const mpp = mercatorMetresPerPixel(v.zoom)
      const dx = (e.clientX - lastX) * mpp
      const dy = (e.clientY - lastY) * mpp
      lastX = e.clientX
      lastY = e.clientY
      const [cx, cy] = projectMetres(v.longitude, v.latitude)
      const nx = cx - dx
      const ny = cy + dy
      const [lon, lat] = unprojectMetres(nx, ny)
      publishView(panelId, { ...v, longitude: lon, latitude: lat })
    }
    const onUp = () => {
      dragging = false
    }

    host.addEventListener('wheel', onWheel, { passive: false })
    host.addEventListener('pointerdown', onDown)
    host.addEventListener('pointermove', onMoveP)
    host.addEventListener('pointerup', onUp)
    return () => {
      host.removeEventListener('wheel', onWheel)
      host.removeEventListener('pointerdown', onDown)
      host.removeEventListener('pointermove', onMoveP)
      host.removeEventListener('pointerup', onUp)
    }
  }, [panelId])

  return (
    <div style={{ width, height, position: 'relative', background: '#12131a' }}>
      <div ref={hostRef} style={{ width, height, touchAction: 'none', cursor: 'grab' }} />
      <div
        style={{
          position: 'absolute',
          left: 8,
          bottom: 8,
          padding: '2px 6px',
          borderRadius: 4,
          background: 'rgba(252, 252, 251, 0.82)',
          fontSize: 11,
          color: MAP_CHROME.playhead,
          fontVariantNumeric: 'tabular-nums',
          pointerEvents: 'none',
        }}
      >
        no basemap · {series.length} bucket series · {polylineCount.toLocaleString()} polylines ·{' '}
        {polylineCount <= EFFECT_POLYLINE_LIMIT ? 'built-in trail on' : 'trail off: one symbol per polyline does not scale'}
      </div>
    </div>
  )
}

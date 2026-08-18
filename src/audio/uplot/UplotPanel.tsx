import { useEffect, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'

import { attachRangeGestures } from '../../charts/gestures'
import { slicePeaks } from '../peaks'
import { WAVE_COLOR } from '../palette'
import { clampSpan, isAudioActive, playheadStore, publishPlayhead, publishRange, rangeStore } from '../store'
import type { AudioAdapterProps } from '../types'

/**
 * uPlot as a waveform renderer.
 *
 * Here to ask the question the other three cannot: **does a waveform need a
 * waveform library at all?** uPlot is already a dependency of this repo — the
 * chart shootout found it the fastest thing on the page — and a waveform is two
 * series with a band between them. If that is enough, then wavesurfer and
 * peaks.js are being paid for their playback, regions and overview rather than
 * for their drawing, which is a different purchase.
 *
 * The x scale is pinned with an explicit `range` function rather than left to
 * uPlot. That is not a stylistic choice: `setData` rescales the x axis to the
 * data extent and reports the rescale through `setScale`, which is the same hook
 * a user pan arrives on. On `/charts` that turned one flick into an unbounded
 * feedback loop (README:104-114). The window here is externally owned, so the
 * same audit applies and the same fix is the answer.
 */

/** Points requested per redraw. Above roughly one per pixel uPlot is drawing
 *  detail the screen cannot show and paying for it in path length. */
const TARGET_POINTS = 1080

export function UplotPanel({
  panelId,
  peaks,
  bounds,
  annotations,
  showAnnotations,
  width,
  height,
}: AudioAdapterProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)
  const peaksRef = useRef(peaks)
  const annRef = useRef(annotations)
  const showAnnRef = useRef(showAnnotations)
  peaksRef.current = peaks
  annRef.current = annotations
  showAnnRef.current = showAnnotations

  useEffect(() => {
    const host = hostRef.current
    if (!host || !peaks) return

    const rangeAtInit = rangeStore.get()

    /**
     * Regions and the cursor, drawn straight onto uPlot's canvas.
     *
     * uPlot has no shape layer and no annotation concept — exactly the gap the
     * chart shootout recorded, where the same job took a 99-line hand-written
     * plugin. It is cheaper here only because a waveform needs bands and lines
     * rather than labelled markers.
     */
    const overlay: uPlot.Plugin = {
      hooks: {
        draw: (u) => {
          const ctx = u.ctx
          const { left, top, width: w, height: h } = u.bbox
          ctx.save()
          ctx.beginPath()
          ctx.rect(left, top, w, h)
          ctx.clip()

          if (showAnnRef.current) {
            for (const a of annRef.current) {
              const x0 = u.valToPos(a.t0, 'x', true)
              if (a.kind === 'band') {
                const x1 = u.valToPos(a.t1 ?? a.t0, 'x', true)
                if (x1 < left || x0 > left + w) continue
                ctx.fillStyle = WAVE_COLOR.segmentBand
                ctx.fillRect(x0, top, Math.max(1, x1 - x0), h)
              } else {
                if (x0 < left || x0 > left + w) continue
                ctx.fillStyle = WAVE_COLOR.segmentLine
                ctx.fillRect(x0, top, 1, h)
              }
            }
          }

          const px = u.valToPos(playheadStore.get(), 'x', true)
          if (px >= left && px <= left + w) {
            ctx.fillStyle = WAVE_COLOR.cursor
            ctx.fillRect(px, top, 1.5, h)
          }
          ctx.restore()
        },
      },
    }

    const plot = new uPlot(
      {
        width,
        height,
        // No legend and no cursor: both re-render on pointer move, and this
        // panel's job is to be the cheapest possible renderer.
        legend: { show: false },
        cursor: { show: false, drag: { x: false, y: false } },
        padding: [8, 0, 8, 0],
        scales: {
          x: {
            time: false,
            // The pin. See the header.
            range: () => {
              const { t0, t1 } = rangeStore.get()
              return [t0, t1]
            },
          },
          y: { range: [-1, 1] },
        },
        axes: [
          { stroke: WAVE_COLOR.axis, grid: { stroke: WAVE_COLOR.grid } },
          { show: false },
        ],
        series: [
          {},
          // Two series with `fill` between band edges is the whole waveform:
          // uPlot draws max as a filled area to zero and min as another, and
          // together they are the envelope.
          { stroke: WAVE_COLOR.wave, fill: WAVE_COLOR.wave, width: 0, points: { show: false } },
          { stroke: WAVE_COLOR.wave, fill: WAVE_COLOR.wave, width: 0, points: { show: false } },
        ],
        plugins: [overlay],
      },
      [new Float64Array([rangeAtInit.t0, rangeAtInit.t1]), new Float32Array([0, 0]), new Float32Array([0, 0])],
      host,
    )
    plotRef.current = plot

    let raf = 0
    let dirty = true
    const schedule = () => {
      if (!isAudioActive(panelId)) return
      dirty = true
    }

    // Rescheduled in a `finally` so a throw cannot kill the loop — see the note
    // in the wavesurfer adapter for what that failure looks like.
    const loop = () => {
      try {
        if (dirty) {
          dirty = false
          const p = peaksRef.current
          if (p) {
            const { t0, t1 } = rangeStore.get()
            const { min, max, time } = slicePeaks(p, t0, t1, TARGET_POINTS)
            plot.setData([Float64Array.from(time), max, min], false)
            // `false` above, then an explicit rescale: setData's own rescale is
            // the loop the header describes.
            plot.setScale('x', { min: t0, max: t1 })
          }
        }
      } catch (error) {
        console.error('[uplot] redraw failed', error)
      } finally {
        raf = requestAnimationFrame(loop)
      }
    }
    raf = requestAnimationFrame(loop)

    const unsubRange = rangeStore.subscribe(schedule)
    const unsubPlayhead = playheadStore.subscribe(schedule)

    return () => {
      cancelAnimationFrame(raf)
      unsubRange()
      unsubPlayhead()
      plot.destroy()
      plotRef.current = null
    }
  }, [panelId, peaks, width, height, annotations, showAnnotations])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    return attachRangeGestures({
      element: host,
      plotWidth: () => width,
      pixelToValue: (offsetX) => {
        const plot = plotRef.current
        if (!plot) return null
        return plot.posToVal(offsetX, 'x')
      },
      getRange: () => rangeStore.get(),
      getBounds: () => bounds,
      onRange: (t0, t1) => publishRange(panelId, clampSpan({ t0, t1 }, bounds)),
    })
  }, [panelId, bounds, width])

  return (
    <div
      ref={hostRef}
      style={{ width, touchAction: 'none' }}
      onClick={(e) => {
        const plot = plotRef.current
        if (!plot) return
        const rect = e.currentTarget.getBoundingClientRect()
        publishPlayhead(panelId, plot.posToVal(e.clientX - rect.left, 'x'))
      }}
    />
  )
}

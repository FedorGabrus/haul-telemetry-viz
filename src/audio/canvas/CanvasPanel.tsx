import { useEffect, useRef } from 'react'

import { attachRangeGestures } from '../../charts/gestures'
import { slicePeaks } from '../peaks'
import { OVERVIEW_HEIGHT, WAVE_COLOR } from '../palette'
import {
  isAudioActive,
  playheadStore,
  publishPlayhead,
  clampSpan,
  publishRange,
  rangeStore,
} from '../store'
import type { AudioAdapterProps } from '../types'

/**
 * The floor.
 *
 * Every other panel here is a library being asked "can you do this?", and the
 * answer only means something against the cost of not using a library at all.
 * So this one draws the waveform with `CanvasRenderingContext2D` and nothing
 * else: one `fillRect` per pixel column between the min and the max, an overview
 * strip, region bands, and a cursor.
 *
 * It exists to be the honest comparison for `adapterLoc`. If a library costs
 * more lines than this to reach the same picture, that is worth knowing before
 * taking on its bundle, its licence and its release cadence.
 *
 * It also happens to be the only panel that can never have the externally-owned
 * playhead problem, because there is no library holding an opinion about where
 * the cursor is.
 */
export function CanvasPanel({
  panelId,
  peaks,
  bounds,
  annotations,
  showAnnotations,
  showOverview,
  width,
  height,
}: AudioAdapterProps) {
  const waveRef = useRef<HTMLCanvasElement>(null)
  const overviewRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)

  // Mirrors, so the imperative draw path never closes over a stale render.
  const peaksRef = useRef(peaks)
  const annRef = useRef(annotations)
  const showAnnRef = useRef(showAnnotations)
  peaksRef.current = peaks
  annRef.current = annotations
  showAnnRef.current = showAnnotations

  /** Draw the zoomable waveform for the current range. */
  useEffect(() => {
    const canvas = waveRef.current
    if (!canvas) return

    const dpr = Math.min(2, globalThis.devicePixelRatio || 1)
    canvas.width = width * dpr
    canvas.height = height * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)

    let raf = 0
    let dirty = true

    const draw = () => {
      const p = peaksRef.current
      if (!p) return
      const { t0, t1 } = rangeStore.get()
      const span = Math.max(1e-6, t1 - t0)
      const mid = height / 2

      ctx.clearRect(0, 0, width, height)

      // Regions first, so the waveform sits on top of them rather than under.
      if (showAnnRef.current) {
        for (const a of annRef.current) {
          const x0 = ((a.t0 - t0) / span) * width
          if (a.kind === 'band') {
            const x1 = (((a.t1 ?? a.t0) - t0) / span) * width
            if (x1 < 0 || x0 > width) continue
            ctx.fillStyle = WAVE_COLOR.segmentBand
            ctx.fillRect(x0, 0, Math.max(1, x1 - x0), height)
          } else {
            if (x0 < 0 || x0 > width) continue
            ctx.fillStyle = WAVE_COLOR.segmentLine
            ctx.fillRect(x0, 0, 1, height)
          }
        }
      }

      // One column per device-independent pixel. Asking for more than `width`
      // columns would be drawing detail the screen cannot show, and asking the
      // slicer for fewer is what keeps this flat as the session grows.
      const { min, max } = slicePeaks(p, t0, t1, Math.round(width))
      const playhead = playheadStore.get()
      const playedX = ((playhead - t0) / span) * width

      for (let i = 0; i < min.length; i++) {
        const x = (i / min.length) * width
        const yTop = mid - max[i] * mid
        const yBottom = mid - min[i] * mid
        ctx.fillStyle = x <= playedX ? WAVE_COLOR.progress : WAVE_COLOR.wave
        // `Math.max(1, ...)` so silence is a visible baseline rather than a gap.
        ctx.fillRect(x, yTop, width / min.length, Math.max(1, yBottom - yTop))
      }

      if (playedX >= 0 && playedX <= width) {
        ctx.fillStyle = WAVE_COLOR.cursor
        ctx.fillRect(playedX, 0, 1.5, height)
      }
    }

    /** Coalesce every store poke into one draw per frame. Without this a
     *  playhead tick and a range change in the same frame paint twice. */
    const schedule = () => {
      if (!isAudioActive(panelId)) return
      dirty = true
    }

    // Rescheduled in a `finally` so a throw in `draw` cannot kill the loop —
    // see the note in the wavesurfer adapter for what that failure looks like.
    const loop = () => {
      try {
        if (dirty) {
          dirty = false
          draw()
        }
      } catch (error) {
        console.error('[canvas] draw failed', error)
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
    }
  }, [panelId, width, height, peaks, annotations, showAnnotations])

  /** The whole-session strip. Redrawn only when the data changes — it does not
   *  move with zoom, which is the entire point of having it. */
  useEffect(() => {
    const canvas = overviewRef.current
    if (!canvas || !peaks || !showOverview) return

    const dpr = Math.min(2, globalThis.devicePixelRatio || 1)
    canvas.width = width * dpr
    canvas.height = OVERVIEW_HEIGHT * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)

    const { min, max } = slicePeaks(peaks, bounds.t0, bounds.t1, Math.round(width))
    const mid = OVERVIEW_HEIGHT / 2
    ctx.clearRect(0, 0, width, OVERVIEW_HEIGHT)
    ctx.fillStyle = WAVE_COLOR.overviewWave
    for (let i = 0; i < min.length; i++) {
      const x = (i / min.length) * width
      const yTop = mid - max[i] * mid
      const yBottom = mid - min[i] * mid
      ctx.fillRect(x, yTop, width / min.length, Math.max(1, yBottom - yTop))
    }

    let raf = 0
    const drawHighlight = () => {
      raf = 0
      const el = hostRef.current?.querySelector<HTMLDivElement>('[data-overview-window]')
      if (!el) return
      const { t0, t1 } = rangeStore.get()
      const span = bounds.t1 - bounds.t0 || 1
      el.style.left = `${((t0 - bounds.t0) / span) * 100}%`
      el.style.width = `${Math.max(0.2, ((t1 - t0) / span) * 100)}%`
    }
    drawHighlight()
    const unsub = rangeStore.subscribe(() => {
      if (raf) return
      raf = requestAnimationFrame(drawHighlight)
    })

    return () => {
      if (raf) cancelAnimationFrame(raf)
      unsub()
    }
  }, [peaks, bounds, width, showOverview])

  /** Zoom and pan, from the harness rather than from here — see
   *  `src/charts/gestures.ts` for why that is fairness rather than laziness. */
  useEffect(() => {
    const el = waveRef.current
    if (!el) return
    return attachRangeGestures({
      element: el,
      plotWidth: () => width,
      pixelToValue: (offsetX) => {
        const { t0, t1 } = rangeStore.get()
        return t0 + (offsetX / width) * (t1 - t0)
      },
      getRange: () => rangeStore.get(),
      getBounds: () => bounds,
      onRange: (t0, t1) => publishRange(panelId, clampSpan({ t0, t1 }, bounds)),
    })
  }, [panelId, bounds, width])

  return (
    <div ref={hostRef} style={{ width }}>
      {showOverview && (
        <div style={{ position: 'relative', marginBottom: 6 }}>
          <canvas
            ref={overviewRef}
            style={{ width, height: OVERVIEW_HEIGHT, display: 'block', cursor: 'pointer' }}
            onPointerDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              const frac = (e.clientX - rect.left) / rect.width
              const t = bounds.t0 + frac * (bounds.t1 - bounds.t0)
              const span = rangeStore.get().t1 - rangeStore.get().t0
              publishRange(panelId, { t0: t - span / 2, t1: t + span / 2 })
            }}
          />
          <div
            data-overview-window
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              background: WAVE_COLOR.overviewHighlight,
              border: `1px solid ${WAVE_COLOR.progress}`,
              pointerEvents: 'none',
            }}
          />
        </div>
      )}
      <canvas
        ref={waveRef}
        style={{ width, height, display: 'block', cursor: 'crosshair', touchAction: 'none' }}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const { t0, t1 } = rangeStore.get()
          publishPlayhead(panelId, t0 + ((e.clientX - rect.left) / rect.width) * (t1 - t0))
        }}
      />
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import WaveSurfer from 'wavesurfer.js'
import type { GenericPlugin } from 'wavesurfer.js/dist/base-plugin.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.js'
import MinimapPlugin from 'wavesurfer.js/dist/plugins/minimap.js'

import { exposeForDebugging } from '../../lib/devtools'
import { attachRangeGestures } from '../../charts/gestures'
import { toChannelSamples, WAVE_MAX_PEAK } from '../peaks'
import { OVERVIEW_HEIGHT, WAVE_COLOR } from '../palette'
import { clampSpan, isAudioActive, playheadStore, publishPlayhead, publishRange, rangeStore } from '../store'
import type { AudioAdapterProps } from '../types'

/**
 * wavesurfer.js 7, on precomputed peaks.
 *
 * ## The construction is the whole finding
 *
 * wavesurfer derives its cursor from `currentTime / duration`, and both of those
 * come from a media element. That is fine when the waveform and the audio
 * describe the same thing, and impossible when they do not — which is the case
 * this repo actually has. A 48 h session is 576 mic segments; the one on disk is
 * 300 s. Attach that element and `currentTime` never leaves the first 300 s
 * while `duration` is 172 800, so the cursor sits in the first 0.17 % of the
 * waveform and never visibly moves. **The failure is silent**: the waveform
 * paints perfectly.
 *
 * So the panel is constructed two different ways, and `mode` picks:
 *
 * - `media` — the session *is* the real segment. `{ media, peaks, duration }`,
 *   and wavesurfer's own media-element path does everything. This is the honest
 *   test of the backend.
 * - `store` — the session is tiled peaks. `{ peaks, duration }` and **no
 *   `media`**, so wavesurfer creates its own detached, src-less `<audio>`. The
 *   cursor is then pushed with `setTime()`.
 *
 * That `store` path works for a reason worth recording, because nothing in the
 * documentation says it does and the obvious reading is that it cannot. Traced
 * through the shipped source at 7.12.11:
 *
 *  - `wavesurfer.js:251` — `peaks` + `duration` build `decodedData` via
 *    `Decoder.createBuffer` **synchronously in the constructor**.
 *  - `wavesurfer.js:454` — `getDuration()` overrides `Player`'s. With no `src`,
 *    `media.duration` is `NaN`, `NaN || 0` is `0`, and it falls through to
 *    `decodedData.duration`. So it answers 172 800.
 *  - `wavesurfer.js:467` — `setTime(t)` calls `super.setTime(t)` and then
 *    `updateProgress(t)` **with the explicit argument**, which renders
 *    `t / getDuration()`. `Player.setTime` clamps against `this.getDuration()`
 *    polymorphically, so it clamps against 172 800 rather than `NaN`.
 *
 * The 16 ms timer at `wavesurfer.js:106` is the trap: it calls `updateProgress()`
 * with *no* argument, which falls back to `media.currentTime`. It only ticks
 * during playback, and in `store` mode this instance is never played — but
 * attaching the shared element here would arm it.
 *
 * ## What it costs
 *
 * `Decoder.createBuffer` allocates the entire peaks set at construction, and
 * `zoom()` re-renders the whole waveform. Both scale with the resolution ladder,
 * which is where this panel is expected to separate from the others.
 */

export function WavesurferPanel({
  panelId,
  peaks,
  bounds,
  mode,
  media,
  annotations,
  showAnnotations,
  showOverview,
  width,
  height,
}: AudioAdapterProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const minimapRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WaveSurfer | null>(null)
  const regionsRef = useRef<RegionsPlugin | null>(null)
  /**
   * Whether wavesurfer has decoded.
   *
   * State rather than a local, because the regions effect below has to *re-run*
   * when it flips. A region's position is `start / duration`, and before the
   * async load resolves `getDuration()` is 0 — so regions added too early all
   * land at `left: 0%` and stay there, because nothing repositions them later.
   * The symptom is 76 markers stacked in the first pixel of the waveform, which
   * reads as "regions are broken" rather than "regions are early".
   */
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !peaks) return

    const duration = bounds.t1 - bounds.t0
    const regions = RegionsPlugin.create()
    regionsRef.current = regions
    const plugins: GenericPlugin[] = [regions]

    if (showOverview && minimapRef.current) {
      plugins.push(
        MinimapPlugin.create({
          container: minimapRef.current,
          height: OVERVIEW_HEIGHT,
          waveColor: WAVE_COLOR.overviewWave,
          progressColor: WAVE_COLOR.progress,
        }),
      )
    }

    const ws = WaveSurfer.create({
      container: host,
      height,
      width,
      waveColor: WAVE_COLOR.wave,
      progressColor: WAVE_COLOR.progress,
      cursorColor: WAVE_COLOR.cursor,
      cursorWidth: 2,
      // The harness owns zoom, pan and the transport, so wavesurfer must not
      // also chase the cursor — `autoScroll` would fight every scroll we set.
      autoScroll: false,
      autoCenter: false,
      fillParent: true,
      interact: true,
      peaks: toChannelSamples(peaks),
      duration,
      // Pinned rather than derived. `calculateVerticalScale` recomputes the
      // divisor from currently loaded channel-0 data when `normalize` is on, so
      // the amplitude axis would breathe every time the window changed — the
      // same failure mode as an unpinned x scale on /charts.
      normalize: false,
      maxPeak: WAVE_MAX_PEAK,
      // The load-bearing line. See the header: in `store` mode this must be
      // absent, or the cursor pins to the first 0.17 % of the waveform.
      ...(mode === 'media' && media ? { media } : {}),
      plugins,
    })
    wsRef.current = ws
    // The interesting state here is inside a library instance rather than in a
    // store, and `getDuration()` is the number that decides whether the cursor
    // can move at all — see the header.
    exposeForDebugging('wavesurfer', ws)

    /** Publish only real user interaction. `setTime` also emits `timeupdate`,
     *  so following that would echo our own push straight back into the store —
     *  the loop `src/audio/store.ts` documents. `interaction` fires only on a
     *  genuine click or drag. */
    ws.on('interaction', (time: number) => {
      publishPlayhead(panelId, time)
    })

    let raf = 0
    let dirtyRange = true
    let dirtyPlayhead = true

    /**
     * Nothing may be driven until wavesurfer has decoded.
     *
     * The constructor does not render synchronously — it queues
     * `load(url, peaks, duration)` in a microtask (`wavesurfer.js:277-289`), and
     * until that resolves `decodedData` is null. `zoom()` does not tolerate
     * that: it is `if (!this.decodedData) throw new Error('No audio loaded')`
     * (`wavesurfer.js:417-420`).
     *
     * That combination cost an afternoon. The first rAF tick raced the microtask,
     * `zoom()` threw, and because the throw sat upstream of this loop's own
     * `requestAnimationFrame`, **the driver died on frame one and never
     * restarted**. The panel rendered its shadow DOM, its scroll container and
     * its minimap, and zero canvases — a wavesurfer that looks constructed and
     * is inert. Nothing was logged, because an exception in a rAF callback does
     * not fail a build or a test.
     *
     * So: gate on `ready`, and reschedule in a `finally` so no future throw in
     * here can ever be fatal again. Same rule `createStore` follows for its
     * subscribers, for the same reason.
     */
    let ready = false
    ws.on('ready', () => {
      ready = true
      dirtyRange = true
      dirtyPlayhead = true
      setReady(true)
    })

    const loop = () => {
      try {
        if (ready && isAudioActive(panelId)) {
          if (dirtyRange) {
            dirtyRange = false
            const { t0, t1 } = rangeStore.get()
            const span = Math.max(1e-6, t1 - t0)
            // wavesurfer expresses zoom as pixels per second inside a scrolling
            // wrapper, so an externally-owned window is a zoom plus a scroll.
            const pxPerSec = width / span
            ws.zoom(pxPerSec)
            ws.setScroll(t0 * pxPerSec)
          }
          if (dirtyPlayhead && mode === 'store') {
            dirtyPlayhead = false
            ws.setTime(playheadStore.get())
          }
        }
      } catch (error) {
        console.error('[wavesurfer] drive failed', error)
      } finally {
        raf = requestAnimationFrame(loop)
      }
    }
    raf = requestAnimationFrame(loop)

    const unsubRange = rangeStore.subscribe(() => {
      dirtyRange = true
    })
    const unsubPlayhead = playheadStore.subscribe(() => {
      dirtyPlayhead = true
    })

    return () => {
      cancelAnimationFrame(raf)
      unsubRange()
      unsubPlayhead()
      setReady(false)
      wsRef.current = null
      regionsRef.current = null
      // Regions and the minimap are destroyed with their host instance.
      ws.destroy()
    }
  }, [panelId, peaks, bounds, mode, media, width, height, showOverview])

  /** Regions, rebuilt when the annotation set changes.
   *
   *  Separate from the construction effect on purpose: the density control moves
   *  this between 2 and 575 regions, and rebuilding the whole wavesurfer
   *  instance to change them would measure construction rather than the region
   *  API. */
  useEffect(() => {
    const regions = regionsRef.current
    if (!regions || !ready) return

    regions.clearRegions()
    if (!showAnnotations) return

    for (const a of annotations) {
      regions.addRegion({
        start: a.t0,
        ...(a.kind === 'band' ? { end: a.t1 ?? a.t0 } : {}),
        color: a.kind === 'band' ? WAVE_COLOR.segmentBand : WAVE_COLOR.segmentLine,
        drag: false,
        resize: false,
      })
    }
  }, [annotations, showAnnotations, ready])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    return attachRangeGestures({
      element: host,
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
    <div style={{ width }}>
      {showOverview && <div ref={minimapRef} style={{ width, marginBottom: 6 }} />}
      <div ref={hostRef} style={{ width, touchAction: 'none' }} />
    </div>
  )
}

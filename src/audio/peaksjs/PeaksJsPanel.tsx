import { useEffect, useRef, useState } from 'react'
import Peaks, { type PeaksInstance, type PeaksOptions, type PlayerAdapter } from 'peaks.js'

import { attachRangeGestures } from '../../charts/gestures'
import { toWaveformArrayBuffer } from '../peaks'
import { OVERVIEW_HEIGHT, WAVE_COLOR } from '../palette'
import { clampSpan, isAudioActive, playheadStore, publishPlayhead, publishRange, rangeStore } from '../store'
import type { AudioAdapterProps } from '../types'

/**
 * peaks.js 4, the BBC's own answer to this exact problem.
 *
 * It is the only candidate here designed from the start around a long recording
 * whose peaks were computed elsewhere, and it shows in three places.
 *
 * **The waveform format is the input format.** `waveformData: { arraybuffer }`
 * takes the binary layout `audiowaveform` emits — interleaved min/max pairs
 * behind a 24-byte header — with no parse step at all. At 10 columns/s over 48 h
 * that is a 6.9 MB transfer against ~27 MB of JSON text for the same data. This
 * panel uses the binary path for that reason; `toWaveformArrayBuffer` in
 * `src/audio/peaks.ts` writes the header.
 *
 * **Overview and zoomview are first-class**, not a plugin. Two linked views over
 * one dataset is the architecture rather than an add-on.
 *
 * **It has a documented seam for an externally-owned playhead.** `PlayerAdapter`
 * (`peaks.js.d.ts:475-485`) is a nine-method interface that lets something other
 * than a media element *be* the player. That is exactly what this repo needs —
 * one playhead shared with the map and the charts — and it is the sharpest
 * difference from wavesurfer, which has no equivalent and has to be talked into
 * the same behaviour by constructing it without a media element at all.
 *
 * Two costs worth recording against that.
 *
 * **The format carries one resolution.** `samples_per_pixel` is a scalar in the
 * header, and peaks.js can resample down from it but never up. Whatever is
 * generated is the finest zoom this panel will ever reach — unlike the canvas
 * and uPlot panels, which re-slice the pyramid per frame.
 *
 * **The dependency shape is the worst here.** peaks.js is **LGPL-3.0** where
 * wavesurfer is BSD-3-Clause, it needs Konva as a peer, and its range is
 * `>= 8.3.14 < 10` while Konva itself is at 10.3.1 — so this repo is pinned to
 * `konva@^9` by a transitive constraint. For a product decision that is a real
 * input, which is why the scorecard carries licence as a column.
 */

export function PeaksJsPanel({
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
  const zoomRef = useRef<HTMLDivElement>(null)
  const overviewRef = useRef<HTMLDivElement>(null)
  const instanceRef = useRef<PeaksInstance | null>(null)
  /** `Peaks.init` is callback-async, so the segments effect below would
   *  otherwise run against a null instance and silently add nothing at all.
   *  Same trap as wavesurfer's, one step earlier. */
  const [ready, setReady] = useState(false)
  const [initError, setInitError] = useState<string | null>(null)

  useEffect(() => {
    const zoomContainer = zoomRef.current
    if (!zoomContainer || !peaks) return

    let disposed = false
    let instance: PeaksInstance | null = null
    let raf = 0
    let adapterUnsub: (() => void) | null = null
    let rangeUnsub: (() => void) | null = null
    let warnedZoom = false

    const duration = bounds.t1 - bounds.t0
    const samplesPerPixel = Math.max(1, Math.round(peaks.secondsPerColumn * 16_000))

    /**
     * The store, presented as a player.
     *
     * peaks.js never learns that there is no media behind this — it asks for a
     * current time and gets the shared playhead. `play`/`pause` are deliberately
     * inert: the page's transport owns playback so that no library gets a nicer
     * one than another, exactly as `PlayheadReadout` is kept outside the map
     * adapters on `/track`.
     */
    const adapter: PlayerAdapter = {
      init: async (eventEmitter) => {
        // peaks.js will not render a playhead until it has been told the media
        // can play. Without this the view comes up with no cursor at all.
        eventEmitter.emit('player.canplay')
        const unsub = playheadStore.subscribe(() => {
          eventEmitter.emit('player.timeupdate', playheadStore.get())
        })
        adapterUnsub = unsub
      },
      destroy: () => {
        adapterUnsub?.()
        adapterUnsub = null
      },
      play: async () => {},
      pause: () => {},
      isPlaying: () => false,
      isSeeking: () => false,
      getCurrentTime: () => playheadStore.get(),
      getDuration: () => duration,
      seek: (time) => publishPlayhead(panelId, time),
    }

    const options = {
      zoomview: {
        container: zoomContainer,
        waveformColor: WAVE_COLOR.wave,
        playedWaveformColor: WAVE_COLOR.progress,
        playheadColor: WAVE_COLOR.cursor,
        axisGridlineColor: WAVE_COLOR.grid,
        axisLabelColor: WAVE_COLOR.axis,
        // The harness owns the wheel — see `src/charts/gestures.ts`.
        wheelMode: 'none' as const,
        autoScroll: false,
      },
      ...(showOverview && overviewRef.current
        ? {
            overview: {
              container: overviewRef.current,
              waveformColor: WAVE_COLOR.overviewWave,
              playedWaveformColor: WAVE_COLOR.progress,
              playheadColor: WAVE_COLOR.cursor,
              highlightColor: WAVE_COLOR.progress,
            },
          }
        : {}),
      waveformData: { arraybuffer: toWaveformArrayBuffer(peaks, 16_000) },
      // The mode switch. In `media` mode peaks.js drives itself off the shared
      // element; in `store` mode it drives itself off the adapter above.
      ...(mode === 'media' && media ? { mediaElement: media } : { player: adapter }),
      keyboard: false,
      showAxisLabels: true,
      /**
       * The zoom ladder, derived from the data rather than defaulted.
       *
       * peaks.js's own default ladder starts at 512 samples per pixel, and
       * `WaveformData.resample` throws rather than clamps when asked for a finer
       * scale than the data holds. At the 10 columns/s rung this data is 1600
       * samples per pixel, so **`Peaks.init` fails outright** with
       * `Zoom level 512 too low, minimum: 1600` before a single pixel is drawn.
       *
       * That is the "one resolution, downsample only" constraint showing up at
       * construction rather than at zoom time, and it is why the ladder has to
       * start exactly where the generated data does.
       */
      zoomLevels: [1, 2, 4, 8, 16, 32].map((m) => samplesPerPixel * m),
      // Explicit rather than defaulted. peaks.js keeps one fully resampled
      // WaveformData per zoom level ever visited, so memory grows with how many
      // distinct zooms the user has passed through — which a scripted flight
      // walks a lot of. Left on because turning it off trades that for a
      // resample on every zoom, and the cache is the behaviour a real user gets.
      waveformCache: true,
    } as unknown as PeaksOptions

    /**
     * peaks.js will not initialise against a media element that has not loaded,
     * and it does not time out — it waits for `loadedmetadata` and, if that
     * event has already fired or never will, waits forever. No error, no
     * callback, two empty containers.
     *
     * Measured against wavesurfer on the identical element: wavesurfer rendered
     * regardless, because its duration falls back to the decoded peaks. So this
     * is a difference between the two libraries rather than a property of the
     * page — and on a slow connection it is the difference between a waveform
     * and a blank box.
     *
     * So the media path waits for `readyState >= HAVE_METADATA` itself, with a
     * bound, and says so when the wait fails.
     */
    const HAVE_METADATA = 1
    const READY_TIMEOUT_MS = 8000

    const whenMediaReady = (): Promise<boolean> => {
      if (mode !== 'media' || !media) return Promise.resolve(true)
      if (media.readyState >= HAVE_METADATA) return Promise.resolve(true)
      return new Promise((resolve) => {
        const done = (ok: boolean) => {
          media.removeEventListener('loadedmetadata', onLoaded)
          media.removeEventListener('error', onError)
          clearTimeout(timer)
          resolve(ok)
        }
        const onLoaded = () => done(true)
        const onError = () => done(false)
        media.addEventListener('loadedmetadata', onLoaded)
        media.addEventListener('error', onError)
        const timer = setTimeout(() => done(false), READY_TIMEOUT_MS)
        media.load()
      })
    }

    void whenMediaReady().then((ok) => {
      if (disposed) return
      if (!ok) {
        setInitError(
          'the shared <audio> element did not report metadata within 8 s, and peaks.js waits for it indefinitely. wavesurfer renders the same peaks on the same element regardless.',
        )
        return
      }
      init()
    })

    function init() {
    Peaks.init(options, (err, created) => {
      if (disposed) return
      // Error first, and *before* the `!created` guard. Checking `created`
      // first swallows the error entirely, because a failed init passes an
      // error and no instance — which leaves two empty containers, no console
      // output, and nothing to go on.
      if (err) {
        console.error('[peaks.js] init failed:', err.message, err)
        setInitError(err.message)
        return
      }
      if (!created) {
        console.error('[peaks.js] init returned no instance and no error')
        return
      }
      instance = created
      instanceRef.current = created
      setReady(true)

      created.on('player.seeked', (time: number) => {
        publishPlayhead(panelId, time)
      })

      let dirty = true
      const unsub = rangeStore.subscribe(() => {
        dirty = true
      })

      const loop = () => {
        if (dirty && isAudioActive(panelId)) {
          dirty = false
          const view = created.views.getView('zoomview')
          if (view) {
            const { t0, t1 } = rangeStore.get()
            try {
              view.setZoom({ seconds: Math.max(0.05, t1 - t0) })
              view.setStartTime(t0)
            } catch (zoomError) {
              // `WaveformData.resample` throws rather than clamping when asked
              // for a finer scale than the data holds. `clampSpan` in the store
              // is what should keep us off this line; if it fires anyway the
              // floor and the generated resolution have drifted apart, and a
              // silent catch would hide that.
              if (!warnedZoom) {
                warnedZoom = true
                console.warn('[peaks.js] zoom below the generated resolution', zoomError)
              }
            }
          }
        }
        raf = requestAnimationFrame(loop)
      }
      raf = requestAnimationFrame(loop)

      rangeUnsub = unsub
    })
    }

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      rangeUnsub?.()
      adapterUnsub?.()
      setReady(false)
      instanceRef.current = null
      instance?.destroy()
    }
  }, [panelId, peaks, bounds, mode, media, showOverview])

  /** Segments, rebuilt when the annotation set changes — separate from init so
   *  the density control measures the segment API rather than construction. */
  useEffect(() => {
    const instance = instanceRef.current
    if (!instance || !ready) return

    instance.segments.removeAll()
    if (!showAnnotations) return

    // `add` takes an array, which matters at density 576: 575 individual calls
    // each trigger their own redraw.
    instance.segments.add(
      annotations.map((a, i) => ({
        id: `ann-${i}`,
        startTime: a.t0,
        // peaks.js has no zero-width segment, so a boundary line is drawn as a
        // very short one. Points exist for exactly this, but mixing the two
        // would give the same annotation set two different visual weights.
        endTime: a.kind === 'band' ? (a.t1 ?? a.t0) : a.t0 + 0.05,
        color: a.kind === 'band' ? WAVE_COLOR.segmentBand : WAVE_COLOR.segmentLine,
        editable: false,
        overlay: true,
      })),
    )
  }, [annotations, showAnnotations, ready])

  useEffect(() => {
    const el = zoomRef.current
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
    <div style={{ width }}>
      {initError && (
        <div style={{ color: '#cf1322', fontSize: 12, marginBottom: 6 }}>peaks.js failed to initialise: {initError}</div>
      )}
      {showOverview && <div ref={overviewRef} style={{ width, height: OVERVIEW_HEIGHT, marginBottom: 6 }} />}
      <div ref={zoomRef} style={{ width, height, touchAction: 'none' }} />
    </div>
  )
}

import { useEffect, useState } from 'react'
import { createStore } from '../lib/store'
import { exposeForDebugging } from '../lib/devtools'
import type { TrackBuffer } from './nmea'
import type { TrackSegment } from './track'
import type { TimeRange } from './types'
import type { TrackMeta, TrackPayload, TrackSpec, TrackWorkerRequest, TrackWorkerResponse } from './worker/trackProtocol'

/** Level of detail actually handed to a panel. */
export type TrackLod = 'full' | 'simplified'

export interface TrackVariant {
  track: TrackBuffer
  segments: TrackSegment[]
}

export interface LoadedTrack {
  /** Every fix. The honest stress test. */
  full: TrackVariant
  /** Geometrically simplified. The production answer. */
  simplified: TrackVariant
  /** Reduced hard enough for a canvas renderer to survive a zoom. */
  leaflet: TrackVariant
  bounds: TimeRange
  dropouts: TimeRange[]
  meta: TrackMeta
}

/**
 * The track every panel draws.
 *
 * Published through a store rather than returned as state for the same reason
 * `windowStore` is: panels must be individually pausable during a benchmark.
 */
export const trackStore = createStore<LoadedTrack | null>(null)

exposeForDebugging('trackStore', trackStore)

export function variantFor(track: LoadedTrack, lod: TrackLod): TrackVariant {
  return lod === 'full' ? track.full : track.simplified
}

function toVariant(p: TrackPayload): TrackVariant {
  return {
    track: { time: p.time, lat: p.lat, lon: p.lon, speed: p.speed, course: p.course, alt: p.alt },
    segments: p.segments,
  }
}

export interface UseTrackDataResult {
  meta: TrackMeta | null
  error: string | null
  initialising: boolean
}

/**
 * Client for the track worker.
 *
 * Much simpler than `useDataWindow`, and deliberately so. A map holds the whole
 * track — panning and zooming do not refetch — so there is no query round-trip,
 * no coalescing and no stale-response dropping. The worker answers once and the
 * arrays live on the main thread for the rest of the session.
 *
 * What that buys is that the map panels differ only in how they *render*. On
 * the chart page the interesting failure was in the fetch loop; here it is
 * entirely in the GPU upload and the projection.
 */
export function useTrackData(spec: TrackSpec, seedUrl: string): UseTrackDataResult {
  const [meta, setMeta] = useState<TrackMeta | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [initialising, setInitialising] = useState(true)

  // One worker per spec. Changing rate or duration rebuilds everything, so the
  // old worker and its buffers are thrown away outright.
  useEffect(() => {
    setMeta(null)
    setError(null)
    setInitialising(true)
    trackStore.set(null)

    const worker = new Worker(new URL('./worker/trackWorker.ts', import.meta.url), { type: 'module' })

    worker.onmessage = (event: MessageEvent<TrackWorkerResponse>) => {
      const msg = event.data
      if (msg.type === 'error') {
        setError(msg.message)
        setInitialising(false)
        return
      }

      trackStore.set({
        full: toVariant(msg.full),
        simplified: toVariant(msg.simplified),
        leaflet: toVariant(msg.leaflet),
        bounds: msg.meta.range,
        dropouts: msg.dropouts,
        meta: msg.meta,
      })
      setMeta(msg.meta)
      setInitialising(false)
    }

    worker.onerror = (event) => {
      setError(event.message || 'track worker failed')
      setInitialising(false)
    }

    const init: TrackWorkerRequest = { id: 0, type: 'init', spec, seedUrl }
    worker.postMessage(init)

    return () => {
      worker.terminate()
    }
  }, [spec, seedUrl])

  return { meta, error, initialising }
}

/**
 * Message contract for the track worker.
 *
 * Unlike the accelerometer worker, this one answers exactly once. A map holds
 * the whole track — panning does not refetch — so there is no query round-trip
 * to coalesce. Everything the page needs is posted up front and the typed
 * arrays are transferred rather than cloned.
 */

import type { TrackSegment } from '../track'

export interface TrackSpec {
  /** Fixes per second. 1 Hz is what the logger records; higher rates are how
   *  you find where each library falls over. */
  rateHz: number
  durationMs: number
  seed: number
  /** A time gap longer than this starts a new path. */
  maxGapMs: number
  /** Douglas-Peucker tolerance, metres, for the decimated variant. */
  simplifyM: number
  /** Target size for the buffer Leaflet is given. Leaflet reprojects every
   *  vertex on every zoom, so it needs its own reduction stage regardless of
   *  the LOD control — see the Leaflet adapter's notes. */
  leafletTargetPoints: number
}

export interface TrackMeta {
  rateHz: number
  fixCount: number
  simplifiedCount: number
  leafletCount: number
  segmentCount: number
  dropoutCount: number
  range: { t0: number; t1: number }
  bbox: { minLon: number; minLat: number; maxLon: number; maxLat: number }
  spanMetres: { x: number; y: number }
  bytes: number
  buildMs: number
  seededFromRealTrace: boolean
  /** Diagnostics from the NMEA parse. Surfaced because "27% of fixes had no
   *  course field" is the sort of thing you want to see, not infer. */
  parse: {
    lines: number
    badChecksum: number
    malformed: number
    voidFixes: number
    carriedCourse: number
    fixes: number
  } | null
}

/** A track's arrays, flattened for structured-clone transfer. */
export interface TrackPayload {
  time: Float64Array
  lat: Float64Array
  lon: Float64Array
  speed: Float32Array
  course: Float32Array
  alt: Float32Array
  segments: TrackSegment[]
}

export type TrackWorkerRequest = { id: number; type: 'init'; spec: TrackSpec; seedUrl: string }

export type TrackWorkerResponse =
  | {
      id: number
      type: 'ready'
      meta: TrackMeta
      /** Every fix, at full rate. */
      full: TrackPayload
      /** Geometrically simplified — the production answer. */
      simplified: TrackPayload
      /** Reduced hard enough for a canvas renderer to survive. */
      leaflet: TrackPayload
      dropouts: { t0: number; t1: number }[]
    }
  | { id: number; type: 'error'; message: string }

/** The typed arrays inside a payload, for the transfer list. */
export function payloadTransferables(p: TrackPayload): Transferable[] {
  return [p.time.buffer, p.lat.buffer, p.lon.buffer, p.speed.buffer, p.course.buffer, p.alt.buffer]
}

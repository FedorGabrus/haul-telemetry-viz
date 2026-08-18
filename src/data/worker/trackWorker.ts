/// <reference lib="webworker" />

import { parseNmea, type ParseStats, type TrackBuffer } from '../nmea'
import { SESSION_START_MS } from '../session'
import { synthesiseTrack } from '../synthTrack'
import { bboxOf, bboxSpanMetres, simplifyTrack, splitOnGaps, type TrackSegment } from '../track'
import {
  payloadTransferables,
  type TrackPayload,
  type TrackWorkerRequest,
  type TrackWorkerResponse,
} from './trackProtocol'

/** Builds the whole track once and posts it.
 *
 *  Nothing here touches the DOM or any map library — the point is that all five
 *  panels are fed from one identical source, exactly as `dataWorker.ts` does
 *  for the charts. */

async function loadSeedTrack(url: string): Promise<{ track: TrackBuffer; stats: ParseStats } | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const parsed = parseNmea(await res.text())
    if (parsed.track.time.length < 8) return null
    return parsed
  } catch {
    // Seed traces live in data/ and are copied to public/data/. Not fatal if
    // they are missing: the generator falls back to a synthetic haul road.
    return null
  }
}

function post(msg: TrackWorkerResponse, transfer?: Transferable[]) {
  self.postMessage(msg, { transfer: transfer ?? [] })
}

/**
 * Compact to exactly-sized arrays.
 *
 * The generator hands back `subarray` views over buffers sized for the
 * worst case (no dropouts). Transferring a view moves its whole underlying
 * ArrayBuffer, so posting the views as-is would ship the slack too — several MB
 * of never-read tail on a 2-day session.
 */
function toPayload(track: TrackBuffer, segments: TrackSegment[]): TrackPayload {
  const exact = (a: Float64Array | Float32Array) =>
    a.byteOffset === 0 && a.length === a.buffer.byteLength / a.BYTES_PER_ELEMENT ? a : a.slice()
  return {
    time: exact(track.time) as Float64Array,
    lat: exact(track.lat) as Float64Array,
    lon: exact(track.lon) as Float64Array,
    speed: exact(track.speed) as Float32Array,
    course: exact(track.course) as Float32Array,
    alt: exact(track.alt) as Float32Array,
    segments,
  }
}

function payloadBytes(p: TrackPayload): number {
  return (
    p.time.byteLength +
    p.lat.byteLength +
    p.lon.byteLength +
    p.speed.byteLength +
    p.course.byteLength +
    p.alt.byteLength
  )
}

/**
 * Reduce until the point count fits a budget.
 *
 * Leaflet needs this: `Polyline._projectLatlngs` allocates a `Point` per vertex
 * on every zoom, *before* clipping and simplification, so its own
 * `smoothFactor` cannot help. Doubling the tolerance until the budget is met is
 * crude but converges in a handful of passes and keeps the shape.
 */
function reduceToBudget(
  track: TrackBuffer,
  segments: TrackSegment[],
  targetPoints: number,
  startToleranceM: number,
): { track: TrackBuffer; segments: TrackSegment[] } {
  // The first pass runs unconditionally, even when the track already fits.
  // simplifyTrack always allocates, and this variant must not alias the full
  // one: both are posted in the same message, and transferring the same
  // ArrayBuffer twice is a DataCloneError.
  let tolerance = startToleranceM
  let result = simplifyTrack(track, segments, tolerance)
  for (let pass = 1; pass < 12 && result.track.time.length > targetPoints; pass++) {
    tolerance *= 2
    result = simplifyTrack(track, segments, tolerance)
  }
  return result
}

async function handleInit(req: Extract<TrackWorkerRequest, { type: 'init' }>) {
  const startedAt = performance.now()
  const { spec } = req

  const seed = await loadSeedTrack(req.seedUrl)
  const dtMs = 1000 / spec.rateHz

  const { track, dropouts } = synthesiseTrack({
    startMs: SESSION_START_MS,
    durationMs: spec.durationMs,
    dtMs,
    seed: spec.seed,
    texture: seed?.track,
  })

  const segments = splitOnGaps(track.time, spec.maxGapMs)
  const simplified = simplifyTrack(track, segments, spec.simplifyM)
  const leaflet = reduceToBudget(track, segments, spec.leafletTargetPoints, spec.simplifyM * 2)

  const full = toPayload(track, segments)
  const simple = toPayload(simplified.track, simplified.segments)
  const light = toPayload(leaflet.track, leaflet.segments)

  const n = track.time.length
  const bbox = bboxOf(track)

  post(
    {
      id: req.id,
      type: 'ready',
      full,
      simplified: simple,
      leaflet: light,
      dropouts,
      meta: {
        rateHz: spec.rateHz,
        fixCount: n,
        simplifiedCount: simplified.track.time.length,
        leafletCount: leaflet.track.time.length,
        segmentCount: segments.length,
        dropoutCount: dropouts.length,
        range: { t0: track.time[0], t1: track.time[n - 1] },
        bbox,
        spanMetres: bboxSpanMetres(bbox),
        bytes: payloadBytes(full) + payloadBytes(simple) + payloadBytes(light),
        buildMs: performance.now() - startedAt,
        seededFromRealTrace: seed !== null,
        parse: seed?.stats ?? null,
      },
    },
    [...payloadTransferables(full), ...payloadTransferables(simple), ...payloadTransferables(light)],
  )
}

self.onmessage = (event: MessageEvent<TrackWorkerRequest>) => {
  const req = event.data
  try {
    void handleInit(req).catch((err: unknown) => {
      post({ id: req.id, type: 'error', message: String(err) })
    })
  } catch (err: unknown) {
    post({ id: req.id, type: 'error', message: String(err) })
  }
}

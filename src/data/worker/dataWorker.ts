/// <reference lib="webworker" />

import { medianDeltaMs, parseAccelCsv } from '../csv'
import { buildPyramid, queryPyramid, type Pyramid } from '../pyramid'
import { SESSION_START_MS } from '../session'
import { synthesise } from '../synth'
import type { SampleBuffer, TimeRange } from '../types'
import type { WorkerRequest, WorkerResponse } from './protocol'

/** Owns the long buffer and its pyramid, and answers window queries.
 *
 *  Nothing here touches the DOM or any chart library — the whole point is that
 *  all five panels are fed from one identical source. */

let pyramid: Pyramid | null = null
let clockGaps: TimeRange[] = []

/** The real session, used as texture for the synthetic trace. Fetched once. */
async function loadSeedTrace(url: string): Promise<{ buffer: SampleBuffer; dtMs: number } | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const parsed = parseAccelCsv(await res.text())
    if (parsed.time.length < 32) return null
    return { buffer: parsed, dtMs: medianDeltaMs(parsed.time) }
  } catch {
    // Seed traces live in data/ and are copied to public/data/. Not fatal if
    // they are missing: the generator falls back to synthetic texture.
    return null
  }
}

function post(msg: WorkerResponse, transfer?: Transferable[]) {
  self.postMessage(msg, { transfer: transfer ?? [] })
}

async function handleInit(req: Extract<WorkerRequest, { type: 'init' }>) {
  const startedAt = performance.now()

  const seed = await loadSeedTrace(req.seedCsvUrl)
  const dtMs = 1000 / req.spec.rateHz

  // Anchor the synthetic timeline to the real session's start so the real
  // anchors and the real SystemFallback prefix land on the same clock.
  const startMs = seed ? seed.buffer.time[0] : SESSION_START_MS

  const result = synthesise({
    startMs,
    durationMs: req.spec.durationMs,
    dtMs,
    seed: req.spec.seed,
    texture: seed?.buffer,
  })

  clockGaps = result.clockGaps
  pyramid = buildPyramid(result.buffer)

  const time = result.buffer.time
  post({
    id: req.id,
    type: 'ready',
    clockGaps,
    meta: {
      rateHz: req.spec.rateHz,
      dtMs,
      sampleCount: time.length,
      range: { t0: time[0], t1: time[time.length - 1] },
      bytes: pyramid.bytes,
      pyramidLevels: pyramid.levels.length,
      buildMs: performance.now() - startedAt,
      seededFromRealTrace: seed !== null,
    },
  })
}

function handleQuery(req: Extract<WorkerRequest, { type: 'query' }>) {
  if (!pyramid) {
    post({ id: req.id, type: 'error', message: 'query before init' })
    return
  }

  const startedAt = performance.now()
  const { window, sourceCount, level } = queryPyramid(
    pyramid,
    req.t0,
    req.t1,
    req.targetPoints,
    req.mode,
  )
  const buildMs = performance.now() - startedAt

  // Transfer rather than copy: at 4k points per axis this is small, but the
  // habit matters and it keeps the main thread from doing a structured clone.
  post(
    {
      id: req.id,
      type: 'window',
      range: { t0: req.t0, t1: req.t1 },
      time: window.time,
      x: window.x,
      y: window.y,
      z: window.z,
      sourceCount,
      level,
      buildMs,
    },
    [window.time.buffer, window.x.buffer, window.y.buffer, window.z.buffer],
  )
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data
  try {
    if (req.type === 'init') {
      void handleInit(req).catch((err: unknown) => {
        post({ id: req.id, type: 'error', message: String(err) })
      })
    } else {
      handleQuery(req)
    }
  } catch (err: unknown) {
    post({ id: req.id, type: 'error', message: String(err) })
  }
}

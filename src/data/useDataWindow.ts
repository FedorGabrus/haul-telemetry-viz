import { useCallback, useEffect, useRef, useState } from 'react'
import { createStore } from '../lib/store'
import { exposeForDebugging } from '../lib/devtools'
import { rangeStore, staleStore } from '../sync/cursorStore'
import type { DatasetMeta, DecimationMode, SampleBuffer, TimeRange } from './types'
import type { DatasetSpec, WorkerRequest, WorkerResponse } from './worker/protocol'

/** The window every panel draws. Published through a store rather than returned
 *  as state so that panels can be individually paused during a benchmark. */
export interface LoadedWindow {
  buffer: SampleBuffer
  /** The range this data actually covers — not necessarily where the user is. */
  range: TimeRange
  sourceCount: number
  level: number
  buildMs: number
  seq: number
}

export const windowStore = createStore<LoadedWindow | null>(null)

exposeForDebugging('windowStore', windowStore)

export interface UseDataWindowParams {
  spec: DatasetSpec
  targetPoints: number
  mode: DecimationMode
  /** Simulated fetch latency in ms. Without it every library scores identically:
   *  a synchronous data swap has no refetch to be smooth during. */
  latencyMs: number
  seedCsvUrl: string
}

export interface UseDataWindowResult {
  meta: DatasetMeta | null
  clockGaps: TimeRange[]
  error: string | null
  initialising: boolean
  /** Ask for a window. Stable identity, safe to call from a rAF loop. */
  request: (t0: number, t1: number) => void
}

/**
 * Client for the data worker.
 *
 * Three behaviours here are what make "zoom/pan smoothness while refetching" a
 * real question rather than a formality:
 *
 *  1. **Coalescing.** A benchmark flight calls `request` every frame — about 60
 *     times a second, which no real interaction does. At most one query is in
 *     flight; further requests collapse into a single pending slot that is
 *     re-issued when the current one lands. This is a property of the harness,
 *     identical for all five libraries, so the numbers compare renderers rather
 *     than accidental queue depth.
 *  2. **Stale-response dropping.** Responses whose id is not the newest issued
 *     id are discarded. Without this, a slow response can land after a fast one
 *     and the chart visibly jumps backwards.
 *  3. **Keep painting the old window.** New data never blanks the chart; the
 *     previous window stays up with `staleStore` set, and adapters dim it by a
 *     shared constant.
 */
export function useDataWindow(params: UseDataWindowParams): UseDataWindowResult {
  const { spec, targetPoints, mode, latencyMs, seedCsvUrl } = params

  const [meta, setMeta] = useState<DatasetMeta | null>(null)
  const [clockGaps, setClockGaps] = useState<TimeRange[]>([])
  const [error, setError] = useState<string | null>(null)
  const [initialising, setInitialising] = useState(true)

  const workerRef = useRef<Worker | null>(null)
  const seqRef = useRef(0)
  const inFlightRef = useRef<number | null>(null)
  const pendingRef = useRef<TimeRange | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Read at request time so `request` can stay referentially stable.
  const liveRef = useRef({ targetPoints, mode, latencyMs })
  liveRef.current = { targetPoints, mode, latencyMs }

  const issue = useCallback((range: TimeRange) => {
    const worker = workerRef.current
    if (!worker) return
    const id = ++seqRef.current
    inFlightRef.current = id
    const { targetPoints: tp, mode: m } = liveRef.current
    const msg: WorkerRequest = { id, type: 'query', t0: range.t0, t1: range.t1, targetPoints: tp, mode: m }
    worker.postMessage(msg)
  }, [])

  const request = useCallback(
    (t0: number, t1: number) => {
      if (!(Number.isFinite(t0) && Number.isFinite(t1)) || t1 <= t0) return
      const next = { t0, t1 }
      rangeStore.set(next)

      const current = windowStore.get()
      if (!current || current.range.t0 !== t0 || current.range.t1 !== t1) staleStore.set(true)

      if (inFlightRef.current !== null) {
        pendingRef.current = next // Collapses; only the newest survives.
        return
      }
      issue(next)
    },
    [issue],
  )

  // One worker per dataset spec. Changing rate or duration rebuilds everything,
  // so the old worker (and its several hundred MB) is thrown away outright.
  useEffect(() => {
    setMeta(null)
    setError(null)
    setInitialising(true)
    windowStore.set(null)
    staleStore.set(false)
    seqRef.current = 0
    inFlightRef.current = null
    pendingRef.current = null

    const worker = new Worker(new URL('./worker/dataWorker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data

      if (msg.type === 'error') {
        setError(msg.message)
        setInitialising(false)
        return
      }

      if (msg.type === 'ready') {
        setMeta(msg.meta)
        setClockGaps(msg.clockGaps)
        setInitialising(false)
        return
      }

      // Drop superseded responses. The id check has to come before the latency
      // delay, otherwise a stale response could still be published late.
      if (msg.id !== inFlightRef.current) return

      const deliver = () => {
        windowStore.set({
          buffer: { time: msg.time, x: msg.x, y: msg.y, z: msg.z },
          range: msg.range,
          sourceCount: msg.sourceCount,
          level: msg.level,
          buildMs: msg.buildMs,
          seq: msg.id,
        })

        const view = rangeStore.get()
        staleStore.set(msg.range.t0 !== view.t0 || msg.range.t1 !== view.t1)

        inFlightRef.current = null
        const pending = pendingRef.current
        if (pending) {
          pendingRef.current = null
          issue(pending)
        }
      }

      const { latencyMs: delay } = liveRef.current
      if (delay > 0) {
        timerRef.current = setTimeout(deliver, delay)
      } else {
        deliver()
      }
    }

    const init: WorkerRequest = { id: 0, type: 'init', spec, seedCsvUrl }
    worker.postMessage(init)

    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      worker.terminate()
      workerRef.current = null
    }
  }, [spec, seedCsvUrl, issue])

  // Re-query when the reduction parameters change but the range does not.
  useEffect(() => {
    if (!meta) return
    const view = rangeStore.get()
    if (view.t1 > view.t0) request(view.t0, view.t1)
  }, [targetPoints, mode, meta, request])

  return { meta, clockGaps, error, initialising, request }
}

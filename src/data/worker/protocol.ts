import type { DatasetMeta, DecimationMode, TimeRange } from '../types'

/** Messages exchanged with the data worker.
 *
 *  The worker exists so that building and querying a multi-day buffer never
 *  blocks the main thread. If it did, every library would inherit the same
 *  stall and the comparison would measure our pipeline instead of their
 *  renderers.
 */

export interface DatasetSpec {
  rateHz: number
  durationMs: number
  seed: number
}

export type WorkerRequest =
  | { id: number; type: 'init'; spec: DatasetSpec; seedCsvUrl: string }
  | {
      id: number
      type: 'query'
      t0: number
      t1: number
      targetPoints: number
      mode: DecimationMode
    }

export type WorkerResponse =
  | { id: number; type: 'ready'; meta: DatasetMeta; clockGaps: TimeRange[] }
  | {
      id: number
      type: 'window'
      range: TimeRange
      time: Float64Array
      x: Float32Array
      y: Float32Array
      z: Float32Array
      /** Points the decimator actually examined at the chosen pyramid level. */
      sourceCount: number
      /** Which pyramid level served this query; 0 is raw. */
      level: number
      /** Worker-side time to build the window, excluding transfer. */
      buildMs: number
    }
  | { id: number; type: 'error'; message: string }

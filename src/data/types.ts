/** Shared vocabulary for the data pipeline. No React, no chart libraries — this
 *  module is imported by the worker too, so it must stay DOM-free. */

/** A contiguous run of accelerometer samples held as parallel typed arrays.
 *  Struct-of-arrays rather than array-of-objects: at 1.5M samples the object
 *  overhead alone would be several hundred MB. */
export interface SampleBuffer {
  /** Unix ms. Float64 because Float32 cannot represent ms precision past 2^24. */
  time: Float64Array
  x: Float32Array
  y: Float32Array
  z: Float32Array
}

export interface TimeRange {
  t0: number
  t1: number
}

export type AnnotationKind = 'line' | 'band'

export interface Annotation {
  kind: AnnotationKind
  t0: number
  /** Band only. Undefined for lines. */
  t1?: number
  label: string
  color: string
}

/** How a window of raw samples is reduced to the ~2-4k points a chart draws. */
export type DecimationMode = 'minmax' | 'lttb'

export interface DatasetMeta {
  rateHz: number
  /** Nominal ms between samples. The synthetic grid is uniform. */
  dtMs: number
  sampleCount: number
  range: TimeRange
  /** Bytes held by the worker for samples + pyramid. Surfaced in the UI because
   *  "does this even fit in a tab" is one of the questions being answered. */
  bytes: number
  /** Levels in the min/max pyramid, coarsest last. */
  pyramidLevels: number
  buildMs: number
  /** False when public/data was missing and the seed trace could not be loaded. */
  seededFromRealTrace: boolean
}

/** Wire format between `useAudioData` and `audioWorker`.
 *
 *  Like the track worker and unlike the chart one, this answers exactly once:
 *  the peaks for a whole session are built up front and then live on the main
 *  thread. There is no windowed query, because a waveform panel holds the whole
 *  recording — zooming does not refetch.
 *
 *  What it does *not* do is decode. `decodeAudioData` is a main-thread
 *  `BaseAudioContext` method and there is no `AudioContext` in a worker, so the
 *  page decodes and hands over the resulting `Float32Array`. The expensive part
 *  — walking 4.8 M samples into a pyramid and then tiling it to 48 h — is what
 *  moves off the main thread, and it is the part that would otherwise block
 *  first paint for a second or more.
 */

import type { TimeRange } from '../types'

/** Columns of peaks per second of audio. The resolution ladder. */
export const PEAK_RESOLUTIONS = [1, 10, 100] as const
export type PeakResolution = (typeof PEAK_RESOLUTIONS)[number]

export interface AudioSpec {
  /** Session length. 300 s means "the real segment, once, unmodified". */
  durationMs: number
  startMs: number
  seed: number
  resolution: PeakResolution
}

export interface AudioMeta {
  /** Columns in the tiled buffer actually handed to the panels. */
  columns: number
  secondsPerColumn: number
  /** Extent of the session, epoch ms. */
  range: TimeRange
  /** Length of the underlying real segment, seconds. The transport folds the
   *  session playhead back onto this. */
  segmentSec: number
  sampleRate: number
  /** Bytes held for the pyramid plus the tiled buffer. "Does this fit in a tab"
   *  is one of the questions being answered. */
  bytes: number
  buildMs: number
  /** False when the Opus could not be fetched or decoded and the peaks are
   *  synthetic. Surfaced in the control bar — a silent fallback here would be
   *  the same class of bug as a map that renders an empty style. */
  seededFromRealAudio: boolean
  /** Why the real audio was not used, when it was not. */
  fallbackReason: string | null
  /** Display gain applied to every peak, from the recording's own maximum. Shown
   *  because a normalised waveform that does not say so is a waveform whose
   *  amplitude means nothing. */
  normalisedBy: number
  /** Whether the haul duty cycle was laid over the tiles. False for the real
   *  single-segment preset. */
  dutyCycle: boolean
}

export interface AudioInitRequest {
  type: 'init'
  spec: AudioSpec
  /** Decoded mono PCM, transferred. Null when decoding failed. */
  samples: Float32Array | null
  sampleRate: number
  fallbackReason: string | null
}

export type AudioWorkerRequest = AudioInitRequest

export interface AudioReadyResponse {
  type: 'ready'
  /** Interleaved min,max pairs over the whole session. */
  peaks: Int16Array
  columns: number
  secondsPerColumn: number
  meta: AudioMeta
}

export interface AudioErrorResponse {
  type: 'error'
  message: string
}

export type AudioWorkerResponse = AudioReadyResponse | AudioErrorResponse

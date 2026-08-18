/**
 * Builds the peaks the audio shootout draws.
 *
 * Off the main thread for the reason `protocol.ts` gives: at the top of the
 * resolution ladder the tiled buffer is 17.3 M columns — 69 MB of `Int16Array`
 * written one column at a time — and doing that on the main thread would stall
 * first paint long enough to look like a hang.
 *
 * Decoding stays on the page (see `audioProtocol.ts`); this receives PCM.
 */

import { buildPyramid, tilePeaks, type PeakLevel } from '../../audio/peaks'
import { mulberry32 } from '../session'
import type { AudioMeta, AudioWorkerRequest, AudioWorkerResponse } from './audioProtocol'

/**
 * Stand-in peaks for when there is no audio on disk.
 *
 * Both existing shootouts do this — `dataWorker.ts` falls back to noise when the
 * seed CSV is missing, and the page says so. A waveform view that silently
 * rendered a flat line would be indistinguishable from a decode that failed, and
 * the README already records what that class of bug costs.
 *
 * Shaped rather than random: an engine drone with impacts on top, so the
 * fallback still looks like a cab recording rather than a noise floor.
 */
function synthesiseSegment(sampleRate: number, seconds: number, seed: number): Float32Array {
  const n = Math.floor(sampleRate * seconds)
  const out = new Float32Array(n)
  const rand = mulberry32(seed)
  let drone = 0

  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    // A one-pole low-pass over white noise reads as engine rumble; a bare sine
    // reads as a test tone, which would make the fallback look like a bug.
    drone = drone * 0.995 + (rand() * 2 - 1) * 0.005
    const engine = drone * 6 + Math.sin(2 * Math.PI * 42 * t) * 0.04
    // One impact every ~9 s, decaying over 400 ms.
    const sinceImpact = t % 9
    const impact = sinceImpact < 0.4 ? Math.exp(-sinceImpact * 12) * (rand() * 2 - 1) * 0.7 : 0
    out[i] = Math.max(-1, Math.min(1, engine + impact))
  }

  return out
}

self.onmessage = (event: MessageEvent<AudioWorkerRequest>) => {
  const msg = event.data
  if (msg.type !== 'init') return

  try {
    const startedAt = performance.now()
    const { spec } = msg
    const sampleRate = msg.sampleRate

    const seededFromRealAudio = msg.samples !== null && msg.samples.length > 0
    const samples = seededFromRealAudio
      ? (msg.samples as Float32Array)
      : synthesiseSegment(sampleRate, 300, spec.seed)

    const samplesPerColumn = Math.max(1, Math.round(sampleRate / spec.resolution))
    const pyramid = buildPyramid(samples, sampleRate, samplesPerColumn)
    const base: PeakLevel = pyramid.levels[0]

    /**
     * Is this session actually being tiled?
     *
     * The shortest preset is the real segment itself, played once. Anything
     * longer is synthetic scale built out of that segment, and only the
     * synthetic case gets the haul duty cycle laid over it — see `dutyCycle` in
     * `tilePeaks` for why applying it to the real one silently flattens the
     * whole recording.
     */
    const segmentMs = pyramid.durationSec * 1000
    const dutyCycle = spec.durationMs > segmentMs * 1.05

    const tiled = tilePeaks({
      level: base,
      sampleRate,
      durationMs: spec.durationMs,
      seed: spec.seed,
      // One constant for the whole recording. A cab mic runs well below full
      // scale, and at true amplitude every panel draws a flat line.
      normalise: pyramid.peak > 0 ? 1 / pyramid.peak : 1,
      dutyCycle,
    })

    const meta: AudioMeta = {
      columns: tiled.columns,
      secondsPerColumn: tiled.secondsPerColumn,
      range: { t0: spec.startMs, t1: spec.startMs + tiled.durationSec * 1000 },
      segmentSec: pyramid.durationSec,
      sampleRate,
      bytes: pyramid.bytes + tiled.data.byteLength,
      buildMs: performance.now() - startedAt,
      seededFromRealAudio,
      fallbackReason: seededFromRealAudio ? null : (msg.fallbackReason ?? 'no audio on disk'),
      normalisedBy: pyramid.peak > 0 ? 1 / pyramid.peak : 1,
      dutyCycle,
    }

    const response: AudioWorkerResponse = {
      type: 'ready',
      peaks: tiled.data,
      columns: tiled.columns,
      secondsPerColumn: tiled.secondsPerColumn,
      meta,
    }

    // Transferred, not copied: at 100 columns/s over 48 h this is 69 MB, and a
    // structured clone of that is a visible stall on both threads.
    self.postMessage(response, [tiled.data.buffer])
  } catch (error) {
    const response: AudioWorkerResponse = {
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    }
    self.postMessage(response)
  }
}

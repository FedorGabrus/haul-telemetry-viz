import { useEffect, useState } from 'react'
import { createStore } from '../lib/store'
import { exposeForDebugging } from '../lib/devtools'
import type { TimeRange } from './types'
import type { AudioMeta, AudioSpec, AudioWorkerRequest, AudioWorkerResponse } from './worker/audioProtocol'

/** The peaks every panel draws. Published through a store rather than returned
 *  as state for the same reason `trackStore` is: panels must be individually
 *  pausable during a benchmark. */
export interface LoadedAudio {
  /** Interleaved min,max pairs over the whole session. */
  peaks: Int16Array
  columns: number
  secondsPerColumn: number
  bounds: TimeRange
  meta: AudioMeta
}

export const audioStore = createStore<LoadedAudio | null>(null)

exposeForDebugging('audioStore', audioStore)

export interface UseAudioDataResult {
  meta: AudioMeta | null
  error: string | null
  initialising: boolean
  /** Progress text while the two slow stages run. Decoding five minutes of Opus
   *  and then tiling it to 48 h are both seconds long on a cold load, and a
   *  waveform page that is blank for that long reads as broken. */
  stage: string | null
}

/**
 * Decode the mic segment, then have the worker build and tile its peaks.
 *
 * **Decoding has to happen here, not in the worker.** `decodeAudioData` hangs off
 * `BaseAudioContext` and there is no `AudioContext` in a worker thread. What
 * moves off the main thread is the pyramid build and the tiling, which is the
 * part that scales with session length — decoding is fixed at one 300 s segment
 * however long the synthetic session is.
 *
 * A decode failure is not fatal. Opus-in-Ogg decodes in Chrome and Firefox but
 * Safari's Ogg support is the doubtful one, and a fresh clone may have no audio
 * at all. Either way the worker synthesises a segment, the page keeps working,
 * and `meta.seededFromRealAudio` makes the control bar say so — the same
 * contract `dataWorker.ts` has for a missing seed CSV. Failing silently here
 * would produce a page that looks right and is measuring nothing.
 */
export function useAudioData(spec: AudioSpec, audioUrl: string): UseAudioDataResult {
  const [meta, setMeta] = useState<AudioMeta | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [initialising, setInitialising] = useState(true)
  const [stage, setStage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setMeta(null)
    setError(null)
    setInitialising(true)
    setStage('fetching audio…')
    audioStore.set(null)

    const worker = new Worker(new URL('./worker/audioWorker.ts', import.meta.url), { type: 'module' })

    worker.onmessage = (event: MessageEvent<AudioWorkerResponse>) => {
      if (cancelled) return
      const msg = event.data
      if (msg.type === 'error') {
        setError(msg.message)
        setInitialising(false)
        setStage(null)
        return
      }

      audioStore.set({
        peaks: msg.peaks,
        columns: msg.columns,
        secondsPerColumn: msg.secondsPerColumn,
        bounds: msg.meta.range,
        meta: msg.meta,
      })
      setMeta(msg.meta)
      setInitialising(false)
      setStage(null)
    }

    worker.onerror = (event) => {
      if (cancelled) return
      setError(event.message || 'audio worker failed')
      setInitialising(false)
      setStage(null)
    }

    const run = async () => {
      let samples: Float32Array | null = null
      let sampleRate = 16_000
      let fallbackReason: string | null = null

      try {
        const response = await fetch(audioUrl)
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
        const encoded = await response.arrayBuffer()
        if (cancelled) return

        setStage('decoding Opus…')
        // Not `new AudioContext()` — that one is subject to autoplay policy and
        // starts suspended until a gesture, and a suspended context still
        // decodes but costs an audio device we never use. Offline is the right
        // shape for a decode-only context. Its own sample rate is irrelevant to
        // `decodeAudioData`, which resamples to it, so it is set to the file's.
        const context = new OfflineAudioContext(1, 1, 16_000)
        const buffer = await context.decodeAudioData(encoded)
        if (cancelled) return

        samples = buffer.getChannelData(0)
        sampleRate = buffer.sampleRate
      } catch (err) {
        fallbackReason = err instanceof Error ? err.message : String(err)
      }

      if (cancelled) return
      setStage('building peaks…')

      const init: AudioWorkerRequest = {
        type: 'init',
        spec,
        samples,
        sampleRate,
        fallbackReason,
      }
      // `getChannelData` returns a view onto the AudioBuffer's own storage, so
      // it cannot be transferred — the buffer is not detachable. A copy is
      // cheap next to the tiling that follows.
      worker.postMessage(init)
    }

    void run()

    return () => {
      cancelled = true
      worker.terminate()
    }
  }, [spec, audioUrl])

  return { meta, error, initialising, stage }
}

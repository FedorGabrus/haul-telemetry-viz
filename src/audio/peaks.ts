/**
 * The waveform pipeline: a min/max peaks pyramid, a tiler that stretches one
 * real mic segment across a multi-day session, and the two projections the
 * candidate libraries need.
 *
 * No React, no DOM, no audio libraries — this module runs inside the worker, so
 * it must stay importable there. Same contract as `src/data/types.ts`.
 *
 * ## Why peaks at all
 *
 * The other two shootouts could hand a library its raw data and ask it to cope.
 * This one cannot. A production session is 48 h of mono 16 kHz audio; decoded to
 * `Float32` that is 48 x 3600 x 16000 x 4 B ~ 11 GB, and the Opus on disk is
 * ~860 MB across ~576 segments. **No waveform library can be handed this audio.**
 * Precomputed peaks is not an optimisation here, it is the only thing that fits,
 * which is why both of the named candidates are built around it.
 *
 * ## Why min/max and not an average
 *
 * Exactly the argument `src/data/pyramid.ts:17-21` makes for the accelerometer:
 * reducing an already-reduced level is *exact* for min/max, because the minimum
 * of a set of bucket minima is the true minimum. So a fully zoomed-out waveform
 * still shows the real extremes of the underlying audio — a tip impact cannot
 * hide inside the pyramid. An RMS or mean envelope has no such guarantee and
 * would quietly flatten the loudest events in the recording, which for a
 * black box is the signal rather than the noise.
 */

import { CYCLE_MS, mulberry32, regimeAt, REGIME_GAIN } from '../data/session'

/** Interleaved min,max pairs at one resolution. */
export interface PeakLevel {
  /** `[min0, max0, min1, max1, ...]`, length `columns * 2`. Int16 because 8-bit
   *  peaks visibly quantise a quiet cab recording into steps, and the size
   *  difference only matters at the top of the resolution ladder. */
  data: Int16Array
  /** Audio samples collapsed into one column at this level. */
  samplesPerColumn: number
  columns: number
}

export interface PeakPyramid {
  /** Finest first. */
  levels: PeakLevel[]
  sampleRate: number
  durationSec: number
  bytes: number
  /** Largest absolute peak in the recording, 0..1.
   *
   *  A cab microphone at 16 kHz runs nowhere near full scale — this one peaks
   *  around a tenth of it — and a waveform drawn at true amplitude is a flat
   *  line with a bit of fuzz on it. Recorded here so the display can scale by
   *  one constant derived from the whole recording, rather than each panel
   *  inventing its own or (worse) deriving one from whatever is on screen. That
   *  second failure is the one wavesurfer's `normalize` option would introduce,
   *  and why the panel pins `maxPeak` instead. */
  peak: number
}

/** Full-scale for Int16 peaks. */
const PEAK_SCALE = 32767

/** Coarsening between pyramid levels, in columns. */
const REDUCTION = 4

/**
 * Headroom applied to the regime gains below.
 *
 * `REGIME_GAIN.dump` is 2.4 — it was chosen against an accelerometer trace,
 * where nothing clips. Applied to audio that already peaks near full scale it
 * would drive every tip impact into a flat-topped block, so the *loudest* part
 * of the session would be the part with no visible shape at all. Scaling the
 * whole set so `dump` lands at unity keeps the ratios the other two views use
 * and keeps the impacts legible.
 */
const REGIME_HEADROOM = 1 / REGIME_GAIN.dump

/** Stop building levels once one is small enough to scan outright. */
const MIN_LEVEL_COLUMNS = 512

/**
 * Reduce raw PCM into interleaved min/max columns.
 *
 * The tail is deliberately included as a short column rather than dropped: at
 * the coarse end of the ladder one column is minutes of audio, and discarding a
 * partial one would visibly truncate the end of the session.
 */
function columnsFromSamples(samples: Float32Array, samplesPerColumn: number): PeakLevel {
  const columns = Math.max(1, Math.ceil(samples.length / samplesPerColumn))
  const data = new Int16Array(columns * 2)

  for (let c = 0; c < columns; c++) {
    const start = c * samplesPerColumn
    const end = Math.min(samples.length, start + samplesPerColumn)
    let min = 0
    let max = 0
    if (end > start) {
      min = samples[start]
      max = samples[start]
      for (let i = start + 1; i < end; i++) {
        const v = samples[i]
        if (v < min) min = v
        else if (v > max) max = v
      }
    }
    data[c * 2] = clampPeak(min * PEAK_SCALE)
    data[c * 2 + 1] = clampPeak(max * PEAK_SCALE)
  }

  return { data, samplesPerColumn, columns }
}

function clampPeak(v: number): number {
  if (v > PEAK_SCALE) return PEAK_SCALE
  if (v < -PEAK_SCALE) return -PEAK_SCALE
  return v | 0
}

/** Coarsen one level by `REDUCTION`. Exact for min/max — see the header. */
function reduceLevel(src: PeakLevel): PeakLevel {
  const columns = Math.max(1, Math.ceil(src.columns / REDUCTION))
  const data = new Int16Array(columns * 2)

  for (let c = 0; c < columns; c++) {
    const start = c * REDUCTION
    const end = Math.min(src.columns, start + REDUCTION)
    let min = src.data[start * 2]
    let max = src.data[start * 2 + 1]
    for (let i = start + 1; i < end; i++) {
      const lo = src.data[i * 2]
      const hi = src.data[i * 2 + 1]
      if (lo < min) min = lo
      if (hi > max) max = hi
    }
    data[c * 2] = min
    data[c * 2 + 1] = max
  }

  return { data, samplesPerColumn: src.samplesPerColumn * REDUCTION, columns }
}

export function buildPyramid(samples: Float32Array, sampleRate: number, samplesPerColumn: number): PeakPyramid {
  const base = columnsFromSamples(samples, samplesPerColumn)
  const levels: PeakLevel[] = [base]
  let bytes = base.data.byteLength

  let peak = 0
  for (let i = 0; i < base.data.length; i++) {
    const v = Math.abs(base.data[i])
    if (v > peak) peak = v
  }

  let current = base
  while (current.columns > MIN_LEVEL_COLUMNS) {
    const next = reduceLevel(current)
    if (next.columns >= current.columns) break
    levels.push(next)
    bytes += next.data.byteLength
    current = next
  }

  return {
    levels,
    sampleRate,
    durationSec: samples.length / sampleRate,
    bytes,
    peak: peak / PEAK_SCALE,
  }
}

/**
 * Stretch one real segment across a whole synthetic session.
 *
 * The same move `src/data/synth.ts` makes for the accelerometer and
 * `src/data/synthTrack.ts` makes for the GPS: the recording on disk is one
 * 300 s mic segment, and a shootout run against 300 s answers nothing, because
 * 300 s of peaks at any sensible resolution is a few thousand columns and every
 * candidate draws that at frame rate. Production sessions are 2+ days.
 *
 * Tiling alone would give 576 identical copies, which reads as wallpaper and
 * hides the thing a waveform is for — finding the loud parts. So each tile is
 * scaled by the duty cycle the other two views already share: `regimeAt` over
 * `CYCLE_MS`, so an idle stretch is genuinely quiet, a haul is the real trace's
 * own level, and a dump is the loudest thing on screen. A small per-tile jitter
 * stops adjacent cycles being bit-identical.
 *
 * The result is peaks that came from a real cab microphone, arranged in the
 * shape of a real shift.
 */
export interface TileOptions {
  /** Level to tile from — picks the output resolution. */
  level: PeakLevel
  sampleRate: number
  /** Session length. Tiling is relative to the session start, so the epoch it
   *  begins at is the caller's business, not this module's. */
  durationMs: number
  seed: number
  /**
   * Scale every peak by this before anything else. Normalisation — one constant
   * for the whole recording, from `PeakPyramid.peak`.
   */
  normalise: number
  /**
   * Shape the tiles by the haul cycle.
   *
   * **Off when the session is the real segment**, which is not a detail. The
   * duty cycle puts the first five minutes of every cycle in `idle`
   * (`session.ts:46`), and the real segment is 300 s — exactly that window. So
   * applying it to the "300 s (real)" preset scales the entire recording to 2.5%
   * and draws a flat line, while the control says the data is real and
   * untouched. It renders, it is plausible, and it is a lie about the recording.
   */
  dutyCycle: boolean
}

export interface TiledPeaks {
  data: Int16Array
  columns: number
  /** Seconds of session per column. */
  secondsPerColumn: number
  durationSec: number
}

export function tilePeaks({
  level,
  sampleRate,
  durationMs,
  seed,
  normalise,
  dutyCycle,
}: TileOptions): TiledPeaks {
  const secondsPerColumn = level.samplesPerColumn / sampleRate
  const durationSec = durationMs / 1000
  const columns = Math.max(1, Math.floor(durationSec / secondsPerColumn))
  const data = new Int16Array(columns * 2)
  const rand = mulberry32(seed)

  // One gain per cycle rather than per column: drawn once and held, so a lap
  // reads as a lap. Regenerating it per column would be noise, not structure.
  const cycleGain = new Map<number, number>()
  const gainForCycle = (cycle: number): number => {
    const cached = cycleGain.get(cycle)
    if (cached !== undefined) return cached
    // +/-15% between otherwise identical laps.
    const g = 0.85 + rand() * 0.3
    cycleGain.set(cycle, g)
    return g
  }

  for (let c = 0; c < columns; c++) {
    let gain = normalise
    if (dutyCycle) {
      const offsetMs = c * secondsPerColumn * 1000
      const cycle = Math.floor(offsetMs / CYCLE_MS)
      gain *= REGIME_GAIN[regimeAt(offsetMs % CYCLE_MS)] * REGIME_HEADROOM * gainForCycle(cycle)
    }

    const src = c % level.columns
    data[c * 2] = clampPeak(level.data[src * 2] * gain)
    data[c * 2 + 1] = clampPeak(level.data[src * 2 + 1] * gain)
  }

  return { data, columns, secondsPerColumn, durationSec: columns * secondsPerColumn }
}

/**
 * Projection 1 — wavesurfer.
 *
 * `WaveSurferOptions.peaks` is `Array<Float32Array | number[]>`: **one array per
 * channel of sample values**, not min/max pairs (`wavesurfer.d.ts:40`).
 * wavesurfer derives the per-pixel envelope itself inside its renderer.
 *
 * The obvious move — hand it the interleaved pairs as one channel — draws
 * something plausible and is wrong, which is worth writing down because nothing
 * looks broken. Read from `dist/renderer-utils.js:205-233`:
 *
 * ```js
 * const secondaryChannel = channelData[1] || primaryChannel  // mono mirrors
 * const direction = index === 0 ? -1 : 1                     // ch0 up, ch1 down
 * const value = Math.abs(channel[i] || 0)                    // sign discarded
 * ```
 *
 * So with one channel every value is abs'd, the per-pixel maximum of
 * `|min|, |max|` is taken, and the top half is mirrored onto the bottom. The
 * result is a symmetric peak-magnitude envelope: the asymmetry that min/max
 * exists to carry is thrown away, and the array is twice as long as it needs to
 * be for the privilege.
 *
 * The honest projection is **two channels** — maxima up, minima down — which is
 * exactly the model wavesurfer's renderer already has. `Math.abs` then makes
 * channel 1 the depth of the trough rather than its sign, which is what a
 * downward-drawn waveform means anyway.
 *
 * This is the finding this whole module exists for: **the two candidate
 * libraries do not agree on what the word "peaks" means.** peaks.js wants pairs
 * and a samples-per-pixel header; wavesurfer wants channels and works the
 * envelope out itself. One pyramid, two projections, and no adapter is allowed
 * to derive its own — otherwise "same data, same pipeline" is not true.
 */
export function toChannelSamples(peaks: TiledPeaks): Float32Array[] {
  const max = new Float32Array(peaks.columns)
  const min = new Float32Array(peaks.columns)
  for (let c = 0; c < peaks.columns; c++) {
    min[c] = peaks.data[c * 2] / PEAK_SCALE
    max[c] = peaks.data[c * 2 + 1] / PEAK_SCALE
  }
  // Channel 0 is drawn upward, channel 1 downward.
  return [max, min]
}

/**
 * The vertical scale wavesurfer should be pinned to.
 *
 * `calculateVerticalScale` (`renderer-utils.js:183`) recomputes the divisor from
 * **whatever channel-0 data is currently loaded** when `normalize` is on, and
 * `maxPeak` pins it. That is the same shape as the uPlot `scales.x.range`
 * finding on `/charts`: a scale derived from the data in hand breathes whenever
 * the data in hand changes, and under a windowed feed it changes constantly.
 * Here the amplitude axis is the one at risk, so the panel pins it and never
 * turns `normalize` on.
 */
export const WAVE_MAX_PEAK = 1

/**
 * Projection 2 — peaks.js / waveform-data.
 *
 * `JsonWaveformData` is `{version, channels, sample_rate, samples_per_pixel,
 * bits, length, data}` with `data` as interleaved min,max — which is what the
 * pyramid already holds, so this is mostly a rename plus a header.
 *
 * **Except that peaks.js will not take 16-bit data.** Not "prefers 8-bit":
 * `peaks.esm.js:7414` is `else if (createdWaveformData.bits !== 8) callback(new
 * Error('Peaks.init(): 16-bit waveform data is not supported'))`, and the same
 * check guards the remote path at `:7360`. The waveform-data format defines both
 * widths and `WaveformData` reads both happily; it is peaks.js that refuses one
 * of them. Nothing in its options documents this, and the failure is a callback
 * error rather than a throw — so an adapter that checks its `created` argument
 * before its `err` argument (as this one did) gets two empty containers, no
 * console output and no clue.
 *
 * So this projection quantises to 8 bits, and that is a real handicap rather
 * than a formatting detail: peaks.js draws 256 amplitude levels where every
 * other panel here draws 65,536. The scorecard says so.
 *
 * `samples_per_pixel` is also a single scalar — **the format carries one
 * resolution.** peaks.js can resample down from it but never up, which is what
 * the zoom floor in `src/audio/store.ts` exists to respect.
 */
export interface JsonWaveformData {
  version: number
  channels: number
  sample_rate: number
  samples_per_pixel: number
  bits: number
  length: number
  data: number[]
}

/** Int16 full-scale down to Int8 full-scale. */
const TO_8_BIT = 128 / 32768

function to8Bit(v: number): number {
  const scaled = Math.round(v * TO_8_BIT)
  if (scaled > 127) return 127
  if (scaled < -128) return -128
  return scaled
}

export function toWaveformData(peaks: TiledPeaks, sampleRate: number): JsonWaveformData {
  const data = new Array<number>(peaks.columns * 2)
  for (let i = 0; i < data.length; i++) data[i] = to8Bit(peaks.data[i])
  return {
    version: 2,
    channels: 1,
    sample_rate: sampleRate,
    samples_per_pixel: Math.round(peaks.secondsPerColumn * sampleRate),
    bits: 8,
    length: peaks.columns,
    data,
  }
}

/**
 * The same thing in waveform-data's binary layout, which is what a production
 * pipeline would actually ship and what this panel uses.
 *
 * The difference is not academic: at 10 columns/s over 48 h the JSON form is
 * 3.5 M numbers to parse out of tens of MB of text, while this is a 3.5 MB
 * `ArrayBuffer` handed straight to `Peaks.init({ waveformData: { arraybuffer } })`
 * with no parse at all.
 *
 * Version 2 header, 24 bytes, little-endian: `version, flags, sample_rate,
 * samples_per_pixel, length, channels`. **`flags` bit 0 set means 8-bit** — and
 * per the note above, 8-bit is the only width peaks.js accepts.
 */
export function toWaveformArrayBuffer(peaks: TiledPeaks, sampleRate: number): ArrayBuffer {
  const HEADER_BYTES = 24
  const buffer = new ArrayBuffer(HEADER_BYTES + peaks.columns * 2)
  const view = new DataView(buffer)

  view.setInt32(0, 2, true) // version
  view.setUint32(4, 1, true) // flags: bit 0 = 8-bit
  view.setInt32(8, sampleRate, true)
  view.setInt32(12, Math.round(peaks.secondsPerColumn * sampleRate), true)
  view.setInt32(16, peaks.columns, true)
  view.setInt32(20, 1, true) // channels

  const out = new Int8Array(buffer, HEADER_BYTES)
  for (let i = 0; i < peaks.columns * 2; i++) out[i] = to8Bit(peaks.data[i])
  return buffer
}

/**
 * Peaks for a time window, reduced to at most `targetColumns`.
 *
 * The uPlot and canvas panels draw from this rather than from the whole tiled
 * buffer: at the top of the resolution ladder that buffer is 17 M columns, and
 * asking either of them to walk it once per frame would measure our own scan
 * loop rather than the library.
 */
export function slicePeaks(
  peaks: TiledPeaks,
  fromSec: number,
  toSec: number,
  targetColumns: number,
): { min: Float32Array; max: Float32Array; time: Float64Array } {
  const i0 = Math.max(0, Math.floor(fromSec / peaks.secondsPerColumn))
  const i1 = Math.min(peaks.columns, Math.ceil(toSec / peaks.secondsPerColumn))
  const span = Math.max(1, i1 - i0)
  const out = Math.max(1, Math.min(targetColumns, span))
  const per = span / out

  const min = new Float32Array(out)
  const max = new Float32Array(out)
  const time = new Float64Array(out)

  for (let c = 0; c < out; c++) {
    const start = i0 + Math.floor(c * per)
    const end = Math.min(i1, i0 + Math.floor((c + 1) * per))
    let lo = peaks.data[start * 2]
    let hi = peaks.data[start * 2 + 1]
    for (let i = start + 1; i < end; i++) {
      const a = peaks.data[i * 2]
      const b = peaks.data[i * 2 + 1]
      if (a < lo) lo = a
      if (b > hi) hi = b
    }
    min[c] = lo / PEAK_SCALE
    max[c] = hi / PEAK_SCALE
    time[c] = (start + (end - start) / 2) * peaks.secondsPerColumn
  }

  return { min, max, time }
}

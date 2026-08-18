import type { ComponentType } from 'react'
import type { Annotation, TimeRange } from '../data/types'
import type { TiledPeaks } from './peaks'

/**
 * The contract every waveform library is wrapped in.
 *
 * Two rules carry over unchanged from the other two shootouts, and one is new.
 *
 * **High-frequency state does not arrive as props.** The playhead and the
 * visible range both change at frame rate, so adapters subscribe to
 * `playheadStore` and `rangeStore` directly and push into their library's own
 * imperative API. Routing either through props would re-render the page 60 times
 * a second and make the harness the slowest thing being measured.
 *
 * **The playhead is externally owned.** Adapters read the store on mount and
 * publish user seeks back through `publishPlayhead`, guarding against their own
 * echo. This is the production question rather than a harness convenience: in
 * the real app the audio playhead has to be the same playhead the map and the
 * charts use, so a library with no seam for one is a library that cannot be
 * used, however good its waveform looks.
 *
 * **New here: which clock is authoritative depends on the mode.** See `mode`.
 */
export interface AudioAdapterProps {
  /** Matches `AudioLibraryDef.id`. */
  panelId: string
  /** Null only before the worker's first (and only) message lands. */
  peaks: TiledPeaks | null
  /** Session extent, seconds from zero. */
  bounds: TimeRange
  /**
   * Which clock the cursor comes from.
   *
   * `media` — the shared `<audio>` element is the truth. The session *is* the
   * real 300 s segment, so `currentTime` and the waveform's own timeline agree,
   * and every library uses its native media-element path. This is the honest
   * test of the feature.
   *
   * `store` — the session is 48 h of tiled peaks and no media element can
   * describe it, because `currentTime` never leaves the first 300 s while
   * `duration` is 172 800. The cursor is pushed from `playheadStore` instead.
   * This is the honest test of peaks at scale.
   *
   * Getting this wrong is silent: the waveform still paints, and the cursor just
   * never leaves the first 0.17% of it.
   */
  mode: AudioMode
  /** The shared element. Only meaningful in `media` mode. */
  media: HTMLAudioElement | null
  /** Mic segment boundaries and bands, from `buildAnnotations`. */
  annotations: Annotation[]
  /** When false the adapter draws no regions at all — the control that isolates
   *  what annotations cost. */
  showAnnotations: boolean
  /** Draw a whole-session overview strip above the zoomable waveform. */
  showOverview: boolean
  width: number
  height: number
}

export type AudioMode = 'media' | 'store'

/** How the library takes precomputed peaks, which is the axis this whole
 *  shootout exists to measure. */
export type PeaksIntake =
  /** Interleaved min/max pairs plus a samples-per-pixel header — the
   *  `audiowaveform` format. */
  | 'minmax-pairs'
  /** Per-channel sample arrays; the library derives its own envelope. */
  | 'channel-samples'
  /** Whatever we hand it, because we drew it ourselves. */
  | 'native'

/** How the library can be told where the playhead is, when it does not own it. */
export type PlayheadSeam =
  /** A documented adapter interface for an external player. */
  | 'player-adapter'
  /** An imperative setter that happens to work. */
  | 'imperative'
  /** It owns the cursor already; there is nothing to bridge. */
  | 'owns-it'

export type RegionSupport = 'native' | 'plugin' | 'hand-drawn'

export interface AudioCapabilities {
  peaksIntake: PeaksIntake
  playheadSeam: PlayheadSeam
  regions: RegionSupport
  /** Ships a linked whole-file overview view. */
  overview: boolean
  /** Can play audio itself, given a media element. Recorded rather than
   *  exercised — the harness owns playback so that no library gets a nicer
   *  transport than another — but a library that cannot would be disqualified
   *  in production, and that should not be invisible here. */
  ownsPlayback: boolean
  renderer: 'canvas' | 'webgl' | 'dom'
}

export interface AudioLibraryDef {
  id: string
  name: string
  version: string
  /** SPDX identifier. In the scorecard as a column rather than in prose: one of
   *  these is LGPL-3.0 and the rest are permissive, and this repo exists to pick
   *  a library for a real product. */
  licence: string
  Component: ComponentType<AudioAdapterProps>
  capabilities: AudioCapabilities
  /** Lines in the adapter file, from `wc -l`. The same rough proxy the other two
   *  registries use, with the same three caveats recorded in
   *  `src/maps/types.ts:76-93`: it counts comments, it is hand-maintained, and
   *  it excludes shared code. */
  adapterLoc: number
  /** One-line verdict shown under the panel title. */
  notes: string
}

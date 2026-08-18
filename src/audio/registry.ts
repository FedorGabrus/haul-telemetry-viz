import { lazy } from 'react'
import { CanvasPanel } from './canvas/CanvasPanel'
import { UplotPanel } from './uplot/UplotPanel'
import type { AudioLibraryDef } from './types'

/** wavesurfer and peaks.js are both several hundred KB, and peaks.js drags Konva
 *  in behind it. Neither belongs in the chunk that serves the two panels which
 *  cost nothing, so both are split out. */
const WavesurferPanel = lazy(() =>
  import('./wavesurfer/WavesurferPanel').then((m) => ({ default: m.WavesurferPanel })),
)
const PeaksJsPanel = lazy(() => import('./peaksjs/PeaksJsPanel').then((m) => ({ default: m.PeaksJsPanel })))

/**
 * The contenders, in the order they appear in the picker.
 *
 * Two of these were asked for and two are controls. That balance is deliberate:
 * `adapterLoc` is meaningless without a floor, and "which waveform library" is
 * not a question worth answering until "does this need a waveform library" has
 * been.
 *
 * `adapterLoc` is `wc -l` on the adapter, not an estimate, and excludes the
 * shared harness — gestures, the peaks pipeline, the transport — that every
 * candidate gets for free. It counts comments, and on these four they are 25-44% of the file — this view
 * turned up more silent-failure modes than the other two and each one is written
 * down where it bit. On code lines only the same four read
 * 155 / 210 / 159 / 199, which moves wavesurfer from second-largest to smallest
 * and is recorded here rather than buried.
 */
export const AUDIO_LIBRARIES: AudioLibraryDef[] = [
  {
    id: 'wavesurfer',
    name: 'wavesurfer.js',
    version: '7.12.11',
    licence: 'BSD-3-Clause',
    Component: WavesurferPanel,
    capabilities: {
      peaksIntake: 'channel-samples',
      playheadSeam: 'imperative',
      regions: 'plugin',
      overview: true,
      ownsPlayback: true,
      renderer: 'canvas',
    },
    adapterLoc: 276,
    notes:
      'The most complete package here: media element, regions, minimap and zoom are four plugins away. But it wants per-channel samples rather than min/max pairs, and its cursor is currentTime/duration — so a session longer than its media element needs it constructed with no media at all, which works only because getDuration falls through to the decoded peaks. Nothing documents that.',
  },
  {
    id: 'peaksjs',
    name: 'peaks.js',
    version: '4.0.0',
    licence: 'LGPL-3.0',
    Component: PeaksJsPanel,
    capabilities: {
      peaksIntake: 'minmax-pairs',
      playheadSeam: 'player-adapter',
      regions: 'native',
      overview: true,
      ownsPlayback: true,
      renderer: 'canvas',
    },
    adapterLoc: 334,
    notes:
      'The only one built for this problem: it eats the audiowaveform binary format with no parse, overview and zoomview are the architecture rather than a plugin, and PlayerAdapter is a real seam for an externally-owned playhead. Costs LGPL-3.0, a Konva peer pinned to ^9 against Konva 10, and a format that carries exactly one resolution.',
  },
  {
    id: 'uplot',
    name: 'uPlot',
    version: '1.6.32',
    licence: 'MIT',
    Component: UplotPanel,
    capabilities: {
      peaksIntake: 'native',
      playheadSeam: 'owns-it',
      regions: 'hand-drawn',
      overview: false,
      ownsPlayback: false,
      renderer: 'canvas',
    },
    adapterLoc: 212,
    notes:
      'Already a dependency of this repo, so it costs nothing to add. A waveform is two series with a fill, and it re-slices the pyramid every frame rather than holding one fixed resolution. No overview, no regions, no playback — and its x scale needs the same explicit pin the chart shootout found, or setData rescales and reports the rescale back as a user pan.',
  },
  {
    id: 'canvas',
    name: 'Hand-rolled canvas',
    version: '—',
    licence: 'n/a',
    Component: CanvasPanel,
    capabilities: {
      peaksIntake: 'native',
      playheadSeam: 'owns-it',
      regions: 'hand-drawn',
      overview: true,
      ownsPlayback: false,
      renderer: 'canvas',
    },
    adapterLoc: 254,
    notes:
      'The floor every other row is measured against: one fillRect per pixel column, an overview strip, bands and a cursor. Second on raw lines and second on code lines — a waveform really is not much drawing. It is the only panel that cannot have the externally-owned playhead problem, because nothing here holds an opinion about where the cursor is.',
  },
]

export function audioLibraryById(id: string): AudioLibraryDef {
  return AUDIO_LIBRARIES.find((l) => l.id === id) ?? AUDIO_LIBRARIES[0]
}

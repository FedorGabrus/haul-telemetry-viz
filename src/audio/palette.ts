/** Colours and geometry for the audio view — the third twin of
 *  `src/charts/palette.ts` and `src/maps/palette.ts`.
 *
 *  Fixed geometry is a precondition, not a style choice: a panel that sized
 *  itself to its container would draw a different number of columns per library
 *  depending on scrollbar width, and the frame times would not be comparable.
 *  Same argument the other two palettes open with. */

/** Matches `CHART_WIDTH` and `MAP_WIDTH`, so all three views line up when the
 *  session clock eventually links them. */
export const WAVE_WIDTH = 1080

/** The zoomable waveform. */
export const WAVE_HEIGHT = 220

/** The whole-session strip above it. Deliberately short — it is for orientation,
 *  not for reading detail. */
export const OVERVIEW_HEIGHT = 72

export const WAVE_COLOR = {
  /** Unplayed waveform. */
  wave: '#5b8ff9',
  /** Behind the playhead. */
  progress: '#1668dc',
  cursor: '#f5222d',
  /** Mic segment boundaries — the same role the dashed lines play on /charts. */
  segmentLine: 'rgba(250, 173, 20, 0.9)',
  /** Alternating segment bands. Low alpha because at density 576 they tile the
   *  entire timeline and a solid fill would read as one flat wash. */
  segmentBand: 'rgba(250, 173, 20, 0.16)',
  overviewWave: '#8ba7c7',
  overviewHighlight: 'rgba(22, 104, 220, 0.18)',
  axis: '#8c8c8c',
  grid: '#f0f0f0',
} as const

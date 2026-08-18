/** Colours and geometry shared by every map adapter — the twin of
 *  `src/charts/palette.ts`, and load-bearing for the same reason. If one
 *  library renders at a different size or ramps colour differently, the frame
 *  times and the "which reads better" judgement are both contaminated.
 */

/** Fixed panel geometry. Not responsive, deliberately: GPU cost scales with
 *  pixel count, so a panel that resizes with the window makes frame times
 *  incomparable between libraries. Width matches `CHART_WIDTH`. */
export const MAP_WIDTH = 1080
export const MAP_HEIGHT = 640

export type ColorBy = 'speed' | 'time' | 'altitude' | 'flat'

export const COLOR_BY_LABEL: Record<ColorBy, string> = {
  speed: 'Speed',
  time: 'Time of day',
  altitude: 'Altitude',
  flat: 'Flat',
}

/**
 * Sequential ramp for speed, altitude and time.
 *
 * Viridis, sampled at 8 stops. Perceptually uniform and monotonic in lightness,
 * so it survives being read as a thin line over both a pale street basemap and
 * dark satellite imagery — which a diverging or rainbow ramp does not.
 */
export const RAMP: readonly [number, number, number][] = [
  [68, 1, 84],
  [72, 40, 120],
  [62, 74, 137],
  [49, 104, 142],
  [38, 130, 142],
  [31, 158, 137],
  [53, 183, 121],
  [253, 231, 37],
]

/** Sample the ramp at `u` in [0, 1]. Linear between stops. */
export function rampAt(u: number): [number, number, number] {
  const clamped = u <= 0 ? 0 : u >= 1 ? 1 : u
  const pos = clamped * (RAMP.length - 1)
  const i = Math.floor(pos)
  const j = Math.min(i + 1, RAMP.length - 1)
  const f = pos - i
  const a = RAMP[i]
  const b = RAMP[j]
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ]
}

export function rampCss(u: number): string {
  const [r, g, b] = rampAt(u)
  return `rgb(${r}, ${g}, ${b})`
}

/** Map chrome. The playhead is deliberately outside the ramp so it can never be
 *  mistaken for a value on it. */
export const MAP_CHROME = {
  playhead: '#eb6834',
  playheadHalo: '#ffffff',
  /** The playhead while the receiver is in a dropout. Desaturated on purpose:
   *  the marker is then showing the nearest *recorded* fix, not where the
   *  device is, and those two must not look alike. */
  playheadGap: '#9aa0a6',
  trail: '#ffffff',
  surface: '#fcfcfb',
} as const

/** Line width in pixels, shared so nobody wins by drawing fatter. */
export const TRACK_WIDTH_PX = 2.5

/**
 * Playhead marker geometry, in pixels, shared for the same reason
 * `TRACK_WIDTH_PX` is: a panel that drew a bigger dot would look better without
 * being better.
 *
 * A single dot is not enough, and neither is a white halo. The marker sits *on*
 * the line it is following, on a panel fitted to a two-day bounding box, over
 * basemaps that run from near-white (Positron) to satellite imagery — and a
 * white ring is invisible against the first of those. So it is an **open ring
 * in the playhead colour with a small filled dot at its centre**, the dot
 * separated from the ring by a thin white stroke. Orange appears nowhere in
 * viridis, so it cannot be read as a speed value, and it holds against both
 * extremes of basemap.
 *
 * Every adapter draws exactly these two circles.
 */
export const PLAYHEAD_RING_PX = 12
export const PLAYHEAD_RING_WIDTH_PX = 3
export const PLAYHEAD_CORE_PX = 4.5
export const PLAYHEAD_CORE_STROKE_PX = 2

/** Domain for the speed ramp, m/s. Fixed rather than derived from the data so
 *  the colours mean the same thing across libraries and across sessions.
 *  0-15 m/s is 0-54 km/h, which covers a laden haul truck. */
export const SPEED_DOMAIN: [number, number] = [0, 15]

/** Altitude domain, metres. The sample site spans ~175-215 m. */
export const ALTITUDE_DOMAIN: [number, number] = [170, 220]

/** `#rrggbb` to an RGB triple, for the WebGL adapters that take numeric colour.
 *  Kept here so the CSS and the GL forms of one colour cannot drift apart. */
export function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

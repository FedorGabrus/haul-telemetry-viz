/** Colours and geometry shared by every chart adapter.
 *
 *  Both matter for the comparison to mean anything: if one library renders at a
 *  different width or with different colours, the perf numbers and the "which
 *  reads better" judgement are both contaminated. Every adapter imports from
 *  here and none defines its own.
 *
 *  Colours are the validated three-slot categorical palette (blue / orange /
 *  aqua), which clears the all-pairs CVD and normal-vision floors in light mode.
 *  Aqua sits below 3:1 against the chart surface, so the relief rule applies —
 *  satisfied here because each axis is its own strip with a visible label, and
 *  identity never rests on colour alone.
 *
 *  The app has no dark mode (no `darkAlgorithm` in the ConfigProvider), so only
 *  the light steps are defined. Adding unused dark values would be dead code.
 */

export const AXES = ['x', 'y', 'z'] as const
export type AxisKey = (typeof AXES)[number]

export const SERIES_COLOR: Record<AxisKey, string> = {
  x: '#2a78d6', // categorical slot 1 — blue
  y: '#eb6834', // slot 2 — orange
  z: '#1baf7a', // slot 3 — aqua
}

/** Chart chrome. Annotations use ink and status colours rather than series
 *  hues, so an annotation can never be mistaken for a fourth series. */
export const CHROME = {
  surface: '#fcfcfb',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  muted: '#898781',
  ink: '#0b0b0b',
  inkSecondary: '#52514e',
} as const

export const ANNOTATION_COLOR = {
  /** Mic segment boundary — a dashed ink line. */
  line: '#52514e',
  /** Alternating wash for mic segment bands. Deliberately near-invisible
   *  individually; at 575 bands the cumulative cost is what we are measuring. */
  band: 'rgba(11, 11, 11, 0.045)',
  /** Clock degradation. Status `serious`, always shipped with its label. */
  clockGap: '#ec835a',
  clockGapFill: 'rgba(236, 131, 90, 0.18)',
} as const

/** Fixed geometry. Not derived from flex or a ResizeObserver: identical pixel
 *  dimensions across libraries are a precondition for comparing frame times. */
export const CHART_WIDTH = 1080
export const STRIP_HEIGHT = 108

/** Opacity applied while a refetch is in flight and the painted window no
 *  longer matches the view range. Every adapter must use this one constant, or
 *  "smoothness while refetching" measures five different staleness treatments
 *  instead of five renderers. */
export const STALE_OPACITY = 0.6

export const AXIS_LABEL: Record<AxisKey, string> = {
  x: 'x (g)',
  y: 'y (g)',
  z: 'z (g)',
}

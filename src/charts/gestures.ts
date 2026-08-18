import { exposeForDebugging } from '../lib/devtools'
import type { TimeRange } from '../data/types'

/**
 * Drag-to-pan, swipe-to-pan and pinch-to-zoom, shared by every adapter.
 *
 * This is harness code, not adapter code, and it is shared for two reasons.
 *
 * The first is fairness: if each library used its own built-in gesture handling,
 * the panels would respond differently to the same physical drag and the frame
 * times would not be comparable. Counting the same lines against each library's
 * "how painful" score would also be misleading.
 *
 * The second is architectural, and it is a finding in its own right. Every
 * library's built-in zoom (ECharts `dataZoom`, `chartjs-plugin-zoom`, Plotly's
 * drag) operates on **the data it has been given**. Under server-side windowing
 * the chart only holds the current window, so those controls cannot zoom out
 * past it — the range has to be owned outside the chart and the gesture
 * translated into a fetch. That is why ECharts' overview slider, genuinely nice
 * in a client-side-data app, is unusable here.
 *
 * ## The mapping
 *
 * | Gesture | Result |
 * |---|---|
 * | two-finger vertical swipe, plain wheel | page scrolls — not consumed here |
 * | two-finger horizontal swipe            | pan (unless an ancestor scrolls x) |
 * | pinch, ctrl+wheel                      | zoom |
 * | shift+wheel                            | pan |
 * | click-drag                             | pan |
 *
 * Vertical is deliberately left to the page. Five tall panels stack up here, and
 * a chart that eats the scroll wheel makes the page reachable only through the
 * gaps between panels.
 *
 * ## Why the zoom is proportional to distance
 *
 * The first version applied a fixed ±15 % per wheel *event*. That is fine for a
 * mouse wheel, which fires about three events per notch, and catastrophic on a
 * trackpad, which fires fifty to a hundred — including roughly 1.5 s of
 * **momentum events synthesised by the OS after the fingers have already lifted**.
 * The steps compound: `0.85^80 ≈ 2e-6` turned a one-hour window into eight
 * milliseconds, and kept going after the gesture had visibly ended.
 *
 * So zoom is exponential in accumulated *pixels*, never per event. That makes it
 * associative — N small events compose to exactly what one large event would have
 * done — so the total zoom is bounded by how far the fingers actually travelled,
 * however many events the OS chose to slice that into. Pinch also has no momentum
 * phase, so the zoom path never sees synthesised events at all; proportionality
 * alone is therefore sufficient, with no need to detect and discard a tail.
 */

/** e-folds per pixel of scroll. ~1.28x per 100px of pinch. */
const ZOOM_PER_PX = 0.0025

/** Ceiling on the pixels one frame may act on, so a burst cannot teleport the
 *  view in a single step. The excess is **carried into the next frame** rather
 *  than dropped — discarding it would break the associativity the whole design
 *  rests on, making a hard gesture travel less than the sum of its parts. */
const MAX_PX_PER_FRAME = 300

/** Wheel silence that ends a gesture. Momentum events arrive at frame rate, so
 *  this only has to outlast a frame or two. */
const GESTURE_IDLE_MS = 120

/** Travel required before a swipe is classified as horizontal or vertical.
 *
 *  Classifying on the very first event is too eager: real trackpad deltas jitter
 *  across both axes, and the opening event of a mostly-horizontal swipe is often
 *  vertical-dominant. Latching on that one event would send the whole gesture,
 *  momentum and all, down the wrong branch — a sideways swipe that scrolls the
 *  page instead of panning, intermittently and unreproducibly. A few pixels of
 *  travel is enough for the direction to be unambiguous. */
const CLASSIFY_THRESHOLD_PX = 10

/** Lower bound on the visible span. Flat rather than a fraction of the dataset:
 *  a fraction of 48 h would be uselessly coarse. One second is 9 samples at 9 Hz
 *  and 100 at 100 Hz — below that the worker returns a handful of points and the
 *  panels render a thrashing y-axis rather than a signal. */
const MIN_SPAN_MS = 1000

/** Rough pixel equivalents for the non-pixel delta modes. Firefox reports lines. */
const LINE_HEIGHT_PX = 16

type GestureKind = 'zoom' | 'pan' | 'ignore'

/** One record per completed gesture, kept in dev so a trackpad pass produces
 *  numbers instead of impressions. Trackpad momentum cannot be synthesised, so
 *  the only way to see real delta magnitudes is to log a real gesture. */
interface GestureRecord {
  kind: GestureKind
  events: number
  px: number
  spanMs: number
}

const gestureLog: GestureRecord[] = []
const GESTURE_LOG_LIMIT = 50

exposeForDebugging('gestureLog', gestureLog)

/** Pixels this event scrolled, normalised across the three delta modes. */
function deltaPx(value: number, mode: number, pageSize: number): number {
  if (mode === 1) return value * LINE_HEIGHT_PX
  if (mode === 2) return value * pageSize
  return value
}

/** True if anything between `element` and the document can scroll horizontally.
 *
 *  Panels are a fixed 1080 px inside a Card body with `overflow-x: auto`, so on a
 *  narrow window a horizontal swipe is the only way to reach the right-hand edge
 *  of the chart. Claiming that swipe for panning would make the edge unreachable,
 *  so the container wins and panning falls back to drag and shift+wheel. */
function hasHorizontalScrollAncestor(element: HTMLElement): boolean {
  let node: HTMLElement | null = element
  while (node && node !== document.body) {
    if (node.scrollWidth > node.clientWidth + 1) return true
    node = node.parentElement
  }
  return false
}

export interface RangeGestureOptions {
  /** The plot area element that receives the gestures. */
  element: HTMLElement
  /** Converts an x offset within `element` to a timestamp in ms, or null if the
   *  library cannot answer right now. Each adapter supplies its own — the
   *  libraries all know their own grid insets, and guessing them would put the
   *  zoom pivot in the wrong place. */
  pixelToValue: (offsetX: number) => number | null
  /** Width of the plotting area in CSS pixels, for pan arithmetic. */
  plotWidth: () => number
  getRange: () => TimeRange
  getBounds: () => TimeRange
  onRange: (t0: number, t1: number) => void
}

export function attachRangeGestures(opts: RangeGestureOptions): () => void {
  const { element, pixelToValue, plotWidth, getRange, getBounds, onRange } = opts

  /** Clamp to bounds and publish — but only if something actually moved.
   *
   *  The no-op check matters more than it looks. `request()` allocates a fresh
   *  range object every call, so the store's identity-based early-out never
   *  fires, and a gesture held against a bound would otherwise repaint all
   *  fifteen chart instances on every single frame.
   *
   *  It is also the second line of defence against a library echoing our own
   *  writes back at us as though they were user input — the failure documented in
   *  UplotPanel's `scales.x.range`. An identical range stops here regardless of
   *  where it came from. Do not remove one of those two guards on the assumption
   *  that the other is doing the work. */
  const emit = (min: number, max: number) => {
    const bounds = getBounds()
    const limit = bounds.t1 - bounds.t0
    let span = max - min
    if (!(span > 0) || !(limit > 0)) return
    if (span > limit) span = limit
    if (span < MIN_SPAN_MS) span = Math.min(MIN_SPAN_MS, limit)

    let t0 = min
    if (t0 < bounds.t0) t0 = bounds.t0
    if (t0 + span > bounds.t1) t0 = bounds.t1 - span

    const current = getRange()
    if (current.t0 === t0 && current.t1 === t0 + span) return
    onRange(t0, t0 + span)
  }

  // ---------------------------------------------------------------- batching
  //
  // Wheel events arrive faster than frames — a trackpad emits them at well over
  // 60 Hz, and each one used to drive a synchronous repaint of every chart on the
  // page. Deltas accumulate here and are applied once per animation frame, so a
  // gesture costs one range change per frame no matter how finely the OS slices
  // it. The drag path shares the mechanism: 120 Hz trackpads and high-poll mice
  // both outrun the display.

  let frame: number | null = null
  let pendingZoomPx = 0
  let pendingPanPx = 0
  let pendingDragX: number | null = null
  let pointerClientX = 0

  // Drag state, declared up here because the flush below reads it.
  let dragging = false
  let startX = 0
  let startRange: TimeRange = { t0: 0, t1: 0 }

  const clampPx = (px: number) => Math.max(-MAX_PX_PER_FRAME, Math.min(MAX_PX_PER_FRAME, px))

  const flush = () => {
    frame = null
    const zoomPx = clampPx(pendingZoomPx)
    const panPx = clampPx(pendingPanPx)
    const dragX = pendingDragX
    // Subtract rather than zero: whatever the per-frame ceiling refused is spent
    // on the following frames instead of vanishing.
    pendingZoomPx -= zoomPx
    pendingPanPx -= panPx
    pendingDragX = null
    if (pendingZoomPx !== 0 || pendingPanPx !== 0) schedule()

    const { t0, t1 } = getRange()
    if (!(t1 > t0)) return
    const width = plotWidth()

    if (zoomPx !== 0) {
      const rect = element.getBoundingClientRect()
      const pivot = pixelToValue(pointerClientX - rect.left) ?? (t0 + t1) / 2
      // Positive delta scrolls "down"/away, which zooms out.
      let span = (t1 - t0) * Math.exp(zoomPx * ZOOM_PER_PX)
      // Floor the span here rather than in emit(): emit() only knows min and max,
      // so it would hold t0 and let the right edge drift off the pointer. The
      // pivot has to stay under the cursor or the gesture feels wrong.
      if (span < MIN_SPAN_MS) span = MIN_SPAN_MS
      const fraction = (pivot - t0) / (t1 - t0)
      emit(pivot - span * fraction, pivot + span * (1 - fraction))
      return
    }

    if (width <= 0) return

    if (panPx !== 0) {
      // Swipe semantics: the content moves with the fingers, so scrolling right
      // moves the view forward in time. The drag path below is the opposite —
      // grab semantics, where the content follows the grabbed point. Both match
      // what their gesture does everywhere else.
      const deltaMs = panPx * ((t1 - t0) / width)
      emit(t0 + deltaMs, t1 + deltaMs)
      return
    }

    if (dragX !== null) {
      const deltaMs = -(dragX - startX) * ((startRange.t1 - startRange.t0) / width)
      emit(startRange.t0 + deltaMs, startRange.t1 + deltaMs)
    }
  }

  const schedule = () => {
    frame ??= requestAnimationFrame(flush)
  }

  // ------------------------------------------------------------------- wheel

  let gesture: GestureKind | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let gestureEvents = 0
  let gesturePx = 0
  /** Travel seen while still undecided, in px. */
  let probeX = 0
  let probeY = 0

  const endGesture = () => {
    idleTimer = null
    if (gesture !== null && import.meta.env.DEV) {
      const { t0, t1 } = getRange()
      gestureLog.push({ kind: gesture, events: gestureEvents, px: Math.round(gesturePx), spanMs: t1 - t0 })
      if (gestureLog.length > GESTURE_LOG_LIMIT) gestureLog.shift()
    }
    gesture = null
    gestureEvents = 0
    gesturePx = 0
    probeX = 0
    probeY = 0
  }

  /**
   * Classify once per gesture, then hold that decision.
   *
   * Trackpad deltas jitter across both axes: a swipe meant as horizontal still
   * emits vertical-dominant events, and vice versa. Deciding per event would leak
   * page scroll into the middle of a pan and pan into the middle of a page
   * scroll. Latching also means momentum events inherit the decision, which is
   * what makes coasting feel right rather than random.
   *
   * A modifier settles it outright. Otherwise the axis is decided from a few
   * pixels of accumulated travel rather than from one event — see
   * CLASSIFY_THRESHOLD_PX. Returns null while still undecided, during which the
   * gesture is left alone and the page keeps it.
   */
  const classify = (event: WheelEvent): GestureKind | null => {
    if (event.ctrlKey) return 'zoom' // Trackpad pinch arrives as a synthetic ctrl+wheel.
    if (event.shiftKey) return 'pan'

    probeX += deltaPx(event.deltaX, event.deltaMode, element.clientWidth)
    probeY += deltaPx(event.deltaY, event.deltaMode, element.clientHeight)
    if (Math.max(Math.abs(probeX), Math.abs(probeY)) < CLASSIFY_THRESHOLD_PX) return null

    if (Math.abs(probeX) <= Math.abs(probeY)) return 'ignore'
    return hasHorizontalScrollAncestor(element) ? 'ignore' : 'pan'
  }

  const onWheel = (event: WheelEvent) => {
    if (idleTimer !== null) clearTimeout(idleTimer)
    const settledHere = gesture === null && !event.ctrlKey && !event.shiftKey
    gesture ??= classify(event)
    idleTimer = setTimeout(endGesture, GESTURE_IDLE_MS)

    // Undecided, or decided against us: no preventDefault, the page scrolls.
    if (gesture === null || gesture === 'ignore') return

    // Chrome marks wheel events non-cancelable once it has committed the gesture
    // to scrolling; cancelling one of those only logs a warning.
    if (event.cancelable) event.preventDefault()

    gestureEvents++

    if (gesture === 'zoom') {
      const px = deltaPx(event.deltaY, event.deltaMode, element.clientHeight)
      pendingZoomPx += px
      gesturePx += px
      pointerClientX = event.clientX
    } else {
      // On the event that settled the classification, spend the whole probe —
      // it already includes this event, plus the pixels that went into deciding,
      // so nothing is dropped and nothing is counted twice. shift+wheel puts the
      // movement on deltaX in most browsers, but not all.
      const raw = event.deltaX !== 0 ? event.deltaX : event.deltaY
      const px = settledHere ? probeX : deltaPx(raw, event.deltaMode, element.clientWidth)
      pendingPanPx += px
      gesturePx += px
    }

    schedule()
  }

  // -------------------------------------------------------------------- drag

  const onDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    dragging = true
    startX = event.clientX
    startRange = getRange()
  }

  const onMove = (event: MouseEvent) => {
    if (!dragging) return
    pendingDragX = event.clientX
    schedule()
  }

  const onUp = () => {
    dragging = false
    pendingDragX = null
  }

  // Non-passive because the consuming branches have to preventDefault. Note the
  // cost: this takes the element's scroll chain off Chrome's compositor fast
  // path, so even the ignore branch makes the page wait on the main thread. There
  // is no way around it — a trackpad pinch arrives as a wheel event with no
  // preceding keydown, so the listener cannot be attached on demand.
  element.addEventListener('wheel', onWheel, { passive: false })
  element.addEventListener('mousedown', onDown)
  globalThis.addEventListener('mousemove', onMove)
  globalThis.addEventListener('mouseup', onUp)

  return () => {
    element.removeEventListener('wheel', onWheel)
    element.removeEventListener('mousedown', onDown)
    globalThis.removeEventListener('mousemove', onMove)
    globalThis.removeEventListener('mouseup', onUp)
    if (frame !== null) cancelAnimationFrame(frame)
    if (idleTimer !== null) clearTimeout(idleTimer)
  }
}

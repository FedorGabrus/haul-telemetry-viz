import { publishHover } from '../sync/cursorStore'

/**
 * Publishes the shared cursor from real pointer events.
 *
 * Every adapter uses this, and none publishes from its library's own cursor
 * callback. That rule exists because those callbacks do not distinguish a user
 * moving the mouse from us moving the crosshair programmatically:
 *
 *   ECharts publishes t -> uPlot follows, calls setCursor -> uPlot's setCursor
 *   hook fires -> it cannot resolve a data index, so it publishes null ->
 *   ECharts follows, hides its tooltip.
 *
 * The result was that hovering either panel made both crosshairs disappear. Real
 * pointer events cannot echo, because moving a crosshair does not move a mouse.
 *
 * The follow direction still goes through each library's own cursor API — that
 * part is what the comparison is measuring.
 */
export interface HoverPublisherOptions {
  /** The element that receives pointer events — the plot area, ideally. */
  element: HTMLElement
  /** Identifies this panel, so its own reports can be ignored on the way back. */
  panelId: string
  /** Converts an x offset within `element` to a timestamp in ms. */
  pixelToValue: (offsetX: number) => number | null
  /** Checked per event so toggling sync off takes effect without re-attaching. */
  enabled: () => boolean
}

export function attachHoverPublisher({
  element,
  panelId,
  pixelToValue,
  enabled,
}: HoverPublisherOptions): () => void {
  const onMove = (event: MouseEvent) => {
    if (!enabled()) return
    const rect = element.getBoundingClientRect()
    const ms = pixelToValue(event.clientX - rect.left)
    if (ms !== null && Number.isFinite(ms)) publishHover(panelId, ms)
  }

  const onLeave = () => {
    if (enabled()) publishHover(panelId, null)
  }

  element.addEventListener('mousemove', onMove)
  element.addEventListener('mouseleave', onLeave)

  return () => {
    element.removeEventListener('mousemove', onMove)
    element.removeEventListener('mouseleave', onLeave)
  }
}

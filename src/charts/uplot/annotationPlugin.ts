import uPlot from 'uplot'
import type { Annotation } from '../../data/types'
import { CHROME } from '../palette'

/**
 * Annotations for uPlot, drawn by hand.
 *
 * This file is the answer to "how painful are annotations". uPlot has no
 * annotation concept at all — no markLine, no markArea, no plugin ecosystem
 * equivalent. Everything ECharts, Plotly and Chart.js give declaratively has to
 * be drawn into the canvas here: coordinate conversion, clipping, device-pixel
 * scaling, label placement and collision avoidance.
 *
 * The upside is that it is one canvas pass regardless of count, so 575 bands
 * cost approximately what 2 cost. That trade — write it yourself, then never pay
 * per annotation — is the finding.
 */

/** Above this many, labels are suppressed. Same policy in every adapter. */
const LABEL_LIMIT = 8
const LABEL_PAD = 4

export interface AnnotationPluginOptions {
  /** Read fresh on every draw so annotations can change without rebuilding the
   *  chart — uPlot has no reactive option path. */
  getAnnotations: () => Annotation[]
}

export function annotationPlugin({ getAnnotations }: AnnotationPluginOptions): uPlot.Plugin {
  return {
    hooks: {
      // `draw` runs after the series are drawn, so lines sit on top of the trace
      // while bands would too — hence bands are drawn with a low alpha fill
      // rather than being moved to `drawClear`, which would be wiped by the
      // series pass.
      draw: (u: uPlot) => {
        const annotations = getAnnotations()
        if (annotations.length === 0) return

        const ctx = u.ctx
        const { left, top, width, height } = u.bbox
        // Everything is in device pixels: u.bbox and valToPos(…, true) both are,
        // so fonts have to be scaled by the same ratio or labels come out tiny.
        const ratio = u.ctx.canvas.width / u.ctx.canvas.getBoundingClientRect().width || 1

        ctx.save()
        ctx.beginPath()
        ctx.rect(left, top, width, height)
        ctx.clip()

        for (const a of annotations) {
          if (a.kind !== 'band') continue
          const x0 = u.valToPos(a.t0 / 1000, 'x', true)
          const x1 = u.valToPos((a.t1 ?? a.t0) / 1000, 'x', true)
          if (x1 < left || x0 > left + width) continue
          ctx.fillStyle = a.color
          ctx.fillRect(x0, top, Math.max(1, x1 - x0), height)
        }

        const lines = annotations.filter((a) => a.kind === 'line')

        ctx.strokeStyle = CHROME.inkSecondary
        ctx.lineWidth = Math.max(1, Math.round(ratio))
        ctx.globalAlpha = 0.7
        ctx.setLineDash([4 * ratio, 4 * ratio])
        ctx.beginPath()
        for (const a of lines) {
          const x = Math.round(u.valToPos(a.t0 / 1000, 'x', true)) + 0.5
          if (x < left || x > left + width) continue
          ctx.moveTo(x, top)
          ctx.lineTo(x, top + height)
        }
        ctx.stroke()
        ctx.setLineDash([])
        ctx.globalAlpha = 1

        if (lines.length <= LABEL_LIMIT) {
          ctx.font = `${10 * ratio}px system-ui, -apple-system, sans-serif`
          ctx.fillStyle = CHROME.inkSecondary
          ctx.textBaseline = 'top'
          // Simple left-to-right collision avoidance: skip any label that would
          // overlap the previous one. Declarative APIs mostly do this for you.
          let lastRight = -Infinity
          for (const a of lines) {
            const x = u.valToPos(a.t0 / 1000, 'x', true)
            if (x < left || x > left + width) continue
            const textWidth = ctx.measureText(a.label).width
            const start = x + LABEL_PAD * ratio
            if (start < lastRight) continue
            ctx.fillText(a.label, start, top + LABEL_PAD * ratio)
            lastRight = start + textWidth + LABEL_PAD * ratio
          }
        }

        ctx.restore()
      },
    },
  }
}

import { useEffect, useState } from 'react'

import { MAP_CHROME } from '../maps/palette'
import { resolvePlayhead } from '../maps/playhead'
import type { TrackVariant } from '../data/useTrackData'
import type { TimeRange } from '../data/types'
import { activeMapStore, playheadStore } from './store'
import { formatClock, formatCompass, formatDuration, formatElapsed } from './format'

/**
 * What the marker on the map is currently showing, in words.
 *
 * Rendered by `MapPanel` **outside** the adapter, deliberately. One
 * implementation covers all five libraries, no adapter gains or loses lines of
 * code over it — `adapterLoc` in the registry is a comparison metric — and no
 * library gets a nicer readout than another.
 *
 * It resolves against `adapter.variant`, i.e. the exact buffer the panel is
 * drawing. That matters for Leaflet, which is handed the pre-decimated track:
 * its readout reports the coarser fix its marker is actually sitting on rather
 * than a full-rate position the panel never drew.
 *
 * The playhead ticks every frame; this samples it on an interval instead, the
 * same mirror `PlaybackBar` uses. Subscribing directly would re-render the
 * panel's Card 60 times a second and contaminate the frame times of whichever
 * library is being measured — which is the whole reason `src/lib/store.ts`
 * exists.
 */
const MIRROR_MS = 100

export interface PlayheadReadoutProps {
  variant: TrackVariant | null
  bounds: TimeRange
}

export function PlayheadReadout({ variant, bounds }: PlayheadReadoutProps) {
  const [t, setT] = useState(() => playheadStore.get())

  useEffect(() => {
    const id = setInterval(() => {
      // Silent while a benchmark holds the panel, matching every other
      // consumer on this page: `activeMapStore` exists so idle chrome cannot
      // put React work inside the window a library is being measured in. A
      // playback run sweeps the playhead deliberately, which would otherwise
      // make this the one thing re-rendering ten times a second during it.
      if (activeMapStore.get() !== null) return
      // setState with an unchanged value is a no-op in React, so a paused
      // playhead costs one comparison every 100 ms and no renders at all.
      setT(playheadStore.get())
    }, MIRROR_MS)
    return () => clearInterval(id)
  }, [])

  const fix = variant ? resolvePlayhead(variant, t) : null
  if (!fix) return null

  const colour = fix.inGap ? MAP_CHROME.playheadGap : MAP_CHROME.playhead

  return (
    <div
      style={{
        position: 'absolute',
        right: 8,
        top: 8,
        zIndex: 550,
        padding: '5px 9px',
        borderRadius: 4,
        background: 'rgba(252, 252, 251, 0.9)',
        border: `1px solid ${colour}`,
        fontSize: 11,
        lineHeight: 1.5,
        color: '#22252a',
        fontVariantNumeric: 'tabular-nums',
        pointerEvents: 'none',
        textAlign: 'right',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
        {/* Same ring-and-core as the marker, so the two are unmistakably the
            same thing — that link is the entire point of this panel. */}
        <span
          style={{
            width: 11,
            height: 11,
            borderRadius: '50%',
            border: `2px solid ${colour}`,
            boxShadow: `inset 0 0 0 2px ${MAP_CHROME.playheadHalo}, inset 0 0 0 4px ${colour}`,
          }}
        />
        <b>{formatClock(fix.timeMs)}</b>
      </div>
      <div style={{ color: '#5d636d' }}>
        {formatElapsed(fix.timeMs - bounds.t0)} of {formatElapsed(bounds.t1 - bounds.t0)}
      </div>
      {fix.inGap ? (
        <div style={{ color: colour }}>
          no fix · {formatDuration(fix.gapMs)} dropout · last known position
        </div>
      ) : (
        <div style={{ color: '#5d636d' }}>
          {(fix.speed * 3.6).toFixed(1)} km/h · {Math.round(fix.headingDeg)}° {formatCompass(fix.headingDeg)}
        </div>
      )}
    </div>
  )
}

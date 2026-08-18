import { useEffect, useRef, useState } from 'react'
import { Button, Flex, Segmented, Slider, Space, Tooltip, Typography, theme } from 'antd'
import { PauseOutlined, PlayCircleOutlined } from '@ant-design/icons'

import { playheadStore } from './store'
import { formatClock } from './format'
import { MAP_CHROME } from '../maps/palette'
import type { TimeRange } from '../data/types'

const { Text } = Typography

const SPEEDS = [60, 600, 3600, 20000] as const

export interface PlaybackBarProps {
  bounds: TimeRange
  /** Receiver dropouts, for the coverage strip under the slider. */
  dropouts: TimeRange[]
  disabled: boolean
  trailSeconds: number
  onTrailChange: (seconds: number) => void
}

/**
 * Where the session actually has fixes.
 *
 * The slider is a continuous line, which quietly claims the whole two days are
 * recorded. They are not — a real session is full of dropouts, and scrubbing
 * into one leaves the marker parked on the last known fix. This is the only
 * place the `dropouts` the worker has always reported are shown to anyone.
 */
function CoverageStrip({ bounds, dropouts }: { bounds: TimeRange; dropouts: TimeRange[] }) {
  const span = bounds.t1 - bounds.t0
  if (span <= 0) return null
  return (
    <div
      style={{
        position: 'relative',
        height: 5,
        borderRadius: 2,
        background: '#c3cad4',
        overflow: 'hidden',
      }}
    >
      {dropouts.map((d) => {
        const left = ((d.t0 - bounds.t0) / span) * 100
        const width = ((d.t1 - d.t0) / span) * 100
        return (
          <div
            key={d.t0}
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: `${left}%`,
              // Sub-pixel dropouts would vanish entirely at this scale; a
              // 48 h session compressed into ~800 px puts a 60 s gap at 0.3 px.
              width: `max(1px, ${width}%)`,
              background: MAP_CHROME.playheadGap,
            }}
          />
        )
      })}
    </div>
  )
}

/**
 * Playhead transport.
 *
 * The slider reads `playheadStore` through a local mirror rather than driving
 * React from the rAF loop: the store ticks every frame, and re-rendering the
 * page at that rate is exactly what `src/lib/store.ts` exists to avoid. The
 * mirror is refreshed on a timer instead, so the readout stays live at human
 * speed while the map panels get every frame.
 */
export function PlaybackBar({ bounds, dropouts, disabled, trailSeconds, onTrailChange }: PlaybackBarProps) {
  const { token } = theme.useToken()
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<number>(600)
  const [mirror, setMirror] = useState(bounds.t0)
  const rafRef = useRef(0)
  const lastRef = useRef(0)

  // Reset to the start whenever the session itself changes.
  useEffect(() => {
    playheadStore.set(bounds.t0)
    setMirror(bounds.t0)
  }, [bounds.t0, bounds.t1])

  useEffect(() => {
    if (!playing || disabled) return

    lastRef.current = performance.now()
    const step = (now: number) => {
      const dt = (now - lastRef.current) / 1000
      lastRef.current = now
      const next = playheadStore.get() + dt * speed * 1000
      playheadStore.set(next > bounds.t1 ? bounds.t0 : next)
      rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
    return () => cancelAnimationFrame(rafRef.current)
  }, [playing, speed, bounds.t0, bounds.t1, disabled])

  // Human-speed mirror of a frame-rate store.
  useEffect(() => {
    const id = setInterval(() => setMirror(playheadStore.get()), 100)
    return () => clearInterval(id)
  }, [])

  return (
    <Flex gap={token.marginSM} align="center" wrap>
      <Button
        size="small"
        icon={playing ? <PauseOutlined /> : <PlayCircleOutlined />}
        disabled={disabled}
        onClick={() => setPlaying((p) => !p)}
      >
        {playing ? 'Pause' : 'Play'}
      </Button>

      <Space size={4}>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          speed
        </Text>
        <Segmented
          size="small"
          value={speed}
          onChange={(v) => setSpeed(v as number)}
          options={SPEEDS.map((s) => ({ label: `${s}×`, value: s }))}
        />
      </Space>

      <Space size={4}>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          trail
        </Text>
        <Segmented
          size="small"
          value={trailSeconds}
          onChange={(v) => onTrailChange(v as number)}
          options={[
            { label: '1 min', value: 60 },
            { label: '10 min', value: 600 },
            { label: '1 h', value: 3600 },
          ]}
        />
      </Space>

      <Flex vertical style={{ flex: 1, minWidth: 240 }} gap={2}>
        <Slider
          // Horizontal margin zeroed so the slider rail and the coverage strip
          // below it describe exactly the same span. antd's default side margin
          // would offset them by a few pixels and put every dropout marginally
          // in the wrong place.
          style={{ margin: '2px 0' }}
          min={bounds.t0}
          max={bounds.t1}
          value={mirror}
          disabled={disabled}
          tooltip={{ formatter: (v) => formatClock(v ?? 0) }}
          onChange={(v) => {
            playheadStore.set(v)
            setMirror(v)
          }}
        />
        <Tooltip
          title={`${dropouts.length} receiver dropouts. The grey blocks are stretches with no fixes at all — scrub into one and the marker shows the last known position, not a live one.`}
        >
          <div>
            <CoverageStrip bounds={bounds} dropouts={dropouts} />
          </div>
        </Tooltip>
        <Flex justify="space-between">
          <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
            {formatClock(bounds.t0)}
          </Text>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
            {formatClock(bounds.t1)}
          </Text>
        </Flex>
      </Flex>

      <Text strong style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
        {formatClock(mirror)}
      </Text>
    </Flex>
  )
}

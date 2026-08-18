import { useEffect, useRef, useState } from 'react'
import { Button, Flex, Segmented, Slider, Space, Tag, Tooltip, Typography, theme } from 'antd'
import { PauseOutlined, PlayCircleOutlined } from '@ant-design/icons'

import { formatElapsed } from '../track/format'
import { WAVE_COLOR } from '../audio/palette'
import { playheadStore, publishPlayhead, rangeStore } from '../audio/store'
import type { AudioMode } from '../audio/types'

const { Text } = Typography

/** Session seconds per wall-clock second. */
const SPEEDS = [1, 10, 60, 600] as const

export interface AudioTransportProps {
  /**
   * Hands the one `<audio>` element up to the page, which passes it to whichever
   * adapter is mounted.
   *
   * A ref would not do: the element does not exist until after the transport's
   * first paint, and a ref read during the page's render is `null` forever
   * because nothing re-renders when it fills in. In `media` mode that would mean
   * every adapter silently constructing itself with no media element — which
   * still paints a waveform, and still moves a cursor, just not the right one.
   */
  onElement: (element: HTMLAudioElement | null) => void
  audioUrl: string
  mode: AudioMode
  /** Session extent, seconds. */
  durationSec: number
  /** Length of the one real mic segment the audio actually contains. */
  segmentSec: number
  disabled: boolean
  /** Mic segment boundaries, seconds — the strip under the slider. */
  boundaries: number[]
}

/**
 * The transport, and the one `<audio>` element on the page.
 *
 * It lives here rather than inside any adapter for the reason `PlayheadReadout`
 * lives outside the map adapters on `/track`: one implementation covers every
 * library, no library gets a nicer transport than another, and nobody's
 * `adapterLoc` moves because of it.
 *
 * ## Two clocks, because the session has two meanings
 *
 * In **`media`** mode the session *is* the 300 s segment on disk, so the element
 * is the truth: play, pause and seek all go to it, and `playheadStore` mirrors
 * `currentTime` so the panels that do not use a media element still follow.
 *
 * In **`store`** mode the session is 48 h of tiled peaks and the element cannot
 * describe it — `currentTime` never leaves the first 300 s. So the rAF loop is
 * the truth, and the element is *followed* rather than followed: it is seeked to
 * `playhead mod segmentSec`, which is the same modulo the peaks were tiled with,
 * so what you hear is the part of the real recording that lines up with where
 * the cursor is.
 *
 * ## Why audio only sounds at 1x
 *
 * Above real time there is nothing honest to play. `playbackRate` is capped
 * around 16x in every browser and is unlistenable well before that, and a
 * 600x sweep would need 600 s of audio per second. So the element is paused
 * above 1x and the control says so, rather than silently producing a transport
 * whose sound and cursor disagree.
 */
export function AudioTransport({
  onElement,
  audioUrl,
  mode,
  durationSec,
  segmentSec,
  disabled,
  boundaries,
}: AudioTransportProps) {
  const { token } = theme.useToken()
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<number>(1)
  const [mirror, setMirror] = useState(0)

  useEffect(() => {
    onElement(audioRef.current)
    return () => onElement(null)
  }, [onElement])

  // Back to the start whenever the session itself changes.
  useEffect(() => {
    publishPlayhead('transport', 0)
    setMirror(0)
    setPlaying(false)
  }, [durationSec, mode])

  /** The clock. */
  useEffect(() => {
    if (!playing || disabled) return
    const audio = audioRef.current
    const audible = speed === 1

    if (mode === 'media') {
      if (audio) {
        audio.playbackRate = Math.min(4, speed)
        void audio.play().catch(() => setPlaying(false))
      }
      let raf = 0
      const step = () => {
        if (audio) publishPlayhead('transport', audio.currentTime)
        raf = requestAnimationFrame(step)
      }
      raf = requestAnimationFrame(step)
      return () => {
        cancelAnimationFrame(raf)
        audio?.pause()
      }
    }

    // store mode: rAF owns the playhead, the element trails it.
    if (audio) {
      if (audible) {
        audio.currentTime = playheadStore.get() % segmentSec
        void audio.play().catch(() => undefined)
      } else {
        audio.pause()
      }
    }

    let raf = 0
    let last = performance.now()
    const step = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      const next = playheadStore.get() + dt * speed
      publishPlayhead('transport', next > durationSec ? 0 : next)
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)

    /** Re-seek the element only when the modulo wraps. Seeking every frame
     *  would restart the decoder continuously and produce silence with clicks
     *  in it rather than audio. */
    let resync: ReturnType<typeof setInterval> | undefined
    if (audible && audio) {
      resync = setInterval(() => {
        const want = playheadStore.get() % segmentSec
        if (Math.abs(audio.currentTime - want) > 0.5) audio.currentTime = want
      }, 1000)
    }

    return () => {
      cancelAnimationFrame(raf)
      clearInterval(resync)
      audio?.pause()
    }
  }, [playing, speed, mode, durationSec, segmentSec, disabled])

  /** Human-speed mirror of a frame-rate store — same reasoning as
   *  `PlaybackBar`: the store ticks every frame and re-rendering this card at
   *  that rate would contaminate whichever panel is being measured. */
  useEffect(() => {
    const id = setInterval(() => setMirror(playheadStore.get()), 100)
    return () => clearInterval(id)
  }, [])

  const seek = (seconds: number) => {
    publishPlayhead('transport', seconds)
    setMirror(seconds)
    const audio = audioRef.current
    if (audio) audio.currentTime = mode === 'media' ? seconds : seconds % segmentSec
  }

  return (
    <Flex gap={token.marginSM} align="center" wrap>
      {/* Never `controls`: a second transport with its own idea of the playhead
          is exactly the two-writers problem the store's echo guard exists for. */}
      <audio ref={audioRef} src={audioUrl} preload="auto" loop={mode === 'store'} />

      <Button
        size="small"
        icon={playing ? <PauseOutlined /> : <PlayCircleOutlined />}
        disabled={disabled}
        onClick={() => setPlaying((p) => !p)}
      >
        {playing ? 'Pause' : 'Play'}
      </Button>

      <Space size={4}>
        <Tooltip title="Session seconds per real second. Audio only sounds at 1x — playbackRate is capped around 16x in every browser and unlistenable long before that, so above real time the element is paused and only the cursor moves.">
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            speed
          </Text>
        </Tooltip>
        <Segmented
          size="small"
          value={speed}
          onChange={(v) => setSpeed(v as number)}
          options={SPEEDS.map((s) => ({ label: `${s}×`, value: s }))}
        />
      </Space>

      <Tag color={speed === 1 ? 'green' : 'default'}>{speed === 1 ? 'audible' : 'silent'}</Tag>

      <Flex vertical style={{ flex: 1, minWidth: 260 }} gap={2}>
        <Slider
          style={{ margin: '2px 0' }}
          min={0}
          max={durationSec}
          step={durationSec / 10_000}
          value={mirror}
          disabled={disabled}
          tooltip={{ formatter: (v) => formatElapsed((v ?? 0) * 1000) }}
          onChange={seek}
        />
        <Tooltip
          title={`${boundaries.length} mic segment boundaries. A real session is a directory of ~5-minute Opus files, not one recording — every one of these is a file break, and they are the same anchors the chart shootout draws as annotations.`}
        >
          <div style={{ position: 'relative', height: 5, borderRadius: 2, background: '#e6ebf2', overflow: 'hidden' }}>
            {boundaries.map((b) => (
              <div
                key={b}
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${(b / Math.max(1, durationSec)) * 100}%`,
                  width: 'max(1px, 0.05%)',
                  background: WAVE_COLOR.segmentLine,
                }}
              />
            ))}
          </div>
        </Tooltip>
      </Flex>

      <Space size={4}>
        <Button
          size="small"
          onClick={() => {
            // One haul cycle, matching the initial framing — see AudioPage.
            rangeStore.set({ t0: 0, t1: Math.min(durationSec, 1200) })
          }}
        >
          Reset zoom
        </Button>
        <Text strong style={{ fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
          {formatElapsed(mirror * 1000)}
        </Text>
      </Space>
    </Flex>
  )
}

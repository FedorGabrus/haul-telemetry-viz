import type { AudioMode } from './types'

/**
 * How long a session is, and therefore which clock is authoritative.
 *
 * These two things are one control because they are one decision. A media
 * element can describe the session only when the session is the recording it
 * holds; past that its `currentTime` stops meaning anything about where the
 * cursor should be, and the playhead has to come from somewhere else. Splitting
 * them into two controls would let a user pick the combination that silently
 * pins every cursor to the first fraction of a percent of the waveform.
 */
export const SESSION_PRESETS = [
  { label: '300 s (real)', ms: 300_000, mode: 'media' as AudioMode },
  { label: '1 h', ms: 3600_000, mode: 'store' as AudioMode },
  { label: '48 h', ms: 48 * 3600_000, mode: 'store' as AudioMode },
] as const

export function modeForDuration(durationMs: number): AudioMode {
  return SESSION_PRESETS.find((p) => p.ms === durationMs)?.mode ?? 'store'
}

import type { ReactElement } from 'react'

/** Renders `useMapHealth`'s verdict over the map, or nothing when healthy. */
export function MapHealthBanner({ message }: { message: string | null }): ReactElement | null {
  if (!message) return null
  return (
    <div
      style={{
        position: 'absolute',
        left: 8,
        right: 8,
        top: 8,
        zIndex: 600,
        padding: '4px 8px',
        borderRadius: 4,
        background: 'rgba(180, 32, 32, 0.92)',
        color: '#fff',
        fontSize: 12,
        pointerEvents: 'none',
      }}
    >
      {message}
    </div>
  )
}

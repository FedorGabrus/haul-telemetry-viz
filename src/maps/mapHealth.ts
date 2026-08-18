import { useEffect, useState } from 'react'
import type { ErrorEvent as MlErrorEvent, Map as MlMap } from 'maplibre-gl'

/**
 * Make a MapLibre map say when it is not working.
 *
 * This exists because of a bug that survived a whole build: MapLibre 6's worker
 * URL 404s under a bundler (see `./maplibreWorker`), the `Worker` is
 * constructed anyway, and it simply never answers. Nothing throws, nothing is
 * logged, `addSource`/`addLayer` succeed — so the MapLibre panel drew an empty
 * basemap while its own caption reported the 5,310 features it had just added.
 *
 * The lesson generalises past that one bug: **a panel's own "I added the
 * geometry" readout is not evidence that geometry reached the screen.** The
 * only honest signals MapLibre offers are its `error` event and the fact that
 * `isStyleLoaded()` eventually flips true, so this watches both and puts the
 * answer where a person will see it.
 */

/** A style that has not settled by now is not slow, it is stuck. Tile fetches
 *  on a cold cache are well inside this even on a poor connection. */
export const STYLE_DEADLINE_MS = 8000

const STALLED =
  'style never finished loading — MapLibre is alive but its worker is not answering'

/**
 * Returns a human-readable problem, or null while the map is healthy.
 *
 * Takes a getter rather than the map itself because every panel here holds its
 * map in a ref: the map is created in an effect, so it does not exist yet when
 * this hook first runs and would never arrive through a dependency array.
 * `getMap` must be stable — wrap it in `useCallback`.
 */
export function useMapHealth(getMap: () => MlMap | null): string | null {
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let bound: MlMap | null = null
    const onError = (e: MlErrorEvent) => setMessage(e.error?.message ?? 'map error')
    const startedAt = performance.now()

    const poll = window.setInterval(() => {
      const map = getMap()
      if (!map) return
      if (bound !== map) {
        bound?.off('error', onError)
        map.on('error', onError)
        bound = map
      }
      // Healthy: stop polling, but leave the error listener attached — a tile
      // or glyph can still fail long after the style has settled.
      if (map.isStyleLoaded()) {
        window.clearInterval(poll)
        return
      }
      if (performance.now() - startedAt > STYLE_DEADLINE_MS) {
        setMessage(STALLED)
        window.clearInterval(poll)
      }
    }, 250)

    return () => {
      window.clearInterval(poll)
      bound?.off('error', onError)
    }
  }, [getMap])

  return message
}

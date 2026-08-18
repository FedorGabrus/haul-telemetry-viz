import { useEffect, useState } from 'react'

/** A minimal observable value.
 *
 *  Deliberately not React state. Three things in this harness change at frame
 *  rate — the view range during a benchmark flight, the shared cursor position,
 *  and the stale flag — and routing any of them through `setState` would
 *  re-render all five panels 60 times a second. That would make the harness
 *  itself the slowest thing on the page and the measurements meaningless.
 *
 *  Consumers therefore fall into two groups:
 *   - Chart adapters subscribe imperatively and push straight into the chart's
 *     own API (`setOption`, `setScale`, `relayout`), never through React.
 *   - Page chrome uses `useStore`, which does re-render, for values that change
 *     at human speed.
 */
export interface Store<T> {
  get: () => T
  set: (next: T) => void
  subscribe: (listener: () => void) => () => void
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()

  return {
    get: () => value,
    set: (next: T) => {
      if (next === value) return
      value = next
      for (const listener of listeners) {
        // One misbehaving subscriber must not stop the others from being
        // notified. Five chart libraries share these stores, and without this a
        // throw inside any one adapter silently freezes the whole page — and,
        // worse, aborts whichever benchmark flight was driving the update.
        try {
          listener()
        } catch (error) {
          console.error('[store] subscriber threw', error)
        }
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Subscribe a component to a store.
 *
 * `live` gates the subscription rather than the render. While a benchmark runs,
 * every panel except the one under test is switched to `live: false`: it keeps
 * displaying the last snapshot it saw and stops re-rendering entirely, so four
 * idle libraries cannot contaminate the fifth one's frame times.
 *
 * `useSyncExternalStore` is not used here precisely because it cannot be
 * conditionally unsubscribed while holding its last value.
 */
export function useStore<T>(store: Store<T>, live = true): T {
  const [value, setValue] = useState(store.get)

  useEffect(() => {
    if (!live) return
    // Re-read on (re)subscribe: the value may have moved on while paused.
    setValue(store.get())
    return store.subscribe(() => {
      setValue(store.get())
    })
  }, [store, live])

  return value
}

# data-viz-test

Visualisation test bed for haul-truck black box logger sessions.

## Stack

| | |
|---|---|
| Framework | React 19 |
| Language | TypeScript 6 (strict) |
| Build | Vite 8 |
| UI library | Ant Design 6 |
| Lint | Oxlint |

Ant Design is the UI layer. The theme lives in a single `ConfigProvider` in
`src/main.tsx` — prefer adding design tokens there over writing CSS.
`src/index.css` is deliberately near-empty (antd's own `reset.css` plus a
full-height root).

## Scripts

```sh
npm run dev      # dev server with HMR
npm run build    # tsc -b && vite build  (this is the type-check gate)
npm run lint     # oxlint
npm run preview  # serve the production build
```

## Sample data

`data/` holds a copy of one logger session, used for building out the
visualisations. Nothing reads it yet.

It is **gitignored** (the Opus audio is large binary data), so a fresh clone
won't have it — copy a session in from the recording library first.

| File | Contents |
|---|---|
| `accel_log-*.csv` | Timestamped accelerometer x / y / z samples |
| `raw_gps_log-*.txt` | Raw NMEA sentences |
| `mic-*.opus` | Segmented Opus audio |
| `file_anchors.jsonl` | Monotonic-to-wall-clock offsets for aligning streams |

The full session (including `sysmon`, `device.json` and `time_manifest.json`)
lives in the sibling `../recording/` tree.

## Chart library shootout

The app is currently one page comparing five charting libraries on the same data
through the same pipeline: **ECharts, uPlot, Plotly, Chart.js and Lightweight
Charts**, each drawing three stacked x/y/z strips.

It exists because the question "which library" could not be answered from docs.
The three things being judged are zoom/pan smoothness while data is refetching,
how each library links the cursor across its stacked strips, and how painful
annotations are.

Note what the harness has to fake. The sample sessions are ~11 minutes / 2675
rows, which is already inside the 2–4k points a chart actually draws — nothing
gets downsampled and every library looks identically smooth. Production sessions
are 2+ days, so `src/data/synth.ts` tiles the real trace into a multi-day buffer,
and `src/data/worker/` serves windows from a min/max pyramid off the main thread.

Controls worth knowing:

| Control | Why it is there |
|---|---|
| `latency` | Simulated fetch delay. At 0 there is no refetch to be smooth *during*, and every library scores the same. |
| `decimation` | How the last reduction to the target point count is done. Measured: both modes return **identical peaks** at every zoom level, because the min/max pyramid already did the heavy lifting and the final pass is never worse than ~4:1. The textbook "LTTB drops spikes" failure needs a high reduction ratio on raw data, which this pipeline never does. |
| `annotations` | 576 anchors means 575 contiguous bands — the case that hurts declarative annotation APIs. |
| `link cursors` | Off by default. On, every chart follows one shared cursor. |
| `Reset view` | Back to the start of the session at the current window span. Re-picking the same `window` preset does not do this — that control only fires when its value changes. |
| `Run all` | Scripted zoom/pan flight per panel, one at a time. Reports p95 frame time and long-frame count, not average FPS. |

Gestures are handled by the harness (`src/charts/gestures.ts`), not by any library — every built-in
zoom operates on the data the chart already holds, which under server-side windowing is just the
current window, so none of them can zoom out past it.

| Gesture | Result |
|---|---|
| drag, two-finger horizontal swipe | pan |
| pinch, ctrl+wheel | zoom |
| plain vertical scroll | left to the page — five tall panels stack up here |

**Finding: under server-side windowing, a library's scale must be pinned, not merely set.** uPlot
rescales its x axis to the data extent on every `setData`, and reports that rescale through its
`setScale` hook — which is the same hook a user pan arrives on. The decimated window is always
slightly wider than the query, so each fetch nudged the scale outward, the nudge was read as a pan,
and the pan triggered the next fetch. One flick started a loop that never converged: measured at
~900 ms of window growth per second, indefinitely, with nobody touching anything. Attribution was by
elimination — unchecking uPlot took one gesture from 7 range updates plus unbounded drift down to 1
update and zero drift. The fix is an explicit `scales.x.range` function returning the externally
owned range, which is also what the two-range contract asks for. **Any library in this position
needs the same audit: a hook that cannot distinguish "the user did this" from "you just did this" is
a feedback loop waiting for a trigger.**

**Finding: a per-event zoom step is a bug on any trackpad.** The first version zoomed a fixed ±15 %
per wheel *event*. A mouse wheel fires about three events per notch; a macOS trackpad fires fifty to
a hundred, including ~1.5 s of momentum events the OS synthesises *after the fingers lift*. Those
compound — `0.85^80 ≈ 2e-6` — so one flick took a one-hour window to eight milliseconds and kept
going after the gesture had visibly ended. Zoom has to be exponential in accumulated pixels, which
makes it associative: N small events compose to exactly what one large event would have done, so
total zoom is bounded by how far the fingers actually travelled. Wheel deltas are also batched into
one range change per animation frame; without that, each event synchronously repainted all fifteen
chart instances.

Benchmark numbers should be read from `npm run build && npm run preview` — in dev,
StrictMode double-invokes effects and Vite serves unminified modules. The tab must
also be visible, since browsers stop delivering animation frames to hidden tabs.

In dev, `window.__shootout` exposes the internal stores (see `src/lib/devtools.ts`).

## Next steps

- Parse NMEA to lat/lon for a track view.
- Add routing once there is more than one view.

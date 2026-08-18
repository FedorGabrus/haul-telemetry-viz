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
visualisations. The accelerometer CSV and NMEA log ship with the repo — they
are the texture the synthetic generators replay, so a fresh clone still looks
like a haul rather than noise on an invented road. `scripts/seed-data.mjs`
copies those text streams into `public/` so Vite can serve them; both shootouts
fall back to purely synthetic data if they are absent.

The Opus audio stays **gitignored** (large binary). Copy the rest of a session
in from the recording library if you need it.

| File | Tracked | Contents |
|---|---|---|
| `accel_log-*.csv` | yes | Timestamped accelerometer x / y / z samples |
| `raw_gps_log-*.txt` | yes | Raw NMEA sentences — 300 fixes at 1 Hz, ~800 x 700 m near Adelaide |
| `mic-*.opus` | no | Segmented Opus audio |
| `file_anchors.jsonl` | no | Monotonic-to-wall-clock offsets for aligning streams |

The full session (including `sysmon`, `device.json` and `time_manifest.json`)
lives in the sibling `../recording/` tree.

## Views

Two, behind `react-router-dom`. `src/App.tsx` mounts the router; `src/shell/AppShell.tsx`
holds the nav strip and the full-height layout, and each page keeps its own `Header` as a
sub-header. Both routes are lazy — deck.gl, OpenLayers, Leaflet and MapLibre together are
several megabytes, and the chart route must not pay for them.

| Route | View |
|---|---|
| `/charts` | the chart-library shootout |
| `/track` | the map-library shootout |

Both synthetic pipelines share one time base (`src/data/session.ts`): the same
`SESSION_START_MS`, `CYCLE_MS`, seed and PRNG, so the two views describe the same two days.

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
| `Benchmark all` | Scripted zoom/pan flight per panel, one at a time. Reports p95 frame time and long-frame count, not average FPS. Renamed from `Run all`: on `/track` it sat next to the playback transport wearing a play icon, which made a 75-second benchmark look like the way to watch the GPS. |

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

## GPS track shootout

`/track` is the same exercise for maps: one track, one camera, one library at a time,
comparing **deck.gl, MapLibre GL, Leaflet, OpenLayers and ECharts**.

`src/data/nmea.ts` parses the raw NMEA into struct-of-arrays. Four of its guards exist for
things the 5-minute sample hides and a 2-day session will not: `ddmm.mmmmm` coordinates
rather than degrees, `*XX` checksums, `A`/`V` fix validity, and an **empty course field
whenever the receiver cannot resolve a heading** — 82 of the sample's 300 fixes, which
`parseFloat` turns into NaN. `src/data/synthTrack.ts` then replays the real trace as one
haul cycle (out, dwell, back, dwell) with a few metres of per-lap lateral jitter, and
injects dropouts so `splitOnGaps` has something to split on. **A GPS track is not one
path**: drawn as a single line, every dropout is a straight teleport across the site.

Only one map is mounted at a time, over a shared camera store, so switching library keeps
the exact frame and the comparison is a direct A/B. It also keeps well clear of the
browser's live-WebGL-context ceiling, which evicts the oldest context silently rather than
throwing.

| Control | Why it is there |
|---|---|
| `LOD` | `full` hands every library all 169k fixes; `simplified` is Douglas-Peucker with prominent speed extrema preserved. Leaflet ignores this and always gets a pre-decimated buffer — see below. |
| `colour mode` | Only for MapLibre, and only because the interesting result there is a ceiling. |
| `gap` | What counts as a dropout. Set it to 5 minutes and the synthetic dropouts stop splitting the path. |
| `deck mode` | Interleaved renders deck.gl into MapLibre's own GL context, so the track can sit under the basemap labels. It is the only real difference between the two modes. |
| `aggregation` | Two days of laps re-drive the same road, so a plain path paints over itself. Dwell time is the question a path cannot answer. |
| `Centre on device` | Puts the marker in the middle of the panel at the current zoom. Deliberately not a zoom change — `Fit track` is the control that reframes. |
| `Follow` | Holds the camera on the device while the playhead runs. Off by default: the shared camera is what makes switching library an A/B, so moving it on its own changes what the page compares. Any pointer or wheel input over the map turns it back off. |

Every panel carries the same read-out in its top-right corner — clock, elapsed of total,
speed and heading, or an explicit *no fix* while the receiver is in a dropout. It is
rendered by `MapPanel` **outside** the adapter, so one implementation covers all five, no
library gets a nicer one than another, and nobody's `adapter LOC` moves because of it. It
samples the playhead on a 100 ms interval rather than subscribing: the playhead ticks every
frame, and re-rendering the panel's card at that rate would contaminate the frame times of
whichever library is being measured. The strip under the transport slider is the session's
coverage — the grey blocks are the 48 dropouts, which nothing displayed before.

**Finding: MapLibre 6 loads its worker from a URL a bundler will break, and fails
silently when it does.** The symptom was "only the satellite basemap works". MapLibre 6
externalised its web worker into a sibling dist file and resolves it at runtime as
``new URL(`./maplibre-gl-worker.mjs`, import.meta.url)``. Under Vite `import.meta.url` is
not the package directory, so that is a 404 — `/node_modules/.vite/deps/…` in dev, and
`/assets/…` in a production build, where Rollup cannot statically resolve the
template-literal form and therefore emits no worker asset at all. **Nothing throws.** The
`Worker` is constructed against the 404 and simply never answers; the actor was found
holding five unanswered messages. What breaks is exactly what MapLibre parses off the main
thread: vector tiles are fetched *inside* the worker, so Positron and Liberty issued zero
tile requests, and GeoJSON is tiled by geojson-vt in the worker, so **the entire MapLibre
panel's track and playhead never painted**. Raster tiles are fetched on the main thread,
which is why Esri imagery was the one thing that worked. The fix is
`src/maps/maplibreWorker.ts`: a `?worker&url` import handed to `setWorkerUrl()`, plus
`worker: { format: 'es' }` in `vite.config.ts` because that worker contains a variable
dynamic `import()`.

**Finding: a panel's own "I added the geometry" readout is not evidence that geometry
reached the screen.** The bug above survived a whole build because the MapLibre panel
cheerfully printed `chunked · 5,310 features · style 4ms` over an empty map. `addSource`
and `addLayer` both succeeded; they say nothing about whether anything was drawn. The only
honest signals MapLibre offers are its `error` event and `isStyleLoaded()` eventually
flipping true, so `src/maps/mapHealth.ts` now watches both and puts a banner over the map
when a style has not settled within 8 s.

**Finding: MapLibre's `line-gradient` cannot express per-vertex colour, and the ceiling is
256.** Verified in the installed maplibre-gl 6.4.0 rather than taken from docs.
`src/webgl/draw/draw_line.ts:42-52` bakes the gradient into a texture of width 256 and only
widens it — `clamp(nextPowerOfTwo(...), 256, maxTextureSize)` — when the expression is a
`step`. So an `interpolate` gradient cannot resolve more than 256 colours however many
stops it is given, while still paying to evaluate all of them. Worse, `lineMetrics: true`
makes geojson-vt explode multi-part geometry (`@maplibre/geojson-vt/src/convert.ts:124`)
and `line_bucket` resets distance per part, so **`line-progress` restarts at 0 for every
gap segment** — segments cannot share one expression, because they all see the same 0→1
domain. The mode that actually scales is ordinary data-driven `line-color` over
pre-chunked LineStrings.

**Finding: a deck.gl playhead cannot be driven by a repaint.** `TripsLayer.currentTime` is
a *layer* prop, so advancing the playhead means rebuilding the layer set — but the playhead
moves every frame, which is the reason it lives in a store rather than in React state.
`map.triggerRepaint()` looks like the answer and is not: it repaints MapLibre while
`currentTime` stays at whatever the last React render captured, so the trail silently
freezes at mount while every other panel's playhead moves. Pushing from an effect in the
parent is not enough either, because the overlay component calls `setProps` on every render
and would clobber the push with stale layers. The fix is one layer *builder* called from
both the render path and the store subscription. Measured: setting the playhead to +1 h and
+24 h now yields `currentTime` 3600 and 86400, which also confirms the seconds rebasing.

**Finding: a zoom number is not a scale until you say which tile size it is measured
against, and these libraries do not agree.** Measured at zoom 15, latitude -34.76:

| Library | how it was measured | world size | ground m/px |
|---|---|---|---|
| MapLibre 6.4 | `getBounds()` longitude span = `360/32768` exactly | `512 · 2^z` | **1.962** |
| deck.gl 9.3 | shares MapLibre's transform | `512 · 2^z` | **1.962** |
| OpenLayers 10.10 | `new View({zoom:15}).getResolution()` = 4.7773 | `256 · 2^z` | **3.925** |
| Leaflet 1.9 | `L.CRS.EPSG3857.scale(15)` = 8 388 608 | `256 · 2^z` | **3.925** |

Exactly a factor of two — **one whole zoom level**. Handed the same shared `zoom`, Leaflet
and OpenLayers were quietly drawing *four times the ground area* of everything else, which
makes both the visual A/B and any cross-library frame time meaningless. `src/maps/mercator.ts`
now carries the table and a `toTile256Zoom`/`fromTile256Zoom` pair that those two adapters
apply on both edges. Confirmed by tile requests rather than by eye: at a shared 15.409 all
three tiled panels now request the *same twelve* Esri tiles at z16, and a fractional zoom
survives a full round-trip through every panel unchanged.

**Finding: Leaflet snaps zoom to whole levels — and that was the smaller of two overlapping
bugs.** `zoomSnap: 1` is the default, so the shared camera's 15.409 landed at 15. That is
real and `zoomSnap: 0` fixes it, but it is worth recording that it masked the convention
error above: Leaflet looked wrong for a visible reason, which is a good way to stop looking
for the invisible one underneath. The earlier note here put the error at "30%"; with both
bugs counted it was closer to 4x in area.

An earlier version of this section claimed OpenLayers was a 512 px library and that the
camera fit had been "verified". It had been — against deck.gl and MapLibre only, which
share a convention with each other and with the fit. Agreement among the panels that were
already right is not verification.

**Finding: ECharts' built-in trail does not scale.** `series.effect` is the one thing it
does natively that every other panel hand-rolls, but it animates one symbol *per polyline*.
A few dozen polylines reads beautifully; thousands is a solid white wash over the track. It
is enabled below 250 polylines and the panel says which case you are looking at.

The other half of the ECharts answer is that there is no basemap: a cartesian grid in
Mercator metres draws the geometry correctly and tells you nothing about where the haul
road is.

**Finding: OpenLayers really is the only library here with a real per-vertex channel, and
it paints.** `ol/layer/WebGLVector` renders LineStrings (`WebGLPoints` is the points-only
class — that is the usual confusion) and `['line-metric']` reads the M ordinate of each
vertex, interpolated along every segment. Packing speed into an `XYM` geometry therefore
gives a true per-vertex gradient from one feature per gap segment, which is strictly more
than MapLibre's `line-gradient` can express. Observed painting a correctly speed-coloured
track over imagery. The renderer is flagged experimental by OpenLayers itself, `setStyle()`
rebuilds the whole GPU batch, and the layer needs an explicit `layer.dispose()` or its GL
context is never collected.

**Finding: a marker created in one effect and positioned in another is a marker that is
somewhere else.** All five panels had this, four ways, and none of them raised anything.
MapLibre added its playhead source with `features: []` inside an async style-ready poll, by
which time the effect that positions it had already run and bailed on a source that did not
exist — so there was no marker at all until the playhead moved, and none again after every
basemap swap. Leaflet parked its marker in the layer group that `colorBy` clears and
rebuilds, so changing the colour control threw the playhead back to the session start.
ECharts positions its marker in **pixels** via `convertToPixel`, and only the playhead path
placed it, so panning or zooming stranded it in screen space. deck.gl had no marker at all:
its only playback cue was a `TripsLayer` built with the same `getColor` as the `PathLayer`
under it, i.e. a 2.2x wider redraw of the line in identical colours.

The store cannot rescue any of this — `createStore.set` early-returns on an unchanged value
(`src/lib/store.ts:30`), so re-poking the playhead after mount does nothing. The rule the
adapters now follow is that a marker is created *and* positioned in one effect, from
`playheadStore.get()`, and `src/maps/playhead.ts` is the single resolver they all call.

**Finding: rebuilding the track re-stacks it over the marker.** Leaflet's canvas renderer
paints in the order layers were added *within a pane*, and OpenLayers draws unranked layers
in insertion order — so in both, the colour-change rebuild removed and re-added the track
on top of a marker that had been added before it. Fixed structurally rather than by
re-ordering calls: the Leaflet marker gets its own canvas in `markerPane` (z-index 600 vs
`overlayPane`'s 400), and the OpenLayers layers carry explicit `zIndex`. deck.gl and
MapLibre were already safe because their marker layers are added last on every rebuild.

**Finding: `lowerBound` makes a dropout look live.** It returns the first fix at or after
`t`, so scrubbing into a receiver dropout parked the marker on the *far* side of the gap,
indistinguishable from a real position. A 48 h session has 48 of them; a five-minute sample
has none, which is why it survived. `resolvePlayhead` reports `inGap` from the drawn
variant's own segments — not from `LoadedTrack.dropouts`, because `splitOnGaps` also
discards runs shorter than two fixes and opens holes that list does not contain — and every
adapter draws a muted marker for it.

**Finding: on ECharts, placing the marker cost more than drawing it.** Its marker is a
`graphic` in pixel space, so the camera path has to place it too — and doing that as a
second `setOption` after the one that moves the axes took its camera p95 from 166.7 ms to
**257.5 ms**, measured. Folding the marker into the same `setOption` put it back to 166.7 ms
exactly. The pixel position is now computed from `viewStore` arithmetic rather than
`convertToPixel`, which also removes the question of whether the axes exist yet: the grid
fills the canvas edge to edge, so it is the same two lines the axis extents are set from.

**Finding: the ECharts panel was drawing 22% too large, and nothing said so.**
`metresPerPixel` returns **ground** metres per pixel, which carries a `cos(latitude)`
term; `projectMetres` returns **Mercator** metres, which are equator-scaled and carry no
latitude term at all. The ECharts panel set its axis extents in the second frame using the
first frame's scale, and did the same in its drag handler — so the whole panel rendered at
`cos(-34.77)` of the correct scale. Measured rather than argued: at an identical shared
camera the track spanned **591 px** in ECharts against **487.5 px** in Leaflet, a ratio of
1.2123 where `1/cos` predicts 1.2173. After the fix, 487.0 against 487.5.

This is the same failure as the 256/512 tile convention above and it survived the sweep
that caught that one, because it is off by 1.22x rather than 4x — a map at 1.22x looks
entirely plausible. `mercatorMetresPerPixel()` now exists next to `metresPerPixel()` so the
two frames have names, and the panel uses one of them in all three places.

**Finding: the camera flight was not repeatable, which is the one thing it existed for.**
Its pan legs were absolute lon/lat deltas while its zoom leg was relative to whatever
camera the user had left behind, so the distance a pan covered on screen depended on page
state. At the default fit that worked out to 0.71 screen widths and **1.71 screen heights**
in 1.5 s — the map lurched nearly two frames diagonally and the track, a road rather than a
filled area, largely left the viewport. Pans are now fractions of the panel's own viewport,
which is the same gesture at any zoom. Within a single pass the old flight was still
self-consistent (every library restores to the same start camera), so it invalidated
comparisons *between* sessions rather than between libraries.

**Not fixed, and now written into the scorecard's own caveat:** the flight's 1.2 s rotate
leg is 18% of the camera run, and Leaflet and ECharts ignore bearing entirely — Leaflet's
camera subscriber calls `setView(centre, zoom)` and the ECharts one reads only longitude,
latitude and zoom. So for that leg those two render a still frame while the other three
re-render a rotating map, which flatters their camera column. Pitch is never exercised at
all, so the two panels that could pay for it never do.

### Scorecard

Median of four `Benchmark all` passes on the current flight, production build, tab visible,
Apple M4 via ANGLE/Metal at dpr 2, **Esri raster basemap**, 48 h at 1 Hz (169,170 fixes), LOD
`full`. Frame times, so lower is better; `jank` counts frames over 50 ms.

The default basemap has since moved to Liberty, so re-running this will not reproduce the
table: vector tiles are parsed in the worker and cost more under a moving camera than
Esri's raster ones. Switch the basemap control back to Satellite to compare against these
numbers.

| Library | Camera p95 | Camera jank | Playback p95 | Playback observed range |
|---|---|---|---|---|
| deck.gl + MapLibre | 17.2 ms | 14 | 191.7 ms | **100 - 310 ms** |
| MapLibre GL | 9.1 ms | 0 | 8.9 ms | 8.7 - 9.1 |
| Leaflet (canvas) | 9.3 ms | 0 | 9.2 ms | 8.9 - 9.2 |
| OpenLayers (WebGL) | 9.3 ms | 0 | 16.8 ms | **8.4 - 17.6** |
| ECharts (no basemap) | 170.4 ms | 47 | 133.4 ms | 117 - 142 |

**The playback column does not reproduce, and that range is the finding.** Across eight
passes in one working session, with **no change to `DeckGlPanel` between them**, deck.gl's
playback p95 ran 100.0, 108.1, 111.7, 127.2, 183.3, 191.7, 287.4, 310.2 ms — a factor of
three. OpenLayers moved between 8.4 and 17.6 with no change to its adapter either. Later
passes are consistently worse, including after a fresh page load and a 20 s idle, so this
looks like the machine rather than the page: sustained GPU benchmarking on a laptop clocks
down, and the two panels already near the frame budget are the two that show it. Anything
in this column needs re-taking on a cold machine before it is used to decide anything.

**And these are vsync-quantised, so read the small numbers as buckets, not measurements.**
Frame deltas on a 120 Hz display cluster at 8.3 ms and 16.7 ms; a p95 of 8.4 means almost
no frame missed and 16.7 means more than 5% doubled. The gap between those two values is
one dropped frame in twenty, not a doubling of cost — which is exactly how OpenLayers can
sit at 8.4 in one batch and 16.7 in another without anything about it changing.

The camera column is far more stable, and it moved for a real reason: **deck.gl fell from
33-37 ms to 17-25 ms when the flight's pan legs were fixed.** The old absolute-degree pan
swept 1.71 screen heights per leg and dragged in that much fresh tile area every frame; the
new viewport-relative one asks for a plausible gesture. The other four are unchanged by it,
because none of them was tile-bound at that scale.

Read those columns knowing what each panel was actually asked to do, because two of the
rows are not like-for-like:

- **Leaflet's 8.7 ms is on 18,318 pre-decimated points**, not 169,170. That handicap is the
  finding, not a caveat — it is the one library that forces a decimation stage.
- **ECharts is the only panel with no basemap to draw** and it is still the slowest by a
  wide margin, on decimated data.
- **deck.gl's playback number is a property of this adapter, not of deck.gl** — and half of
  it was one object literal. `TripsLayer.currentTime` is a layer prop, so the adapter
  rebuilds its whole layer set on every playhead tick, and each rebuild used to allocate a
  fresh `data` wrapper around the binary attributes. deck.gl compares that prop by identity
  before deciding whether to re-generate attributes, so ~170k vertices were being re-uploaded
  at playback rate. Hoisting the three payloads into `useMemo` is certainly right and cost
  nothing, but **the effect claimed for it here earlier does not survive the variance above**:
  the "231.5 ms before, 100-127 ms after" reading was taken inside the band this panel wanders
  across on its own, and later passes on the same code reached 310 ms. Treat the memo as a
  correctness fix, not a measured speed-up, until the column is re-taken on a cold machine.

So on this hardware nothing except ECharts struggles to *hold* a two-day track, and the
separation is in what each one costs to build and what colour it can express, not in raw
throughput. A 10 Hz session (1.7 M fixes) is where the WebGL panels should start to
separate from Leaflet, and has not been run.

Still unconfirmed, and read from library source rather than measured:

- **Leaflet's bottleneck should be projection, not drawing.** `Canvas._updatePoly` issues
  one `stroke()` per layer regardless of part count, so bucketing is the right shape; but
  `Polyline._projectLatlngs` allocates a `Point` per vertex on every zoom, *before*
  clipping and simplification, so `smoothFactor` cannot help. The pre-decimation this
  adapter gets is justified by that code read; the frame time above was taken *with* the
  decimation, so it does not test the claim.
- **Two deck.gl precision traps, both silent.** `PathLayer` declares `vertexPositions` as
  `float64`, so a `Float32Array` of positions makes deck.gl zero the fp64 low part —
  ~1.5-2 m of quantisation at this longitude. `TripsLayer` stores timestamps as float32,
  which cannot hold epoch milliseconds at all; deck.gl's own example rebases in
  milliseconds, which over two days leaves a 16 ms quantum. Both are handled in
  `src/maps/binary.ts` — which is also why packing lives in one shared module, since an
  adapter deriving its own would quietly break "same data, same pipeline". Deliberately
  feeding `Float32Array` positions and looking for stair-stepping is the experiment that
  would confirm the first one.

**Take the numbers from a production build with the tab focused and visible.** This is not
a formality. Same build, same URL, measured both ways: visible, the page fetches its style,
its glyphs and its tiles; **hidden, it fetches the style document and then not one tile —
raster or vector.** Browsers suspend animation frames in background tabs and MapLibre's
tile pipeline is driven from the render loop, so a hidden tab shows a map that has loaded
everything except the map. That is a *separate* cause from the worker bug above with an
almost identical signature, and having both at once is most of why the worker bug took so
long to find.

## Next steps

- Wire `parseAnchors()` to the real `file_anchors.jsonl` instead of fabricating boundaries.
- Give the accelerometer generator the fourth cycle phase the track generator has, so the
  accel `dump` window and the track's tip dwell line up (`src/data/session.ts`).
- Link the two views: the shared time base is already there, so a map playhead could drive
  the chart cursor.
- Re-take the playback column on a cold machine, and only then try to attribute deck.gl's cost. Memoising the binary payloads accounted
  for half of it; the next candidates are rebuilding only the trips layer rather than the
  whole set, and `MapboxOverlay.setProps` firing on every render as well as every tick.
- Run the scorecard again at 10 Hz (1.7 M fixes), which is where the libraries should
  actually separate.
- The planned `windowing: whole track / time window` control was cut. Whole-track is the
  normal map case; a time-window mode that re-slices around the playhead each frame would
  reproduce the chart page's "data changes under the gesture" pressure.

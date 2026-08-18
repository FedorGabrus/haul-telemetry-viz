/**
 * Give MapLibre a worker URL the bundler actually emits.
 *
 * **Import this module before constructing any MapLibre `Map`.** It is a
 * side-effect module: the import *is* the fix.
 *
 * MapLibre 6 externalised its web worker into a sibling dist file and resolves
 * it at runtime from `dist/maplibre-gl.mjs`:
 *
 * ```js
 * let t = import.meta.url.endsWith('-dev.mjs') ? 'maplibre-gl-worker-dev.mjs' : 'maplibre-gl-worker.mjs'
 * return new URL(`./${t}`, import.meta.url).href
 * ```
 *
 * Under a bundler that rewrites module URLs, `import.meta.url` is not the
 * package directory, so that resolves to a file which does not exist —
 * `/node_modules/.vite/deps/maplibre-gl-worker.mjs` in dev, `/assets/…` in a
 * production build. Rollup cannot statically resolve the template-literal form
 * either, so it emits no worker asset. Both are a 404.
 *
 * **Nothing throws.** The `Worker` is constructed against the 404 and simply
 * never answers; the actor's pending-message map just grows. The symptom is
 * therefore not an error but a set of silent omissions:
 *
 *  - raster tiles keep working, because they are fetched on the main thread —
 *    which is why the Esri satellite basemap was the only one that drew;
 *  - vector tiles are fetched *inside* the worker, so Positron and Liberty
 *    issued zero tile requests;
 *  - GeoJSON sources are tiled by geojson-vt *inside* the worker, so the whole
 *    MapLibre panel's track and playhead never painted — while the panel's own
 *    caption cheerfully reported the feature count it had just added.
 *
 * `?worker&url` makes Vite bundle the worker entry (resolving its relative
 * `./maplibre-gl-shared.mjs` import into it) and hand back a URL that exists in
 * both dev and build. It needs `worker: { format: 'es' }` in vite.config.ts:
 * the worker contains a variable dynamic `import()` that the default `iife`
 * worker format cannot bundle.
 */

import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { setWorkerUrl } from 'maplibre-gl'

setWorkerUrl(workerUrl)

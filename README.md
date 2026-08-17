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

## Next steps

- Pick a charting library — [`@ant-design/charts`](https://ant-design-charts.antgroup.com/)
  keeps the antd look, otherwise Recharts / uPlot (uPlot handles high sample counts well).
- Parse the accelerometer CSV and plot x / y / z against time.
- Parse NMEA to lat/lon for a track view.
- Add routing once there is more than one view.

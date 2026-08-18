// Copies the sample logger session's small text files into public/ so Vite can
// serve them over HTTP. `data/` is gitignored and lives outside publicDir, so
// the app cannot fetch from it directly.
//
// Runs automatically via the predev / prebuild npm scripts. Missing source
// files are a warning, not an error: the app falls back to a purely synthetic
// dataset if the seed traces are absent.

import { copyFile, mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'data')
const outDir = join(root, 'public', 'data')

// The seed streams each view replays. The mic segment is 3 MB of binary and
// every other file here is a few hundred KB, but the audio shootout needs real
// audio to play and real peaks to draw, so it ships with the rest.
//
// Named exactly rather than `*.opus`: a real session tree also contains partial
// copies truncated at a power-of-two boundary, and serving one of those would
// hand `decodeAudioData` a stream whose last Ogg page is short.
const WANTED = /\.(csv|jsonl|txt)$|^mic-21-49-46-000\.opus$/

let names
try {
  names = (await readdir(srcDir)).filter((n) => WANTED.test(n))
} catch {
  console.warn(`[seed-data] no ${srcDir} — the app will use synthetic texture only`)
  process.exit(0)
}

await mkdir(outDir, { recursive: true })
await Promise.all(names.map((n) => copyFile(join(srcDir, n), join(outDir, n))))

console.log(`[seed-data] copied ${names.length} file(s) to public/data: ${names.join(', ')}`)

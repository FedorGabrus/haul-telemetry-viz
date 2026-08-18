// Copies the sample logger session's small text files into public/ so Vite can
// serve them over HTTP. `data/` is gitignored and lives outside publicDir, so
// the app cannot fetch from it directly.
//
// Runs automatically via the predev / prebuild npm scripts. Missing source
// files are a warning, not an error: a fresh clone has no data/ at all, and the
// app falls back to a purely synthetic dataset in that case.

import { copyFile, mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'data')
const outDir = join(root, 'public', 'data')

// Only the small text streams. The .opus audio is megabytes of binary we have
// no use for here.
const WANTED = /\.(csv|jsonl)$/

let names
try {
  names = (await readdir(srcDir)).filter((n) => WANTED.test(n))
} catch {
  console.warn(`[seed-data] no ${srcDir} — the app will use synthetic data only`)
  process.exit(0)
}

await mkdir(outDir, { recursive: true })
await Promise.all(names.map((n) => copyFile(join(srcDir, n), join(outDir, n))))

console.log(`[seed-data] copied ${names.length} file(s) to public/data: ${names.join(', ')}`)

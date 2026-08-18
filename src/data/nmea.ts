/**
 * NMEA 0183 parser for the logger's raw GPS stream.
 *
 * DOM-free and allocation-conscious: this runs in a worker over a 2-day file.
 * Output is struct-of-arrays so it can be transferred to the main thread and
 * handed to a GPU layer without a reshape.
 *
 * The 5-minute sample session on disk is an unbroken happy path. A production
 * session is not, and every guard here exists for something the sample hides:
 * empty course fields while stationary, void fixes, truncated lines, and the
 * midnight rollovers a 2-day session crosses twice.
 */

/** Knots to metres per second. */
const KNOTS_TO_MS = 0.514444

export interface TrackBuffer {
  /** Epoch ms, UTC. */
  time: Float64Array
  /** Signed decimal degrees. */
  lat: Float64Array
  lon: Float64Array
  /** Ground speed, m/s. */
  speed: Float32Array
  /** Course over ground, degrees true. Never NaN — see `carriedCourse`. */
  course: Float32Array
  /** Altitude above mean sea level, metres. NaN where no GGA was seen. */
  alt: Float32Array
}

export interface ParseStats {
  lines: number
  /** Lines rejected because the `*XX` checksum did not match. */
  badChecksum: number
  /** Lines too short or otherwise unparseable. Truncation at the tail of a
   *  copied file is the usual cause. */
  malformed: number
  /** RMC sentences with status 'V', or GGA with fix quality 0. */
  voidFixes: number
  /** Fixes whose course field was empty and had to be carried forward. */
  carriedCourse: number
  fixes: number
}

/**
 * NMEA checksum: XOR of every character between '$' and '*'.
 *
 * Returns true when there is no checksum at all — some receivers omit it, and
 * dropping those lines would be worse than trusting them.
 */
function checksumOk(line: string): boolean {
  const star = line.lastIndexOf('*')
  if (star < 0) return true
  const expected = Number.parseInt(line.slice(star + 1, star + 3), 16)
  if (Number.isNaN(expected)) return false
  let sum = 0
  for (let i = 1; i < star; i++) sum ^= line.charCodeAt(i)
  return sum === expected
}

/**
 * `ddmm.mmmmm` / `dddmm.mmmmm` to signed decimal degrees.
 *
 * The degrees field is *not* fixed width — latitude has two digits and
 * longitude three — so the split is arithmetic rather than positional.
 */
function toDegrees(raw: string, hemisphere: string): number {
  const v = Number.parseFloat(raw)
  if (!Number.isFinite(v)) return Number.NaN
  const deg = Math.floor(v / 100)
  const min = v - deg * 100
  const dd = deg + min / 60
  return hemisphere === 'S' || hemisphere === 'W' ? -dd : dd
}

/** `hhmmss.ss` + `ddmmyy` to epoch ms. RMC is the only sentence carrying the
 *  date, which is also what makes it the anchor across midnight. */
function toEpochMs(hhmmss: string, ddmmyy: string): number {
  if (hhmmss.length < 6 || ddmmyy.length < 6) return Number.NaN
  const hh = Number.parseInt(hhmmss.slice(0, 2), 10)
  const mm = Number.parseInt(hhmmss.slice(2, 4), 10)
  const ss = Number.parseFloat(hhmmss.slice(4))
  const day = Number.parseInt(ddmmyy.slice(0, 2), 10)
  const month = Number.parseInt(ddmmyy.slice(2, 4), 10)
  const year = 2000 + Number.parseInt(ddmmyy.slice(4, 6), 10)
  if (!Number.isFinite(hh + mm + ss + day + month + year)) return Number.NaN
  return Date.UTC(year, month - 1, day, hh, mm, 0, 0) + ss * 1000
}

/** Time-of-day key used to join GGA onto the RMC fix it belongs to. */
function todKey(hhmmss: string): string {
  return hhmmss.slice(0, 9)
}

export function parseNmea(text: string): { track: TrackBuffer; stats: ParseStats } {
  const stats: ParseStats = {
    lines: 0,
    badChecksum: 0,
    malformed: 0,
    voidFixes: 0,
    carriedCourse: 0,
    fixes: 0,
  }

  // Sized from the RMC count; GGA data is merged in afterwards by time-of-day.
  const time: number[] = []
  const lat: number[] = []
  const lon: number[] = []
  const speed: number[] = []
  const course: number[] = []
  const rmcTod: string[] = []

  /** time-of-day -> altitude, from GGA. */
  const altByTod = new Map<string, number>()

  // Course is empty whenever the receiver cannot resolve a heading, which is
  // every sample the truck is stationary — the very first line of the sample
  // file. parseFloat('') is NaN, and a NaN bearing poisons anything that
  // orients a marker, so the last known heading is carried forward instead.
  let lastCourse = 0

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line.length < 7 || line.charCodeAt(0) !== 36 /* $ */) continue
    stats.lines++

    if (!checksumOk(line)) {
      stats.badChecksum++
      continue
    }

    const star = line.lastIndexOf('*')
    const body = star < 0 ? line : line.slice(0, star)
    const f = body.split(',')

    // Five talker IDs appear in a single sample file (GN/GP/GL/GA/GB), so the
    // sentence is identified by its last three characters, not by '$GNRMC'.
    const kind = f[0].slice(-3)

    if (kind === 'RMC') {
      if (f.length < 10) {
        stats.malformed++
        continue
      }
      if (f[2] !== 'A') {
        stats.voidFixes++
        continue
      }
      const t = toEpochMs(f[1], f[9])
      const la = toDegrees(f[3], f[4])
      const lo = toDegrees(f[5], f[6])
      if (!Number.isFinite(t) || !Number.isFinite(la) || !Number.isFinite(lo)) {
        stats.malformed++
        continue
      }

      const kn = Number.parseFloat(f[7])
      const cg = Number.parseFloat(f[8])
      if (Number.isFinite(cg)) lastCourse = cg
      else stats.carriedCourse++

      time.push(t)
      lat.push(la)
      lon.push(lo)
      speed.push(Number.isFinite(kn) ? kn * KNOTS_TO_MS : 0)
      course.push(lastCourse)
      rmcTod.push(todKey(f[1]))
    } else if (kind === 'GGA') {
      if (f.length < 10) {
        stats.malformed++
        continue
      }
      // Field 6 is fix quality; 0 means no fix, and its lat/lon are meaningless.
      if (f[6] === '0') {
        stats.voidFixes++
        continue
      }
      const a = Number.parseFloat(f[9])
      if (Number.isFinite(a)) altByTod.set(todKey(f[1]), a)
    }
  }

  const n = time.length
  stats.fixes = n

  const track: TrackBuffer = {
    time: Float64Array.from(time),
    lat: Float64Array.from(lat),
    lon: Float64Array.from(lon),
    speed: Float32Array.from(speed),
    course: Float32Array.from(course),
    alt: new Float32Array(n),
  }

  for (let i = 0; i < n; i++) {
    const a = altByTod.get(rmcTod[i])
    track.alt[i] = a === undefined ? Number.NaN : a
  }

  return { track, stats }
}

/** Median sample interval, used to derive a sane default gap threshold. */
export function medianFixIntervalMs(time: Float64Array): number {
  if (time.length < 2) return 1000
  const deltas = new Float64Array(time.length - 1)
  for (let i = 1; i < time.length; i++) deltas[i - 1] = time[i] - time[i - 1]
  deltas.sort()
  return deltas[deltas.length >> 1]
}

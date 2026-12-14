/** Lenient, deterministic parsing of durations and clock times from imported files. */
import type { DurationFormat, StartFormat } from './types'

const MAX_MS = 24 * 3600 * 1000

export const DURATION_FORMATS: { value: DurationFormat; label: string }[] = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'mmss', label: 'mm:ss' },
  { value: 'hmmss', label: 'h:mm:ss' },
  { value: 'minutes', label: 'Minutes (5 or 2.5)' },
  { value: 'seconds', label: 'Seconds (90)' },
  { value: 'quote', label: "2'30 (min'sec)" },
]

export const START_FORMATS: { value: StartFormat; label: string }[] = [
  { value: '24h', label: '24-hour (21:30)' },
  { value: '12h', label: '12-hour (9:30 PM)' },
]

function clean(raw: string): string {
  return raw
    .trim()
    .replace(/[‘’´`′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/\s+/g, ' ')
}

const num = (s: string) => Number(s.replace(',', '.'))
const ok = (ms: number) => (Number.isFinite(ms) && ms >= 0 && ms <= MAX_MS ? Math.round(ms) : null)

const UNIT_MS: Record<string, number> = {
  h: 3600000, hr: 3600000, hrs: 3600000, hour: 3600000, hours: 3600000, u: 3600000, uur: 3600000,
  m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000, minuut: 60000, minuten: 60000,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000, seconde: 1000, seconden: 1000, sek: 1000,
}

/** "1h 30m", "2 min 30 sec", "90s", "1u30" (Dutch: 1 hour 30). */
function parseUnits(s: string): number | null {
  const dutch = s.match(/^(\d+)\s*u\s*(\d{1,2})$/i)
  if (dutch) return Number(dutch[1]) * 3600000 + Number(dutch[2]) * 60000
  const re = /(\d+(?:[.,]\d+)?)\s*([a-z]+)\.?\s*/gi
  let total = 0, consumed = 0, m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const unit = UNIT_MS[m[2].toLowerCase()]
    if (!unit || m.index !== consumed) return null
    total += num(m[1]) * unit
    consumed = re.lastIndex
  }
  return consumed === s.length && consumed > 0 ? total : null
}

const colon3 = (s: string) => s.match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.,]\d+)?$/)
const colon2 = (s: string) => s.match(/^(\d+):(\d{1,2})(?:[.,]\d+)?$/)
const quote = (s: string) => s.match(/^(\d+)\s*'\s*(?:(\d{1,2})\s*(?:"|'')?)?$/)
const plain = (s: string) => /^\d+(?:[.,]\d+)?$/.test(s)

/** Duration → ms. Returns undefined for an empty cell, null when unparseable. */
export function parseDuration(raw: string, format: DurationFormat): number | null | undefined {
  const s = clean(raw)
  if (!s || s === '-' || s === '–') return undefined
  let m
  switch (format) {
    case 'mmss':
      if ((m = colon2(s))) return ok(Number(m[1]) * 60000 + Number(m[2]) * 1000)
      if ((m = colon3(s))) return ok(Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000)
      return null
    case 'hmmss':
      if ((m = colon3(s))) return ok(Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000)
      if ((m = colon2(s))) return ok(Number(m[1]) * 3600000 + Number(m[2]) * 60000)
      return null
    case 'minutes':
      return plain(s) ? ok(num(s) * 60000) : null
    case 'seconds':
      return plain(s) ? ok(num(s) * 1000) : null
    case 'quote':
      if ((m = quote(s))) return ok(Number(m[1]) * 60000 + Number(m[2] ?? 0) * 1000)
      return null
    default: {
      if ((m = colon3(s))) return ok(Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000)
      if ((m = colon2(s))) return ok(Number(m[1]) * 60000 + Number(m[2]) * 1000)
      if ((m = quote(s))) return ok(Number(m[1]) * 60000 + Number(m[2] ?? 0) * 1000)
      if (plain(s)) return ok(num(s) * 60000) // bare numbers in rundowns are minutes
      const u = parseUnits(s)
      return u === null ? null : ok(u)
    }
  }
}

const p2 = (n: number) => String(n).padStart(2, '0')

/** Clock time → "HH:MM:SS". Undefined for an empty cell, null when unparseable.
 *  An explicit AM/PM always wins; without it, 12h mode reads the hour as given. */
export function parseClock(raw: string, format: StartFormat): string | null | undefined {
  let s = clean(raw).toLowerCase()
  if (!s || s === '-' || s === '–') return undefined
  s = s.replace(/(\d)u(\d{2})\b/, '$1:$2').replace(/(\d)[.h](\d{2})/g, '$1:$2').replace(/\s*uur$/, '')
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|a|p)?$/)
    ?? (/^\d{4}$/.test(s) ? [s, s.slice(0, 2), s.slice(2), undefined, undefined] : null)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2] ?? 0), sec = Number(m[3] ?? 0)
  const ampm = m[4]?.[0]
  if (min > 59 || sec > 59) return null
  if (ampm) {
    if (h < 1 || h > 12) return null
    if (ampm === 'p' && h !== 12) h += 12
    if (ampm === 'a' && h === 12) h = 0
  } else {
    if (m[2] === undefined && format === '24h') return null // a bare "9" isn't a time
    if (h > 23) return null
  }
  return `${p2(h)}:${p2(min)}:${p2(sec)}`
}

export function clockToMs(hms: string): number {
  const [h, m, s] = hms.split(':').map(Number)
  return (h * 3600 + m * 60 + s) * 1000
}

export function msToClock(ms: number): string {
  const t = Math.round(((ms % 86400000) + 86400000) % 86400000 / 1000)
  return `${p2(Math.floor(t / 3600))}:${p2(Math.floor((t % 3600) / 60))}:${p2(t % 60)}`
}

export function formatDurationShort(ms: number): string {
  const t = Math.round(ms / 1000)
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60
  return h > 0 ? `${h}:${p2(m)}:${p2(s)}` : `${m}:${p2(s)}`
}

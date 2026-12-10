/** A time in its short form, for a pill or a chip: "<0.1s", "4.2s", "42s",
 *  "1m 05s", "1h 02m". Under 10 s it shows tenths; from 1 minute on, the
 *  smaller unit always has two digits. Each form rounds the time once, so
 *  9.96 s shows as "10s", not "10.0s", 59.6 s as "1m 00s", and 1 h 0 min
 *  59 s as "1h 01m". */
export function shortDuration(durationMs: number): string {
  const tenths = Math.round(durationMs / 100)
  if (tenths < 1) return '<0.1s'
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`
  return wholeUnits(Math.round(durationMs / 1000), Math.round(durationMs / 60_000))
}

/** A time that still runs, in the units of `shortDuration`: "0s" … "59s",
 *  "1m 00s", "1h 00m". It counts whole units and rounds down, so it never
 *  runs ahead of the clock and changes at most once a second. */
export function liveDuration(elapsedMs: number): string {
  const seconds = Math.floor(Math.max(0, elapsedMs) / 1000)
  return wholeUnits(seconds, Math.floor(seconds / 60))
}

const LESS_THAN_A_TENTH = 'less than 0.1 seconds'

/** A time in words, for a tooltip, a screen reader, or a model: "4.2
 *  seconds", "1 minute 5 seconds", "1 hour 2 minutes 5 seconds". It rounds
 *  as `shortDuration` does, but keeps the seconds of a time over an hour.
 *  `longDurationMs` reads it back. */
export function longDuration(durationMs: number): string {
  const tenths = Math.round(durationMs / 100)
  if (tenths < 1) return LESS_THAN_A_TENTH
  if (tenths < 100) return `${(tenths / 10).toFixed(1)} seconds`
  return secondsInWords(Math.round(durationMs / 1000))
}

const UNIT_MS = new Map([
  ['hour', 3_600_000], ['hours', 3_600_000],
  ['minute', 60_000], ['minutes', 60_000],
  ['second', 1000], ['seconds', 1000],
])

const WORD_COUNT = /^\d+(?:\.\d)?$/

/** The time that the words of `longDuration` tell, in milliseconds, as
 *  those words round it ("less than 0.1 seconds" gives 0); null for any
 *  other text. The words must be the very ones that `longDuration` writes
 *  for that time, so the units in another order, a unit twice, or a
 *  decimal on a unit other than seconds give null. */
export function longDurationMs(words: string): number | null {
  if (words === LESS_THAN_A_TENTH) return 0
  const parts = words.split(' ')
  if (parts.length % 2 !== 0) return null
  let total = 0
  for (let index = 0; index < parts.length; index += 2) {
    const unitMs = UNIT_MS.get(parts[index + 1])
    if (unitMs === undefined || !WORD_COUNT.test(parts[index])) return null
    total += Number(parts[index]) * unitMs
  }
  const ms = Math.round(total)
  return longDuration(ms) === words ? ms : null
}

/** A time that still runs, in words: "12 seconds", "1 minute 5 seconds".
 *  It rounds down, as `liveDuration` does. */
export function longLiveDuration(elapsedMs: number): string {
  const seconds = Math.floor(Math.max(0, elapsedMs) / 1000)
  return seconds === 0 ? '0 seconds' : secondsInWords(seconds)
}

// The short forms in whole units ("42s", "1m 05s", "1h 02m") of a time that
// the caller already rounded to whole `seconds` and to whole `minutes`. The
// final and the live time round in their own ways, but share these forms, so
// a time keeps its look when it stops.
function wholeUnits(seconds: number, minutes: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

function secondsInWords(total: number): string {
  return [
    count(Math.floor(total / 3600), 'hour'),
    count(Math.floor(total / 60) % 60, 'minute'),
    count(total % 60, 'second'),
  ].filter(Boolean).join(' ')
}

function count(value: number, unit: string): string | null {
  if (value === 0) return null
  return `${value} ${unit}${value === 1 ? '' : 's'}`
}

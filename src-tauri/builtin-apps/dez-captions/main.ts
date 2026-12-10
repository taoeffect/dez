// dez-captions: burns "karaoke" captions into a video, in the style of short-form
// talking-head edits: short pages of 2-4 UPPERCASE words on max 2 lines, the spoken word
// colored (green; keywords yellow) and enlarged, and a small scale "pop" of the whole block
// on each word change. Hard cuts between pages.
// Use: the captions of a short vertical video (the default sizes come from a 720x1280 clip).
// It is not for subtitles (lines of the speech at the bottom of the picture, a translation, a
// long or a wide video): make those with the subtitles filter of video ffmpeg.
//
// Call: apps invoke dez-captions, with the video clip as its input ("@a"), and the font of the
// user when the captions use one ("@a @c", see font). The run is one job, and the end of the run
// ends the jobs that it started: a clip of more than about a minute needs a larger
// timeout_seconds of the apps invoke call (default 300 s, at most 3600 s).
// A run that ends early keeps the transcripts of the chunks that it finished: a new run on the
// clip, with the same router, stt_model, and max_chunk, pays only for the rest.
//
// Inputs: one video clip with speech (Dez decodes its sound at 16 kHz, see manifest.json), and
// the font of the user that font names, if any.
//
// Pipeline
// 1. Voice activity from the sound -> chunks of speech cut at pauses (<= max_chunk s).
// 2. Each chunk is transcribed by a speech-to-text model (stt_model), so the text of each
//    chunk has exact start/end anchors.
// 3. Words are placed inside each chunk by their length over the voiced time, and their
//    boundaries snap to the short pauses inside the chunk.
// 4. Words -> pages -> an ASS subtitle file (libass), burned in with ffmpeg.
// The words go to /work/captions/<id>-words.json: fix a word or a time there and run
// again with {"words_file": "/work/captions/<id>-words.json"} to skip steps 1-3 (free).
//
// Limit: a run of an app makes at most 200 Dez tool calls, and the transcription takes about
// one for each chunk. A sound with more chunks than one run can transcribe (137 at parallel 8)
// fails before the first paid call: cut a longer clip into parts with video ffmpeg. Near that
// cap, a run skips the retries of failed chunks; a new run on the clip transcribes only those.
//
// REQUIRED parameter (but for a run on a words_file, which calls no model and needs no router)
//   router         the provider (router) whose models the run calls: "venice", "apimart",
//                  "openrouter", or "trustedrouter" (or another provider id, with stt_model given).
//                  HOW A MODEL CHOOSES IT: if the user named a router/provider, use that one.
//                  Else use the provider that you (the calling model) run on, when it is one of
//                  these. Else the first one the user has, in this order (best to worst, from
//                  testing): venice, apimart, openrouter, trustedrouter (check with model_list,
//                  e.g. filter "venice").
//                  Why: venice = verbatim text + word times from the model (most accurate);
//                  apimart = word times, but whisper-1 tidies repeats and fillers;
//                  openrouter = verbatim text, times aligned by the app (~0.1 s, sometimes 0.3 s);
//                  trustedrouter = times aligned by the app, and it throttles (HTTP 503).
//                  The run fails with a clear error when the router is missing, not set up, or
//                  when the user has no router at all.
//
// Default models for each router (chosen by testing; override with stt_model/keyword_model)
//   router         stt_model (speech to text)                   keyword_model (auto_keywords)
//   venice         venice/elevenlabs/scribe-v2  (word times)     venice/gemini-3-5-flash-lite
//   trustedrouter  trustedrouter/openai/whisper-large-v3         trustedrouter/google/gemini-3.1-flash-lite
//   apimart        apimart/whisper-1            (word times)     apimart/gemini-3.1-flash-lite-preview
//   openrouter     openrouter/elevenlabs/scribe-v2               openrouter/google/gemini-3.1-flash-lite
// A chunk that fails twice with the default model goes to the router's fallback models
// (venice: openai/whisper-large-v3; trustedrouter: mistralai/voxtral-mini-2602, openai/whisper-1;
// apimart: gpt-4o-transcribe; openrouter: openai/whisper-large-v3). A given stt_model has no fallback.
// A fallback that the user cannot use (gone at the provider, not in the user's list) is skipped.
// "word times": the model returns the time of each word, which the run uses as they are (most
// accurate). For the other models the run aligns the words to the sound itself (steps 3 above).
//
// Optional parameters
//   words_file     /work path of a words JSON ([{w,s,e,key?}]) to reuse; skips transcription and
//                  auto_keywords (its "key" marks are the keywords), so the run calls no model
//   stt_model      speech-to-text model: a full id ("venice/openai/whisper-large-v3") or an id
//                  within the router ("openai/whisper-large-v3"); default: the table above
//   font           the font of the words: the id of a font of the user, which is also an input
//                  ("@c", with "@a @c" as the inputs; the default when the inputs have one font),
//                  the file name of a shipped font (else the default, Montserrat-Black.otf, the
//                  font of the reference video; also Montserrat-ExtraBold.otf, Anton-Regular.ttf,
//                  NotoSans-Bold.ttf...), or a /work/*.ttf|otf path. Words with glyphs the font
//                  lacks switch the run to a shipped Noto face that has them.
//   uppercase      true
//   color          "#FFFFFF"   normal words
//   highlight      "#2BFF2B"   spoken word
//   keyword_color  "#FFE81A"   spoken word when it is a keyword
//   keywords       ["social", ...] words (case-insensitive) that use keyword_color
//   auto_keywords  false; true = a cheap LLM picks ~1 emphasis word per sentence (not with words_file)
//   keyword_model  text model for auto_keywords, full id or id within the router; default above
//   max_words      4     words per page
//   line_chars     14    max characters per line (2 lines per page)
//   The defaults below are measured on the reference video (720x1280):
//   font_size      0.0578 x video width (em size of the normal words)
//   position       0.82  middle between the 2 baselines (= the baseline of a 1-line page),
//                  fraction of the height
//   line_height    1.25  distance between the 2 baselines, x the em size
//   baseline_fix   0     nudge of every baseline, x the em size (+ = down)
//   active_scale   1.3   size of the spoken word (it grows up from the baseline)
//   pop            1.04  start width of the pop on each word change: a horizontal stretch of
//                  the block back to 1 (1 = no pop)
//   pop_ms         125   pop duration
//   outline        0.004 x width (black)
//   shadow         0.004 x width (50% black drop shadow)
//   hold_gap       0.8   s: a pause shorter than this keeps the page on screen
//   max_chunk      6     s: longest audio chunk sent to the STT model
//   parallel       speech-to-text requests at a time (default 8; trustedrouter 3, as it throttles)
//   words_only     false; true = stop after writing the words JSON (no video)
//   output         name of the output file (default <id>-captioned.mp4)

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { f32Samples, workFile } from 'dez-media'

const APP = 'dez-captions'
const KNOWN = ['router', 'words_file', 'stt_model', 'font', 'uppercase', 'color', 'highlight', 'keyword_color', 'keywords', 'auto_keywords', 'keyword_model', 'max_words', 'line_chars', 'font_size', 'position', 'active_scale', 'pop', 'pop_ms', 'outline', 'shadow', 'hold_gap', 'max_chunk', 'line_height', 'parallel', 'baseline_fix', 'words_only', 'output']

type Word = { w: string, s: number, e: number, key?: boolean }

// ---------------------------------------------------------------- routers

const ROUTER_ORDER = ['venice', 'apimart', 'openrouter', 'trustedrouter'] // best to worst
const DEFAULTS: Record<string, { stt: string, keywords: string, parallel?: number }> = {
  venice: { stt: 'venice/elevenlabs/scribe-v2', keywords: 'venice/gemini-3-5-flash-lite' },
  // trustedrouter throttles bursts (HTTP 503), so fewer requests at a time
  trustedrouter: { stt: 'trustedrouter/openai/whisper-large-v3', keywords: 'trustedrouter/google/gemini-3.1-flash-lite', parallel: 3 },
  apimart: { stt: 'apimart/whisper-1', keywords: 'apimart/gemini-3.1-flash-lite-preview' },
  openrouter: { stt: 'openrouter/elevenlabs/scribe-v2', keywords: 'openrouter/google/gemini-3.1-flash-lite' },
}

/** Speech-to-text models tried, in order, for chunks that failed twice with the default. */
const FALLBACKS: Record<string, string[]> = {
  venice: ['venice/openai/whisper-large-v3'],
  trustedrouter: ['trustedrouter/mistralai/voxtral-mini-2602', 'trustedrouter/openai/whisper-1'],
  apimart: ['apimart/gpt-4o-transcribe'],
  openrouter: ['openrouter/openai/whisper-large-v3'],
}

/** True when the user can use at least one model of this provider. */
async function routerAvailable(dez: any, router: string) {
  try {
    const list: string = await dez.sbp('dez.tools/model_list', { filter: router })
    return list.split('\n').some((l) => l.startsWith(`${router}/`))
  } catch { return false }
}

async function availableRouters(dez: any) {
  const out: string[] = []
  for (const r of ROUTER_ORDER) if (await routerAvailable(dez, r)) out.push(r)
  return out
}

const NO_ROUTER = `${APP}: no router is set up in Dez, so no speech-to-text model is available. Ask the user to add an API key for one of: Venice (best), APIMart, OpenRouter, TrustedRouter (Dez settings > providers), then run again.`

/** The full model id: an id within the router gets the router prefix; another router's id fails. */
function resolveModel(router: string, given: string | undefined, fallback: string | undefined, what: string) {
  if (!given) {
    if (!fallback) throw new RangeError(`${APP}: router "${router}" has no default ${what}; give its full id in the parameter ${what === 'speech-to-text model' ? 'stt_model' : 'keyword_model'}.`)
    return fallback
  }
  if (given.startsWith(`${router}/`)) return given
  const other = ROUTER_ORDER.find((r) => given.startsWith(`${r}/`))
  if (other) throw new RangeError(`${APP}: the ${what} "${given}" belongs to ${other}, but router is "${router}". Use a model of ${router}, or set router to "${other}".`)
  return `${router}/${given}`
}

async function checkModel(dez: any, id: string, what: string, router: string) {
  try { await dez.sbp('dez.tools/model_info', { model: id, only: 'cost' }) } catch (e) {
    throw new RangeError(`${APP}: the ${what} "${id}" is not available to this user on ${router}: ${String((e as Error).message ?? e).slice(0, 300)}`)
  }
}

const r3 = (x: number) => Math.round(x * 1000) / 1000
/** `count` things, as in `1 chunk`, `12 chunks`, `1 failed chunk`. */
const countOf = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'}`

// ---------------------------------------------------------------- voice activity

function frameDb(samples: Float32Array, rate: number, hop = 0.01) {
  const n = Math.round(rate * hop), count = Math.floor(samples.length / n)
  const db = new Float64Array(count)
  for (let f = 0; f < count; f++) {
    let sum = 0
    for (let i = f * n; i < (f + 1) * n; i++) sum += samples[i] * samples[i]
    db[f] = 10 * Math.log10(sum / n + 1e-12)
  }
  return db
}

function percentile(a: Float64Array, p: number) {
  const s = Array.from(a).sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}

/** Voiced runs [start, end] in seconds, merging runs that are closer than minGap. */
function voicedRuns(voiced: boolean[], from: number, to: number, minGap: number, minRun: number, hop = 0.01) {
  const runs: [number, number][] = []
  let start = -1
  for (let f = from; f <= to; f++) {
    const v = f < to && voiced[f]
    if (v && start < 0) start = f
    if (!v && start >= 0) { runs.push([start * hop, f * hop]); start = -1 }
  }
  const merged: [number, number][] = []
  for (const r of runs) {
    const last = merged[merged.length - 1]
    if (last && r[0] - last[1] < minGap) last[1] = r[1]
    else merged.push([r[0], r[1]])
  }
  return merged.filter((r) => r[1] - r[0] >= minRun)
}

/** Chunks of speech, cut at pauses, each at most maxChunk seconds. */
function makeChunks(voiced: boolean[], maxChunk: number) {
  const fine = voicedRuns(voiced, 0, voiced.length, 0.1, 0.06)
  // group fine runs at pauses >= 0.35 s
  let groups: [number, number][][] = []
  for (const r of fine) {
    const g = groups[groups.length - 1]
    if (g && r[0] - g[g.length - 1][1] < 0.35) g.push(r)
    else groups.push([r])
  }
  // split long groups at their best internal pause
  const out: [number, number][][] = []
  const split = (g: [number, number][]) => {
    const dur = g[g.length - 1][1] - g[0][0]
    if (dur <= maxChunk || g.length < 2) { out.push(g); return }
    let best = 1, bestScore = -1
    for (let i = 1; i < g.length; i++) {
      const gap = g[i][0] - g[i - 1][1]
      const pos = (g[i][0] - g[0][0]) / dur
      const score = gap * (1.2 - Math.abs(pos - 0.5))
      if (score > bestScore) { bestScore = score; best = i }
    }
    split(g.slice(0, best)); split(g.slice(best))
  }
  groups.forEach(split)
  groups = out
  return groups.map((g) => ({ start: g[0][0], end: g[g.length - 1][1], runs: g }))
}

/** Vowel-band (250-2500 Hz) level in dB, 10 ms frames, smoothed over 50 ms. */
function vowelEnvelope(samples: Float32Array, rate: number) {
  const hp = Math.exp(-2 * Math.PI * 250 / rate), lp = Math.exp(-2 * Math.PI * 2500 / rate)
  const y = new Float32Array(samples.length)
  let xh = 0, yh = 0, yl = 0
  for (let i = 0; i < samples.length; i++) {
    yh = hp * (yh + samples[i] - xh); xh = samples[i] // one-pole high-pass
    yl = (1 - lp) * yh + lp * yl // one-pole low-pass
    y[i] = yl
  }
  const db = frameDb(y, rate)
  const sm = new Float64Array(db.length)
  for (let i = 0; i < db.length; i++) { let s = 0, n = 0; for (let k = -2; k <= 2; k++) if (db[i + k] !== undefined) { s += db[i + k]; n++ } sm[i] = s / n }
  return sm
}

/**
 * Aligns the words of one chunk to its sound: picks word boundaries among the pauses between
 * voiced runs and the dips of the vowel-band level inside them, so that each word's duration
 * best fits its expected duration (syllables x the chunk's speaking rate). Dynamic programming.
 */
function alignChunk(words: string[], runs: [number, number][], env: Float64Array, hop = 0.01): Word[] {
  const N = words.length
  if (!N) return []
  type Cut = { end: number, start: number, bonus: number, pause: boolean }
  const cuts: Cut[] = [{ end: runs[0][0], start: runs[0][0], bonus: 0, pause: false }]
  for (let r = 0; r < runs.length; r++) {
    const a = Math.ceil(runs[r][0] / hop) + 4, b = Math.floor(runs[r][1] / hop) - 4
    for (let f = a; f <= b; f++) {
      if (!(env[f] <= env[f - 1] && env[f] <= env[f + 1])) continue
      let lmax = env[f], rmax = env[f]
      for (let k = f; k >= Math.max(a - 4, f - 15); k--) lmax = Math.max(lmax, env[k])
      for (let k = f; k <= Math.min(b + 4, f + 15); k++) rmax = Math.max(rmax, env[k])
      const depth = Math.min(lmax, rmax) - env[f]
      if (depth >= 1) cuts.push({ end: f * hop, start: f * hop, bonus: 0.25 * Math.min(depth, 9) / 9, pause: false })
    }
    // a short gap can be a stop consonant inside a word ("cre-d-it"): weight a pause by its length
    if (r + 1 < runs.length) { const g = runs[r + 1][0] - runs[r][1]; cuts.push({ end: runs[r][1], start: runs[r + 1][0], bonus: 0.1 + 0.6 * Math.min(1, Math.max(0, (g - 0.12) / 0.2)), pause: true }) }
  }
  cuts.push({ end: runs[runs.length - 1][1], start: runs[runs.length - 1][1], bonus: 0, pause: false })
  const C = cuts.length
  const weight = words.map((w) => 0.35 + syllables(w) + (/[,.;:!?]$/.test(w) ? 0.3 : 0))
  const speech = runs.reduce((x, r) => x + r[1] - r[0], 0)
  const unit = speech / weight.reduce((x, y) => x + y, 0)
  // pauses spanned between two cuts (penalty: a word should not run over a pause)
  const pauseIdx = cuts.map((c, i) => (c.pause ? i : -1)).filter((i) => i >= 0)
  const segCost = (i: number, a: number, b: number) => {
    let d = cuts[b].end - cuts[a].start, pen = 0
    for (const p of pauseIdx) if (p > a && p < b) { const g = cuts[p].start - cuts[p].end; d -= g; pen += g > 0.3 ? 4 : g > 0.2 ? 1 : 0.15 }
    if (d < 0.05) return Infinity
    const x = Math.log(d / (weight[i] * unit))
    const punct = b < C - 1 && cuts[b].pause && /[,.;:!?]$/.test(words[i]) ? 0.3 : 0
    return x * x + pen - (b < C - 1 ? cuts[b].bonus + punct : 0)
  }
  // f[i][c]: best cost with word i ending at cut c
  const f = Array.from({ length: N }, () => new Float64Array(C).fill(Infinity))
  const from = Array.from({ length: N }, () => new Int32Array(C).fill(-1))
  for (let c = 1; c < C; c++) f[0][c] = segCost(0, 0, c)
  for (let i = 1; i < N; i++) {
    for (let c = i + 1; c < C; c++) {
      for (let a = i; a < c; a++) {
        if (f[i - 1][a] === Infinity) continue
        if (cuts[c].end - cuts[a].start > 3) continue
        const v = f[i - 1][a] + segCost(i, a, c)
        if (v < f[i][c]) { f[i][c] = v; from[i][c] = a }
      }
    }
  }
  if (f[N - 1][C - 1] === Infinity || N >= C) return placeWords(words, runs) // fallback: proportional
  const ends: number[] = new Array(N)
  let c = C - 1
  for (let i = N - 1; i >= 0; i--) { ends[i] = c; c = i > 0 ? from[i][c] : 0 }
  return words.map((w, i) => {
    const a = i === 0 ? 0 : ends[i - 1]
    return { w, s: r3(cuts[a].start), e: r3(cuts[ends[i]].end) }
  })
}

// ---------------------------------------------------------------- text

const syllables = (w: string) => {
  const m = w.toLowerCase().replace(/[^a-z\u00c0-\u024f]/g, '').match(/[aeiouy\u00e0-\u00ff]+/g)
  const n = m ? m.length : 1
  return Math.max(1, w.toLowerCase().endsWith('e') && n > 1 ? n - 1 : n)
}

function cleanTranscript(text: string) {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)|<[^>]*>|\*[^*]*\*/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
}

/** Places the words of one chunk over its voiced time. */
function placeWords(words: string[], runs: [number, number][]): Word[] {
  if (words.length === 0) return []
  const weight = words.map((w) => 0.35 + syllables(w) + (/[,.;:!?]$/.test(w) ? 0.4 : 0))
  const total = weight.reduce((a, b) => a + b, 0)
  const speech = runs.reduce((a, r) => a + r[1] - r[0], 0)
  // speech-time -> real time
  const toReal = (t: number) => {
    let acc = 0
    for (const r of runs) {
      const d = r[1] - r[0]
      if (t <= acc + d + 1e-9) return r[0] + (t - acc)
      acc += d
    }
    return runs[runs.length - 1][1]
  }
  // speech-time positions of run boundaries (the pauses inside the chunk)
  const pauses: number[] = []
  { let acc = 0; for (let i = 0; i < runs.length - 1; i++) { acc += runs[i][1] - runs[i][0]; pauses.push(acc) } }
  const bounds = [0]
  let acc = 0
  for (let i = 0; i < words.length; i++) { acc += weight[i]; bounds.push((acc / total) * speech) }
  // snap inner boundaries to a nearby pause (each pause used once), so words do not span pauses
  const used = new Set<number>()
  const tol = Math.max(0.12, speech / words.length * 0.6)
  for (let b = 1; b < words.length; b++) {
    let best = -1, bestD = tol
    pauses.forEach((p, i) => { const d = Math.abs(p - bounds[b]); if (!used.has(i) && d < bestD) { bestD = d; best = i } })
    if (best >= 0) { used.add(best); bounds[b] = pauses[best] }
  }
  for (let b = 1; b <= words.length; b++) bounds[b] = Math.max(bounds[b], bounds[b - 1] + 0.04)
  const res: Word[] = []
  for (let i = 0; i < words.length; i++) {
    // a word that starts right at a pause starts at the next run (toReal of the boundary is the run end)
    let s = toReal(bounds[i]); const e = toReal(bounds[i + 1])
    for (const r of runs) if (Math.abs(s - r[1]) < 1e-6) { const nxt = runs[runs.indexOf(r) + 1]; if (nxt) s = nxt[0] }
    res.push({ w: words[i], s: r3(s), e: r3(Math.max(e, s + 0.04)) })
  }
  return res
}

// ---------------------------------------------------------------- Dez helpers
// The readers of the texts of Dez tools are exported for their test against Dez's own writers
// of those texts (tests/builtin-apps/captionsApp.test.ts).

export const handles = (text: string) => [...text.matchAll(/Made the [a-z ]+ @(&\d+)\./g)].map((m) => m[1])
export const jobId = (text: string) => text.match(/Started the job (j-[\w-]+)/)?.[1]

export function jobBlocks(text: string) {
  const out: Record<string, { status: string, body: string }> = {}
  for (const m of text.matchAll(/<job id="([^"]+)"[^>]*status="([^"]+)"[^>]*>([\s\S]*?)<\/job>/g)) out[m[1]] = { status: m[2], body: m[3] }
  return out
}

export const LIMIT = /jobs of this reply are open|most at one time/

/** Starts a job; when the reply's limit of open jobs is reached, waits for a job of this run, or
 *  pauses when none ends, and tries again. */
async function startJob(dez: any, pool: Record<string, any>, tool: string, args: any): Promise<string> {
  for (let t = 0; t < 60; t++) {
    try {
      const id = jobId(await dez.sbp(tool, args))
      if (!id) throw new Error(`${APP}: ${tool} started no job.`)
      return id
    } catch (e) {
      if (!LIMIT.test(String((e as Error)?.message ?? e))) throw e
      // With no job of this run that runs, jobs_wait gives no job at once (and no error): the open
      // jobs are the model's own, so give them time to end, or each try makes 2 tool calls at once.
      const ended = await dez.sbp('dez.tools/jobs_wait', {}).then(jobBlocks, () => ({}))
      Object.assign(pool, ended)
      if (!Object.keys(ended).length) await new Promise((r) => setTimeout(r, 2000))
    }
  }
  throw new Error(`${APP}: too many open jobs in this reply; wait for the other jobs, then run again.`)
}

/** Waits until each job has a result in the pool. */
async function waitFor(dez: any, pool: Record<string, any>, ids: string[]) {
  const left = ids.filter((j) => !pool[j])
  if (left.length) Object.assign(pool, jobBlocks(await dez.sbp('dez.tools/jobs_wait', { jobs: left.join(' ') })))
}

export const modelText = (body: string) => {
  const m = body.match(/The text that the model gave[^\n]*\n([\s\S]*)$/)
  return m ? m[1].trim() : ''
}

/** The name of the file in /work/ with the word times of a transcription job, from its result. */
export const timesFile = (body: string) => body.match(/\/work\/(transcript-[^\s,]+?\.json)/)?.[1]

/** The path of a font: a shipped font by its file name, a font input of the run by its id
 *  ("@c"), or a font file in /work/. */
function fontPath(dez: any, spec: unknown): string {
  const shipped = dez.fonts.find((f: any) => f.file === spec)
  if (shipped) return shipped.path
  const input = dez.inputs.find((i: any) => i.kind === 'font' && `@${i.id}` === spec)
  if (input) return input.path
  if (typeof spec !== 'string' || !spec.startsWith('/work/')) throw new RangeError(`${APP}: the font ${JSON.stringify(spec)} is neither the file name of a shipped font (such as "Montserrat-Black.otf"), nor the id of a font input of the run (such as "@c", with "@a @c" as the inputs), nor a font file in /work/ (such as "/work/title.ttf").`)
  return workFile(dez.workFolder, spec).path
}

/** Chunks that one ffmpeg job cuts. */
const BATCH = 20
// The most Dez tool calls of one run of an app (APP_RUN_MAX_TOOL_CALLS, src/model/tools/appsTool.ts).
const MAX_TOOL_CALLS = 200
// The calls that the guard of main keeps for retries: one retry round of a whole failed batch (a
// model_invoke call for each chunk and a wait for each group of `parallel`), so that a short burst
// of errors (HTTP 503/429) on any one batch gets its second try, also at the most chunks of a run.
// More retry rounds, the checks of the fallback models, and the waits for open jobs use what is
// left; a retry round that does not fit in the calls that are left is skipped (main).
const spareCalls = (parallel: number) => BATCH + Math.ceil(BATCH / parallel)

/** The tool calls of the transcription of `count` chunks, as main makes them: for each BATCH of
 *  chunks one ffmpeg job and its wait, and for each group of `parallel` chunks their model_invoke
 *  calls and one wait. */
function transcriptionCalls(count: number, parallel: number) {
  let calls = 0
  for (let b = 0; b < count; b += BATCH) {
    const n = Math.min(BATCH, count - b)
    calls += 2 + n + Math.ceil(n / parallel)
  }
  return calls
}

// ---------------------------------------------------------------- ASS

const assColor = (hex: string) => {
  const h = hex.replace('#', '')
  return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase()
}
const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100))
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60, c = cs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}
const assEscape = (t: string) => t.replace(/[{}\\]/g, '')

/** Pages of words: up to maxWords and 2 lines of lineChars, cut at sentence ends and pauses. */
function makePages(words: Word[], maxWords: number, lineChars: number) {
  const pages: Word[][] = []
  let cur: Word[] = []
  const len = (ws: Word[]) => ws.reduce((a, w) => a + w.w.length, 0) + Math.max(0, ws.length - 1)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const prev = cur[cur.length - 1]
    if (cur.length && (cur.length >= maxWords || len([...cur, w]) > lineChars * 2 - 2 || w.s - prev.e > 0.45 || (/[.!?]$/.test(prev.w) && cur.length >= 1))) { pages.push(cur); cur = [] }
    cur.push(w)
  }
  if (cur.length) pages.push(cur)
  return pages
}

function lineBreak(texts: string[], lineChars: number) {
  const full = texts.join(' ').length
  if (full <= lineChars || texts.length < 2) return -1
  let best = -1, bestCost = Infinity
  for (let i = 1; i < texts.length; i++) {
    const a = texts.slice(0, i).join(' ').length, b = texts.slice(i).join(' ').length
    const cost = Math.max(a, b) + (b > a ? 0.5 : 0) // prefer the top line longer
    if (cost < bestCost) { bestCost = cost; best = i }
  }
  return best
}

// ---------------------------------------------------------------- main

export default async function main(p: Record<string, any>, dez: any) {
  // The tool calls that the run made: each dez.sbp call counts toward the cap of the run
  // (MAX_TOOL_CALLS), also a call that Dez refuses
  let callsMade = 0
  const sbp = dez.sbp
  dez = { ...dez, sbp: (selector: string, args?: unknown) => { callsMade++; return sbp(selector, args) } }
  for (const k of Object.keys(p)) if (!KNOWN.includes(k)) throw new RangeError(`${APP}: unknown parameter "${k}". Known: ${KNOWN.join(', ')}`)
  if (p.keywords != null && !(Array.isArray(p.keywords) && p.keywords.every((k: unknown) => typeof k === 'string'))) {
    throw new RangeError(`${APP}: keywords is a list of words, as in {"keywords": ["social"]}, not ${JSON.stringify(p.keywords)}.`)
  }
  // The inputs keep the order of the call, so the font of the captions can come first ("@c @a")
  const input = dez.inputs.find((i: any) => i.kind !== 'font')
  if (!input || input.kind !== 'video') throw new RangeError(`${APP} needs one video clip in inputs, as "@a".`)
  const fontInputs = dez.inputs.filter((i: any) => i.kind === 'font')
  if (p.font == null && fontInputs.length > 1) {
    throw new RangeError(`${APP}: the inputs have ${fontInputs.length} fonts (${fontInputs.map((i: any) => `@${i.id}`).join(' ')}): name the font of the captions in "font", as {"font": "@${fontInputs[0].id}"}.`)
  }

  // ---- router (required, but for a run on a words file)
  // A run on a words file calls no model: the file gives the words and their keyword marks
  // ("key"), so it skips auto_keywords, and needs no router (given or set up) and no model id
  const router = typeof p.router === 'string' ? p.router.trim().toLowerCase() : ''
  if (!router && !p.words_file) {
    const have = await availableRouters(dez)
    if (!have.length) throw new RangeError(NO_ROUTER)
    throw new RangeError(`${APP}: the parameter "router" is required. Use the router the user named; else the provider that you run on, if it is one of ${ROUTER_ORDER.join(', ')}; else the first available in that order. Available to this user: ${have.join(', ')}. Example: {"router": "${have[0]}"}`)
  }
  const pickKeywords = Boolean(p.auto_keywords) && !p.words_file
  if (!p.words_file && !(await routerAvailable(dez, router))) {
    const have = await availableRouters(dez)
    if (!have.length) throw new RangeError(NO_ROUTER)
    throw new RangeError(`${APP}: router "${router}" is not set up for this user (no models). Available routers: ${have.join(', ')}. Run again with one of them, e.g. {"router": "${have[0]}"}.`)
  }
  const sttModel = p.words_file ? '' : resolveModel(router, p.stt_model, DEFAULTS[router]?.stt, 'speech-to-text model')
  const keywordModel = pickKeywords ? resolveModel(router, p.keyword_model, DEFAULTS[router]?.keywords, 'keyword model') : ''
  if (!p.words_file) await checkModel(dez, sttModel, 'speech-to-text model', router)
  if (pickKeywords) await checkModel(dez, keywordModel, 'keyword model', router)

  const o = {
    sttModel,
    font: p.font ?? (fontInputs.length ? `@${fontInputs[0].id}` : 'Montserrat-Black.otf'),
    uppercase: p.uppercase ?? true,
    color: p.color ?? '#FFFFFF', highlight: p.highlight ?? '#2BFF2B', keywordColor: p.keyword_color ?? '#FFE81A',
    keywords: (p.keywords ?? []).map((k: string) => k.toLowerCase()),
    autoKeywords: pickKeywords,
    keywordModel,
    maxWords: p.max_words ?? 4, lineChars: p.line_chars ?? 14,
    fontSize: p.font_size ?? 0.0578, position: p.position ?? 0.82,
    activeScale: p.active_scale ?? 1.3, pop: p.pop ?? 1.04, popMs: p.pop_ms ?? 125,
    outline: p.outline ?? 0.004, shadow: p.shadow ?? 0.004, holdGap: p.hold_gap ?? 0.8,
    maxChunk: p.max_chunk ?? 6, lineHeight: p.line_height ?? 1.25, baselineFix: p.baseline_fix ?? 0,
    parallel: Math.max(1, Math.min(20, p.parallel ?? DEFAULTS[router]?.parallel ?? 8)),
  }
  // a wrong or missing font fails here, before the paid transcription (a shipped font is a file)
  if (!(await stat(fontPath(dez, o.font)).then((s) => s.isFile(), () => false))) {
    throw new RangeError(`${APP}: the font ${JSON.stringify(o.font)} is no file in /work/: give a font file that is there (such as "/work/title.ttf"), the id of a font input of the run (such as "@c", with "@a @c" as the inputs), or the file name of a shipped font (such as "Montserrat-Black.otf").`)
  }
  const dir = `${dez.workFolder}/captions`
  await mkdir(dir, { recursive: true })
  const log: string[] = []

  // ---- video size
  const info: string = await dez.sbp('dez.tools/asset_info', { assets: `@${input.id}` })
  const size = info.match(/(\d+)x(\d+)/)
  if (!size) throw new Error(`${APP}: cannot read the size of @${input.id}: ${info}`)
  const W = +size[1], H = +size[2]

  // ---- words
  let words: Word[]
  if (p.words_file) {
    const path = workFile(dez.workFolder, String(p.words_file)).path
    words = JSON.parse(await readFile(path, 'utf8'))
    log.push(`Read ${countOf(words.length, 'word')} from ${p.words_file}.`)
    if (p.auto_keywords) log.push('auto_keywords: skipped, as words_file gives the words and their keyword marks ("key").')
  } else {
    if (!input.audio) throw new RangeError(`${APP}: @${input.id} has no sound (or the run did not decode it).`)
    const rate = input.audio.rate
    const samples = f32Samples(await readFile(input.audio.path))
    const db = frameDb(samples, rate)
    const floor = percentile(db, 0.1), peak = percentile(db, 0.95)
    const thr = Math.max(floor + 8, floor + 0.3 * (peak - floor))
    const voiced = Array.from(db, (d) => d > thr)
    const chunks = makeChunks(voiced, o.maxChunk)
    const env = vowelEnvelope(samples, rate)
    const dur = samples.length / rate
    log.push(`Sound: ${dur.toFixed(1)} s, ${countOf(chunks.length, 'speech chunk')}.`)

    // cut points: middle of the pause between chunks
    const cuts = chunks.map((c, i) => [i === 0 ? 0 : (chunks[i - 1].end + c.start) / 2, i === chunks.length - 1 ? dur : (c.end + chunks[i + 1].start) / 2])
    words = []
    // cache of the chunk transcripts, written after each batch: a new run on the same clip and
    // chunks pays only for the chunks that failed or that an earlier run did not reach (null in
    // the cache), which it transcribes
    const cachePath = `${dir}/${input.id}-chunks.json`
    const cacheKey = `${o.sttModel}|${cuts.map((c) => c.map((x) => x.toFixed(2)).join('-')).join(',')}`
    type Entry = { text: string, words?: { word: string, start: number, end: number }[] }
    const transcripts: (Entry | null)[] = chunks.map(() => null)
    let timedChunks = 0
    // words of one chunk: the model's own word times when it gave them, else our alignment
    const chunkWords = (i: number, entry: Entry): Word[] => {
      const tw = (entry.words ?? []).filter((x) => /[\p{L}\p{N}]/u.test(x.word) && !/^[\[(<*]/.test(x.word.trim()))
      if (tw.length) {
        timedChunks++
        const off = cuts[i][0]
        return tw.map((x) => ({ w: x.word.trim(), s: r3(off + x.start), e: r3(off + Math.max(x.end, x.start + 0.04)) }))
      }
      return alignChunk(cleanTranscript(entry.text), chunks[i].runs, env)
    }
    let cache: any = null
    try { cache = JSON.parse(await readFile(cachePath, 'utf8')) } catch { /* none */ }
    if (cache?.key === cacheKey) chunks.forEach((_, i) => { const e = cache.texts[i]; transcripts[i] = typeof e === 'string' ? { text: e } : e ?? null })
    // the chunks that this run transcribes: every chunk, or those that an earlier run did not
    // transcribe (they failed, or the run ended before them)
    const need = chunks.map((_, i) => i).filter((i) => !transcripts[i])
    if (need.length < chunks.length) log.push(need.length ? `Used the cached transcripts of ${countOf(chunks.length - need.length, 'chunk')}; this run transcribes only the ${countOf(need.length, 'chunk')} with no cached text (the transcription failed in an earlier run, or that run ended first).` : 'Used the cached transcripts of the chunks.')
    // the calls after the transcription: with auto_keywords the keyword job and its wait; the
    // burn and its wait
    const endCalls = (o.autoKeywords ? 2 : 0) + (p.words_only ? 0 : 2)
    if (need.length) {
      // A sound with more chunks than one run can transcribe would stop at the cap of tool calls,
      // with the bridge's refusal and no video. Refuse it before the first paid call, with a
      // text that tells the fix.
      let most = 0
      while (callsMade + transcriptionCalls(most + 1, o.parallel) + endCalls + spareCalls(o.parallel) <= MAX_TOOL_CALLS) most++
      if (need.length > most) {
        throw new RangeError(`${APP}: the sound of @${input.id} has ${countOf(need.length, 'speech chunk')} to transcribe, and one run transcribes at most ${most} (a run of an app makes at most ${MAX_TOOL_CALLS} tool calls, about one for each chunk). No transcription ran. `
          + `Cut the clip with video ffmpeg into parts of at most about ${Math.floor((dur * most) / chunks.length)} s (cut at a pause), run ${APP} on each part, then join the captioned parts.`)
      }
    }
    const pool: Record<string, { status: string, body: string }> = {}
    const attempts = [o.sttModel, o.sttModel, ...(p.stt_model ? [] : (FALLBACKS[router] ?? []))]
    // A fallback that the user cannot use (gone at the provider, not in the user's list) is
    // skipped: model_invoke refuses it before any job, and that error would end the run and lose
    // the paid chunks. One free model_info call for each fallback, only when a round needs it.
    const usable = new Map<string, boolean>()
    const fallbackUsable = async (model: string) => {
      if (!usable.has(model)) {
        usable.set(model, await dez.sbp('dez.tools/model_info', { model, only: 'cost' }).then(() => true, () => false))
        if (!usable.get(model)) log.push(`The fallback ${model} is not available to this user: skipped it.`)
      }
      return usable.get(model)
    }
    const usedFallback = new Set<string>()
    // the models that ran, for the error of a failed first batch
    const tried = new Set<string>()
    let lastError = ''
    for (let b = 0; b < need.length; b += BATCH) {
      const idx = need.slice(b, b + BATCH)
      const args = [`-i @${input.id}`, ...idx.map((i) => `-vn -ss ${cuts[i][0].toFixed(3)} -to ${cuts[i][1].toFixed(3)} -ac 1 -ar 16000 -c:a pcm_s16le wc${String(i).padStart(4, '0')}.wav`)].join(' ')
      const cutJob = await startJob(dez, pool, 'dez.tools/video/ffmpeg', { arguments: args, is_intermediate: true })
      await waitFor(dez, pool, [cutJob])
      const hs = handles(pool[cutJob]?.body ?? '')
      if (hs.length !== idx.length) throw new Error(`${APP}: cutting the chunks failed:\n${pool[cutJob]?.body}`)
      const texts: Record<number, Entry> = {}
      const entryOf = async (body: string): Promise<Entry> => {
        const entry: Entry = { text: modelText(body) }
        const file = timesFile(body)
        if (file) try { entry.words = JSON.parse(await readFile(`${dez.workFolder}/${file}`, 'utf8')).words } catch { /* no times */ }
        return entry
      }
      // attempts: the model, the model again, then each fallback of the router
      let todo = [...idx]
      // the calls that the later batches and the end of the run need
      const laterCalls = transcriptionCalls(need.length - b - idx.length, o.parallel) + endCalls
      for (const [round, model] of attempts.entries()) {
        if (!todo.length) break
        if (round > 0) {
          // A call past the cap ends the run with no video, before the cache write of this batch,
          // so a retry round (with the check of a fallback) that does not fit in the calls left
          // is skipped: its chunks stay failed, and a new run transcribes only those.
          const cost = (model === o.sttModel || usable.has(model) ? 0 : 1) + todo.length + Math.ceil(todo.length / o.parallel)
          if (callsMade + cost + laterCalls > MAX_TOOL_CALLS) { log.push(`No retry for ${countOf(todo.length, 'failed chunk')}: the run is near the most tool calls of one run (${MAX_TOOL_CALLS}).`); break }
          if (model !== o.sttModel && !(await fallbackUsable(model))) continue
          await new Promise((r) => setTimeout(r, 3000 * round)) // back off before a retry
        }
        tried.add(model)
        const failed: number[] = []
        // at most `parallel` requests at a time: some routers throttle bursts (HTTP 503/429)
        for (let g = 0; g < todo.length; g += o.parallel) {
          const jobs: Record<string, number> = {}
          for (const i of todo.slice(g, g + o.parallel)) jobs[await startJob(dez, pool, 'dez.tools/model_invoke', { model, prompt: `@${hs[idx.indexOf(i)]}` })] = i
          await waitFor(dez, pool, Object.keys(jobs))
          for (const [j, i] of Object.entries(jobs)) {
            if (pool[j]?.status === 'finished') { texts[i] = await entryOf(pool[j].body); if (model !== o.sttModel) usedFallback.add(model) }
            else { failed.push(i); lastError = (pool[j]?.body ?? '').match(/Details: ([^\n]+)/)?.[1] ?? lastError }
          }
        }
        todo = failed
      }
      for (const i of todo) log.push(`Chunk ${i} (${cuts[i][0].toFixed(1)}-${cuts[i][1].toFixed(1)} s): the transcription failed (${lastError}); no words there.`)
      // a whole failed first batch of a first run: the router is down, so stop before paying for
      // more chunks; a run with cached chunks makes its video with the gaps
      if (todo.length === idx.length && b === 0 && need.length === chunks.length) throw new Error(`${APP}: transcription failed on ${router} with ${[...tried].join(', ')}: ${lastError}. Try again later, or another router.`)
      for (const i of idx) transcripts[i] = texts[i] ?? null
      // after each batch, so that a run that ends early (its time limit, a failed cut, a call
      // past the cap) keeps the chunks that it paid for
      await writeFile(cachePath, JSON.stringify({ key: cacheKey, texts: transcripts }))
    }
    transcripts.forEach((t, i) => { if (t) words.push(...chunkWords(i, t)) })
    if (usedFallback.size) log.push(`Some chunks failed with ${o.sttModel} and used the fallback ${[...usedFallback].join(', ')}.`)
    const gaps = transcripts.filter((t) => !t).length
    log.push(`Transcribed ${countOf(words.length, 'word')} with ${o.sttModel} (router ${router}); word times: from the model in ${countOf(timedChunks, 'chunk')}, aligned by the app in ${countOf(chunks.length - timedChunks - gaps, 'chunk')}.`)
    if (gaps) log.push(`No words in ${countOf(gaps, 'chunk')}. A new run on this clip with the same router, stt_model, and max_chunk transcribes again only the chunks with no words; the others come from the cache.`)

    if (o.autoKeywords && words.length) {
      const list = words.map((w, i) => `${i}:${w.w}`).join(' ')
      const prompt = `Below is a numbered transcript. Pick the emphasis words that a short-form video editor would color differently in captions: about one strong word per sentence (nouns, key verbs, numbers, emotional words; never filler like "basically", "um", "the"). Answer ONLY with the numbers, comma separated.\n\n${list}`
      const kj = await startJob(dez, pool, 'dez.tools/model_invoke', { model: o.keywordModel, prompt })
      await waitFor(dez, pool, [kj])
      const res = pool[kj]
      const nums = res?.status === 'finished' ? (modelText(res.body).match(/\d+/g) ?? []).map(Number) : []
      for (const n of nums) if (words[n]) words[n].key = true
      log.push(`auto_keywords: ${countOf(nums.length, 'keyword')}.`)
    }
    const wordsPath = `${dir}/${input.id}-words.json`
    await writeFile(wordsPath, '[\n' + words.map((w) => JSON.stringify(w)).join(',\n') + '\n]\n')
    log.push(`Words: /work/captions/${input.id}-words.json (edit it and pass it back as words_file to re-render for free).`)
  }
  if (p.words_only) return log.join('\n')
  if (!words.length) return log.concat('No words: nothing to caption.').join('\n')

  // ---- font (falls back to a shipped Noto face when the font lacks glyphs of the words)
  const { parse } = await import('opentype.js')
  const loadFont = async (spec: string) => {
    const data = await readFile(fontPath(dez, spec))
    // lowMemory: a CJK fallback face parsed in full takes about 250 MB of the run's 512 MB heap
    return { spec, font: parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), { lowMemory: true }) }
  }
  const shownText = (w: string) => { const t = w.replace(/[,.;:!?"“”]+$|^["“”]+/g, ''); return o.uppercase ? t.toUpperCase() : t }
  const allChars = [...new Set([...words.map((w) => shownText(w.w)).join('')])].filter((ch) => ch.trim())
  const missing = (f: any) => allChars.filter((ch) => f.charToGlyphIndex(ch) <= 0)
  let face = await loadFont(o.font)
  if (missing(face.font).length) {
    const lacking = missing(face.font).join('')
    for (const alt of ['NotoSans-Bold.ttf', 'NotoSansCJKjp-Bold.otf', 'NotoSansArabic-Bold.ttf', 'NotoSansHebrew-Bold.ttf', 'NotoSansDevanagari-Bold.ttf']) {
      if (!dez.fonts.some((f: any) => f.file === alt)) continue
      const cand = await loadFont(alt)
      if (!missing(cand.font).length) { log.push(`The font ${o.font} has no glyph for "${lacking}": used ${alt}.`); face = cand; break }
    }
    if (face.spec === o.font) log.push(`Warning: no font has every glyph ("${lacking}" missing from ${o.font}); those characters will not show.`)
  }
  const font = face.font
  // libass matches the legacy family name; a face whose legacy style is Bold needs the bold flag
  const family = font.getEnglishName('fontFamily')
  const sub = String(font.getEnglishName('fontSubfamily') ?? '')
  const boldFlag = /bold/i.test(sub) ? -1 : 0
  const weight = font.tables?.os2?.usWeightClass ?? 400

  // ---- ASS
  // ASS Fontsize is the line height (win ascent + descent, as libass sizes a face), not the em:
  // convert so that font_size is the em size. The bottom of a line that libass aligns with \an2 is
  // the baseline plus the (scaled) descent, so each line gets the y that puts its baseline exactly
  // on the layout's baseline, whatever the scale of the spoken word in it.
  const os2 = font.tables?.os2, hhea = font.tables?.hhea
  const winA = os2?.usWinAscent || hhea.ascender, winD = os2?.usWinDescent || -hhea.descender
  const em = o.fontSize * W
  const fsExact = em * (winA + winD) / font.unitsPerEm
  const fs = Math.round(fsExact * 100) / 100
  const descPx = fs * winD / (winA + winD)
  const pitch = o.lineHeight * em
  const pc = (x: number) => Math.round(x * 1000) / 10
  const pop = pc(o.pop), act = pc(o.activeScale), actPop = pc(o.activeScale * o.pop)
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,${family},${fs},${assColor(o.color)},${assColor(o.color)},&H00000000,&H80000000,${boldFlag},0,0,0,100,100,0,0,1,${(o.outline * W).toFixed(1)},${(o.shadow * W).toFixed(1)},2,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  const pages = makePages(words, o.maxWords, o.lineChars)
  const events: string[] = []
  const cx = Math.round(W / 2), cy = H * o.position // cy: the middle between the 2 baselines
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi]
    const next = pages[pi + 1]?.[0]
    const last = page[page.length - 1]
    const pageEnd = next && next.s - last.e < o.holdGap ? next.s : last.e + 0.3
    const texts = page.map((w) => shownText(w.w))
    const brk = lineBreak(texts, o.lineChars)
    for (let k = 0; k < page.length; k++) {
      const s = page[k].s
      const e = k + 1 < page.length ? page[k + 1].s : pageEnd
      if (e - s < 0.01) continue
      const isKey = page[k].key || o.keywords.includes(texts[k].toLowerCase())
      // the spoken word is at its full size at once; the pop is a short horizontal stretch of the
      // whole block (measured on the reference video: x 1.04 -> 1 over 3 frames, y unchanged)
      const parts = texts.map((t, j) => {
        const sep = j === 0 || j === brk ? '' : ' '
        if (j === k) return `${sep}{\\c${assColor(isKey ? o.keywordColor : o.highlight)}\\fscx${actPop}\\fscy${act}\\t(0,${o.popMs},\\fscx${act})}${assEscape(t)}`
        return `${sep}{\\c${assColor(o.color)}\\fscx${pop}\\fscy100\\t(0,${o.popMs},\\fscx100)}${assEscape(t)}`
      })
      // each line is its own event, so the line spacing is ours (libass uses the font's line gap)
      const lines = brk < 0 ? [parts] : [parts.slice(0, brk), parts.slice(brk)]
      lines.forEach((lp, li) => {
        const baseline = lines.length === 1 ? cy : cy + (li - 0.5) * pitch
        const hasActive = brk < 0 || (li === 0 ? k < brk : k >= brk)
        const y = baseline + descPx * (hasActive ? Math.max(1, o.activeScale) : 1) + o.baselineFix * em
        events.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Cap,,0,0,0,,{\\an2\\pos(${cx},${y.toFixed(1)})}${lp.join('')}`)
      })
    }
  }
  const ass = header + events.join('\n') + '\n'
  const assPath = `/work/captions/${input.id}.ass`
  await writeFile(`${dir}/${input.id}.ass`, ass)

  // ---- burn
  const out = (p.output ?? `${input.id}-captioned.mp4`).replace(/[^\w.-]/g, '_')
  const burnPool: Record<string, { status: string, body: string }> = {}
  const burnJob = await startJob(dez, burnPool, 'dez.tools/video/ffmpeg', {
    arguments: `-i @${input.id} -map 0:v -map 0:a? -vf "ass=${assPath}:fontsdir=fonts" -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p -c:a copy ${out}`,
    fonts: face.spec,
    timeout_seconds: 3600,
  })
  await waitFor(dez, burnPool, [burnJob])
  if (burnPool[burnJob]?.status !== 'finished') throw new Error(`${APP}: burning the captions failed:\n${burnPool[burnJob]?.body}`)
  log.push(`${countOf(pages.length, 'page')}, font "${family}" (${weight}), em ${em.toFixed(1)} px. Subtitles: ${assPath}.`)
  return log.join('\n')
}

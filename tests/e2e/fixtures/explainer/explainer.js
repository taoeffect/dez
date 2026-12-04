// The look and the helpers of the explainer videos of the reference, a port
// of their `common.py` (Manim Community, no LaTeX) to Wanim, so that the
// frame tests (explainer-frames.e2e.ts) render the scenes of the reference
// with Dez and compare them with the frames of Manim.
//
// The port keeps each size, place, color, and time of the Python code. Two
// fonts of the reference are not shipped: the mono text draws with
// JetBrains Mono (in place of Noto Sans Mono), and the titles with Noto
// Sans Bold (in place of Montserrat Bold).
//
// Captions stand in for narration: `say` shows a caption bar and records
// how long it needs to stay readable; the next `say` (or `flush`) waits out
// the rest, so animations can play while the viewer reads.

import * as W from 'wanim'

export const BG = '#0e1117'
export const FG = '#e8e8ec'
export const MUTED = '#8b93a7'
export const DIM = '#3a4052'
export const CYAN = '#4cc9f0'
export const GOLD = '#ffd166'
export const GREEN_OK = '#06d6a0'
export const RED_NO = '#ef476f'
export const PURPLE = '#b388ff'
export const ORANGE_C = '#f4a261'
export const PANEL = '#1a1f2b'

export const SANS = 'Noto Sans'
export const MONO = 'JetBrains Mono'
export const TITLE_FONT = 'Noto Sans'

const CAPTION_BOTTOM_BUFF = 0.2
const CAPTION_MAX_W = 12.6
const CAPTION_WRAP_CHARS = 84
const WORDS_PER_SECOND = 2.7

export function T (text, { size = 30, color = FG, font = SANS, weight = W.NORMAL, ...options } = {}) {
  return new W.Text(text, { font, font_size: size, color, weight, ...options })
}

export function MONO_T (text, { size = 28, color = FG, ...options } = {}) {
  return new W.Text(text, { font: MONO, font_size: size, color, ...options })
}

// Pango markup text: <b>, <i>, <sup>, <sub>, <span foreground='#hex'>.
export function MK (markup, { size = 30, color = FG, font = SANS, ...options } = {}) {
  return new W.MarkupText(markup, { font, font_size: size, color, ...options })
}

export function panel (mob, { pad = 0.3, color = PANEL, stroke = DIM, radius = 0.15 } = {}) {
  const box = new W.RoundedRectangle({
    width: mob.width + 2 * pad,
    height: mob.height + 2 * pad,
    corner_radius: radius,
    fill_color: color,
    fill_opacity: 1,
    stroke_color: stroke,
    stroke_width: 1.5,
  }).move_to(mob)
  return new W.VGroup(box, mob)
}

// Points are plain arrays, as the direction constants of Wanim; a point of
// a mobject (`get_center`) is an array of numpy-ts.
export function point (value) {
  return typeof value.tolist === 'function' ? value.tolist() : [...value]
}

export function plus (...points) {
  return points.map(point).reduce((sum, next) => sum.map((value, index) => value + next[index]))
}

export function times (factor, value) {
  return point(value).map((coordinate) => factor * coordinate)
}

function readingTime (text) {
  return 1 + text.split(/\s+/).filter(Boolean).length / WORDS_PER_SECOND
}

// `textwrap.wrap` of Python for text with no hyphen and no word longer
// than the width: words, greedily, into lines of at most `width`
// characters.
function wrap (text, width) {
  const lines = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line === '') line = word
    else if (line.length + 1 + word.length <= width) line += ` ${word}`
    else {
      lines.push(line)
      line = word
    }
  }
  if (line !== '') lines.push(line)
  return lines
}

export class Explainer extends W.Scene {
  setup () {
    super.setup()
    this.camera.background_color = BG
    this.cap = null
    this.cap_until = 0
  }

  captionMob (text, size) {
    const txt = new W.Text(wrap(text, CAPTION_WRAP_CHARS).join('\n'), { font: SANS, font_size: size, color: FG, line_spacing: 0.9 })
    if (txt.width > CAPTION_MAX_W) txt.scale_to_fit_width(CAPTION_MAX_W)
    const bar = new W.RoundedRectangle({
      width: txt.width + 0.6,
      height: txt.height + 0.32,
      corner_radius: 0.12,
      fill_color: '#000000',
      fill_opacity: 0.72,
      stroke_width: 0,
    })
    txt.move_to(bar)
    const group = new W.VGroup(bar, txt)
    group.to_edge(W.DOWN, CAPTION_BOTTOM_BUFF)
    group.set_z_index(100)
    return group
  }

  // Shows a caption; waits for the previous caption's reading time first.
  say (text, size = 23, extra = 0) {
    this.flush()
    const caption = this.captionMob(text, size)
    if (this.cap !== null) this.play(new W.FadeOut(this.cap, { run_time: 0.25 }), new W.FadeIn(caption, { run_time: 0.35 }))
    else this.play(new W.FadeIn(caption, { run_time: 0.35 }))
    this.cap = caption
    this.cap_until = this.renderer.time + readingTime(text) + extra
  }

  flush (extra = 0) {
    const remaining = this.cap_until - this.renderer.time
    if (remaining > 0) this.wait(remaining)
    if (extra > 0) this.wait(extra)
  }

  // A full-screen section card, which then clears itself.
  section (kicker, title) {
    const k = T(kicker.toUpperCase(), { size: 22, color: CYAN, font: TITLE_FONT, weight: W.BOLD })
    const t = T(title, { size: 44, color: FG, font: TITLE_FONT, weight: W.BOLD })
    if (t.width > 12) t.scale_to_fit_width(12)
    const grp = new W.VGroup(k, t).arrange(W.DOWN, 0.25)
    const line = new W.Line(times(1.5, W.LEFT), times(1.5, W.RIGHT), { color: CYAN, stroke_width: 3 }).next_to(grp, W.DOWN, 0.3)
    this.play(new W.FadeIn(k, { shift: times(0.2, W.UP) }), new W.Write(t), new W.Create(line), { run_time: 1.2 })
    this.wait(1.2)
    this.play(new W.FadeOut(new W.VGroup(grp, line)), { run_time: 0.5 })
  }

  // A small heading that stays at the top left of a scene.
  heading (text, color = FG) {
    const h = T(text, { size: 30, color, font: TITLE_FONT, weight: W.BOLD }).to_corner(W.UL, 0.45)
    this.play(new W.FadeIn(h, { shift: times(0.2, W.RIGHT) }), { run_time: 0.5 })
    return h
  }

  end_scene () {
    this.flush(0.6)
    const mobs = [...this.mobjects]
    if (mobs.length > 0) this.play(...mobs.map((mob) => new W.FadeOut(mob)), { run_time: 0.6 })
    this.cap = null
  }
}

// Two scenes of video 1 of the reference (`v1_paraboloid.py`: the
// paraboloid sieve on n = 799 = 17 × 47), ported from Manim Community to
// Wanim with each size, place, color, and time of the Python code:
// - V1SixK (scene 2): the numbers 1 to 72 in six columns, the two lanes
//   6k ± 1, and the primes in them;
// - V1Diagonals (scene 5): the table of (6x − 1)(6y − 1), each diagonal of
//   it as a polynomial with `<sub>` markup, and the search on the diagonals.

import * as W from 'wanim'
import { CYAN, DIM, Explainer, FG, GOLD, GREEN_OK, MK, MONO_T, MUTED, ORANGE_C, PANEL, panel, plus, PURPLE, RED_NO, T, times } from './explainer.js'

const N = 799
// The 6k − 1 numbers: the headers of the − − table.
const PS = [5, 11, 17, 23, 29, 35, 41, 47, 53]
const OK_MARK = '✔'
const NO_MARK = '✘'
const CELL_STROKE = '#2b3142'

function range (start, end) {
  return Array.from({ length: end - start }, (_, index) => start + index)
}

function tint (color, alpha) {
  return W.interpolate_color(new W.ManimColor(PANEL), new W.ManimColor(color), alpha)
}

// Puts the left edge of `mob` at x, centered on y.
function leftAt (mob, x, y) {
  return mob.move_to([x + mob.width / 2, y, 0])
}

function fitW (mob, width) {
  if (mob.width > width) mob.scale_to_fit_width(width)
  return mob
}

function mark (ok, size = 28) {
  return T(ok ? OK_MARK : NO_MARK, { size, color: ok ? GREEN_OK : RED_NO })
}

// The (6x − 1)(6y − 1) multiplication table, with its cells, its values,
// and its headers.
const CW = 0.76
const CH = 0.5
const TABLE_LEFT = -6.6
const TABLE_TOP = 2.85
// The left edge of the column of text right of the table.
const SIDE_X = 1.45

// The center of the cell of row i and column j; index −1 is the header row
// or column.
function cellCenter (i, j) {
  return [TABLE_LEFT + CW * (j + 1.5), TABLE_TOP - CH * (i + 1.5), 0]
}

function diagonal (d) {
  return range(0, 9).filter((i) => i + d >= 0 && i + d < 9).map((i) => [i, i + d])
}

// The table is no mobject of its own: `group` holds its parts. A VGroup
// subclass with Map fields breaks the deep copies of Wanim's FadeIn.
class MulTable {
  constructor () {
    this.rects = new Map()
    this.vals = new Map()
    const rects = new W.VGroup()
    const vals = new W.VGroup()
    PS.forEach((p, i) => PS.forEach((q, j) => {
      const center = cellCenter(i, j)
      const rect = new W.Rectangle({ width: CW, height: CH, stroke_color: CELL_STROKE, stroke_width: 1, fill_color: PANEL, fill_opacity: 1 }).move_to(center)
      const val = MONO_T(String(p * q), { size: 18 }).move_to(center).set_z_index(2)
      this.rects.set(`${i},${j}`, rect)
      this.vals.set(`${i},${j}`, val)
      rects.add(rect)
      vals.add(val)
    }))
    this.rowHeads = new W.VGroup(...PS.map((p, i) => MONO_T(String(p), { size: 19, color: CYAN, weight: W.BOLD }).move_to(cellCenter(i, -1))))
    this.colHeads = new W.VGroup(...PS.map((q, j) => MONO_T(String(q), { size: 19, color: CYAN, weight: W.BOLD }).move_to(cellCenter(-1, j))))
    this.corner = T('p \\ q', { size: 16, color: MUTED }).move_to(cellCenter(-1, -1))
    this.group = new W.VGroup(rects, vals, this.rowHeads, this.colHeads, this.corner)
  }

  rect (i, j) {
    return this.rects.get(`${i},${j}`)
  }

  val (i, j) {
    return this.vals.get(`${i},${j}`)
  }

  box (i, j, color = GOLD, width = 4) {
    return new W.Rectangle({ width: CW, height: CH, stroke_color: color, stroke_width: width }).move_to(cellCenter(i, j))
  }

  fill (cells, color, alpha) {
    return cells.map(([i, j]) => this.rect(i, j).animate.set_fill(tint(color, alpha), 1))
  }

  // The gold look of the 799 cell (row 17, column 47), with no animation.
  mark799 () {
    this.val(2, 7).set_color(GOLD)
    this.rect(2, 7).set_fill(tint(GOLD, 0.28), 1)
    return this
  }
}

export class V1SixK extends Explainer {
  construct () {
    this.section('Step 1', 'Primes live in two lanes: 6k ± 1')
    this.heading('Six columns')
    const colw = 0.8
    const rowh = 0.4
    const x0 = -5.5
    const y0 = 2.2
    const labelY = y0 + 0.48
    const colX = (c) => x0 + c * colw

    const nums = {}
    for (const v of range(1, 73)) {
      const r = Math.floor((v - 1) / 6)
      const c = (v - 1) % 6
      nums[v] = MONO_T(String(v), { size: 22 }).move_to([colX(c), y0 - r * rowh, 0])
    }
    const column = (c) => new W.VGroup(...range(1, 73).filter((v) => (v - 1) % 6 === c).map((v) => nums[v]))

    this.play(
      new W.LaggedStart(...range(0, 12).map((r) => new W.FadeIn(new W.VGroup(...range(6 * r + 1, 6 * r + 7).map((v) => nums[v])))), { lag_ratio: 0.15 }),
      { run_time: 2 },
    )

    this.say('Every prime above 3 is one step away from a multiple of 6: it has the form 6k − 1 or 6k + 1.')
    const by2 = new W.VGroup(...[1, 3, 5].map((c) => T('÷2', { size: 22, color: RED_NO }).move_to([colX(c), labelY, 0])))
    this.play(new W.FadeIn(by2), ...[1, 3, 5].map((c) => column(c).animate.set_color(DIM)), { run_time: 1.2 })
    this.wait(0.4)
    const by3 = T('÷3', { size: 22, color: RED_NO }).move_to([colX(2), labelY, 0])
    this.play(new W.FadeIn(by3), column(2).animate.set_color(DIM), { run_time: 1 })
    this.wait(0.4)

    const laneH = 12 * rowh + 0.12
    const laneY = y0 - 5.5 * rowh
    const minusLane = new W.RoundedRectangle({ width: 0.76, height: laneH, corner_radius: 0.12, stroke_color: CYAN, stroke_width: 2.5 }).move_to([colX(4), laneY, 0])
    const plusLane = new W.RoundedRectangle({ width: 0.76, height: laneH, corner_radius: 0.12, stroke_color: GOLD, stroke_width: 2.5 }).move_to([colX(0), laneY, 0])
    const minusLbl = T('6k−1', { size: 21, color: CYAN, weight: W.BOLD }).move_to([colX(4), labelY, 0])
    const plusLbl = T('6k+1', { size: 21, color: GOLD, weight: W.BOLD }).move_to([colX(0), labelY, 0])
    this.play(
      column(4).animate.set_color(CYAN), column(0).animate.set_color(GOLD),
      new W.Create(minusLane), new W.Create(plusLane), new W.FadeIn(minusLbl), new W.FadeIn(plusLbl),
      { run_time: 1.2 },
    )
    this.play(nums[1].animate.set_color(MUTED), { run_time: 0.5 })

    this.say('Two of every six numbers survive. Two thirds are eliminated with no guessing.')
    const big = T('2 of every 6 survive', { size: 38, weight: W.BOLD })
    const small = T('4 of every 6 are gone: two thirds', { size: 26, color: MUTED })
    leftAt(big, -0.5, 1.7)
    leftAt(small, -0.5, 1.05)
    this.play(new W.FadeIn(big, { shift: times(0.2, W.LEFT) }), { run_time: 0.8 })
    this.play(new W.FadeIn(small), { run_time: 0.6 })

    const primes = [5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71]
    const composites = [25, 35, 49, 55, 65]
    const dots = primes.map((p) => new W.Dot({ radius: 0.05, color: GREEN_OK }).move_to(plus(nums[p].get_right(), times(0.11, W.RIGHT), times(0.08, W.UP))))
    const unders = composites.map((c) => new W.Line(
      plus(nums[c].get_corner(W.DL), times(0.07, W.DOWN)),
      plus(nums[c].get_corner(W.DR), times(0.07, W.DOWN)),
      { color: ORANGE_C, stroke_width: 4 },
    ))
    this.play(new W.LaggedStart(...dots.map((d) => new W.GrowFromCenter(d)), { lag_ratio: 0.08 }), { run_time: 1.6 })

    const dotLeg = new W.VGroup(new W.Dot({ radius: 0.07, color: GREEN_OK }), T('prime', { size: 24 })).arrange(W.RIGHT, 0.2)
    const compLeg = new W.VGroup(
      new W.Line(times(0.18, W.LEFT), times(0.18, W.RIGHT), { color: ORANGE_C, stroke_width: 4 }),
      T('kept, but not prime: 25, 35, 49, 55, 65', { size: 24 }),
    ).arrange(W.RIGHT, 0.2)
    const never = fitW(T('The lanes never miss a prime above 3.', { size: 28, color: GREEN_OK }), 6.9)
    fitW(compLeg, 6.9)
    leftAt(dotLeg, -0.45, 0)
    leftAt(compLeg, -0.45, -0.55)
    leftAt(never, -0.5, -1.5)
    this.play(new W.FadeIn(dotLeg), { run_time: 0.5 })

    this.say('Some survivors, like 25, 35 and 49, are not prime. The lanes keep a few extras, but never miss a prime.')
    this.play(new W.LaggedStart(...unders.map((u) => new W.Create(u)), { lag_ratio: 0.2 }), new W.FadeIn(compLeg), { run_time: 1.4 })
    this.play(new W.FadeIn(never, { shift: times(0.2, W.UP) }), { run_time: 0.7 })
    this.end_scene()
  }
}

export class V1Diagonals extends Explainer {
  construct () {
    this.section('Step 4', 'Every diagonal is a polynomial')
    this.heading('1:1 diagonals')
    const tbl = new MulTable().mark799()
    this.play(new W.FadeIn(tbl.group), { run_time: 1 })

    const d5 = diagonal(5)
    this.say('Each 1:1 diagonal is one quadratic polynomial.')
    this.play(...tbl.fill(d5.filter(([i, j]) => !(i === 2 && j === 7)), CYAN, 0.32), { run_time: 1 })
    const l1 = MK('Row:  p = 6x − 1', { size: 26 })
    const l1b = T('5, 11, 17, 23  →  x = 1, 2, 3, 4', { size: 22, color: MUTED })
    const l2 = MK('Column:  q = 6(x + d) − 1', { size: 26 })
    const l2b = T('d = 5: five steps off the main diagonal', { size: 22, color: MUTED })
    leftAt(l1, SIDE_X, 2.5)
    leftAt(l1b, SIDE_X, 2.07)
    leftAt(l2, SIDE_X, 1.55)
    leftAt(l2b, SIDE_X, 1.12)
    this.play(new W.FadeIn(l1), new W.FadeIn(l1b), { run_time: 0.8 })
    this.play(new W.FadeIn(l2), new W.FadeIn(l2b), { run_time: 0.8 })

    const l3 = MK('P<sub>d</sub>(x) = (6x − 1)(6x + 6d − 1)', { size: 26 })
    const l4 = MK('= 36x² + 12(3d − 1)x + (1 − 6d)', { size: 26 })
    leftAt(l3, SIDE_X, 0.45)
    leftAt(l4, SIDE_X + 0.55, -0.07)
    this.play(new W.Write(l3), { run_time: 1.2 })
    this.play(new W.Write(l4), { run_time: 1.2 })
    const p5 = panel(MK('P<sub>5</sub>(x) = 36x² + 168x − 29', { size: 28, color: GOLD }), { pad: 0.16, stroke: GOLD })
    leftAt(p5, SIDE_X, -0.85)
    this.play(new W.FadeIn(p5, { shift: times(0.15, W.DOWN) }), { run_time: 0.8 })

    const counter = (x) => {
      const value = 36 * x * x + 168 * x - 29
      return leftAt(MK(`P<sub>5</sub>(${x}) = ${value}`, { size: 34, color: value === N ? GOLD : FG }), SIDE_X + 0.2, -1.85)
    }
    const trolley = tbl.box(...d5[0], CYAN, 6)
    let cnt = counter(1)
    this.play(new W.Create(trolley), new W.FadeIn(cnt), { run_time: 0.7 })
    for (const [index, cell] of d5.slice(1).entries()) {
      const next = counter(index + 2)
      this.play(trolley.animate.move_to(cellCenter(...cell)), new W.ReplacementTransform(cnt, next), { run_time: 0.9 })
      cnt = next
      this.wait(0.4)
    }

    this.say('The main diagonal (d = 0) is the axis of symmetry: P₀(x) = (6x − 1)², the squares.')
    this.play(new W.FadeOut(new W.VGroup(l1, l1b, l2, l2b, l3, l4, cnt, trolley)), { run_time: 0.6 })
    this.play(p5.animate.move_to([SIDE_X + p5.width / 2, 2.45, 0]), { run_time: 0.7 })
    const d0 = diagonal(0)
    const s1 = T('d = 0: the axis of symmetry', { size: 24, color: PURPLE })
    const s2 = fitW(MK('P<sub>0</sub>(x) = 36x² − 12x + 1 = (6x − 1)²', { size: 24 }), 5.1)
    leftAt(s1, SIDE_X, 1.65)
    leftAt(s2, SIDE_X, 1.2)
    this.play(...tbl.fill(d0, PURPLE, 0.35), new W.FadeIn(s1), { run_time: 1 })
    this.play(new W.FadeIn(s2), { run_time: 0.6 })

    this.say('If a diagonal\'s polynomial hits n at a whole number x, n lies on that diagonal, and x gives the factors.')
    this.play(...tbl.fill(d0, PANEL, 0), s1.animate.set_opacity(0.45), s2.animate.set_opacity(0.45), { run_time: 0.6 })
    const d4 = diagonal(4)
    const d6 = diagonal(6)
    this.play(...tbl.fill(d4, ORANGE_C, 0.22), ...tbl.fill(d6, ORANGE_C, 0.22), { run_time: 0.8 })
    const head = MK('Solve P<sub>d</sub>(x) = 799:', { size: 24 })
    leftAt(head, SIDE_X, 0.35)

    const solveRow = (d, text, ok) => new W.VGroup(
      T(`d = ${d}:`, { size: 26 }), T(text, { size: 26, color: ok ? GREEN_OK : FG }), mark(ok, 26),
    ).arrange(W.RIGHT, 0.35)
    const rows = [solveRow(4, 'x ≈ 3.28', false), solveRow(5, 'x = 3', true), solveRow(6, 'x ≈ 2.75', false)]
    rows.forEach((row, k) => leftAt(row, SIDE_X + 0.3, -0.2 - 0.52 * k))

    const between = (c1, c2, f) => plus(cellCenter(...c1), times(f, plus(cellCenter(...c2), times(-1, cellCenter(...c1)))))
    const spot4 = new W.Dot({ point: between([2, 6], [3, 7], 0.28), radius: 0.07, color: RED_NO }).set_z_index(3)
    const spot5 = tbl.box(2, 7, GREEN_OK, 5)
    const spot6 = new W.Dot({ point: between([1, 7], [2, 8], 0.75), radius: 0.07, color: RED_NO }).set_z_index(3)
    this.play(new W.FadeIn(head), { run_time: 0.5 })
    this.play(new W.FadeIn(rows[0]), new W.GrowFromCenter(spot4), { run_time: 0.8 })
    this.play(new W.FadeIn(rows[1]), new W.Create(spot5), { run_time: 0.8 })
    this.play(new W.FadeIn(rows[2]), new W.GrowFromCenter(spot6), { run_time: 0.8 })
    const res = fitW(T('p = 6·3 − 1 = 17,  q = 6·8 − 1 = 47', { size: 26, color: GOLD }), 6.6 - SIDE_X)
    leftAt(res, SIDE_X, -1.95)
    // Indicate of Wanim takes its scale and color only as arguments.
    this.play(new W.Write(res), new W.Indicate(tbl.val(2, 7), 1.2, GOLD), { run_time: 1.2 })
    this.flush(1)

    this.say('But there are about √n diagonals to try. The code turns the search 90 degrees.')
    const clear = new W.VGroup(head, ...rows, res, s1, s2, spot4, spot5, spot6)
    this.play(new W.FadeOut(clear), ...tbl.fill([...d4, ...d6], PANEL, 0), { run_time: 0.7 })
    const many = T('about √n diagonals to try', { size: 30, color: ORANGE_C, weight: W.BOLD })
    leftAt(many, SIDE_X, 1.2)
    this.play(new W.FadeIn(many), { run_time: 0.5 })
    const notMarked = ([i, j]) => !(i === 2 && j === 7)
    const waves = range(0, 9).map((d) => new W.AnimationGroup(...tbl.fill(diagonal(d).filter(notMarked), ORANGE_C, 0.25)))
    this.play(new W.LaggedStart(...waves, { lag_ratio: 0.25 }), { run_time: 1.6 })
    const reset = range(0, 9).flatMap((d) => diagonal(d).filter(notMarked))
    this.play(...tbl.fill(reset, PANEL, 0), { run_time: 0.5 })

    const track = new W.Line(cellCenter(1, 6), cellCenter(3, 8), { color: CYAN, stroke_width: 5, stroke_opacity: 0.85 })
    const anti = new W.Line(cellCenter(3, 6), cellCenter(1, 8), { color: GREEN_OK, stroke_width: 5, stroke_opacity: 0.85 })
    const turn = T('turn the search 90°', { size: 30, color: GREEN_OK, weight: W.BOLD })
    leftAt(turn, SIDE_X, 0.2)
    this.play(new W.Create(track), { run_time: 0.7 })
    this.play(new W.Rotate(track, W.PI / 2, W.OUT, cellCenter(2, 7)), new W.FadeIn(turn), { run_time: 1.2 })
    this.play(new W.Transform(track, anti), { run_time: 0.6 })
    this.end_scene()
  }
}

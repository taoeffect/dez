/** Turns for work of which at most `limit` run at one time, in the order
 *  of their calls: the file reads of the players (view/media/clipReads.ts),
 *  and the ffprobe runs of the clip lengths (controller/clipLengths.ts). */
export class Turns {
  private running = 0
  // The calls that wait, first in first out: each gets its turn with a call
  // of its function.
  private readonly waiting: Array<() => void> = []

  constructor(private readonly limit: number) {}

  /** Runs `work` when its turn comes, and gives its result. The turns come
   *  in the order of the calls. `wanted` is asked at the turn: when it
   *  gives false, `work` does not run, the result is `undefined`, and the
   *  turn goes to the next call at once. A `work` that fails ends its turn
   *  too, and its error goes to the caller. */
  async take<T>(wanted: () => boolean, work: () => Promise<T>): Promise<T | undefined> {
    if (this.running < this.limit) this.running++
    else await new Promise<void>((go) => { this.waiting.push(go) })
    try {
      return wanted() ? await work() : undefined
    } finally {
      // The place goes straight to the next call that waits, and is never
      // free in between: a new call would take it out of its turn.
      const next = this.waiting.shift()
      if (next) next()
      else this.running--
    }
  }
}

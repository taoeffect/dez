/** Whether a fact that Dez got at the time `at` is still good at `now`,
 *  for a fact that stays good for `lifetimeMs`. A time after `now` (the
 *  clock of the computer went back) is not good, so that Dez gets the fact
 *  again and does not keep it for longer than its lifetime. */
export function isFresh(at: number, now: number, lifetimeMs: number): boolean {
  return now >= at && now - at < lifetimeMs
}

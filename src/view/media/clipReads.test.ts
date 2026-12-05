import { describe, expect, it } from 'vitest'
import { Turns } from './clipReads'

/** One piece of work for `Turns.take`: `work` notes its start in `started`
 *  under `name`, and ends when the test calls `end` or `fail`. */
function job(name: string, started: string[]) {
  let end: (value: string) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const done = new Promise<string>((resolve, reject) => {
    end = resolve
    fail = reject
  })
  const work = (): Promise<string> => {
    started.push(name)
    return done
  }
  return { work, end: () => end(`${name} read`), fail: () => fail(new Error(`${name} failed`)) }
}

/** Lets the promise steps of the turns run. */
async function settle(): Promise<void> {
  for (let step = 0; step < 10; step++) await Promise.resolve()
}

const always = (): boolean => true

describe('Turns', () => {
  it('runs at most its count of work at one time, in the order of the calls', async () => {
    const turns = new Turns(2)
    const started: string[] = []
    const jobs = ['a', 'b', 'c', 'd', 'e'].map((name) => job(name, started))
    const results = jobs.map(({ work }) => turns.take(always, work))
    await settle()
    expect(started).toStrictEqual(['a', 'b'])

    // The place of the work that ends goes to the call that waits longest,
    // whichever work ends.
    jobs[1].end()
    await settle()
    expect(started).toStrictEqual(['a', 'b', 'c'])
    jobs[2].end()
    await settle()
    expect(started).toStrictEqual(['a', 'b', 'c', 'd'])
    jobs[0].end()
    jobs[3].end()
    await settle()
    expect(started).toStrictEqual(['a', 'b', 'c', 'd', 'e'])
    jobs[4].end()
    expect(await Promise.all(results)).toStrictEqual(['a read', 'b read', 'c read', 'd read', 'e read'])
  })

  it('does not run work that is not wanted any more at its turn, and gives the turn to the next call', async () => {
    const turns = new Turns(1)
    const started: string[] = []
    const [first, gone, alsoGone, last] = ['first', 'gone', 'also gone', 'last'].map((name) => job(name, started))
    let wanted = true
    const firstResult = turns.take(always, first.work)
    const goneResult = turns.take(() => wanted, gone.work)
    const alsoGoneResult = turns.take(() => wanted, alsoGone.work)
    const lastResult = turns.take(always, last.work)
    await settle()
    expect(started).toStrictEqual(['first'])

    // The two players went while their reads waited.
    wanted = false
    first.end()
    await settle()
    expect(started).toStrictEqual(['first', 'last'])
    expect(await goneResult).toBeUndefined()
    expect(await alsoGoneResult).toBeUndefined()
    last.end()
    expect(await firstResult).toBe('first read')
    expect(await lastResult).toBe('last read')

    // The turns are free again: the next call runs at once.
    const next = job('next', started)
    const nextResult = turns.take(always, next.work)
    expect(started).toStrictEqual(['first', 'last', 'next'])
    next.end()
    expect(await nextResult).toBe('next read')
  })

  it('frees the place of work that fails, and gives its error to the caller', async () => {
    const turns = new Turns(1)
    const started: string[] = []
    const [failing, after] = ['failing', 'after'].map((name) => job(name, started))
    const failingResult = turns.take(always, failing.work)
    const afterResult = turns.take(always, after.work)
    await settle()
    expect(started).toStrictEqual(['failing'])

    failing.fail()
    await expect(failingResult).rejects.toThrow('failing failed')
    await settle()
    expect(started).toStrictEqual(['failing', 'after'])
    after.end()
    expect(await afterResult).toBe('after read')
  })
})

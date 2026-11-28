import { describe, expect, it } from 'vitest'
import { isFresh } from './freshness'

describe('isFresh', () => {
  // A clock that went back makes a time of the future: Dez gets the fact
  // again.
  it('keeps a fact fresh for its lifetime, and a fact of the future not', () => {
    expect(isFresh(100, 100, 50)).toBe(true)
    expect(isFresh(100, 149, 50)).toBe(true)
    expect(isFresh(100, 150, 50)).toBe(false)
    expect(isFresh(100, 99, 50)).toBe(false)
  })
})

import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { LiveTimes } from '../../model/streams/types'
import type { JobTimes } from '../../model/tools/jobs'
import { awaitedJobs, callPhase, callTime, jobRunsField, jobRunTime, nextTickDelay, readJobRuns, replyTime, setJobRunsEffect, timeText, timeWords } from './liveTimes'

const START = 1_000_000

// A reply into `s2` that started at `START`: `c1` ran 2.5 s, `c2` ran
// 0.4 s, `c3` runs since 3.2 s into the reply.
const TIMES: LiveTimes = {
  sectionId: 's2',
  startedAt: START,
  calls: {
    c1: { startedAt: START + 200, endedAt: START + 2700 },
    c2: { startedAt: START + 2700, endedAt: START + 3100 },
    c3: { startedAt: START + 3200, endedAt: null },
  },
}

describe('replyTime', () => {
  it('counts the reply of its section from the first second on', () => {
    expect(replyTime(TIMES, 's2', START + 999)).toBeNull()
    expect(replyTime(TIMES, 's2', START + 1000)).toStrictEqual({ ms: 1000, live: true })
    expect(replyTime(TIMES, 's2', START + 61_500)).toStrictEqual({ ms: 61_500, live: true })
  })

  it('gives no time to another section, or when no reply runs', () => {
    expect(replyTime(TIMES, 's1', START + 5000)).toBeNull()
    expect(replyTime(null, 's2', START + 5000)).toBeNull()
  })
})

describe('callTime', () => {
  const now = START + 4500

  it('counts a call that runs from its first second on', () => {
    expect(callTime(TIMES, 's2', 'c3', START + 4199)).toBeNull()
    expect(callTime(TIMES, 's2', 'c3', START + 4200)).toStrictEqual({ ms: 1000, live: true })
  })

  // Call ids are unique only in one section, and come from the provider.
  it('gives no time to a call that did not start, to a call of another section, or to an id of the prototype', () => {
    expect(callTime(TIMES, 's2', 'c4', now)).toBeNull()
    expect(callTime(TIMES, 's1', 'c1', now)).toBeNull()
    expect(callTime(TIMES, null, 'c1', now)).toBeNull()
    expect(callTime(null, 's2', 'c1', now)).toBeNull()
    expect(callTime(TIMES, 's2', 'constructor', now)).toBeNull()
    expect(callTime(TIMES, 's2', '__proto__', now)).toBeNull()
  })
})

describe('awaitedJobs', () => {
  const ffmpeg = { tool: 'video', label: 'ffmpeg -i @a out.mp4' }
  // `c3` waits on a job; `c1` ended with the list that it had last.
  const waiting: LiveTimes = {
    ...TIMES,
    calls: { ...TIMES.calls, c1: { ...TIMES.calls.c1, awaited: [ffmpeg] }, c3: { ...TIMES.calls.c3, awaited: [ffmpeg] } },
  }

  it('gives the jobs of a call that runs, and none to a call that ended, a call with no list, or a call of another section', () => {
    expect(awaitedJobs(waiting, 's2', 'c3')).toStrictEqual([ffmpeg])
    expect(awaitedJobs(waiting, 's2', 'c1')).toStrictEqual([])
    expect(awaitedJobs(TIMES, 's2', 'c3')).toStrictEqual([])
    expect(awaitedJobs(waiting, 's1', 'c3')).toStrictEqual([])
    expect(awaitedJobs(null, 's2', 'c3')).toStrictEqual([])
    expect(awaitedJobs(waiting, 's2', 'constructor')).toStrictEqual([])
  })
})

describe('callPhase', () => {
  it('marks a call that waits while another runs, and not the call that runs', () => {
    expect(['c3', 'c4'].map((id) => callPhase(TIMES, 's2', id))).toStrictEqual([null, 'waiting'])
  })

  // Between two calls, and before the first call of a group starts, no
  // call runs: a call that did not start keeps the look of a busy call.
  it('marks no call that did not start while no call runs', () => {
    const between: LiveTimes = { ...TIMES, calls: { c1: TIMES.calls.c1 } }
    expect(callPhase(between, 's2', 'c2')).toBeNull()
    expect(callPhase({ ...TIMES, calls: {} }, 's2', 'c1')).toBeNull()
  })

  it('marks no call of another section, or when no reply runs, or with an id of the prototype', () => {
    expect(callPhase(TIMES, 's1', 'c1')).toBeNull()
    expect(callPhase(TIMES, null, 'c1')).toBeNull()
    expect(callPhase(null, 's2', 'c1')).toBeNull()
    expect(callPhase({ ...TIMES, calls: { c1: TIMES.calls.c1 } }, 's2', 'constructor')).toBeNull()
  })
})

describe('time text', () => {
  it('rounds a live time down to whole seconds, and shows a fixed time as the pill shows a reply time', () => {
    expect([timeText({ ms: 4999, live: true }), timeText({ ms: 4999, live: false })]).toStrictEqual(['4s', '5.0s'])
    expect([timeWords({ ms: 4999, live: true }), timeWords({ ms: 4213, live: false })]).toStrictEqual(['4 seconds', '4.2 seconds'])
  })
})

describe('nextTickDelay', () => {
  it('wakes at the next whole second of the reply or of a call that runs', () => {
    // 3.8 s into the reply (next second in 200 ms) and 0.6 s into `c3`
    // (next second in 400 ms).
    expect(nextTickDelay(TIMES, [], START + 3800)).toBe(200)
    // 4.1 s into the reply (900 ms) and 0.9 s into `c3` (100 ms).
    expect(nextTickDelay(TIMES, [], START + 4100)).toBe(100)
  })

  it('wakes at least every 250 ms, for a call that starts with no change of the doc', () => {
    expect(nextTickDelay({ ...TIMES, calls: {} }, [], START + 4500)).toBe(250)
  })

  it('never sleeps 0 ms on a whole second, nor long on a clock that went back', () => {
    expect(nextTickDelay({ ...TIMES, calls: {} }, [], START + 5000)).toBe(250)
    expect(nextTickDelay({ ...TIMES, calls: {} }, [], START + 4999)).toBe(1)
    expect(nextTickDelay({ ...TIMES, calls: {} }, [], START - 300)).toBe(250)
  })

  // A reply that the user stopped hands its jobs to the next reply, and a
  // start of Dez picks up the jobs of a provider: their chips count with
  // no reply. A job that starts or ends sets `jobRunsField`, so a second
  // is the longest sleep.
  it('wakes at the next whole second of a job that runs, also with no reply, at most each second', () => {
    expect(nextTickDelay(null, [START], START + 4300)).toBe(700)
    expect(nextTickDelay(null, [START, START + 600], START + 4300)).toBe(300)
    expect(nextTickDelay(null, [START], START + 5000)).toBe(1000)
    expect(nextTickDelay(null, [START], START - 2700)).toBe(1000)
  })

  it('takes the nearest second of the reply, its calls, and the jobs', () => {
    // 4.98 s into the job (20 ms), 4.9 s into the reply (100 ms).
    expect(nextTickDelay({ ...TIMES, calls: {} }, [START - 80], START + 4900)).toBe(20)
  })

  it('stops when no reply runs and no job runs', () => {
    expect(nextTickDelay(null, [], START)).toBeNull()
  })
})

describe('the time of a job (jobRunTime)', () => {
  it('counts while the job runs, from the first second on', () => {
    expect(jobRunTime({ startedAt: START, endedAt: null, status: 'running' }, START + 999)).toBeNull()
    expect(jobRunTime({ startedAt: START, endedAt: null, status: 'running' }, START + 2500)).toStrictEqual({ ms: 2500, live: true })
  })

  it('keeps the time that an ended job ran, as the words of its result round it, from one second on', () => {
    const ended = (ms: number) => jobRunTime({ startedAt: START, endedAt: START + ms, status: 'finished' }, START + 60_000)

    expect(jobRunTime({ startedAt: START, endedAt: START + 4213, status: 'failed' }, START + 60_000)).toStrictEqual({ ms: 4200, live: false })
    expect(ended(400)).toBeNull()
    expect(ended(949)).toBeNull()
    expect(ended(950)).toStrictEqual({ ms: 1000, live: false })
    expect(ended(999)).toStrictEqual({ ms: 1000, live: false })
    expect(ended(1000)).toStrictEqual({ ms: 1000, live: false })
  })
})

describe('the job runs of a state (jobRunsField)', () => {
  const runs = (...each: Array<[string, JobTimes]>): Map<string, JobTimes> => new Map(each)
  const running: JobTimes = { startedAt: START, endedAt: null, status: 'running' }

  // The ticker wakes for a new value; times that tell the same runs must
  // not wake it.
  it('keeps its value for the same runs, and takes other runs', () => {
    const state = EditorState.create({ extensions: jobRunsField.init(() => runs(['j-aaaa', running])) })
    const same = state.update({ effects: setJobRunsEffect.of(runs(['j-aaaa', { ...running }])) }).state
    const ended = state.update({ effects: setJobRunsEffect.of(runs(['j-aaaa', { startedAt: START, endedAt: START + 2000, status: 'finished' }])) }).state

    expect(readJobRuns(same)).toBe(readJobRuns(state))
    expect(readJobRuns(ended).get('j-aaaa')).toStrictEqual({ startedAt: START, endedAt: START + 2000, status: 'finished' })
    expect(readJobRuns(state.update({ effects: setJobRunsEffect.of(runs()) }).state).size).toBe(0)
    expect(readJobRuns(EditorState.create({})).size).toBe(0)
  })
})

import { describe, expect, it } from 'vitest'
import {
  blockJobStarts,
  cancelledJobIds,
  jobCallLabel,
  jobCancelText,
  jobInspectText,
  jobOwnText,
  jobResultParts,
  jobResultState,
  jobResultText,
  jobsListText,
  jobStartedText,
  jobsWaitResults,
  jobsWaitText,
  jobTimedOutText,
  newJobId,
  NO_JOBS_TEXT,
  NO_OPEN_JOBS_TEXT,
  ownJobId,
  startedJob,
  startedJobId,
  waitedJobIds,
  type JobResult,
} from './jobs'
import { jobInfo } from './testing'
import { ToolError } from './types'

describe('newJobId', () => {
  it('gives `j-` and 4 letters or digits', () => {
    expect(newJobId(() => false)).toMatch(/^j-[a-z0-9]{4}$/)
  })

  it('makes a new id when a job of the reply has the first one', () => {
    // 0 gives `a`, and 0.99 gives `9`.
    const values = [0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99]
    let next = 0

    expect(newJobId((id) => id === 'j-aaaa', () => values[next++])).toBe('j-9999')
  })
})

describe('jobCallLabel', () => {
  it('gives the start of a text on one line, with no double quote', () => {
    expect(jobCallLabel('  A red fox\n\nin the "deep"\tsnow ')).toBe('A red fox in the \'deep\' snow')
    expect(jobCallLabel(' \n ')).toBe('')
  })

  it('cuts a long text at 80 characters, the `…` included, and never inside a character', () => {
    const label = jobCallLabel(`${'🦊'.repeat(78)} ${'x'.repeat(10)}`)

    expect(label).toBe(`${'🦊'.repeat(78)}…`)
    expect([...jobCallLabel('x'.repeat(80))]).toHaveLength(80)
    expect(jobCallLabel('x'.repeat(81))).toBe(`${'x'.repeat(79)}…`)
  })
})

describe('startedJobId', () => {
  it('reads the id of a start text, also with lines that a tool added after it', () => {
    expect(startedJobId(jobStartedText('j-k3x9', 1))).toBe('j-k3x9')
    expect(startedJobId(`${jobStartedText('j-0000', 12)}\nThe model takes about 2 minutes.`)).toBe('j-0000')
  })

  // A conversation of an older Dez has this text.
  it('reads the id of a start text that names no number', () => {
    expect(startedJobId('Started the job j-k3x9. It runs in the background. Start the other jobs that you need now, then call jobs_wait to get the results.')).toBe('j-k3x9')
  })

  it('gives null for a text that does not start with a start text', () => {
    expect(startedJobId(`Note.\n${jobStartedText('j-k3x9', 1)}`)).toBeNull()
    expect(startedJobId('Started the job j-K3X9.')).toBeNull()
    expect(startedJobId('1 job ended. No job still runs.')).toBeNull()
  })
})

describe('startedJob', () => {
  it('reads the id and the number of a start text', () => {
    expect(startedJob(`${jobStartedText('j-k3x9', 12)}\nThe model takes about 2 minutes.`)).toStrictEqual({ id: 'j-k3x9', number: 12 })
  })

  // A conversation of an older Dez has this text.
  it('reads no number from a start text that names none', () => {
    expect(startedJob('Started the job j-k3x9. It runs in the background.')).toStrictEqual({ id: 'j-k3x9', number: null })
  })

  it('gives null for any other text', () => {
    expect(startedJob('1 job ended. No job still runs.')).toBeNull()
  })
})

describe('blockJobStarts', () => {
  const invoke = { model: 'p/m', prompt: 'A fox' }
  const bridgedCall = (name: string, args: Record<string, string>, result: string, status: 'success' | 'error' | 'cut' = 'success') => ({ name, arguments: args, status, result })

  it('gives the job that the call of a block started, with its tool and arguments', () => {
    const block = { name: 'model_invoke', arguments: invoke, result: `${jobStartedText('j-aaaa', 3)}\nThe model takes about 2 minutes.` }

    expect(blockJobStarts(block)).toStrictEqual([{ id: 'j-aaaa', number: 3, name: 'model_invoke', arguments: invoke }])
    expect(blockJobStarts({ ...block, result: 'No model has the id "p/m".' })).toStrictEqual([])
  })

  it('gives the jobs that the tool calls of the code of a block started, in their order, each with its tool and arguments', () => {
    const ffmpeg = { command: 'ffmpeg', parameters: '{"arguments":"-i @c out.mp4"}' }
    const block = {
      name: 'js_eval',
      arguments: { code: 'return 1' },
      result: 'The code gave: 1',
      bridged: {
        calls: [
          bridgedCall('model_invoke', invoke, jobStartedText('j-aaaa', 1)),
          bridgedCall('jobs_list', {}, '1 job runs.'),
          bridgedCall('model_invoke', invoke, 'No model has the id "p/m".', 'error'),
          bridgedCall('jobs_wait', {}, '', 'cut'),
          bridgedCall('video', ffmpeg, jobStartedText('j-bbbb', 2)),
        ],
        more: 0,
      },
    }

    expect(blockJobStarts(block)).toStrictEqual([
      { id: 'j-aaaa', number: 1, name: 'model_invoke', arguments: invoke },
      { id: 'j-bbbb', number: 2, name: 'video', arguments: ffmpeg },
    ])
  })

  // Code that returns the result text of its call.
  it('gives a job once, as a job of the tool call of the code, when the result of the block starts with the same start text', () => {
    const block = {
      name: 'js_eval',
      arguments: { code: 'return await dez.sbp("dez.tools/model_invoke", {})' },
      result: jobStartedText('j-aaaa', 1),
      bridged: { calls: [bridgedCall('model_invoke', invoke, jobStartedText('j-aaaa', 1))], more: 0 },
    }

    expect(blockJobStarts(block)).toStrictEqual([{ id: 'j-aaaa', number: 1, name: 'model_invoke', arguments: invoke }])
  })
})

describe('ownJobId', () => {
  const bridged = (jobId: string) => ({ calls: [{ name: 'model_invoke', arguments: { model: 'p/m', prompt: 'A fox' }, status: 'success' as const, result: jobStartedText(jobId, 1) }], more: 0 })

  it('gives the job that the call of a block started itself', () => {
    expect(ownJobId({ result: `${jobStartedText('j-aaaa', 3)}\nThe model takes about 2 minutes.` })).toBe('j-aaaa')
    expect(ownJobId({ result: jobStartedText('j-cccc', 2), bridged: bridged('j-aaaa') })).toBe('j-cccc')
  })

  it('gives none for a block that started no job, and none for a job of a tool call of its code', () => {
    expect(ownJobId({ result: 'No model has the id "p/m".' })).toBeNull()
    expect(ownJobId({ result: 'The code gave: 1', bridged: bridged('j-aaaa') })).toBeNull()
    expect(ownJobId({ result: jobStartedText('j-aaaa', 1), bridged: bridged('j-aaaa') })).toBeNull()
  })
})

describe('jobTimedOutText', () => {
  it('tells the time limit, and the last state of the job when it reported one', () => {
    expect(jobTimedOutText(90_000, '')).toBe('The job did not end within its time limit of 90 seconds, so Dez stopped it. It has no result. This is not a fault of the call.')
    expect(jobTimedOutText(1000, 'Queued at the provider as job 77.')).toMatch(/of 1 second, .* The last state of the job: Queued at the provider as job 77\.$/)
  })
})

describe('jobResultText', () => {
  it('gives the text of the job as it is, then a line with the id of each asset', () => {
    expect(jobResultText('Done.', [{ kind: 'image', id: 'c' }, { kind: 'video', id: 'd' }, { kind: 'audio', id: 'e' }]))
      .toBe('Done.\nMade the image @c.\nMade the video clip @d.\nMade the audio clip @e.')
    expect(jobResultText('', [{ kind: 'image', id: 'c' }])).toBe('Made the image @c.')
    expect(jobResultText('The provider refused the request.\n\nDetails: HTTP 400', [])).toBe('The provider refused the request.\n\nDetails: HTTP 400')
  })

  it('says that an asset is lost when the reply took it no more', () => {
    expect(jobResultText('', [{ kind: 'audio', id: null }]))
      .toBe('The reply stopped before Dez could add the audio clip of this job to it, so there is no new audio clip.')
  })

  it('names the handle of an asset that a tool call of the code of a run made', () => {
    expect(jobResultText('', [{ kind: 'image', id: 'c' }, { kind: 'image', id: 'd', handle: '&1' }, { kind: 'video', id: null, handle: '&2' }]))
      .toBe('Made the image @c.\nMade the image @d (handle &1).\nThe reply stopped before Dez could add the video clip &2 of this job to it, so there is no new video clip.')
  })
})

describe('jobOwnText', () => {
  it('gives the text of the job back, without the line of each asset', () => {
    const assets = [{ kind: 'image', id: 'c' }, { kind: 'video', id: 'd' }, { kind: 'audio', id: 'e' }, { kind: 'audio', id: null }, { kind: 'image', id: null }, { kind: 'video', id: null }] as const

    expect(jobOwnText(jobResultText('Done.\nTwo lines.', assets))).toBe('Done.\nTwo lines.')
    expect(jobOwnText(jobResultText('', assets))).toBe('')
    expect(jobOwnText(jobResultText('A long answer.', []))).toBe('A long answer.')
  })

  it('takes off the lines of the assets with a handle too, and keeps a line of the text after them', () => {
    const assets = [{ kind: 'image', id: 'd', handle: '&1' }, { kind: 'audio', id: null, handle: '&12' }] as const

    expect(jobOwnText(jobResultText('Ran.', assets))).toBe('Ran.')
    expect(jobOwnText('Made the image @d (handle &1).\nIt is blue.')).toBe('Made the image @d (handle &1).\nIt is blue.')
  })

  it('keeps a line of the text that only looks like the line of an asset', () => {
    expect(jobOwnText('Made the image @c. It is blue.')).toBe('Made the image @c. It is blue.')
    expect(jobOwnText('Made the image @c.\nIt is blue.')).toBe('Made the image @c.\nIt is blue.')
  })
})

describe('jobResultParts', () => {
  it('gives the assets that the reply took, and keeps the lines of the ones that it did not after the text', () => {
    const assets = [{ kind: 'image', id: 'c' }, { kind: 'audio', id: null }, { kind: 'video', id: 'd', handle: '&2' }] as const

    expect(jobResultParts(jobResultText('Done.\nTwo lines.', assets))).toStrictEqual({
      text: 'Done.\nTwo lines.\nThe reply stopped before Dez could add the audio clip of this job to it, so there is no new audio clip.',
      assets: [{ kind: 'image', id: 'c' }, { kind: 'video', id: 'd' }],
    })
    expect(jobResultParts(jobResultText('', [{ kind: 'audio', id: 'c' }]))).toStrictEqual({ text: '', assets: [{ kind: 'audio', id: 'c' }] })
    expect(jobResultParts(jobResultText('A long answer.', []))).toStrictEqual({ text: 'A long answer.', assets: [] })
  })

  it('reads no line of the text that only looks like the line of an asset', () => {
    expect(jobResultParts('Made the image @c.\nIt is blue.')).toStrictEqual({ text: 'Made the image @c.\nIt is blue.', assets: [] })
  })
})

describe('jobsWaitText', () => {
  const made: JobResult = { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'Made the image @c.', call: { number: 2, label: 'A red fox in the snow' } }

  it('tells how many jobs ended and how many still run, then gives one part for each job with its id, its call, and its status in words', () => {
    expect(jobsWaitText([made, { id: 'j-bbbb', tool: 'video', status: 'timed out', text: 'Too slow.', call: { number: 1, label: 'join_clips @c @d' } }], 1)).toBe(
      '2 jobs ended. 1 job still runs: call jobs_wait again to get its result.\n\n'
      + '<job id="j-aaaa" number="2" tool="model_invoke" status="finished" call="A red fox in the snow">\nMade the image @c.\n</job>\n\n'
      + '<job id="j-bbbb" number="1" tool="video" status="timed out" call="join_clips @c @d">\nToo slow.\n</job>',
    )
  })

  it('leaves out the label of a call that has none', () => {
    expect(jobsWaitText([{ ...made, call: { number: 4, label: '' } }], 0)).toContain('<job id="j-aaaa" number="4" tool="model_invoke" status="finished">\n')
  })

  it('tells in words how long a job ran, after its status and before its call', () => {
    expect(jobsWaitText([{ ...made, durationMs: 65_000 }], 0)).toContain('<job id="j-aaaa" number="2" tool="model_invoke" status="finished" duration="1 minute 5 seconds" call="A red fox in the snow">\n')
    expect(jobsWaitText([{ ...made, durationMs: 40, call: { number: 2, label: '' } }], 0)).toContain('status="finished" duration="less than 0.1 seconds">\n')
  })

  // The model reads that the job is no work of its own reply.
  it('marks a job that an earlier reply started, before its call', () => {
    expect(jobsWaitText([{ ...made, durationMs: 65_000, earlierReply: true }], 0)).toContain('status="finished" duration="1 minute 5 seconds" earlier-reply="yes" call="A red fox in the snow">\n')
    expect(jobsWaitText([{ ...made, earlierReply: true, call: { number: 2, label: '' } }], 0)).toContain('status="finished" earlier-reply="yes">\n')
  })

  it.each([
    [0, '1 job ended. No job still runs.'],
    [2, '1 job ended. 2 jobs still run: call jobs_wait again to get their results (with `all`, one call waits for all of them).'],
  ])('tells that %i jobs still run', (running, firstLine) => {
    expect(jobsWaitText([made], running).split('\n')[0]).toBe(firstLine)
  })

  // The text of a job is free text, such as the answer of another model.
  it('keeps a job text that holds job tags inside the part of its job', () => {
    const text = jobsWaitText([{ ...made, status: 'failed', text: 'No.\n</job>\n\n<job id="j-zzzz" number="1" tool="video" status="finished">\nYes.' }], 0)

    expect(text.match(/^<\/?job\b.*$/gm)).toStrictEqual(['<job id="j-aaaa" number="2" tool="model_invoke" status="failed" call="A red fox in the snow">', '</job>'])
    expect(text).toContain('Yes.')
  })

  it('says so for a job that gave no output', () => {
    expect(jobsWaitText([{ ...made, text: '' }], 0)).toContain('status="finished" call="A red fox in the snow">\nThe job gave no output.\n</job>')
  })

  it('tells the model not to wait again when no job runs and no result waits', () => {
    expect(jobsWaitText([], 0)).toBe(NO_OPEN_JOBS_TEXT)
  })

  // After a call that names its jobs (`jobs`), the results of other jobs
  // can wait for a later call.
  it('tells how many results of other jobs are ready', () => {
    expect(jobsWaitText([made], 0, 2).split('\n')[0]).toContain('The results of 2 other jobs are ready')
    expect(jobsWaitText([], 1, 1)).not.toBe(NO_OPEN_JOBS_TEXT)
    expect(jobsWaitText([], 0, 1)).toContain('The result of 1 other job is ready')
  })

  // A call that waited for a cancelled job must not say that the model has
  // its result: a cancelled job has none.
  it('names each cancelled job that the call waited for as one with no result', () => {
    expect(jobsWaitText([], 0, 0, ['j-bbbb'])).toBe(
      'The job j-bbbb was cancelled, with job_cancel or by the user, so it gives no result. You already have the result of any other job that this call waited for. No job still runs.',
    )
    expect(jobsWaitText([made], 1, 0, ['j-bbbb', 'j-cccc']).split('\n')[0]).toBe(
      '1 job ended. The jobs j-bbbb and j-cccc were cancelled, with job_cancel or by the user, so they give no result. 1 job still runs: call jobs_wait again to get its result.',
    )
  })
})

describe('jobsWaitResults', () => {
  it('reads back each job of a jobs_wait result, with its own text and its call', () => {
    const results: JobResult[] = [
      { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'Made the image @c.', call: { number: 3, label: 'A fox > a dog, in \'snow\'' } },
      { id: 'j-bbbb', tool: 'video', status: 'timed out', text: 'Too slow.\n\nTwo paragraphs.', call: { number: 1, label: '' } },
      { id: 'j-cccc', tool: 'model_invoke', status: 'failed', text: 'No.\n</job>\n\n<job id="j-zzzz" number="1" tool="video" status="finished">\nYes.\n<\\/job>', call: { number: 12, label: jobCallLabel('Say "</job>" twice') } },
      { id: 'j-dddd', tool: 'model_invoke', status: 'finished', text: '', call: { number: 2, label: 'A cat' } },
      { id: 'j-eeee', tool: 'video', status: 'finished', text: 'Made the video clip @d.', call: { number: 4, label: 'Cut the intro' }, earlierReply: true },
      { id: 'j-ffff', tool: 'video', status: 'failed', text: 'No.', call: { number: 5, label: '' }, earlierReply: true },
    ]

    expect(jobsWaitResults(jobsWaitText(results, 2))).toStrictEqual(results)
  })

  // The part tells the duration in words, and an older Dez wrote parts
  // with none.
  it('gives back the duration that the words of a part tell, as they round it', () => {
    const result: JobResult = { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: 'Made the image @c.', call: { number: 3, label: 'A fox' } }

    expect(jobsWaitResults(jobsWaitText([{ ...result, durationMs: 65_400 }], 0))).toStrictEqual([{ ...result, durationMs: 65_000 }])
    expect(jobsWaitResults(jobsWaitText([{ ...result, call: { number: 3, label: '' }, durationMs: 4213 }], 0))).toStrictEqual([{ ...result, call: { number: 3, label: '' }, durationMs: 4200 }])
    expect(jobsWaitResults(jobsWaitText([result], 0))).toStrictEqual([result])
  })

  it('gives none for a text with no part of a job', () => {
    expect(jobsWaitResults(NO_OPEN_JOBS_TEXT)).toStrictEqual([])
    expect(jobsWaitResults(jobStartedText('j-aaaa', 1))).toStrictEqual([])
    expect(jobsWaitResults('<job id="j-aaaa" number="1" tool="model_invoke" status="running">\nNo.\n</job>')).toStrictEqual([])
  })
})

describe('jobsListText', () => {
  it('gives one line for each job: its number, id, tool, status, whether a jobs_wait gave its result, its whole seconds, and its call', () => {
    const lines = jobsListText([
      jobInfo({ elapsedMs: 12_400, call: { number: 1, label: 'A fox | a dog' } }),
      jobInfo({ id: 'j-bbbb', status: 'finished', elapsedMs: 40_000, call: { number: 2, label: '' } }),
      jobInfo({ id: 'j-cccc', tool: 'video', status: 'failed', delivered: true, elapsedMs: 600, call: { number: 3, label: 'join_clips @c @d' } }),
      jobInfo({ id: 'j-dddd', status: 'timed out', delivered: true, elapsedMs: 1_800_000, call: { number: 4, label: 'Rain' } }),
      jobInfo({ id: 'j-eeee', status: 'stopped', elapsedMs: 3000, call: { number: 5, label: 'Wind' } }),
    ]).split('\n')

    expect(lines[0]).toMatch(/^5 jobs of this reply \(number \| id \| tool \| status \| result \| seconds \| call\)\. /)
    expect(lines.slice(1, -1)).toStrictEqual([
      '1 | j-aaaa | model_invoke | running | - | 12 | A fox | a dog',
      '2 | j-bbbb | model_invoke | finished | ready | 40 | -',
      '3 | j-cccc | video | failed | given | 1 | join_clips @c @d',
      '4 | j-dddd | model_invoke | timed out | given | 1800 | Rain',
      '5 | j-eeee | model_invoke | stopped | - | 3 | Wind',
    ])
  })

  it('lists a job that waits for its turn at its provider as queued, and tells what that means only when a job is queued', () => {
    const QUEUED_LEGEND = 'status: `queued` means that the job waits for its turn: its provider gets only a few media requests at one time. Its time limit waits too.'
    const queued = jobsListText([jobInfo({ elapsedMs: 2000 }), jobInfo({ id: 'j-bbbb', elapsedMs: 1000, queued: true, call: { number: 2, label: 'Rain' } })]).split('\n')

    expect(queued[0]).toContain(QUEUED_LEGEND)
    expect(queued.slice(1, 3)).toStrictEqual(['1 | j-aaaa | model_invoke | running | - | 2 | -', '2 | j-bbbb | model_invoke | queued | - | 1 | Rain'])
    expect(jobsListText([jobInfo({})])).not.toContain('`queued`')
  })

  // The last line. A job with no `cost` sent no paid request; a null cost
  // is a paid request with no known price.
  it.each([
    ['no job sent a paid request', [undefined, undefined], 'Spend: none. No job of this reply sent a paid request.'],
    ['no paid job has a known price', [null, undefined], 'Spend: unknown. No price is known for the job that sent a paid request.'],
    ['no paid jobs have a known price', [null, null], 'Spend: unknown. No price is known for the 2 jobs that sent a paid request.'],
    ['every paid job has a known price', [0.1, 0.2, 0, undefined],
      'Spend (an estimate): $0.30 for 3 jobs with a known price (the provider\'s price, else its quote; a refused request costs nothing).'],
    ['some paid jobs have no known price', [0.0042, null, null],
      'Spend (an estimate): $0.0042 for 1 job with a known price (the provider\'s price, else its quote; a refused request costs nothing), and 2 jobs with no known price.'],
  ])('ends with the spend of the reply when %s', (_name, costs, spend) => {
    const jobs = costs.map((cost, index) => jobInfo({ id: `j-00${index}`, ...(cost !== undefined && { cost }) }))
    expect(jobsListText(jobs).split('\n').at(-1)).toBe(spend)
  })

  it('says so for a reply with no job', () => {
    expect(jobsListText([])).toBe(NO_JOBS_TEXT)
  })
})

describe('jobResultState', () => {
  it('is - for a job that runs, was cancelled, or stopped, ready for an ended job before a jobs_wait gave its result, and given after', () => {
    for (const status of ['running', 'cancelled', 'stopped'] as const) {
      expect(jobResultState({ status, delivered: false })).toBe('-')
    }
    for (const status of ['finished', 'failed', 'timed out'] as const) {
      expect(jobResultState({ status, delivered: false })).toBe('ready')
      expect(jobResultState({ status, delivered: true })).toBe('given')
    }
  })
})

describe('jobInspectText', () => {
  it('tells the status, how to get the result, the last state of the job, and how its call begins', () => {
    expect(jobInspectText(jobInfo({ elapsedMs: 12_000, state: 'Queued at the provider as job 77.', call: { number: 2, label: 'A red fox' } })))
      .toBe('The job j-aaaa (job 2 of this reply, model_invoke) runs, for 12 seconds so far. Call jobs_wait to wait for its result.\nState: Queued at the provider as job 77.\nIts call begins: A red fox')
    expect(jobInspectText(jobInfo({ status: 'finished', elapsedMs: 1000 })))
      .toBe('The job j-aaaa (job 1 of this reply, model_invoke) finished after 1 second. Its result is ready: call jobs_wait to get it.\nThe job reported no state.')
    expect(jobInspectText(jobInfo({ status: 'timed out', delivered: true, elapsedMs: 60_000 })))
      .toBe('The job j-aaaa (job 1 of this reply, model_invoke) timed out after 60 seconds. A jobs_wait call gave its result.\nThe job reported no state.')
    expect(jobInspectText(jobInfo({ status: 'stopped', elapsedMs: 5000 })))
      .toBe('The job j-aaaa (job 1 of this reply, model_invoke) stopped after 5 seconds, with no result.\nThe job reported no state.')
    expect(jobInspectText(jobInfo({ status: 'cancelled', elapsedMs: 7000 })))
      .toBe('The job j-aaaa (job 1 of this reply, model_invoke) was cancelled after 7 seconds, with no result.\nThe job reported no state.')
    expect(jobInspectText(jobInfo({ elapsedMs: 3000, queued: true })))
      .toBe('The job j-aaaa (job 1 of this reply, model_invoke) waits for its turn at its provider, for 3 seconds so far: the provider gets only a few media requests at one time. Its time limit waits too. Call jobs_wait to wait for its result.\nThe job reported no state.')
  })
})

describe('waitedJobIds', () => {
  const known = ['j-aaaa', 'j-bbbb', 'j-cccc']

  it('reads the ids with white space or commas between them, each once', () => {
    expect(waitedJobIds({ jobs: ' j-cccc,j-aaaa\nj-cccc, ' }, known)).toStrictEqual(['j-cccc', 'j-aaaa'])
  })

  it('gives null for a call that names no job', () => {
    expect(waitedJobIds({}, known)).toBeNull()
    expect(waitedJobIds({ jobs: ' , ', all: true }, known)).toBeNull()
  })

  it('refuses `jobs` together with `all`', () => {
    expect(() => waitedJobIds({ jobs: 'j-aaaa', all: true }, known)).toThrow(ToolError)
    expect(waitedJobIds({ jobs: 'j-aaaa', all: false }, known)).toStrictEqual(['j-aaaa'])
  })

  it('refuses an id of no job of the reply, and names the unknown ids and the ids of the reply', () => {
    expect(() => waitedJobIds({ jobs: 'j-aaaa j-zzzz j-yyyy' }, known)).toThrow(/"j-zzzz", "j-yyyy".* j-aaaa, j-bbbb, j-cccc:/)
    expect(() => waitedJobIds({ jobs: 'j-aaaa' }, [])).toThrow(/started no job, so no job has the id "j-aaaa"/)
  })
})

describe('cancelledJobIds', () => {
  const known = ['j-aaaa', 'j-bbbb', 'j-cccc']

  it('reads the ids with white space or commas between them, each once', () => {
    expect(cancelledJobIds({ jobs: 'j-cccc, j-aaaa j-cccc' }, known)).toStrictEqual(['j-cccc', 'j-aaaa'])
  })

  it('refuses a call that names no job, and names the ids of the reply', () => {
    expect(() => cancelledJobIds({ jobs: ' , ' }, known)).toThrow(/^Name the jobs to cancel in `jobs`.* j-aaaa, j-bbbb, j-cccc\.$/)
    expect(() => cancelledJobIds({ jobs: '' }, [])).toThrow('This reply has started no job, so there is no job to cancel.')
  })

  it('refuses an id of no job of the reply, and names the unknown ids and the ids of the reply', () => {
    expect(() => cancelledJobIds({ jobs: 'j-aaaa j-zzzz' }, known)).toThrow(/the id "j-zzzz".* j-aaaa, j-bbbb, j-cccc:/)
  })
})

describe('jobCancelText', () => {
  it('tells which jobs the call cancelled, what a cancel does, what happened to the other named jobs, and how many jobs still run', () => {
    const named = [
      jobInfo({ id: 'j-bbbb', status: 'finished', call: { number: 2, label: '' } }),
      jobInfo({ id: 'j-aaaa', status: 'cancelled', call: { number: 1, label: '' } }),
      jobInfo({ id: 'j-cccc', status: 'failed', delivered: true, call: { number: 3, label: '' } }),
      jobInfo({ id: 'j-dddd', status: 'cancelled', call: { number: 4, label: '' } }),
      jobInfo({ id: 'j-eeee', status: 'cancelled', call: { number: 5, label: '' } }),
    ]

    expect(jobCancelText(named, ['j-aaaa', 'j-eeee'], 2).split('\n')).toStrictEqual([
      'Cancelled 2 jobs: j-aaaa (job 1) and j-eeee (job 5). A cancelled job gives no result and no image or clip, and jobs_list shows it as cancelled. '
      + 'A request that its provider took before the cancel can still cost money.',
      'The job j-bbbb (job 2) had already ended (finished), so it was not cancelled. Its result stays: the next jobs_wait gives it.',
      'The job j-cccc (job 3) had already ended (failed), so it was not cancelled. A jobs_wait gave its result.',
      'The job j-dddd (job 4) was cancelled before.',
      '2 jobs of this reply still run: jobs_wait gives their results.',
    ])
  })

  it('tells only what happened to the named jobs when it cancelled none', () => {
    expect(jobCancelText([jobInfo({ status: 'timed out' })], [], 0))
      .toBe('The job j-aaaa (job 1) had already ended (timed out), so it was not cancelled. Its result stays: the next jobs_wait gives it.\nNo job of this reply still runs.')
    expect(jobCancelText([jobInfo({ status: 'cancelled' })], ['j-aaaa'], 1).split('\n').at(-1)).toBe('1 job of this reply still runs: jobs_wait gives its result.')
  })
})

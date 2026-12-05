import { describe, expect, it } from 'vitest'
import { handles, jobBlocks, jobId, LIMIT, modelText, timesFile } from '../../src-tauri/builtin-apps/dez-captions/main'
import { JOB_LIMIT_TEXT, jobStartedText, jobsWaitText, madeAssetText } from '../../src/model/tools/jobs'
import { invocationTimesResult } from '../../src/model/tools/modelInvoke'
import { withHandles } from '../../src/model/tools/toolBridge'

// dez-captions reads the result texts of the Dez tools that its code calls
// with dez.sbp. Its readers must read the texts as Dez's writers make them.
describe('dez-captions', () => {
  it('reads the job ids, the handles of the cuts, the job results, the transcripts, and the limit of open jobs from the texts of Dez', () => {
    expect(jobId(jobStartedText('j-k3x9', 2))).toBe('j-k3x9')
    const cuts = withHandles(`${madeAssetText('audio', 'b')}.\n${madeAssetText('audio', 'c')}.`, new Map([['b', '&1'], ['c', '&2']]))
    expect(handles(cuts)).toEqual(['&1', '&2'])

    const times = { duration: 1, words: [{ word: 'Hello', start: 0, end: 0.4 }, { word: 'world', start: 0.5, end: 0.9 }], segments: [] }
    const transcript = invocationTimesResult('Hello world', 'b', times, { name: 'transcript-b-venice-whisper.json' })
    const results = jobBlocks(jobsWaitText([
      { id: 'j-aaaa', tool: 'model_invoke', status: 'finished', text: transcript, call: { number: 1, label: '@&1' } },
      { id: 'j-bbbb', tool: 'model_invoke', status: 'failed', text: 'The request failed.', call: { number: 2, label: '@&2' } },
    ], 0))
    expect(Object.keys(results)).toEqual(['j-aaaa', 'j-bbbb'])
    expect(results['j-aaaa'].status).toBe('finished')
    expect(modelText(results['j-aaaa'].body)).toBe('Hello world')
    expect(timesFile(results['j-aaaa'].body)).toBe('transcript-b-venice-whisper.json')
    expect(results['j-bbbb'].status).toBe('failed')

    expect(LIMIT.test(JOB_LIMIT_TEXT)).toBe(true)
  })
})

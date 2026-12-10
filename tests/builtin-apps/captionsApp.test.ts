import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import captions, { handles, jobBlocks, jobId, LIMIT, modelText, timesFile } from '../../src-tauri/builtin-apps/dez-captions/main'
import { JOB_LIMIT_TEXT, jobStartedText, jobsWaitText, madeAssetText } from '../../src/model/tools/jobs'
import { invocationTimesResult } from '../../src/model/tools/modelInvoke'
import { withHandles } from '../../src/model/tools/toolBridge'
import { SHIPPED_FONTS } from '../../src/model/tools/videoFonts'
import { input, testRun, type TestInput, type TestRun } from './testing'

const shippedFont = (file: string) => fileURLToPath(new URL(`../../src-tauri/fonts/${file}`, import.meta.url))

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

// A run on a words file calls no model: it reads the size of the clip, then
// burns the captions with one `video ffmpeg` job, in the font of the run.
describe('dez-captions fonts', () => {
  let run: TestRun
  beforeEach(async () => {
    run = await testRun()
    await mkdir(run.workFolder, { recursive: true })
    await writeFile(join(run.workFolder, 'words.json'), JSON.stringify([{ w: 'Hello', s: 0, e: 0.4 }, { w: 'world', s: 0.5, e: 0.9 }]))
  })
  afterEach(async () => {
    await run.remove()
  })

  const fontInput = (id: string, file: string): TestInput => ({ ...input(id, 'font'), path: shippedFont(file) })

  // The burn calls of a run of the app on the words file, with `inputs`.
  async function captioned(parameters: Record<string, unknown>, inputs: TestInput[]) {
    const burns: Record<string, unknown>[] = []
    const sbp = async (selector: string, args: Record<string, unknown>) => {
      if (selector === 'dez.tools/asset_info') return '@a | video | WEBM | 720x1280 | 2.000 s'
      if (selector === 'dez.tools/video/ffmpeg') {
        burns.push(args)
        return jobStartedText('j-burn', 1)
      }
      if (selector === 'dez.tools/jobs_wait') {
        return jobsWaitText([{ id: 'j-burn', tool: 'video', status: 'finished', text: 'Made the video clip @&1.', call: { number: 1, label: 'ffmpeg' } }], 0)
      }
      throw new Error(`No fake for ${selector}`)
    }
    const fonts = SHIPPED_FONTS.map((font) => ({ ...font, path: shippedFont(font.file) }))
    const text = await captions({ words_file: '/work/words.json', ...parameters }, { ...run.dez(inputs), fonts, sbp })
    return { text, burns, ass: await run.workText('captions/a.ass') }
  }

  it('draws the words in the one font input of the run, which can come before the clip', async () => {
    const { text, burns, ass } = await captioned({}, [fontInput('c', 'Anton-Regular.ttf'), input('a', 'video')])
    expect(burns).toHaveLength(1)
    expect(burns[0]).toMatchObject({ fonts: '@c' })
    expect(burns[0].arguments).toMatch(/^-i @a /)
    expect(ass).toMatch(/^Style: Cap,Anton,/m)
    expect(text).toContain('font "Anton"')
  })

  it('takes the font input that "font" names, and refuses two font inputs with no "font"', async () => {
    const inputs = [input('a', 'video'), fontInput('c', 'Anton-Regular.ttf'), fontInput('d', 'BebasNeue-Regular.ttf')]
    const { burns, ass } = await captioned({ font: '@d' }, inputs)
    expect(burns[0]).toMatchObject({ fonts: '@d' })
    expect(ass).toMatch(/^Style: Cap,Bebas Neue,/m)

    await expect(captioned({}, inputs)).rejects.toThrow('dez-captions: the inputs have 2 fonts (@c @d): name the font of the captions in "font", as {"font": "@c"}.')
    await expect(captioned({ font: '@e' }, inputs)).rejects.toThrow('nor the id of a font input of the run (such as "@c", with "@a @c" as the inputs)')
  })
})

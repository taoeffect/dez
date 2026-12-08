import { describe, expect, it } from 'vitest'
import type { MediaTagKind } from '../chat/mediaTags'
import { clipFileProblem, clipLink, clipTagProblem, cloneInputClipRules, LINK_SAFETY_MS, maxInputClips, minInputClips, missingClipProblem, needsWavCopy, wavCopyReason, type ClipAttachment, type ClipKindRules, type InputClipRules, type ReadInputClip, type WavCopyReason } from './clipInputs'

const MP3_OR_WAV: ClipKindRules = { use: 'reference', maxClips: 2, types: ['audio/mpeg', 'audio/wav'] }

// Up to 2 MP3 or WAV audio clips and 1 MP4 video clip, as references.
const REFERENCES: InputClipRules = {
  audio: MP3_OR_WAV,
  video: { use: 'reference', maxClips: 1, types: ['video/mp4'] },
}

const clip = (kind: MediaTagKind, id: string, type = kind === 'audio' ? 'audio/mpeg' : 'video/mp4'): ClipAttachment =>
  ({ kind, id, type, src: `assets/generated/${kind}/${id}`, url: null, expires: null, fetchUrl: null, fetchExpires: null })

describe('needsWavCopy', () => {
  it('copies an audio clip to WAV when the model does not take its type and takes WAV', () => {
    expect(needsWavCopy('audio', MP3_OR_WAV, 'audio/ogg')).toBe(true)
  })

  it.each<[string, MediaTagKind, ClipKindRules, string]>([
    ['an audio clip of a type that the model takes', 'audio', MP3_OR_WAV, 'audio/MP3'],
    ['an audio clip of another name of a type that the model takes', 'audio', { use: 'source', types: ['audio/wav', 'audio/flac', 'audio/mp4'] }, 'audio/x-flac'],
    ['an audio clip to a model that takes any type', 'audio', { use: 'reference' }, 'audio/ogg'],
    ['an audio clip to a model that takes no WAV', 'audio', { use: 'reference', types: ['audio/mpeg'] }, 'audio/ogg'],
    // Dez converts no video by itself.
    ['a video clip', 'video', { use: 'reference', types: ['video/mp4', 'audio/wav'] }, 'video/webm'],
  ])('makes no copy of %s', (_name, kind, rules, type) => {
    expect(needsWavCopy(kind, rules, type)).toBe(false)
  })
})

// An upload is public, so an audio clip in one goes as a copy with no
// metadata of its file.
describe('wavCopyReason', () => {
  it.each<[string, MediaTagKind, ClipKindRules, string, boolean, WavCopyReason | null]>([
    ['an MP3 clip in an upload', 'audio', MP3_OR_WAV, 'audio/mpeg', true, 'upload'],
    ['a WAV clip in an upload', 'audio', MP3_OR_WAV, 'audio/wav', true, 'upload'],
    ['an Ogg clip, in an upload or not', 'audio', MP3_OR_WAV, 'audio/ogg', true, 'type'],
    ['an MP3 clip that goes in no upload', 'audio', MP3_OR_WAV, 'audio/mpeg', false, null],
    // A copy goes only to a model that tells that it takes WAV.
    ['an MP3 clip in an upload to a model that takes no WAV', 'audio', { use: 'reference', types: ['audio/mpeg'] }, 'audio/mpeg', true, null],
    ['an MP3 clip in an upload to a model that takes any type', 'audio', { use: 'reference' }, 'audio/mpeg', true, null],
    ['a video clip in an upload', 'video', { use: 'reference', types: ['video/mp4', 'audio/wav'] }, 'video/mp4', true, null],
  ])('gives the reason of the copy of %s', (_name, kind, rules, type, uploaded, reason) => {
    expect(wavCopyReason(kind, rules, type, uploaded)).toBe(reason)
  })
})

describe('maxInputClips', () => {
  it.each<[string, InputClipRules | undefined, number]>([
    ['the limit of the kind', REFERENCES, 2],
    ['no limit when the rules of the kind tell none', { audio: { use: 'voice' } }, Infinity],
    ['no clip of a kind with no rules', { video: REFERENCES.video }, 0],
    ['no clip to a model with no clip rules', undefined, 0],
  ])('gives %s', (_name, rules, max) => {
    expect(maxInputClips(rules, 'audio')).toBe(max)
  })
})

describe('cloneInputClipRules', () => {
  it('copies the rules and shares no object with them', () => {
    const rules: InputClipRules = { audio: { use: 'reference', types: ['audio/mpeg'] }, video: { use: 'reference', types: ['video/mp4'] }, audioNeedsVisual: true }
    const copy = cloneInputClipRules(rules)

    expect(copy).toStrictEqual(rules)

    copy.audio?.types?.push('audio/wav')
    copy.video?.types?.push('video/webm')
    if (copy.audio) copy.audio.maxClips = 1

    expect(rules).toStrictEqual({ audio: { use: 'reference', types: ['audio/mpeg'] }, video: { use: 'reference', types: ['video/mp4'] }, audioNeedsVisual: true })
  })
})

describe('missingClipProblem', () => {
  it('lets a model that changes or writes down a clip go with a clip of its kind, and every other model go with none', () => {
    expect([
      missingClipProblem('Edit', 'videoToVideo', undefined, [clip('audio', 'a'), clip('video', 'b')]),
      missingClipProblem('Voice', 'voiceChange', undefined, [clip('audio', 'a')]),
      missingClipProblem('Whisper', 'transcription', undefined, [clip('audio', 'a')]),
      missingClipProblem('Film', 'imageToVideo', undefined, []),
    ]).toStrictEqual([null, null, null, null])
  })

  it('tells which clip the model needs when the message has none of its kind', () => {
    expect([
      missingClipProblem('Edit', 'videoToVideo', undefined, [clip('audio', 'a')]),
      missingClipProblem('Whisper', 'transcription', undefined, [clip('video', 'b')]),
    ]).toStrictEqual([
      'Edit makes a new video from a video clip, and this message has no video clip. Paste or drop a video clip into the message, or name one with @id.',
      'Whisper writes down the speech of an audio clip, and this message has no audio clip. Paste or drop an audio clip into the message, or name one with @id.',
    ])
  })

  // A lip-sync model that needs a video and its speech, and an avatar model
  // of two people that needs the speech of each.
  const LIP_SYNC: InputClipRules = { audio: { use: 'background', minClips: 1, maxClips: 1 }, video: { use: 'source', maxClips: 1 } }
  const TWO_PEOPLE: InputClipRules = { audio: { use: 'background', minClips: 2, maxClips: 2 } }

  it('refuses a message with fewer clips than the rules of the model need, the video first', () => {
    expect([
      missingClipProblem('Sync', 'videoToVideo', LIP_SYNC, [clip('video', 'v')]),
      missingClipProblem('Sync', 'videoToVideo', LIP_SYNC, [clip('audio', 'a')]),
      missingClipProblem('Duo', 'imageToVideo', TWO_PEOPLE, [clip('audio', 'a')]),
      missingClipProblem('Duo', 'imageToVideo', TWO_PEOPLE, [clip('audio', 'a')], 'model'),
    ]).toStrictEqual([
      'Sync needs an audio clip, and this message has no audio clip. Paste or drop an audio clip into the message, or name one with @id.',
      'Sync makes a new video from a video clip, and this message has no video clip. Paste or drop a video clip into the message, or name one with @id.',
      'Duo needs at least 2 audio clips, and this message has 1. Paste or drop more audio clips into the message, or name them with @id.',
      'Duo needs at least 2 audio clips, and the prompt names 1. Name more audio clips with @id in `prompt`.',
    ])
  })

  it('lets a message with as many clips as the rules need go', () => {
    expect([
      missingClipProblem('Sync', 'videoToVideo', LIP_SYNC, [clip('video', 'v'), clip('audio', 'a')]),
      missingClipProblem('Duo', 'imageToVideo', TWO_PEOPLE, [clip('audio', 'a'), clip('audio', 'b')]),
      minInputClips('imageToVideo', TWO_PEOPLE, 'audio'),
      minInputClips('videoToVideo', LIP_SYNC, 'video'),
      minInputClips('imageToVideo', undefined, 'video'),
    ]).toStrictEqual([null, null, 2, 1, 0])
  })
})

describe('clipTagProblem', () => {
  it('finds no problem in clips that the model takes', () => {
    expect([
      clipTagProblem('Film', REFERENCES, [clip('audio', 'a1'), clip('audio', 'a2', 'audio/wav'), clip('video', 'v1')], 0),
      clipTagProblem('Film', undefined, [], 0),
    ]).toStrictEqual([null, null])
  })

  it('names the limit and the count when the message names too many clips of a kind', () => {
    const problem = clipTagProblem('Film', REFERENCES, [clip('video', 'v1'), clip('video', 'v2')], 0)

    expect(problem).toContain('takes only 1 video clip')
    expect(problem).toContain('has 2')
  })

  it('refuses each clip of a kind that the model has no rules for', () => {
    const problem = clipTagProblem('Film', { video: REFERENCES.video }, [clip('audio', 'a1'), clip('audio', 'a2')], 0)

    expect(problem).toContain('takes no audio clip')
    expect(problem).toContain('2 audio clips')
  })

  it.each<[string, InputClipRules, ClipAttachment]>([
    ['a video clip of another type', REFERENCES, clip('video', 'v1', 'video/quicktime')],
    ['an audio clip of another type, to a model that takes no WAV', { audio: { use: 'reference', types: ['audio/mpeg'] } }, clip('audio', 'a1', 'audio/ogg')],
  ])('refuses %s, and names its type', (_name, rules, refused) => {
    expect(clipTagProblem('Film', rules, [refused], 0)).toContain(`@${refused.id} is ${refused.type}`)
  })

  // A converted clip is a file with no web address.
  it('names the tool that converts a clip of another type, but not to a model that takes clips only by their web address', () => {
    const types = ['video/mp4']
    const refused = clip('video', 'v1', 'video/quicktime')

    expect([
      clipTagProblem('Film', { video: { use: 'reference', types } }, [refused], 0)?.includes('`video ffmpeg`'),
      clipTagProblem('Film', { video: { use: 'reference', types, urlOnly: true } }, [refused], 0)?.includes('`video ffmpeg`'),
    ]).toStrictEqual([true, false])
  })

  it('lets an audio clip of another type go as a WAV copy, when the model takes WAV', () => {
    expect(clipTagProblem('Film', REFERENCES, [clip('audio', 'a1', 'audio/ogg')], 0)).toBeNull()
  })

  describe('a model that takes audio only together with an image or a video', () => {
    const rules: InputClipRules = { ...REFERENCES, audioNeedsVisual: true }

    it('refuses an audio clip with no image and no video clip', () => {
      expect(clipTagProblem('Film', rules, [clip('audio', 'a1')], 0)).toContain('together with a reference image or video')
    })

    it.each<[string, ClipAttachment[], number]>([
      ['an image', [clip('audio', 'a1')], 1],
      ['a video clip', [clip('audio', 'a1'), clip('video', 'v1')], 0],
      ['no audio clip', [clip('video', 'v1')], 0],
    ])('lets the clips go with %s', (_name, clips, imageCount) => {
      expect(clipTagProblem('Film', rules, clips, imageCount)).toBeNull()
    })
  })

  describe('a model that takes each audio clip as the voice of one reference', () => {
    const rules: InputClipRules = { audio: { use: 'voice' }, video: { use: 'reference' } }

    it('refuses more audio clips than images and video clips, and names both counts', () => {
      const problem = clipTagProblem('Wan', rules, [clip('audio', 'a1'), clip('audio', 'a2')], 1)

      expect(problem).toContain('2 audio clips')
      expect(problem).toContain('1 image or video clip')
    })

    it('lets one audio clip go for each image and video clip', () => {
      expect(clipTagProblem('Wan', rules, [clip('audio', 'a1'), clip('audio', 'a2'), clip('video', 'v1')], 1)).toBeNull()
    })
  })

  describe('a model that takes clips only by their web address', () => {
    const rules: InputClipRules = { audio: { use: 'reference', urlOnly: true }, video: { use: 'reference', urlOnly: true } }
    const EXPIRES = '2026-11-12T10:00:00.000Z'
    const madeClip = (kind: MediaTagKind, url: string, expires: string | null = EXPIRES): ClipAttachment => ({ ...clip(kind, 'm1'), url, expires })
    const ENDING = Date.parse(EXPIRES) - LINK_SAFETY_MS

    it('lets a clip go while its https address works for an hour more, also with no expiry time, and by its fetch link', () => {
      expect(clipTagProblem('Wan', rules, [madeClip('video', 'https://cdn.example.com/v.mp4')], 0, ENDING - 1)).toBeNull()
      expect(clipTagProblem('Wan', rules, [madeClip('audio', 'https://cdn.example.com/a.mp3', null)], 1)).toBeNull()
      expect(clipTagProblem('Wan', rules, [{ ...clip('video', 'm1'), fetchUrl: 'https://cdn.example.com/f.mp4', fetchExpires: EXPIRES }], 0, ENDING - 1)).toBeNull()
    })

    const notWorking = 'the web address of @m1 is not https, has ended, or ends within an hour'
    it.each<[string, ClipAttachment, string]>([
      ['a clip that is only a file', clip('video', 'm1'), '@m1 has none: Dez has it only as a file'],
      ['a clip whose address is not https', madeClip('video', 'http://cdn.example.com/v.mp4'), notWorking],
      ['a clip whose address ends within an hour', madeClip('audio', 'https://cdn.example.com/a.mp3'), notWorking],
      ['a clip whose fetch link ends within an hour', { ...clip('video', 'm1'), fetchUrl: 'https://cdn.example.com/f.mp4', fetchExpires: EXPIRES }, notWorking],
    ])('refuses %s, and tells why', (_name, refused, reason) => {
      expect(clipTagProblem('Wan', rules, [refused], 1, ENDING)).toContain(reason)
    })
  })
})

describe('clipLink', () => {
  const END = '2026-11-12T10:00:00.000Z'
  const URL_END = '2026-11-12T08:00:00.000Z'
  const LINKED: ClipAttachment = { ...clip('video', 'v1'), url: 'https://cdn.example.com/v.mp4', expires: URL_END, fetchUrl: 'https://files.example.com/v.mp4', fetchExpires: END }

  // The provider of an OpenRouter `url` tells when it ends; a fetch link
  // with no end could end while the job waits.
  it('gives the address of the tag while it works for an hour more, then the fetch link, and never a fetch link with no end', () => {
    expect([
      clipLink(LINKED, Date.parse(URL_END) - LINK_SAFETY_MS - 1),
      clipLink(LINKED, Date.parse(URL_END) - LINK_SAFETY_MS),
      clipLink(LINKED, Date.parse(END) - LINK_SAFETY_MS),
      clipLink({ ...LINKED, url: null, expires: null, fetchExpires: null }, 0),
      clipLink({ ...LINKED, url: 'http://cdn.example.com/v.mp4', expires: null, fetchUrl: null, fetchExpires: null }, 0),
    ]).toStrictEqual(['https://cdn.example.com/v.mp4', 'https://files.example.com/v.mp4', null, null, null])
  })
})

describe('clipFileProblem', () => {
  const MB = 1024 * 1024
  const LIMITS: InputClipRules = {
    audio: { use: 'reference', minSeconds: 2, maxSeconds: 30, maxBytes: MB },
    video: { use: 'reference', maxSeconds: 10, maxBytes: 10 * MB },
  }
  const TOTALS: InputClipRules = {
    audio: { use: 'reference', maxTotalSeconds: 30 },
    video: { use: 'reference', maxTotalSeconds: 15 },
  }
  const read = (kind: MediaTagKind, id: string, seconds: number | null, byteLength = 1000): ReadInputClip => ({ clip: clip(kind, id), seconds, byteLength })

  it('finds no problem in clips within every limit, at both ends of each', () => {
    expect([
      clipFileProblem('Film', LIMITS, [read('audio', 'a1', 2, MB), read('audio', 'a2', 30), read('video', 'v1', 10, 10 * MB)]),
      clipFileProblem('Film', TOTALS, [read('audio', 'a1', 20), read('audio', 'a2', 10), read('video', 'v1', 15)]),
    ]).toStrictEqual([null, null])
  })

  // The decode of the webview can lose or add a few samples of a clip that
  // is cut to a limit.
  it('takes clips whose decode is a few samples off a limit', () => {
    expect([
      clipFileProblem('Film', LIMITS, [read('audio', 'a1', 1.9999), read('audio', 'a2', 30.0001)]),
      clipFileProblem('Film', TOTALS, [read('audio', 'a1', 20), read('audio', 'a2', 10.0001)]),
    ]).toStrictEqual([null, null])
  })

  it('names the size and the limit of a clip that is too large', () => {
    const problem = clipFileProblem('Film', LIMITS, [read('audio', 'a1', 5, 1.5 * MB)])

    expect(problem).toContain('1.5 MB')
    expect(problem).toContain('1.0 MB')
  })

  // A WAV copy is large because its clip is long: the length is the cause
  // that the user can fix.
  it('names the length, not the size, of a clip that is both too long and too large', () => {
    const problem = clipFileProblem('Film', LIMITS, [read('audio', 'a1', 90, 1.5 * MB)])

    expect(problem).toContain('@a1 is 90 seconds long')
    expect(problem).not.toContain('1.5 MB')
  })

  it.each<[WavCopyReason, string, string]>([
    ['type', 'audio/ogg', 'Dez sends the audio clip @a1 as a WAV copy, because Film takes no audio clip of the type audio/ogg. The copy is 1.5 MB'],
    ['upload', 'audio/mpeg', 'Dez sends the audio clip @a1 as a WAV copy, with no metadata of its file, because the clip goes to a public web address. The copy is 1.5 MB'],
  ])('names a WAV copy (for its %s) that is too large as Dez\'s copy, not as the clip, with the reason of the copy', (reason, type, size) => {
    const problem = clipFileProblem('Film', LIMITS, [{ clip: clip('audio', 'a1', type), seconds: 5, byteLength: 1.5 * MB, wavCopy: reason }])

    expect(problem).toBe(`${size}, and Film takes audio clips of at most 1.0 MB. Ask the chat model to cut it with the audio tool (\`audio clip\`), then name the new clip.`)
  })

  // A length that breaks a limit is rounded away from it, so the two
  // numbers of the text never look the same.
  it.each<[string, ReadInputClip, string, string]>([
    ['too long', read('video', 'v1', 12.34), '12.4 seconds', 'at most 10 seconds'],
    ['too short', read('audio', 'a1', 1), '1 second', 'at least 2 seconds'],
    ['too long by less than 0.05 s', read('video', 'v1', 10.04), '10.1 seconds', 'at most 10 seconds'],
    ['too short by less than 0.05 s', read('audio', 'a1', 1.96), '1.9 seconds', 'at least 2 seconds'],
    ['too short, and decoded a few samples short of a whole length', read('audio', 'a1', 0.9999), '1 second', 'at least 2 seconds'],
    ['too long, and decoded a few samples over a whole length', read('video', 'v1', 12.0001), '12 seconds', 'at most 10 seconds'],
  ])('names the length and the limit of a clip that is %s', (_name, input, length, limit) => {
    const problem = clipFileProblem('Film', LIMITS, [input])

    expect(problem).toContain(`@${input.clip.id} is ${length} long`)
    expect(problem).toContain(limit)
  })

  // `audio clip` cuts an audio clip, and the ffmpeg of the `video` tool
  // does the rest. No tool makes a short clip longer.
  it.each<[string, ReadInputClip, string | null]>([
    ['an audio clip that is too long', read('audio', 'a1', 31), '`audio clip`'],
    ['a video clip that is too long', read('video', 'v1', 11), '`video ffmpeg`'],
    ['an audio clip that is too large', read('audio', 'a1', 5, 1.5 * MB), '`audio clip`'],
    ['a video clip that is too large', read('video', 'v1', 5, 11 * MB), '`video ffmpeg`'],
    ['an audio clip that is too short', read('audio', 'a1', 1), null],
  ])('names the Dez tool that makes %s fit', (_name, input, tool) => {
    const problem = clipFileProblem('Film', LIMITS, [input])

    expect(['`audio clip`', '`video ffmpeg`'].filter((name) => problem?.includes(name))).toStrictEqual(tool === null ? [] : [tool])
  })

  // The model that called `model_invoke` has the tools itself, and its
  // inputs are the clips that its prompt names.
  it('tells a model to use the tool itself, and names its prompt, not a message', () => {
    const problems = [
      clipFileProblem('Film', LIMITS, [read('audio', 'a1', 31)], 'model'),
      clipFileProblem('Film', LIMITS, [read('video', 'v1', 11)], 'model'),
      clipFileProblem('Film', TOTALS, [read('audio', 'a1', 20), read('audio', 'a2', 15)], 'model'),
    ]

    expect(problems[0]).toContain('Cut it with the audio tool')
    expect(problems[1]).toContain('Cut it with the video tool')
    for (const problem of problems) {
      expect(problem).toMatch(/prompt/)
      expect(problem).not.toMatch(/\b(message|chat model)\b/)
    }
  })

  it.each([
    ['5 seconds', 15, '35 seconds'],
    ['less than 0.05 s', 10.02, '30.1 seconds'],
  ])('names the total length and the limit of the clips of a kind that are too long together by %s', (_name, second, total) => {
    const problem = clipFileProblem('Film', TOTALS, [read('audio', 'a1', 20), read('audio', 'a2', second)])

    expect(problem).toContain(`are ${total} long together`)
    expect(problem).toContain('at most 30 seconds')
  })

  it('counts each kind against its own total', () => {
    expect(clipFileProblem('Film', TOTALS, [read('audio', 'a1', 25), read('video', 'v1', 10)])).toBeNull()
  })

  // The provider's answer tells the user when such a clip breaks a limit.
  it('checks no length of a clip whose length Dez could not tell', () => {
    expect([
      clipFileProblem('Film', LIMITS, [read('audio', 'a1', null)]),
      clipFileProblem('Film', TOTALS, [read('audio', 'a1', 25), read('audio', 'a2', null)]),
    ]).toStrictEqual([null, null])
  })

  it('still checks the size of a clip whose length Dez could not tell', () => {
    expect(clipFileProblem('Film', LIMITS, [read('video', 'v1', null, 11 * MB)])).toContain('11.0 MB')
  })

  describe('of a model that takes a larger clip by its web address', () => {
    const LINKS: InputClipRules = { video: { use: 'reference', maxSeconds: 10, maxBytes: MB, takesLinks: true } }

    it('checks no size of a clip that goes by its link, but still its length', () => {
      expect(clipFileProblem('Film', LINKS, [{ ...read('video', 'v1', 5, 5 * MB), byLink: true }])).toBeNull()
      expect(clipFileProblem('Film', LINKS, [{ ...read('video', 'v1', 12, 5 * MB), byLink: true }])).toContain('@v1 is 12 seconds long')
    })

    it('tells that the link of a clip that is too large ended, and how to make the clip smaller', () => {
      const linked = { ...clip('video', 'v1'), fetchUrl: 'https://files.example.com/v.mp4', fetchExpires: '2026-11-12T10:00:00.000Z' }
      const ended = clipFileProblem('Film', LINKS, [{ clip: linked, seconds: 5, byteLength: 5 * MB }])
      const fileOnly = clipFileProblem('Film', LINKS, [read('video', 'v1', 5, 5 * MB)])

      expect(ended).toContain('Film takes video clips of at most 1.0 MB. Film takes a larger clip by its web address, but that of @v1 has ended, or ends within an hour.')
      expect([ended?.includes('`video ffmpeg`'), fileOnly?.includes('`video ffmpeg`'), fileOnly?.includes('web address')]).toStrictEqual([true, true, false])
    })
  })
})

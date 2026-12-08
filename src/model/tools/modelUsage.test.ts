import { describe, expect, it } from 'vitest'
import { mediaTagText, type MediaTagData } from '../chat/mediaTags'
import type { ModelRef, Section } from '../chat/types'
import type { ModelCache } from '../persistence/types'
import { inputImageRulesFor, maxInputImages, type InputImageRules } from '../providers/clipImages'
import { clipFileProblem, clipTagProblem, largeClipLink, maxInputClips, minInputClips, missingClipProblem, needsWavCopy, type ClipAttachment, type InputClipRules } from '../providers/clipInputs'
import { lyricsHowTo, type ClipTextRules } from '../providers/clipText'
import type { ChatClipRules } from '../providers/config'
import { MEDIA_FORMATS, type ClipFormat } from '../providers/mediaFormats'
import type { ParameterValues } from '../providers/modelParameters'
import { isToolsEnabled, modelToggles, toggleRows, toggleValue, toolsApply } from '../providers/modelToggles'
import { nanogptVideoEntry, providerInfo } from '../providers/testing'
import { MEDIA_KINDS, MODEL_REQUESTS, type ChatImagePart, type MediaKind, type ModelInfo, type ModelRequest } from '../providers/types'
import { mediaRequestInput, sectionsToStreamMessages } from '../streams/messages'
import { parameterValuesArgument } from './modelArguments'
import { modelInvocation } from './modelInvoke'
import { clipNamesUsage, linkClipsUsage, modelUsage, neededClipUsage, referenceNamesUsage, takenClipsUsage, urlOnlyClipsUsage, USAGE_TEXTS, type UsageFacts } from './modelUsage'
import { ToolError } from './types'

// Each choice of a usage text is checked against the code that builds the
// request, so that a change of that code that the texts do not follow
// fails here.

const ref: ModelRef = { providerId: 'p', modelId: 'm' }
const FIRST = '/home/u/.config/dez/assets/images/first.png'
const SECOND = '/home/u/.config/dez/assets/images/second.png'
const NO_FACTS: UsageFacts = { toggles: [], inputImages: {} }

const user = (id: string, text: string): Section => ({ id, role: 'user', content: [{ kind: 'text', text }] })
const reply = (id: string, text: string): Section => ({ id, role: 'agent', model: ref, content: [{ kind: 'text', text }] })

const IMAGE_INPUTS = [undefined, true, false]
const IMAGE_RULES: (InputImageRules | undefined)[] = [
  undefined,
  { maxImages: 1 },
  { maxImages: 2, minImages: 1 },
  { maxImages: 4, minImages: 2 },
  { maxImages: 4 },
  { maxImages: 7, references: {} },
  { maxImages: 7, references: { promptName: '@Image{n}' } },
]
const TEXT_RULES: (ClipTextRules | undefined)[] = [undefined, { maxPromptLength: 100 }, { lyrics: { required: false } }, { lyrics: { required: true, maxLength: 50 } }]

// Each model of `request` that the rules above make.
function models(request: ModelRequest): ModelInfo[] {
  return IMAGE_INPUTS.flatMap((imageInput) => IMAGE_RULES.flatMap((images) => TEXT_RULES.map((text): ModelInfo => ({
    id: 'm',
    name: 'M',
    provider: 'p',
    request,
    ...(imageInput !== undefined && { imageInput }),
    ...(images && { images }),
    ...(text && { text }),
  }))))
}

// What a media reply of `model` sends for the tab `sections`, as the stream
// controller builds it (`dez.model/streamMessagesForTab`, then
// `mediaRequestInput`).
function mediaInput(kind: MediaKind, model: ModelInfo, sections: Section[]) {
  const tab = [...sections, reply('new', '')]
  const { newestUserMessage } = sectionsToStreamMessages(tab, ref, { sendImages: model.imageInput !== false, sendTools: false })
  return mediaRequestInput(kind, newestUserMessage, tab, model)
}

const has = (usage: string[], ...texts: string[]) => texts.some((text) => usage.includes(text))

describe('modelUsage', () => {
  it('tells only that Dez sends no request to a model that it cannot use', () => {
    for (const request of MODEL_REQUESTS) {
      const usable = modelUsage({ id: 'm', name: 'M', provider: 'p', request }, NO_FACTS)
      const unstored = modelUsage({ id: 'm', name: 'M', provider: 'p', request, unstoredOutput: 'TIFF' }, NO_FACTS)

      expect(usable[0], request).toBe(request === 'none' ? USAGE_TEXTS.cannotUse : request === 'chat' ? USAGE_TEXTS.invokeSendsChat : USAGE_TEXTS.invokeSends)
      expect(usable.length > 1, request).toBe(request !== 'none')
      expect(unstored, request).toStrictEqual([USAGE_TEXTS.cannotUse])
    }
  })

  describe('of a model_invoke call', () => {
    // What `model_invoke` makes of a call to `model` that names no input.
    const invocationOf = (model: ModelInfo, timeoutSeconds?: number) => modelInvocation(
      { model: 'p/m', prompt: 'A fox.', ...(timeoutSeconds !== undefined && { timeout_seconds: timeoutSeconds }) },
      {
        cache: { version: 1, providers: { p: { models: [model], working: true, updatedAt: 0, lastCheckedAt: 0 } } } satisfies ModelCache,
        providers: [providerInfo('p', 'P')],
        modelParameters: {},
        providerSettings: {},
        sections: [],
      },
    )
    const invokeTexts: string[] = [USAGE_TEXTS.invokeSends, USAGE_TEXTS.invokeSendsChat, USAGE_TEXTS.invokeSendsChatClips]

    // `model_invoke` checks the model of a call before its time limit. So
    // a call with a bad time limit tells whether the tool takes the model:
    // only then is the refusal about the time limit.
    it('tells that you can send a request with model_invoke exactly when that tool takes the model', () => {
      const invokeTakes = (model: ModelInfo) => {
        try {
          invocationOf(model, 0)
        } catch (error) {
          if (error instanceof ToolError) return error.message.includes('timeout_seconds')
          throw error
        }
        throw new Error('The call was not refused.')
      }

      for (const request of MODEL_REQUESTS) {
        for (const unstoredOutput of [undefined, 'TIFF']) {
          const model: ModelInfo = { id: 'm', name: 'M', provider: 'p', request, ...(unstoredOutput && { unstoredOutput }) }

          expect(invokeTexts.includes(modelUsage(model, NO_FACTS)[0]), JSON.stringify(model)).toBe(invokeTakes(model))
        }
      }
    })

    // A media model can refuse the call for an input that it needs: its
    // request is then no chat request either.
    it('tells of the request of a text model exactly when a call sends a chat request', () => {
      const sendsChatRequest = (model: ModelInfo) => {
        try {
          return invocationOf(model).kind === 'chat'
        } catch (error) {
          if (error instanceof ToolError) return false
          throw error
        }
      }

      for (const request of MODEL_REQUESTS) {
        const model: ModelInfo = { id: 'm', name: 'M', provider: 'p', request }

        expect([USAGE_TEXTS.invokeSendsChat, USAGE_TEXTS.invokeSendsChatClips].includes(modelUsage(model, NO_FACTS)[0]), request).toBe(sendsChatRequest(model))
      }
    })

    it('tells that the answer can hold images or an audio clip exactly when a call asks the model for them', () => {
      for (const outputs of [undefined, ['text'], ['text', 'image'], ['text', 'audio']] as const) {
        const model: ModelInfo = { id: 'm', name: 'M', provider: 'p', request: 'chat', ...(outputs && { outputs: [...outputs] }) }
        const call = invocationOf(model)
        if (call.kind !== 'chat') throw new Error('The call went to a media model.')
        const usage = modelUsage(model, NO_FACTS)

        expect([usage.includes(USAGE_TEXTS.imageReply), usage.includes(USAGE_TEXTS.audioReply)], String(outputs)).toStrictEqual([call.imageOutput, call.audioOutput])
      }
    })

    it('tells that clips can go exactly when a call that names a clip sends it', () => {
      const song: MediaTagData = { kind: 'audio', id: 'a', type: 'audio/mpeg', src: '/home/u/.cache/dez/media/s.mp3', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }
      const film: MediaTagData = { ...song, kind: 'video', id: 'b', type: 'video/mp4', src: '/home/u/.cache/dez/media/v.mp4' }
      const sections = [reply('r', `${mediaTagText(song)}\n${mediaTagText(film)}`)]
      const sendsClip = (model: ModelInfo, chatClips: ChatClipRules | undefined, id: string) => {
        try {
          modelInvocation({ model: 'p/m', prompt: `What is in @${id}?` }, {
            cache: { version: 1, providers: { p: { models: [model], working: true, updatedAt: 0, lastCheckedAt: 0 } } },
            providers: [{ ...providerInfo('p', 'P'), ...(chatClips && { chatClips }) }],
            modelParameters: {},
            providerSettings: {},
            sections,
          })
          return true
        } catch (error) {
          if (error instanceof ToolError) return false
          throw error
        }
      }
      const rules: (ChatClipRules | undefined)[] = [undefined, { audioFormats: ['mp3'] }, { videoTypes: ['video/mp4'] }, { audioFormats: ['wav'], videoTypes: ['video/mp4'] }]

      for (const audioInput of [undefined, true, false]) {
        for (const videoInput of [undefined, true, false]) {
          for (const chatClips of rules) {
            const model: ModelInfo = { id: 'm', name: 'M', provider: 'p', request: 'chat', ...(audioInput !== undefined && { audioInput }), ...(videoInput !== undefined && { videoInput }) }
            const takesClips = modelUsage(model, { ...NO_FACTS, chatClips })[0] === USAGE_TEXTS.invokeSendsChatClips

            expect(takesClips, JSON.stringify([model, chatClips])).toBe(sendsClip(model, chatClips, 'a') || sendsClip(model, chatClips, 'b'))
          }
        }
      }
    })
  })

  describe('of a media model', () => {
    it('tells that the images of the message go exactly when a request takes them', () => {
      for (const kind of MEDIA_KINDS) {
        for (const model of models(kind)) {
          const usage = modelUsage(model, NO_FACTS)
          const sent = mediaInput(kind, model, [user('u1', `Mix ![id=a](${FIRST}) and ![id=b](${SECOND})`)]).images
          const label = `${kind} ${JSON.stringify(model)}`

          expect(has(usage, USAGE_TEXTS.noImages, USAGE_TEXTS.noImagesRead), label).toBe(sent.length === 0)
          // A model that does not read images gets only the newest image.
          if (has(usage, USAGE_TEXTS.newestImageOnly)) expect(sent, label).toStrictEqual([SECOND])
        }
      }
    })

    it('tells that the newest image of the conversation goes exactly when a message with no image gets it', () => {
      for (const kind of MEDIA_KINDS) {
        for (const model of models(kind)) {
          const usage = modelUsage(model, NO_FACTS)
          const sent = mediaInput(kind, model, [user('u1', `![id=a](${FIRST})`), reply('a1', 'Done.'), user('u2', 'Make it blue')]).images

          expect(has(usage, USAGE_TEXTS.newestImage, USAGE_TEXTS.newestImageOnly), `${kind} ${JSON.stringify(model)}`).toBe(sent.length > 0)
        }
      }
    })

    it('tells how to write lyrics exactly when a request takes them', () => {
      for (const kind of MEDIA_KINDS) {
        for (const model of models(kind)) {
          const usage = modelUsage(model, NO_FACTS)
          const { lyrics } = mediaInput(kind, model, [user('u1', 'A calm song\nLyrics:\nLa la')])

          expect(model.text?.lyrics !== undefined && usage.includes(lyricsHowTo(model.text.lyrics)), `${kind} ${JSON.stringify(model)}`).toBe(lyrics !== undefined)
        }
      }
    })

    // The names text shows the names of the first two images of the request.
    // A model whose request sends no text (an upscale) names nothing.
    it('tells the names of the images in the prompt exactly when a request gives them', () => {
      for (const kind of MEDIA_KINDS) {
        for (const model of models(kind)) {
          const usage = modelUsage(model, NO_FACTS)
          const { prompt, images } = mediaInput(kind, model, [user('u1', `Mix ![id=a](${FIRST}) and ![id=b](${SECOND})`)])
          const promptName = model.images?.references?.promptName
          const named = promptName !== undefined && usage.includes(referenceNamesUsage(promptName))
          const label = `${kind} ${JSON.stringify(model)}`

          expect(named || usage.includes(USAGE_TEXTS.promptImages) || usage.includes(USAGE_TEXTS.noText), label).toBe(true)
          expect(named, label).toBe(!usage.includes(USAGE_TEXTS.noText) && images.length > 0 && !prompt.includes('](image)'))
          if (named) expect(prompt, label).toBe('Mix @Image1 and @Image2')
        }
      }
    })

    // A model that reads only the names writes one next to the @id, and
    // Dez then sends the name twice.
    it('tells with the names of the inputs that Dez puts them in, so that a prompt holds only the @id', () => {
      const putIn = 'Dez puts these names in: write only the @id in the prompt, never such a name.'

      expect([referenceNamesUsage('@Image{n}'), clipNamesUsage('video', '<Video {n}>')].map((text) => text.endsWith(` ${putIn}`))).toStrictEqual([true, true])
    })

    it('tells that the images of a model with reference rules are references, not frames', () => {
      const usage = modelUsage({ id: 'm', name: 'M', provider: 'p', request: 'video', images: { maxImages: 7, references: {} } }, NO_FACTS)

      expect([usage.includes(USAGE_TEXTS.videoReferences), usage.includes(USAGE_TEXTS.frames)]).toStrictEqual([true, false])
    })

    it('tells the rules of the input images only to a model that takes images', () => {
      const facts: UsageFacts = { toggles: [], inputImages: { size: { minShortSide: 256 }, limits: { maxBytes: 1000 } } }

      expect(modelUsage({ id: 'm', name: 'M', provider: 'p', request: 'upscale' }, facts)).toEqual(expect.arrayContaining([USAGE_TEXTS.fitted, USAGE_TEXTS.limits]))
      expect(modelUsage({ id: 'm', name: 'M', provider: 'p', request: 'video' }, facts)).not.toEqual(expect.arrayContaining([USAGE_TEXTS.fitted]))
      expect(modelUsage({ id: 'm', name: 'M', provider: 'p', request: 'video' }, facts)).not.toEqual(expect.arrayContaining([USAGE_TEXTS.limits]))
    })

    it('points to the parameters of a model that has some', () => {
      const parameters = [{ name: 'duration', label: 'Length', options: ['4s', '8s'] }]

      expect(modelUsage({ id: 'm', name: 'M', provider: 'p', request: 'video', parameters }, NO_FACTS)).toContain(USAGE_TEXTS.parameters)
      expect(modelUsage({ id: 'm', name: 'M', provider: 'p', request: 'video' }, NO_FACTS)).not.toContain(USAGE_TEXTS.parameters)
    })

    // The speech models of each media format, with voices and with none. A
    // `model_invoke` call chooses a voice in its `parameters`.
    it('tells to keep one voice for each character exactly when a call can choose the voice that a speech request sends', () => {
      const speechModels: { format: keyof typeof MEDIA_FORMATS, entry: { id: string } & Record<string, unknown> }[] = [
        { format: 'venice', entry: { id: 'tts-kokoro', model_spec: { voices: ['af_alloy', 'af_bella'] } } },
        { format: 'venice', entry: { id: 'tts-plain', model_spec: {} } },
        { format: 'openrouter', entry: { id: 'hexgrad/kokoro-82m', supported_voices: ['af_alloy', 'af_bella'] } },
        { format: 'openrouter', entry: { id: 'other/speech' } },
      ]

      for (const { format, entry } of speechModels) {
        const clipFormat = MEDIA_FORMATS[format].clips as ClipFormat
        const model: ModelInfo = { id: entry.id, name: 'M', provider: 'p', request: 'tts', parameters: clipFormat.parameters('tts', entry, undefined, {}) }
        let values: ParameterValues | null
        try {
          values = parameterValuesArgument(model, { parameters: JSON.stringify({ voice: 'af_bella' }) })
        } catch (error) {
          if (!(error instanceof ToolError)) throw error
          values = null
        }
        const sendsVoice = values !== null && clipFormat.request('tts', 'https://api.example.com/v1', entry.id, { prompt: 'Hi', images: [], values }).body?.voice === 'af_bella'

        expect(modelUsage(model, NO_FACTS).includes(USAGE_TEXTS.ttsVoice), JSON.stringify(entry)).toBe(sendsVoice)
      }
    })

    describe('the clips of the message', () => {
      const SONG: MediaTagData = { kind: 'audio', id: 'c', type: 'audio/mpeg', src: '/home/u/.cache/dez/media/s.mp3', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }
      const DANCE: MediaTagData = { kind: 'video', id: 'd', type: 'video/mp4', src: '/home/u/.cache/dez/media/d.mp4', url: null, expires: null, fetchUrl: null, fetchExpires: null, other: [] }
      const RAIN: MediaTagData = { ...SONG, id: 'e', src: '/home/u/.cache/dez/media/r.mp3' }
      const clipsReply = reply('a1', `![id=a](${FIRST})\n${mediaTagText(SONG)}\n${mediaTagText(DANCE)}\n${mediaTagText(RAIN)}`)
      // A message with clips that it names and a clip file that the user
      // pasted into it.
      const message = user('u1', `Use @c, @d, and @e with this:\n${mediaTagText({ ...DANCE, id: 'f', src: '/home/u/.config/dez/assets/video/f.mp4' })}`)
      const CLIP_RULES: (InputClipRules | undefined)[] = [
        undefined,
        { audio: { use: 'background', maxClips: 1, types: ['audio/wav', 'audio/mpeg'] } },
        { audio: { use: 'reference', maxClips: 3, promptName: '<Audio {n}>' }, video: { use: 'reference', maxClips: 3, promptName: '<Video {n}>' }, audioNeedsVisual: true },
        { audio: { use: 'voice', types: ['audio/mpeg'] }, video: { use: 'reference', maxClips: 5 } },
        { audio: { use: 'reference', urlOnly: true }, video: { use: 'reference', urlOnly: true } },
        { audio: { use: 'background', minClips: 2, maxClips: 2 }, video: { use: 'source', minClips: 1, maxClips: 1 } },
        // A clip goes as data, and a larger one by its link (NanoGPT).
        { audio: { use: 'reference', maxClips: 3, maxBytes: 1000, takesLinks: true }, video: { use: 'source', maxClips: 1, maxBytes: 1000, takesLinks: true } },
      ]
      // The clips as a model made them, with a web address that works.
      const withUrls = (clips: ClipAttachment[]) => clips.map((clip) => ({ ...clip, url: `https://files.example.com/${clip.id}` }))
      // A video model of each clip rules, which needs an image.
      const clipModels = (kind: MediaKind) => CLIP_RULES.map((clips): ModelInfo => ({
        id: 'm',
        name: 'M',
        provider: 'p',
        request: kind,
        images: { maxImages: 4, minImages: 1, references: {} },
        ...(clips && { clips }),
      }))

      it('tells which clips of the message go exactly when a request takes them', () => {
        for (const kind of MEDIA_KINDS) {
          for (const model of clipModels(kind)) {
            const usage = modelUsage(model, NO_FACTS)
            const { clips } = mediaInput(kind, model, [clipsReply, message])
            const label = `${kind} ${JSON.stringify(model)}`

            for (const clipKind of ['audio', 'video'] as const) {
              const max = maxInputClips(model.clips, clipKind)
              const sent = clips.filter((clip) => clip.kind === clipKind).length
              expect(max > 0 && usage.includes(takenClipsUsage(clipKind, max)), `${clipKind} ${label}`).toBe(sent > 0)
            }
            if (has(usage, USAGE_TEXTS.noClips)) expect(clips, label).toStrictEqual([])
          }
        }
      })

      it('tells the names of the clips in the prompt exactly when a request gives them', () => {
        for (const model of clipModels('video')) {
          const usage = modelUsage(model, NO_FACTS)
          const { prompt } = mediaInput('video', model, [clipsReply, message])
          const label = JSON.stringify(model)

          expect(usage.includes(clipNamesUsage('audio', '<Audio {n}>')), label).toBe(prompt.includes('<Audio 1>'))
          expect(usage.includes(clipNamesUsage('video', '<Video {n}>')), label).toBe(prompt.includes('<Video 1>'))
        }
      })

      it('tells that a video clip takes the place of the newest image exactly when it does', () => {
        for (const model of clipModels('imageToVideo')) {
          const usage = modelUsage(model, NO_FACTS)
          const { images } = mediaInput('imageToVideo', model, [clipsReply, user('u1', 'Make @d slower')])

          expect(has(usage, USAGE_TEXTS.newestImageOrVideo), JSON.stringify(model)).toBe(images.length === 0)
        }
      })

      // The video models that the rules of each media format make:
      // OpenRouter frames or references (the user's choice) with the clip
      // kinds of its input modalities, an OpenRouter model with only a first
      // frame, Venice frames with and without a background audio clip, a
      // Venice reference family with its clips, APIMart's magi-2 frames
      // or references with its audio clips (a video model only), and
      // NanoGPT's Kling 4.0 frames or references (its mode) and a motion
      // control model (video to video), whose images and clips go in the
      // fields of their rules, as generateMedia gives them. Each request
      // has one image (two for the last frame, as many as the model takes),
      // and one clip of each kind that the model takes; the frame and the
      // reference fields are those of the four formats. The way to keep a
      // story going follows: a last frame as the next first frame, or the
      // same character images as references. A video-to-video model makes
      // its video from a clip, so its image is no frame, in whichever field
      // it goes.
      it('tells that the images are frames exactly when a video request sends them so, with and without a clip, names a last frame only when one goes, tells the way to keep the characters of a story that the images allow, and tells that the image of a video-to-video model is a reference for its video', () => {
        const FRAME_FIELDS = ['frame_images', 'image_url', 'end_image_url', 'image_with_roles', 'imageDataUrl', 'lastImageDataUrl']
        const LAST_FRAME_FIELDS = ['end_image_url', 'lastImageDataUrl']
        const REFERENCE_FIELDS = ['reference_image_urls', 'image_references', 'elements', 'input_references', 'image_urls', 'reference_images']
        const image: ChatImagePart = { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' }
        type VideoKind = 'video' | 'imageToVideo' | 'videoToVideo'
        interface FormatModel { format: keyof typeof MEDIA_FORMATS, id: string, entry: unknown, mediaEntry?: unknown, values: ParameterValues, kinds?: readonly VideoKind[] }
        const venice = (id: string, constraints: Record<string, unknown>): FormatModel => ({ format: 'venice', id, entry: { id, model_spec: { constraints } }, values: {} })
        const nanogpt = (id: string, kind: VideoKind, values: ParameterValues = {}): FormatModel => ({ format: 'nanogpt', id, entry: { id }, mediaEntry: nanogptVideoEntry(id), values, kinds: [kind] })
        const formatModels: FormatModel[] = [
          ...['frames', 'references'].flatMap((imagesAs) => [['text', 'image'], ['text', 'image', 'audio'], ['text', 'image', 'video']].map((inputs): FormatModel => ({
            format: 'openrouter',
            id: 'm',
            entry: { id: 'm', architecture: { input_modalities: inputs } },
            mediaEntry: { id: 'm', supported_frame_images: ['first_frame', 'last_frame'] },
            values: { images_as: imagesAs },
          }))),
          // A model that takes only a first frame (tbc/mischief-1).
          { format: 'openrouter', id: 'm', entry: { id: 'm', architecture: { input_modalities: ['text', 'image'] } }, mediaEntry: { id: 'm', supported_frame_images: ['first_frame'] }, values: { images_as: 'frames' } },
          venice('wan-2-6-image-to-video', {}),
          venice('wan-2-6-image-to-video', { audio_input: true }),
          venice('seedance-2-0-reference-to-video', { audio_input: true }),
          ...['frames', 'references'].map((imagesAs): FormatModel => ({ format: 'apimart', id: 'magi-2', entry: { id: 'magi-2' }, values: { images_as: imagesAs }, kinds: ['video'] })),
          nanogpt('kling-4.0', 'video'),
          nanogpt('kling-4.0', 'video', { mode: 'reference-to-video' }),
          nanogpt('kling-v30-std-motion-control', 'videoToVideo'),
        ]

        for (const kind of ['video', 'imageToVideo', 'videoToVideo'] as const) {
          for (const { format, id, entry, mediaEntry, values, kinds = ['video', 'imageToVideo'] } of formatModels) {
            if (!kinds.includes(kind)) continue
            const images = inputImageRulesFor(MEDIA_FORMATS[format].imageRules?.(kind, entry, mediaEntry), values)
            const clipRules = MEDIA_FORMATS[format].clipRules?.(kind, entry, mediaEntry, {})
            const usage = modelUsage({ id, name: 'M', provider: 'p', request: kind, ...(images && { images }), ...(clipRules && { clips: clipRules }) }, NO_FACTS)
            const clips = (['audio', 'video'] as const).flatMap((clipKind) => {
              const use = clipRules?.[clipKind]?.use
              return use ? [{ kind: clipKind, use, url: `https://files.example.com/${clipKind}.bin` }] : []
            })
            const inputFields = {
              ...(images?.fields && { images: images.fields }),
              ...(clipRules?.audio?.fields && { audio: clipRules.audio.fields }),
              ...(clipRules?.video?.fields && { video: clipRules.video.fields }),
            }
            // As generateMedia gives them: the mode of the images by the
            // image rules of the values, the request fields of the rules,
            // and, for an API that takes images only at a web address, the
            // addresses of their uploads (`imageUrls`), which the others
            // ignore.
            const frameRequest = (count: number, withClips: boolean) => (MEDIA_FORMATS[format].clips as ClipFormat).request(kind, 'https://api.example.com/v1', id, {
              prompt: 'It runs',
              images: Array<ChatImagePart>(count).fill(image).slice(0, maxInputImages(kind, images)),
              imageUrls: Array<string>(count).fill('https://files.example.com/image.png').slice(0, maxInputImages(kind, images)),
              ...(images?.references && { imagesAsReferences: true as const }),
              ...(withClips && { clips }),
              ...(Object.keys(inputFields).length > 0 && { inputFields }),
              values: { ...values, duration: 1 },
            }).body ?? {}
            const sendsIn = (fields: string[], body: Record<string, unknown>) => fields.some((field) => Object.hasOwn(body, field))
            const asFrames = kind !== 'videoToVideo'
            const sendsFrames = (withClips: boolean) => asFrames && sendsIn(FRAME_FIELDS, frameRequest(1, withClips))
            const sendsReferences = sendsIn(REFERENCE_FIELDS, frameRequest(1, false))
            const twoImages = frameRequest(2, false)
            const sendsLastFrame = asFrames && (sendsIn(LAST_FRAME_FIELDS, twoImages) || JSON.stringify(twoImages).includes('"last_frame"'))
            const label = `${format} ${kind} ${JSON.stringify({ entry, values })}`

            expect(usage.includes(USAGE_TEXTS.frames) || usage.includes(USAGE_TEXTS.firstFrame), label).toBe(sendsFrames(false))
            expect(usage.includes(USAGE_TEXTS.frames), label).toBe(sendsLastFrame)
            // A frame gives the video its shape; a reference does not.
            expect(usage.includes(USAGE_TEXTS.frameShape), label).toBe(sendsFrames(false))
            expect(usage.includes(USAGE_TEXTS.clipsMakeReferences), label).toBe(sendsFrames(false) && !sendsFrames(true))
            expect(usage.includes(USAGE_TEXTS.nextScene), label).toBe(sendsFrames(false))
            expect(usage.includes(USAGE_TEXTS.characterSheets), label).toBe(sendsReferences)
            expect(usage.includes(USAGE_TEXTS.videoToVideoImage), label).toBe(!asFrames && sendsIn(FRAME_FIELDS, frameRequest(1, false)))
          }
        }
      })

      // A voice is the voice of a reference, so it needs one too.
      it('tells that an audio clip needs an image or a video clip exactly when Dez refuses one alone', () => {
        for (const model of clipModels('video')) {
          const usage = modelUsage(model, NO_FACTS)
          const { clips } = mediaInput('video', model, [clipsReply, user('u1', 'Sing @c')])
          const refused = clips.length > 0 && clipTagProblem('M', model.clips, withUrls(clips), 0) !== null

          expect(has(usage, USAGE_TEXTS.audioNeedsVisual) || model.clips?.audio?.use === 'voice', JSON.stringify(model)).toBe(refused)
        }
      })

      it('tells that a clip goes only by its web address exactly when Dez refuses one that is only a file', () => {
        for (const model of clipModels('video')) {
          const usage = modelUsage(model, NO_FACTS)
          for (const clipKind of ['audio', 'video'] as const) {
            const { clips } = mediaInput('video', model, [clipsReply, user('u1', `![id=a](${FIRST}) with @${clipKind === 'audio' ? 'c' : 'd'}`)])
            const refusedAsFile = clips.length > 0 && clipTagProblem('M', model.clips, clips, 1) !== null
            const refusedWithUrl = clips.length > 0 && clipTagProblem('M', model.clips, withUrls(clips), 1) !== null

            expect(usage.includes(urlOnlyClipsUsage(clipKind)), `${clipKind} ${JSON.stringify(model)}`).toBe(refusedAsFile && !refusedWithUrl)
          }
        }
      })

      // A clip one byte over the most that its kind takes as a file, as
      // `inputClipParts` reads it: a clip that a model made, with its link,
      // and a clip that is only a file.
      it('tells that a larger clip goes by its web address exactly when Dez sends one so, and refuses one that is only a file', () => {
        for (const model of clipModels('video')) {
          const usage = modelUsage(model, NO_FACTS)
          for (const clipKind of ['audio', 'video'] as const) {
            const kindRules = model.clips?.[clipKind]
            const byteLength = (kindRules?.maxBytes ?? 0) + 1
            const sent = (clip: ClipAttachment) => {
              const link = kindRules ? largeClipLink(kindRules, clip, byteLength, false, Date.now()) : null
              return { link, problem: clipFileProblem('M', model.clips, [{ clip, seconds: null, byteLength, ...(link !== null && { byLink: true as const }) }]) }
            }
            const { clips } = mediaInput('video', model, [clipsReply, user('u1', `![id=a](${FIRST}) with @${clipKind === 'audio' ? 'c' : 'd'}`)])
            const [made] = withUrls(clips)
            const goesByLink = made !== undefined && sent(made).link !== null && sent(made).problem === null
            const refusedAsFile = clips.length > 0 && sent(clips[0]).problem !== null
            const told = kindRules?.maxBytes !== undefined && usage.includes(linkClipsUsage(clipKind, kindRules.maxBytes))

            expect(told, `${clipKind} ${JSON.stringify(model)}`).toBe(goesByLink && refusedAsFile)
          }
        }
      })

      // The voice clip of a character is the line of a speech model: a file
      // with no web address. A background clip is the sound of the video as
      // it is, the voice of no character.
      it('tells to give each character one voice clip exactly when a video request takes an audio clip file as a reference or a voice', () => {
        for (const model of clipModels('video')) {
          const usage = modelUsage(model, NO_FACTS)
          const { clips } = mediaInput('video', model, [clipsReply, user('u1', `![id=a](${FIRST}) with @c`)])
          const takesFile = clips.length > 0 && clipTagProblem('M', model.clips, clips, 1) === null
          const use = model.clips?.audio?.use

          expect(usage.includes(USAGE_TEXTS.characterVoices), JSON.stringify(model)).toBe(takesFile && (use === 'reference' || use === 'voice'))
        }
      })

      it('tells that an audio clip goes as a WAV copy exactly when one of another type does, and else that Dez converts no clip', () => {
        for (const model of clipModels('video')) {
          const audio = model.clips?.audio
          const usage = modelUsage(model, NO_FACTS)
          const wavCopy = audio !== undefined && needsWavCopy('audio', audio, 'audio/flac')

          expect([has(usage, USAGE_TEXTS.wavCopy), has(usage, USAGE_TEXTS.noConversion)], JSON.stringify(model)).toStrictEqual([wavCopy, model.clips !== undefined && !wavCopy])
        }
      })

      it('tells how many clips of a kind a message needs exactly when Dez refuses a message with fewer', () => {
        for (const kind of MEDIA_KINDS) {
          for (const model of clipModels(kind)) {
            const usage = modelUsage(model, NO_FACTS)

            for (const clipKind of ['audio', 'video'] as const) {
              const otherKind = clipKind === 'audio' ? 'video' as const : 'audio' as const
              const least = minInputClips(kind, model.clips, clipKind)
              // Enough clips of the other kind, and one too few of this one.
              const fewer = [
                ...Array.from({ length: minInputClips(kind, model.clips, otherKind) }, () => ({ kind: otherKind })),
                ...Array.from({ length: Math.max(least - 1, 0) }, () => ({ kind: clipKind })),
              ]
              const refused = missingClipProblem('M', kind, model.clips, fewer) !== null

              expect(least > 0 && usage.includes(neededClipUsage(clipKind, least)), `${clipKind} ${kind} ${JSON.stringify(model)}`).toBe(refused)
            }
          }
        }
      })
    })
  })

  describe('of a chat model', () => {
    const config = { thinking: {}, settings: [] }

    it('tells that the Dez tools go exactly when a request offers them', () => {
      for (const toolCalling of [undefined, true, false]) {
        for (const stored of [undefined, { tools: true }, { tools: false }]) {
          const model: ModelInfo = { id: 'm', name: 'M', provider: 'p', request: 'chat', ...(toolCalling !== undefined && { toolCalling }) }
          // As the model_info runner gives the toggles.
          const toggles = toggleRows(modelToggles(config, model)).map((row) => ({ key: row.key, on: toggleValue(row, stored) }))
          const usage = modelUsage(model, { toggles, inputImages: {} })

          expect(usage.includes(USAGE_TEXTS.tools), JSON.stringify({ toolCalling, stored })).toBe(toolsApply(model) && isToolsEnabled(stored))
        }
      }
    })

    it('tells that the images of the newest message go exactly when a request carries them', () => {
      for (const imageInput of IMAGE_INPUTS) {
        const model: ModelInfo = { id: 'm', name: 'M', provider: 'p', request: 'chat', ...(imageInput !== undefined && { imageInput }) }
        const { messages } = sectionsToStreamMessages([user('u1', `![id=a](${FIRST})`)], ref, { sendImages: model.imageInput !== false, sendTools: false })
        const content = messages[0].role === 'user' ? messages[0].content : ''
        const carriesImage = typeof content !== 'string' && content.some((part) => part.type === 'image')

        expect(modelUsage(model, NO_FACTS).includes(USAGE_TEXTS.chatImages), String(imageInput)).toBe(carriesImage)
      }
    })
  })
})

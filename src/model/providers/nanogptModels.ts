import type { InputImageRules } from './clipImages'
import type { ClipKindRules } from './clipInputs'
import type { ClipTextRules } from './clipText'
import type { OptionValue } from './modelParameters'
import type { MediaKind } from './types'

// The facts of a NanoGPT media model that its entry in a media list does
// not tell in a form that Dez can read (nanogptFormat.ts). NanoGPT has no
// doc page for each model, so only this table corrects the lists.

// The request kind of an audio model whose category tells a wrong kind or
// none, by model id; `null` for an entry that is no model of Dez. An audio
// model that is not here takes the kind of its category (`audioKind`,
// nanogptFormat.ts).
// https://api.nano-gpt.com/api/v1/audio-models (checked 2026-12-07)
export const NANOGPT_AUDIO_KINDS: Readonly<Record<string, MediaKind | null>> = {
  // These four are in the category `audio_stt`, but each one makes a voice
  // from an audio clip (for later speech requests, or for speech of a text
  // in that voice), and writes nothing down. Dez has no request of voice
  // cloning.
  'qwen-voice-clone': null,
  'minimax-voice-clone': null,
  'omnivoice-voice-clone': null,
  'inworld-voice-clone': null,
  // In the category `audio_analysis`: it writes down the lyrics of a song,
  // with the time of each word (checked live 2026-12-07).
  'mureka-ai/mureka-v7.6/recognize-song': 'transcription',
  // In the category `audio_analysis` too, but it takes its song only at a
  // public web address, which Dez cannot give (checked live 2026-12-07).
  'mureka-ai/describe-song': null,
  // Music models in the category `audio_music` that make nothing without
  // an input that Dez cannot give: a reference song only at a public web
  // address (a data URL gets the free 400 "requires a valid http(s)
  // reference audio URL", checked live 2026-12-08), and a source song or
  // video in a field that the entry does not name.
  'yue2-3b/music-to-music': null,
  'minimax/music-cover': null,
  'sonilo/video-to-music': null,
  // In the category `audio_generation`, which gives music models: it
  // speaks a text, with a voice of its entry or none (it picked a voice of
  // its own, checked live 2026-12-08). Its entry tells reference clips and
  // a reference image, but names no field for them, so Dez sends none.
  'bytedance/seed-audio-1.0': 'tts',
  // In the category `audio_generation` too: a talk of two voices, whose
  // request takes turns of speech, which Dez cannot send.
  'mureka/api/generate/podcast': null,
  // The video list has it, as a model that makes the sound of a video: its
  // entry in the audio list is the same model.
  'mirelo-ai/sfx2.0': null,
}

// The request kind of an image model whose inputs tell a wrong kind, by
// model id; `null` for an entry that is no model of Dez. An image model
// that is not here takes the kind of its inputs (`imageKind`,
// nanogptFormat.ts).
// https://api.nano-gpt.com/api/v1/images/models (checked 2026-12-08)
export const NANOGPT_IMAGE_KINDS: Readonly<Record<string, MediaKind | null>> = {
  // Each one changes only the part of its image that a mask marks, and
  // makes nothing without the mask. Dez cannot send a mask.
  'flux-pro/v1/erase': null,
  'bria/fibo-edit-1.5/eraser': null,
  'flux-lora/inpainting': null,
  // It needs `output_aspect_ratio`, which its entry does not name: with no
  // such field, the free 400 `MISSING_OUTPUT_ASPECT_RATIO` (checked live
  // 2026-12-08).
  Cropper: null,
  // It "does not immediately generate an image itself": it names a model
  // for the prompt.
  'auto-image-selection': null,
  // Upscalers whose entry also tells the input `text`, but that use no
  // prompt (Kandinsky, Pruna), or only for one rare mode (Topaz: "supported
  // only by Bloom algorithms in target mode").
  'kandinsky/image-sr-2.0': 'upscale',
  'topaz-image-upscale': 'upscale',
  'pruna-ai/p-image/upscale': 'upscale',
}

// The kind of times that a request to a transcription model asks for
// (`timestamp_granularities[]`), by model id: the models whose entry in
// the audio list tells `timestamp_granularities`. A request takes one kind
// only: two get the free 400 "supports only one timestamp granularity per
// request" (checked live 2026-12-08). Words win, as they give finer times.
// The request of a text does not read the entry, so this table tells it;
// a test checks it against the audio list of the fixture.
export const NANOGPT_TIMED_TRANSCRIPTION: Readonly<Record<string, 'word' | 'segment'>> = {
  'Whisper-Large-V3': 'word',
  'whisper-1': 'word',
  'kotoba-technologies/kotoba-stt/v1/speech-to-text': 'word',
  'elevenlabs/scribe-v3': 'word',
  Wizper: 'segment',
  'voxtral-mini-transcribe-3-0': 'segment',
  'voxtral-small-transcribe-3-0': 'segment',
}

// The transcription models that write down the lyrics of a song. They run
// on the speech route (`/api/tts`: a JSON body with the clip as a data URL
// in `audio`) as a job, whose `output` is a JSON text of the lyrics with
// the times of their lines and words. The transcription route refuses
// them ("Unsupported transcription model", checked live 2026-12-07).
export const NANOGPT_LYRICS_READERS: ReadonlySet<string> = new Set(['mureka-ai/mureka-v7.6/recognize-song'])

// The request field of the text of a lyrics model (the request kind
// `lyrics`) whose field is not `prompt`, by model id. Each one refuses a
// request with no text in its field, with no cost ("Mureka requires
// lyrics.", checked live 2026-12-07). Its entry names no field.
export const NANOGPT_LYRICS_TEXT_FIELDS: Readonly<Record<string, string>> = {
  // It goes on from the lyrics of the message.
  'mureka-ai/extend-lyrics': 'lyrics',
}

// The facts of a NanoGPT speech model that its entry in the audio list
// does not tell, by model id (`speechParameters`, nanogptFormat.ts;
// `nanogptSpeechListPrice`, nanogptPrices.ts).
export interface NanogptSpeechFacts {
  // The voices of a model whose entry lists none.
  voices?: OptionValue[]
  // The request needs a voice: the model picks none of its own.
  voiceRequired?: true
  // What its price per clip (`per_generation`) is, for the note of the
  // price.
  priceNote?: string
}

export const NANOGPT_SPEECH_FACTS: Readonly<Record<string, NanogptSpeechFacts>> = {
  // Its entry tells no parameter (`supported_parameters: {}`). Checked live
  // 2026-12-08: another voice gets a 400 `unsupported_voice` (no cost) that
  // lists these five, and a request with no voice gets a 400 "Choose
  // exactly one preset voice or uploaded voice_id." (an uploaded voice is
  // voice cloning, which Dez has no request of). NanoGPT charges the price
  // of the entry at the submit, which is the price of 60 s of speech
  // (`requestedDuration`), and gives back the rest after the job
  // (`billingReconciliationAmount`, `clips.job` of nanogptFormat.ts): a
  // clip of 1.3 s cost about $0.0018.
  'mureka/api/generate/speech': {
    voices: ['Ethan', 'Victoria', 'Jake', 'Luna', 'Emma'],
    voiceRequired: true,
    priceNote: 'at most; billed by the length of the speech',
  },
}

// The facts of a NanoGPT music model that its entry in the audio list does
// not tell (`musicParameters`, `musicTextRules`, and the music request of
// nanogptFormat.ts). Checked live 2026-12-08: most rows come from the 400
// answers, which cost nothing, to a request with no prompt field or no
// lyrics (their texts are in the comments).
export interface NanogptMusicFacts {
  // The request field, beside `input`, that the model reads the prompt
  // from: Mureka reads only `prompt` ("Generate BGM requires prompt" with
  // an `input`), and ACE-Step its style tags only from `tags` ("Style tags
  // are required for ACE-Step" with an `input` and with a `style`). YuE's
  // entry marks `style` required.
  promptField?: 'prompt' | 'tags' | 'style'
  // The model reads lyrics from `lyrics`; `required`: it makes nothing
  // without them.
  lyrics?: { required: boolean }
  // The input audio clip of the model: the song that it extends.
  audio?: NanogptClipFacts
}

const MUREKA_SONG: NanogptMusicFacts = { promptField: 'prompt', lyrics: { required: true } }
// The prompt only, with no lyrics and no clip: an instrumental, or a song
// whose lyrics the model writes itself.
const MUREKA_PROMPT_ONLY: NanogptMusicFacts = { promptField: 'prompt' }
// "Extend Song requires audio", then "requires lyrics". The song goes as a
// data URL in `audio`: a 10 s MP3 made a song of 49 s.
const MUREKA_EXTEND: NanogptMusicFacts = {
  ...MUREKA_SONG,
  audio: { use: 'source', minClips: 1, maxClips: 1, fields: [{ name: 'audio' }] },
}
// "requires lyrics" (HeartMuLa, ACE-Step 1.5), "requires lyrics between 10
// and 3000 characters" (MiniMax Music 02, 2.5, 2.6), and "requires lyrics
// unless Instrumental Only is enabled" (MiniMax Music 3; no data tells the
// field of that switch).
const NEEDS_LYRICS: NanogptMusicFacts = { lyrics: { required: true } }

export const NANOGPT_MUSIC_FACTS: Readonly<Record<string, NanogptMusicFacts>> = {
  'mureka-ai/mureka-o2/generate-song': MUREKA_SONG,
  'mureka-ai/mureka-v7.6/generate-song': MUREKA_SONG,
  'mureka-ai/mureka-v8/generate-song': MUREKA_SONG,
  'mureka-ai/mureka-v9/generate-song': MUREKA_SONG,
  'mureka-ai/mureka-v9.5/generate-song': MUREKA_SONG,
  'mureka-ai/mureka-v7.6/extend-song': MUREKA_EXTEND,
  'mureka-ai/mureka-v8/extend-song': MUREKA_EXTEND,
  'mureka-ai/mureka-v7.5/generate-bgm': MUREKA_PROMPT_ONLY,
  'mureka-ai/mureka-v7.6/generate-bgm': MUREKA_PROMPT_ONLY,
  'mureka-ai/mureka-v8/generate-bgm': MUREKA_PROMPT_ONLY,
  'mureka-ai/mureka-v9/generate-bgm': MUREKA_PROMPT_ONLY,
  'mureka-ai/mureka-v9.5/generate-bgm': MUREKA_PROMPT_ONLY,
  // It writes the lyrics itself. It does not refuse an empty `input`: the
  // job fails, and NanoGPT gives the money back.
  'mureka-ai/mureka-v9.5/prompt-to-song': MUREKA_PROMPT_ONLY,
  // "Provide exactly one of prompt or instrumental_id."
  'mureka/api/generate/instrumental': MUREKA_PROMPT_ONLY,
  // "Mureka Song requires lyrics or a prompt."
  'mureka/api/generate/song': { promptField: 'prompt', lyrics: { required: false } },
  // The description: "style tags and optional custom lyrics".
  'ACE-Step': { promptField: 'tags', lyrics: { required: false } },
  'ACE-Step-1.5': { ...NEEDS_LYRICS, promptField: 'tags' },
  'HeartMuLa': NEEDS_LYRICS,
  'Minimax-Music-02': NEEDS_LYRICS,
  'Minimax-Music-2.5': NEEDS_LYRICS,
  'Minimax-Music-2.6': NEEDS_LYRICS,
  'minimax/music-3': NEEDS_LYRICS,
  // It made a song with no `style`, from `input` and `lyrics`; its lyrics
  // rule is in its entry.
  'yue2-3b/text-to-music': { promptField: 'style' },
}

// The facts of the input clips of one kind that a row of
// `NANOGPT_VIDEO_INPUTS` or `NANOGPT_MUSIC_FACTS` tells. No size rule: the
// format adds the 4 MB of the API (nanogptFormat.ts: `clipKindRules` for
// a video model, `clipRules` for a music model). `urlOnly`: the model
// takes a clip of the kind only by its link. Else a video model takes a
// larger clip by its link (`takesLinks`), and a music model does not.
export type NanogptClipFacts = Partial<Pick<ClipKindRules, 'use' | 'minClips' | 'maxClips' | 'minSeconds' | 'maxSeconds' | 'types' | 'fields' | 'urlOnly'>>

// The inputs of a NanoGPT video model that its entry in the video list
// does not tell, or tells wrong. Each part goes over what the entry tells
// (nanogptFormat.ts):
// - `kind`: the request kind, in place of the one that the inputs of the
//   entry tell (`videoKind`);
// - `images`: the fewest images, and the rules of a mode with other image
//   rules (`InputImageRules.whenParameter`, with no size rule);
// - `audio`, `video`: facts over the clip rules of the entry; with no rule
//   of the kind in the entry, over the rule of the generic field of the
//   kind (`audioUrl` or `videoUrl`, with the data URL fields of the docs);
// - `text`: facts over the prompt rules of the entry;
// - `priceBy`: the input clip whose length sets the price of a request,
//   for a model whose `pricing` has a rate per second and tells neither
//   that rule (`unit`) nor the length of the video it makes
//   (nanogptPrices.ts). Its billing text or note tells the input, or its
//   description tells that the made video is as long as it.
export interface NanogptVideoInputs {
  kind?: MediaKind
  images?: Pick<InputImageRules, 'minImages'> & { whenParameter?: { name: string, value: OptionValue, rules: Omit<InputImageRules, 'whenParameter' | 'maxBytes'> } }
  audio?: NanogptClipFacts
  video?: NanogptClipFacts
  text?: ClipTextRules
  priceBy?: 'audio' | 'video'
}

// The audio types of the models whose descriptions tell "WAV or MP3":
// another audio clip goes as a WAV copy (`needsWavCopy`).
const SPEECH_TYPES = ['audio/wav', 'audio/mpeg']

// HeyGen Avatar 6 makes a stock avatar, a portrait image, or the animated
// character of a reference video talk. The entry lists a video input, so
// its inputs would make it a model that changes a video; but the video is
// only a reference, and a stock avatar needs no image or video. The speech
// is at most 8 seconds, the reference video MP4 of at most 10 seconds.
const HEYGEN_AVATAR_6: NanogptVideoInputs = {
  kind: 'video',
  audio: { maxSeconds: 8, types: SPEECH_TYPES },
  video: { use: 'reference', maxSeconds: 10, types: ['video/mp4'] },
}

// The rule of the lip-sync and avatar models whose entries list no audio
// field, or no audio input, while they make nothing without speech: the
// description tells it, and a submit with no audio gets the 400 "requires
// input audio. Provide audioAttachmentId, audioDataUrl, or audioUrl"
// (checked live 2026-12-07, at no cost).
const NEEDS_SPEECH: NanogptVideoInputs = { audio: { minClips: 1 } }

// As `NEEDS_SPEECH`, for a model whose price is by the length of the
// speech: "Audio duration determines cost" (longcat-avatar), and the
// made video is as long as the speech.
const PRICED_BY_SPEECH: NanogptVideoInputs = { ...NEEDS_SPEECH, priceBy: 'audio' }

// A model whose video field takes only a public HTTPS link: a data URL
// gets the 400 "requires a public HTTP(S) video URL" (checked live
// 2026-12-07, at no cost).
function linkOnlyVideo(maxSeconds: number): NanogptVideoInputs {
  return { video: { maxSeconds, urlOnly: true }, priceBy: 'video' }
}

// The descriptions of the entries are from the video list (checked
// 2026-12-07); the fields that a model reads are from free live checks of
// the same day. The other lip-sync and avatar models of the list need no
// row: their entries tell their inputs (copycat, heygen-video-1,
// p-video-2-pro).
// https://api.nano-gpt.com/api/v1/video-models?detailed=true
export const NANOGPT_VIDEO_INPUTS: Readonly<Record<string, NanogptVideoInputs>> = {
  'heygen/avatar-6': HEYGEN_AVATAR_6,
  'heygen/avatar-6/turbo': HEYGEN_AVATAR_6,
  // A portrait image, or a stock avatar in the mode `preset`; speech of
  // at most 600 seconds. The entry tells a portrait image field, so its
  // inputs would make it a model that needs an image in every mode. The
  // entry tells to "omit" the image in the mode `preset`, but no image
  // rule of Dez takes no image: there an image of the message still goes.
  'heygen/avatar-iv': {
    kind: 'video',
    images: { minImages: 1, whenParameter: { name: 'mode', value: 'preset', rules: { maxImages: 1, fields: [{ name: 'imageUrl', dataName: 'imageDataUrl', frame: 'first' }] } } },
    audio: { maxSeconds: 600, types: SPEECH_TYPES },
  },
  'heygen/avatar-v': { audio: { maxSeconds: 600, types: SPEECH_TYPES } },
  // Longer speech is cut to the most billed seconds, not refused, so no
  // most length is here.
  'longcat-avatar': PRICED_BY_SPEECH,
  'longcat-avatar-1.5': PRICED_BY_SPEECH,
  // "Requires an image plus left and right audio URLs"; a data URL in
  // each field passes the submit.
  // Two speech clips: no price by the length of one (nanogptPrices.ts).
  'longcat-avatar-1.5/multi': { audio: { minClips: 2 } },
  // One person: the speech goes in `audio`. Its two-person mode takes
  // `left_audio` and `right_audio` in place of it, which no rule of Dez
  // can choose by the mode, so Dez sends only the one speech clip
  // (longcat-avatar-1.5/multi takes two people).
  'longcat-avatar-1.6': { audio: { minClips: 1, maxClips: 1, fields: [{ name: 'audio', dataName: 'audioDataUrl' }] } },
  // As longcat-avatar-1.6, with the mode `people`. The live check: a data
  // URL goes in `audio`.
  'infinitetalk': { audio: { minClips: 1, maxClips: 1, fields: [{ name: 'audio' }] } },
  'minimax/h3-max/lip-sync/image-to-video': { audio: { minClips: 1, minSeconds: 5, maxSeconds: 15 } },
  'bytedance/seedance-2.5/talking-avatar': { audio: { minClips: 1, maxSeconds: 120 } },
  'pruna-ai/p-video/avatar': PRICED_BY_SPEECH,
  'wan-s2v': PRICED_BY_SPEECH,
  // A video of 2 to 10 seconds, and the prompt is the text that it says:
  // a submit with no prompt gets the 400 "requires prompt text to generate
  // narration".
  'kling-lipsync-t2v': { video: { minSeconds: 2, maxSeconds: 10 }, text: { minPromptLength: 1 } },
  // The speech sets the price ("Upload a 2–10 second focal video and a
  // matching audio track").
  'kling-lipsync-a2v': { audio: { minClips: 1 }, video: { minSeconds: 2, maxSeconds: 10 }, priceBy: 'audio' },
  // The entry lists only a video input, but the model syncs the video to
  // a speech clip, and bills by its length.
  'latentsync': NEEDS_SPEECH,
  // A portrait image and a speech clip make a talking video (the
  // descriptions). The Kling entries list no audio input; the other
  // entries list one, but do not tell that it is required.
  'kling-v2-avatar-standard': NEEDS_SPEECH,
  'kling-v2-avatar-pro': NEEDS_SPEECH,
  'veed-fabric-1.0': NEEDS_SPEECH,
  'bytedance-avatar-omni-human-1.5': NEEDS_SPEECH,
  // WAV or MP3 of 4 to 300 seconds.
  'bytedance/omnihuman/v2': { audio: { minClips: 1, minSeconds: 4, maxSeconds: 300, types: SPEECH_TYPES } },
  // An image and a prompt, and no audio. A submit with no prompt gets the
  // 400 "requires a prompt", and NanoGPT kept the price of the video
  // ($0.35, checked live 2026-12-07): so Dez refuses it first.
  'bytedance-waver-1.0': { text: { minPromptLength: 1 } },
  // "A prompt and input image are required"; the audio of `audio_url` is
  // optional.
  'davinci-magihuman': { text: { minPromptLength: 1 } },
  // Source videos of at most 10 minutes (the translator: 2 hours).
  'veed/dubbing': linkOnlyVideo(600),
  'veed/dubbing/pro': linkOnlyVideo(600),
  'ai-video-editor/video-translator': linkOnlyVideo(7200),
  // The models that change one input video, and bill by its length: their
  // billing texts tell "source", or "Duration rounded up to whole seconds"
  // of a made video as long as the input.
  'ai-video-editor/video-captioner': { priceBy: 'video' },
  'video-music-remover': { priceBy: 'video' },
  'seedvr2-video-upscaler': { priceBy: 'video' },
  'pruna-ai/p-video/animate': { priceBy: 'video' },
  'pixverse/motion-control/mimic': { priceBy: 'video' },
}

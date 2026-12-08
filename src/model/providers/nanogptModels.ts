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
}

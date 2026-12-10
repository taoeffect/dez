import type { AssetKind } from '../chat/assetMentions'
import type { ClipReadProblem } from '../chat/mediaFiles'
import type { MediaTagKind } from '../chat/mediaTags'
import type { ConversationAssets } from '../streams/mediaRequest'
import { ASSET_KIND_NAMES, ASSET_NAMES } from './jobs'

// What the tools share about the images, the clips, and the fonts of a
// conversation that a call takes as its inputs: the text of an `@id` word
// that names nothing, and the text of an input that Dez could not read.
// Each text is a tool result, which goes to the chat provider: it names an
// asset by its id only.

/** An asset in a text for a model, as in `the image @a`. */
export function assetText({ id, kind }: { id: string, kind: AssetKind }): string {
  return `the ${ASSET_KIND_NAMES[kind]} @${id}`
}

/** The ids `ids` as a text writes them: "@a, @b, and @c". */
export function idsListText(ids: readonly string[]): string {
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(ids.map((id) => `@${id}`))
}

/** The words of the tool whose argument names its inputs with `@id`. */
export interface InputWording {
  /** The argument, as the text names it: `` `prompt` ``. */
  argument: string
  /** What Dez did not do for the call, as a sentence. */
  notDone: string
  /** Whether the argument takes fonts too: then the text names the fonts
   *  of the conversation with its images and its clips. */
  fonts?: boolean
}

/** The error text of a call whose argument names the assets `unknownIds`
 *  (ids, without the @), which no input of the conversation `assets` has
 *  (no image and no clip, nor a font when the argument takes fonts): it
 *  tells what Dez did not do, and the ids that the call can name. */
export function unknownAssetsText(unknownIds: readonly string[], assets: ConversationAssets, { argument, notDone, fonts = false }: InputWording): string {
  const unknown = unknownIds.map((id) => `@${id}`)
  const what = fonts ? 'no image, no clip, and no font' : 'no image and no clip'
  const lead = `${unknown.join(', ')} ${unknown.length === 1 ? 'names' : 'name'} ${what} of this conversation`
  const known = [
    ...Array.from(assets.images.keys(), (id) => assetText({ id, kind: 'image' })),
    ...Array.from(assets.clips.values(), assetText),
    ...(fonts ? Array.from(assets.fonts.keys(), (id) => assetText({ id, kind: 'font' })) : []),
  ]
  return known.length === 0
    ? `${lead}: it has none, so ${argument} can name no input. ${notDone}`
    : `${lead}. ${notDone} The conversation has ${known.join(', ')}: call again with these ids.`
}

/** The error result of a call whose input font `id` Dez cannot read: its
 *  tag names no stored font of this Dez folder, or the file is gone. */
export function unreadableFontText(id: string): string {
  return `Dez cannot read the file of the font @${id}: the file is gone or moved, or Dez may not read it. `
    + 'This is not a fault of the call. Tell the user, who can paste or drop the font again (it then gets a new id).'
}

/** Why a call whose argument holds the `@id` words `unknownIds`, which
 *  name no image and no clip, does nothing; null when it can go. A model
 *  that names an input that is not there (a wrong id, an image that the
 *  user deleted) would pay or wait for a result without it. Most `@` words
 *  are no ids (a user name, an address), so only a word that is as short
 *  as an id of this conversation counts: a word longer than `nextId`, the
 *  next free id, cannot be one. */
export function unknownInputsProblem(
  unknownIds: readonly string[],
  assets: ConversationAssets,
  nextId: string,
  wording: InputWording,
): string | null {
  const unknown = unknownIds.filter((id) => id.length <= nextId.length)
  if (unknown.length === 0) return null
  return `${unknownAssetsText(unknown, assets, wording)} Write a word that is no input without the @.`
}

/** What a model does after a call of the tool `tool` could not read its
 *  input clip `id` (`ClipReadError`), by the problem. */
export function clipReadAdviceText(id: string, tool: string, problem: ClipReadProblem): string {
  const again = problem === 'unreadable'
    ? `call the ${tool} tool again for @${id} only when the user asks for it`
    : `do not call the ${tool} tool again for @${id}`
  return `This is not a fault of the call. Tell the user, and ${again}.`
}

/** The error result of a call of the tool `tool` whose input clip `id`
 *  Dez could not read (`ClipReadError`), by its problem. The details of
 *  the error tell what each source of the clip gave. */
export function clipReadProblemText(kind: MediaTagKind, id: string, tool: string, problem: ClipReadProblem): string {
  const name = `${ASSET_NAMES[kind]} @${id}`
  const advice = clipReadAdviceText(id, tool, problem)
  switch (problem) {
    case 'deleted':
      return `The ${name} is gone: the user deleted its file, and it has no web address to download it from. ${advice}`
    case 'expired':
      return `The ${name} has expired: the provider that made it does not keep it any more, and the user did not save it. ${advice}`
    case 'unreadable':
      return `Dez could not read the ${name}: its file is gone, Dez may not read it, or its server did not send it (the details tell which). ${advice}`
  }
}

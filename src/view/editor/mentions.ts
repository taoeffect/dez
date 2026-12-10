import { StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { namedMentions, type AssetKind, type MentionSection } from '../../model/chat/assetMentions'
import { plainLiveText, type PlainLiveText } from '../../model/chat/content'
import { assetJumps, jumpToAsset, mentionTarget, panelMentionTarget } from './assetJump'
import { assetPreview } from './assetPreview'
import { compactionBlockEnd } from './compactionBlock'
import { sectionRolesChanged, sectionTexts } from './lineBlocks'
import { pressClicks, widgetPressClicks } from './pressClicks'
import { sectionMemo, sectionSpansField } from './sectionSpans'
import { panelMentionAt, panelMentionRule } from './toolCalls'

// An `@id` mention (src/model/chat/imageMentions.ts) that names an image, a
// clip, or a font of the conversation shows as a chip: a small rounded fill
// behind the text, in the mention color. The chip tells the user that Dez
// read the word as a mention, and which asset it names; a word with no chip
// (`@zz`, an e-mail address) is plain text for a request too. The one
// exception is a line that the path scrub of a request changes (a bare path
// of a stored file, a broken reference or tag): it can hold a mention that a
// request takes and that has no chip (`namedMentions`). The mention stays
// doc text, so the caret, the selection, find, and copy work as on any
// text: the chip is a mark decoration, never a widget.
//
// The chips come from `namedMentions` (assetMentions.ts), the rule that a
// test ties to the request builder. Sections of both roles get them: a
// reply can name an asset too, and its id reads the same there. The `@id`
// of an asset in the Job result part of a tool call panel (toolCalls.ts)
// is a chip of the same look, with the same press and box, while the
// editor draws its asset (`panelMentionRule`).
//
// A rest of the pointer on a chip shows the asset that it names in a box
// next to the chip (assetPreview.ts), where the asset works as at its
// place. A click on a chip goes to the asset: the editor scrolls to the
// image, the player, or the font card, and opens the chip that hides it
// (assetJump.ts).

/** A mention that the editor shows as a chip: its doc range, its id, and
 *  what the id names. */
export interface ShownMention {
  from: number
  to: number
  id: string
  kind: AssetKind
}

interface MentionDecorations {
  /** In doc order. */
  mentions: readonly ShownMention[]
  decorations: DecorationSet
}

/** The class of a mention chip: a mark on the text of a mention, and an
 *  `@id` of a Job result part while it names an asset that the editor
 *  draws (`markPanelMentions`, toolCalls.ts). */
export const MENTION_CLASS = 'dez-mention'

const chip = Decoration.mark({ class: MENTION_CLASS })

/** A section as the mention rules read it, with the way back to its live
 *  text. */
interface PlainSection {
  section: MentionSection
  liveOffset: PlainLiveText['liveOffset']
}

// Kept by key: `namedMentions` reads a section again only when it gets
// another object for it (`MentionSection`), so a section that stays as it
// is must give the same object from state to state.
const plainSection = sectionMemo(({ text, role }): PlainSection => {
  const plain = plainLiveText(text)
  return { section: { role, text: plain.text }, liveOffset: plain.liveOffset }
})

/** The mentions that get a chip, in doc order. Each section is read as a
 *  request reads it: its plain text, with the bodies of its prompt pills
 *  and no pill marker (`plainLiveText`), so a mention in an expanded pill's
 *  body gets its chip. (One in a collapsed pill is under the pill's widget,
 *  so its mark draws nothing.) Not shown: a mention with a pill marker
 *  inside it, which a request reads as one word (`@` at the end of a
 *  pill's body and the id right after the pill): one mark cannot go over
 *  the marker's hidden range. A state with no `sectionsField` has no
 *  sections (`sectionTexts`), so it has no chips. */
function findShownMentions(state: EditorState): ShownMention[] {
  const texts = sectionTexts(state)
  const plain = texts.map(({ key }) => plainSection(key))
  const named = namedMentions(plain.map(({ section }) => section))
  const shown: ShownMention[] = []
  texts.forEach(({ from }, index) => {
    const { liveOffset } = plain[index]
    for (const mention of named[index]) {
      const start = liveOffset(mention.from)
      // The offset of the last char, not of the char after the mention: a
      // marker right after the mention is not part of it.
      const end = liveOffset(mention.to - 1) + 1
      if (end - start === mention.to - mention.from) shown.push({ from: from + start, to: from + end, id: mention.id, kind: mention.kind })
    }
  })
  return shown
}

// A mention of the compaction block gets no chip: the block is out of view
// (compactionBlock.ts). It still names its asset for the mentions after it.
function buildMentionDecorations(state: EditorState): MentionDecorations {
  const blockEnd = compactionBlockEnd(state.doc)
  const mentions = findShownMentions(state).filter((mention) => mention.from >= blockEnd)
  return { mentions, decorations: Decoration.set(mentions.map((mention) => chip.range(mention.from, mention.to))) }
}

/** The chips come only from the doc text and the roles of the sections,
 *  never from the caret or the viewport: a mention gets its chip as soon as
 *  the doc holds the asset that it names (a paste, a reply's image), and
 *  loses it when that asset's text goes. A mention reads only its own and
 *  earlier sections, but a change in any section can change the chips of
 *  the sections after it. So each doc change makes the chips of the whole
 *  doc again, in one pass over what is kept of each section
 *  (`plainSection`, `namedMentions`): only the text of a section that
 *  changed is read again. */
const mentionDecorationsField = StateField.define<MentionDecorations>({
  create: buildMentionDecorations,
  update: (value, tr) => tr.docChanged || sectionRolesChanged(tr) ? buildMentionDecorations(tr.state) : value,
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

const NO_MENTIONS: readonly ShownMention[] = []

/** The mentions that show as chips in `state`, in doc order; none for a
 *  state without `mentionChips()`. */
export function shownMentions(state: EditorState): readonly ShownMention[] {
  return state.field(mentionDecorationsField, false)?.mentions ?? NO_MENTIONS
}

/** The chip at `pos`: the one that holds `pos` inside, or that starts or
 *  ends there when `side` points into it. */
export function mentionAt(state: EditorState, pos: number, side: -1 | 1): ShownMention | null {
  return shownMentions(state).find(({ from, to }) => (from < pos && pos < to) || (pos === from && side > 0) || (pos === to && side < 0)) ?? null
}

/** A press on a chip shows the asset that it names (`jumpToAsset`,
 *  `pressClicks`). A press on a chip whose asset the editor does not draw
 *  (`mentionTarget`) goes to CodeMirror. A link can be inside a chip: a
 *  press on the link is the link's. */
const mentionClicks = pressClicks(
  `.${MENTION_CLASS}`,
  mentionAt,
  (pressed, released) => released.from === pressed.from && released.id === pressed.id,
  (view, released) => {
    // The doc can change between the press and the release.
    const target = mentionTarget(view.state, released)
    if (target) jumpToAsset(view, target)
  },
  (view, event, pressed) =>
    !(event.target instanceof Element && event.target.closest('.dez-link')) && mentionTarget(view.state, pressed) !== null,
)

/** A press on an `@id` of a Job result part shows its asset as a press on
 *  a mention does. */
const panelMentionClicks = widgetPressClicks(
  panelMentionAt,
  (pressed, released) => released.element === pressed.element,
  (view, released) => {
    const target = panelMentionTarget(view.state, released.mention)
    if (target) jumpToAsset(view, target)
  },
)

/** The mention chips of the thread editor (`buildState()` in
 *  `ThreadEditor.vue`), with their preview boxes and their clicks, and the
 *  chips of the `@id`s of the Job result parts of the tool call panels.
 *  The state needs `sectionsField`. The CSS is in `dezTheme`. */
export function mentionChips(): Extension {
  return [
    sectionSpansField,
    mentionDecorationsField,
    assetPreview(),
    mentionClicks,
    panelMentionRule.of((state, mention) => panelMentionTarget(state, mention) !== null),
    panelMentionClicks,
    assetJumps(),
  ]
}

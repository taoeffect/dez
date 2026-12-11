import { Turns } from '../../utils/turns'

// The turns of the file reads of the players (MediaPlayer.vue). A player
// reads the whole file of its clip into memory. A fast scroll through a
// conversation with many clips draws many players in a short time: with no
// cap, each one would read its file at once, also the players that are gone
// again before their read is of use. So at most `MAX_CLIP_READS` reads run
// at one time, in the order of their calls, and a read that its player does
// not want any more at its turn does not run.

/** The most clip files that the players read at one time. */
export const MAX_CLIP_READS = 3

/** The turns of the file reads of all players. */
export const clipReads = new Turns(MAX_CLIP_READS)

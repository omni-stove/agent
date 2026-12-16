import type { ChannelNote } from "./store";

/**
 * Builds the block that shows the conversation model a channel's notes, one per line as `[number] body` with the
 * body's later lines indented under it, so that the model can follow them and name one to `channel_note`.
 *
 * @param notes The channel's notes, as `ChannelNoteStore.list` returns them.
 * @returns `<channel_notes>…</channel_notes>` ending with a line break, or `null` when there are no notes, so that
 *   the prompt leaves the block out.
 */
export function channelNotesBlock(
	notes: readonly ChannelNote[],
): string | null {
	if (notes.length === 0) {
		return null;
	}
	const lines = notes.map((note) => {
		// A note is written by whoever posts in the channel; a closing tag in it must not end the block early.
		const body = note.body
			.trim()
			.replace(/<\/channel_notes>/gi, "<\\/channel_notes>")
			.replace(/\r?\n/g, "\n  ");
		return `[${note.number}] ${body}`;
	});
	return `<channel_notes>\n${lines.join("\n")}\n</channel_notes>\n`;
}

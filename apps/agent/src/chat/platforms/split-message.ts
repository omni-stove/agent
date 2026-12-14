// A fence may be indented by up to three spaces in CommonMark.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

// Longer info strings are dropped when the block is opened again, so that the reopening line cannot use up a part.
const MAX_REOPEN = 40;

/**
 * Splits the Markdown `text` into parts of at most `limit` characters, to post one after another where a platform
 * takes no longer message. Parts end at a paragraph break where one is in the second half of the part, else at a
 * line break, else at a space, and only else mid-word. A part that ends inside a fenced code block closes it, and
 * the next opens it again with the same fence.
 *
 * @param limit The most characters (UTF-16 code units) a part may have; at least 100.
 * @returns The parts in order; `[text]` when it fits.
 */
export function splitMessage(text: string, limit: number): string[] {
	const parts: string[] = [];
	let rest = text;
	let reopen = "";
	for (;;) {
		const head = reopen === "" ? rest : `${reopen}\n${rest}`;
		if (head.length <= limit) {
			// The break a part ended at can be all that is left, and a platform refuses an empty message.
			if (rest.trim() !== "" || parts.length === 0) {
				parts.push(head);
			}
			return parts;
		}
		const start = reopen === "" ? 0 : reopen.length + 1;
		let budget = limit;
		for (;;) {
			const { end, next } = cutAt(head, start, budget);
			const part = head.slice(0, end);
			const open = openFence(part);
			const close = open === null ? "" : `\n${open.marker}`;
			if (part.length + close.length <= limit || budget <= start + 1) {
				parts.push(part + close);
				rest = head.slice(next);
				reopen = open === null ? "" : reopenLine(open);
				break;
			}
			budget = Math.min(budget - 1, limit - close.length);
		}
	}
}

/**
 * Finds where to end a part of `text` no longer than `budget`, past `start`.
 *
 * @returns `end`, where the part ends, and `next`, where the rest starts past the break it ended at.
 */
function cutAt(
	text: string,
	start: number,
	budget: number,
): { end: number; next: number } {
	const half = start + Math.floor((budget - start) / 2);
	for (const separator of ["\n\n", "\n", " "]) {
		const at = text.lastIndexOf(separator, budget - 1);
		if (at > (separator === "\n\n" ? half : start)) {
			return { end: at, next: at + separator.length };
		}
	}
	let end = Math.max(budget, start + 1);
	// Cutting between the halves of a surrogate pair would leave both parts with a broken character.
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff && end - 1 > start) {
		end -= 1;
	}
	return { end, next: end };
}

interface Fence {
	marker: string;
	line: string;
}

/** Returns the fence of the code block `text` ends inside of, or `null` when it ends outside of any. */
function openFence(text: string): Fence | null {
	let open: Fence | null = null;
	for (const line of text.split("\n")) {
		const match = FENCE.exec(line);
		if (match === null) {
			continue;
		}
		const [, marker = "", info = ""] = match;
		if (open === null) {
			// A backtick fence's info string cannot hold a backtick.
			if (!(marker.startsWith("`") && info.includes("`"))) {
				open = { marker, line: line.trim() };
			}
		} else if (
			marker[0] === open.marker[0] &&
			marker.length >= open.marker.length &&
			info.trim() === ""
		) {
			open = null;
		}
	}
	return open;
}

function reopenLine(fence: Fence): string {
	return fence.line.length > MAX_REOPEN ? fence.marker : fence.line;
}

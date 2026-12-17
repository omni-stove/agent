/**
 * The Gmail search operators that narrow a mailbox to some people, subjects or labels. `in:`, `is:`, `category:`,
 * `newer_than:`, `has:` and the bare words are left out: each of them alone matches most of an inbox.
 */
const NARROWING_OPERATORS = new Set([
	"from",
	"to",
	"cc",
	"bcc",
	"deliveredto",
	"subject",
	"label",
	"list",
]);

const ADDRESS_OPERATORS = new Set(["from", "to", "cc", "bcc", "deliveredto"]);

// `to:me` and `from:*` stand for the person's own address or anyone, so they narrow nothing.
const BROAD_ADDRESSES = new Set(["me", "*"]);

// Gmail's own labels hold most of a mailbox, unlike the ones the person made.
const SYSTEM_LABELS = new Set([
	"inbox",
	"unread",
	"read",
	"important",
	"starred",
	"sent",
	"draft",
	"drafts",
	"spam",
	"trash",
	"chat",
	"chats",
	"snoozed",
	"scheduled",
	"all",
	"anywhere",
]);

type Term =
	| { kind: "word"; text: string; negated: boolean }
	| { kind: "group"; braces: boolean; terms: Term[]; negated: boolean }
	| { kind: "or" };

/**
 * Tells whether the Gmail search `query` keeps to a part of the mailbox: whether every mail it matches has to match
 * a sender, a recipient, a subject or a label the person made. A search that is empty, or one that only says where
 * the mail is (`in:inbox`), when it came or whether it is read, matches most of an inbox and is not.
 *
 * Gmail's grammar is read as Gmail does: terms side by side must all match, `OR` (binding tighter) and `{…}` take any
 * one, `(…)` groups, and `-` excludes. An excluding term narrows nothing, and an `OR` narrows only when each of its
 * sides does.
 *
 * @example
 *   narrowsMailbox("to:support@example.com newer_than:1d"); // true
 *   narrowsMailbox("in:inbox OR from:a@example.com"); // false
 */
export function narrowsMailbox(query: string): boolean {
	return sequenceNarrows(parse(query));
}

function sequenceNarrows(terms: readonly Term[]): boolean {
	const chains: Term[][] = [];
	let joining = false;
	for (const term of terms) {
		if (term.kind === "or") {
			joining = chains.length > 0;
			continue;
		}
		const last = chains.at(-1);
		if (joining && last !== undefined) {
			last.push(term);
		} else {
			chains.push([term]);
		}
		joining = false;
	}
	return chains.some((chain) => chain.every(termNarrows));
}

function termNarrows(term: Term): boolean {
	switch (term.kind) {
		case "or":
			return false;
		case "group": {
			if (term.negated) {
				return false;
			}
			if (!term.braces) {
				return sequenceNarrows(term.terms);
			}
			const alternatives = term.terms.filter((each) => each.kind !== "or");
			return alternatives.length > 0 && alternatives.every(termNarrows);
		}
		case "word":
			return !term.negated && wordNarrows(term.text);
	}
}

function wordNarrows(text: string): boolean {
	const colon = text.indexOf(":");
	if (colon <= 0) {
		return false;
	}
	const operator = text.slice(0, colon).toLowerCase();
	if (!NARROWING_OPERATORS.has(operator)) {
		return false;
	}
	const values = text
		.slice(colon + 1)
		.replace(/[(){}"]/g, " ")
		.split(/\s+/)
		.filter((value) => value !== "" && value !== "OR" && value !== "AND")
		.map((value) => value.toLowerCase());
	if (values.length === 0) {
		return false;
	}
	if (ADDRESS_OPERATORS.has(operator)) {
		return values.every((value) => !BROAD_ADDRESSES.has(value));
	}
	if (operator === "label") {
		return values.every((value) => !SYSTEM_LABELS.has(value));
	}
	return true;
}

/** Reads `query` into terms; a bracket left open is closed at the end, and a stray closing one is skipped. */
function parse(query: string): Term[] {
	let at = 0;
	const sequence = (closer: string | null): Term[] => {
		const terms: Term[] = [];
		while (at < query.length) {
			const char = query.charAt(at);
			if (/\s/.test(char)) {
				at += 1;
				continue;
			}
			if (char === ")" || char === "}") {
				at += 1;
				if (char === closer) {
					return terms;
				}
				continue;
			}
			let negated = false;
			if (
				char === "-" &&
				at + 1 < query.length &&
				!/\s/.test(query.charAt(at + 1))
			) {
				negated = true;
				at += 1;
			}
			const head = query.charAt(at);
			if (head === "(" || head === "{") {
				at += 1;
				terms.push({
					kind: "group",
					braces: head === "{",
					terms: sequence(head === "(" ? ")" : "}"),
					negated,
				});
				continue;
			}
			const text = word();
			if (text === "") {
				continue;
			}
			if (!negated && text === "OR") {
				terms.push({ kind: "or" });
			} else if (negated || text !== "AND") {
				terms.push({ kind: "word", text, negated });
			}
		}
		return terms;
	};
	// A word runs to a space or a bracket, except inside quotes and in the brackets right after an operator's colon
	// (`from:(a b)`), which are the operator's value.
	const word = (): string => {
		const start = at;
		while (at < query.length) {
			const char = query.charAt(at);
			if (char === '"') {
				const end = query.indexOf('"', at + 1);
				at = end === -1 ? query.length : end + 1;
				continue;
			}
			if ((char === "(" || char === "{") && query.charAt(at - 1) === ":") {
				const close = char === "(" ? ")" : "}";
				const end = query.indexOf(close, at + 1);
				at = end === -1 ? query.length : end + 1;
				continue;
			}
			if (/\s/.test(char) || "(){}".includes(char)) {
				break;
			}
			at += 1;
		}
		return query.slice(start, at);
	};
	return sequence(null);
}

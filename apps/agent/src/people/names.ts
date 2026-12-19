// A suffix that ends with another comes before it, so that "の皆さん" is taken off whole rather than leaving "の".
const SUFFIXES = [
	"のみなさま",
	"のみなさん",
	"の皆さま",
	"の皆さん",
	"の皆様",
	"みなさま",
	"みなさん",
	"グループ",
	"皆さま",
	"皆さん",
	"皆様",
	"チーム",
	"ちゃん",
	"group",
	"team",
	"さん",
	"さま",
	"くん",
	"各位",
	"先生",
	"様",
	"君",
	"氏",
	"殿",
];
const WORD_BREAKS = /[\s・]+/u;
const IGNORED = /[\s\-_.・]/gu;
// A substring of one character, such as one kanji, would match a large share of the workspace.
const MIN_PARTIAL_LENGTH = 2;
const NEAR_THRESHOLD = 0.5;

/**
 * Normalizes a name written by a person, or one of the names Slack gives, so that writing it differently still
 * compares equal: full-width and half-width forms (NFKC), upper and lower case, spaces, `-`, `_`, `.` and `・`, a
 * leading `@` or `#`, and the honorifics and words for a group written after it (`さん`, `チーム`, `team`, ...)
 * are ignored. A suffix that is the whole name is kept.
 *
 * @returns The normalized name; `""` when nothing is left.
 */
export function normalizeName(text: string): string {
	let name = text
		.normalize("NFKC")
		.toLowerCase()
		.replace(IGNORED, "")
		.replace(/^[@#]+/, "");
	for (let stripped = true; stripped; ) {
		stripped = false;
		for (const suffix of SUFFIXES) {
			if (name.length > suffix.length && name.endsWith(suffix)) {
				name = name.slice(0, -suffix.length);
				stripped = true;
				break;
			}
		}
	}
	return name;
}

/** Something to look up by name, as {@link rankByName} takes it. */
export interface NameEntry<T> {
	item: T;
	/** The platform's ID, which a mention or a written ID names. */
	id: string;
	/** The names it goes by; any of them equal to the query is an exact match. */
	names: readonly (string | null)[];
	/** Text about it that a query may only be part of, such as a group's description. */
	descriptions?: readonly (string | null)[];
}

/** The entries {@link rankByName} matched, the best first. Only one of the three is non-empty. */
export interface Ranked<T> {
	/** Entries named by an ID, or one of whose names equals a query. */
	exact: T[];
	/** When none is exact: entries one of whose names has a query as a word, starts with or contains it. */
	partial: T[];
	/** When none is exact or partial: entries whose names are close to a query in spelling. */
	near: T[];
}

/**
 * Matches the queries against the entries by name, after {@link normalizeName}.
 *
 * @param queries The name as written and the other spellings of it, such as a romanization; a query `idOf` reads
 *   an ID from matches the entry of that ID, and is also matched as a name, since a capitalized name looks like an ID.
 * @param idOf Reads the ID a query names; `null` when it names none.
 * @returns The matched entries; each appears once, at its best match.
 */
export function rankByName<T>(
	queries: readonly string[],
	entries: readonly NameEntry<T>[],
	idOf: (query: string) => string | null,
): Ranked<T> {
	const ids = new Set<string>();
	const texts = new Set<string>();
	for (const query of queries) {
		const id = idOf(query.trim());
		if (id !== null) {
			ids.add(id);
		}
		const text = normalizeName(query);
		if (text !== "") {
			texts.add(text);
		}
	}
	const normalized = entries.map((entry) => ({
		entry,
		names: present(entry.names).map(normalizeName),
		words: present(entry.names).flatMap((name) =>
			name.normalize("NFKC").split(WORD_BREAKS).map(normalizeName),
		),
		descriptions: present(entry.descriptions ?? []).map(normalizeName),
	}));
	const exact = normalized.filter(
		({ entry, names }) =>
			ids.has(entry.id) || names.some((name) => name !== "" && texts.has(name)),
	);
	if (exact.length > 0) {
		return {
			exact: exact.map(({ entry }) => entry.item),
			partial: [],
			near: [],
		};
	}
	const partial = scored(normalized, (candidate) =>
		Math.max(0, ...[...texts].map((text) => partialScore(text, candidate))),
	);
	if (partial.length > 0) {
		return { exact: [], partial, near: [] };
	}
	const near = scored(normalized, ({ names }) =>
		Math.max(
			0,
			...[...texts].flatMap((text) =>
				names.map((name) => {
					const similarity = dice(text, name);
					return similarity >= NEAR_THRESHOLD ? similarity : 0;
				}),
			),
		),
	);
	return { exact: [], partial: [], near };
}

interface Normalized<T> {
	entry: NameEntry<T>;
	names: string[];
	words: string[];
	descriptions: string[];
}

function scored<T>(
	normalized: readonly Normalized<T>[],
	score: (candidate: Normalized<T>) => number,
): T[] {
	return normalized
		.map((candidate) => ({
			item: candidate.entry.item,
			rank: score(candidate),
		}))
		.filter(({ rank }) => rank > 0)
		.sort((a, b) => b.rank - a.rank)
		.map(({ item }) => item);
}

/** 3 for a whole word of a name, 2 for the start of a name, 1 for any other part of a name or a description. */
function partialScore<T>(text: string, candidate: Normalized<T>): number {
	if (candidate.words.includes(text)) {
		return 3;
	}
	if (text.length < MIN_PARTIAL_LENGTH) {
		return 0;
	}
	if (candidate.names.some((name) => name.startsWith(text))) {
		return 2;
	}
	const contains = (name: string) => name.includes(text);
	if (
		candidate.names.some(contains) ||
		candidate.names.some(
			(name) => name.length >= MIN_PARTIAL_LENGTH && text.includes(name),
		) ||
		candidate.descriptions.some(contains)
	) {
		return 1;
	}
	return 0;
}

/** Sørensen–Dice coefficient of the two strings' character bigrams, from 0 (none shared) to 1. */
function dice(a: string, b: string): number {
	const left = bigrams(a);
	const right = bigrams(b);
	if (left.length === 0 || right.length === 0) {
		return 0;
	}
	const counts = new Map<string, number>();
	for (const pair of left) {
		counts.set(pair, (counts.get(pair) ?? 0) + 1);
	}
	let shared = 0;
	for (const pair of right) {
		const count = counts.get(pair) ?? 0;
		if (count > 0) {
			shared++;
			counts.set(pair, count - 1);
		}
	}
	return (2 * shared) / (left.length + right.length);
}

function bigrams(text: string): string[] {
	const chars = [...text];
	return chars.slice(1).map((char, index) => chars[index] + char);
}

function present(values: readonly (string | null)[]): string[] {
	return values.filter(
		(value): value is string => value !== null && value.trim() !== "",
	);
}

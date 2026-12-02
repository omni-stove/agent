/** A language the agent's own words (cards, modals, notices, errors) are shown in. */
export type Locale = "ja" | "en";

/** Every {@link Locale}, in the order they are listed to people. */
export const LOCALES: readonly Locale[] = ["ja", "en"];

/** The language of a thread whose language is not known, and of a channel that does not name one. */
export const DEFAULT_LOCALE: Locale = "ja";

/**
 * Returns the language to write in when it is asked for: a thread's, which is decided at its first turn and so
 * may not be known yet when a desk, store or client that writes reasons is built for it.
 */
export type LocaleSource = () => Locale;

/** The {@link LocaleSource} of code that is given none: always {@link DEFAULT_LOCALE}. */
export const defaultLocale: LocaleSource = () => DEFAULT_LOCALE;

/** Returns `value` as a {@link Locale}, or `null` if it is not one (e.g. a value read from JSON or a URL). */
export function parseLocale(value: unknown): Locale | null {
	return LOCALES.find((locale) => locale === value) ?? null;
}

/**
 * Defines one feature's words in every {@link Locale}, and returns the lookup of a locale's words.
 *
 * The type of the words is taken from `ja` alone, so an `en` that lacks an entry, or whose entry has another
 * shape (e.g. a function taking other arguments), fails to compile.
 *
 * @example
 *   const words = dictionary({ ja: { done: "完了" }, en: { done: "Done" } });
 *   words(locale).done;
 */
export function dictionary<Words>(entries: {
	ja: Words;
	en: NoInfer<Words>;
}): (locale: Locale) => Words {
	return (locale) => entries[locale];
}

// Removed before the script is looked at: none of them is written in the language of the post. Slack writes
// mentions, channels and links as `<…>`, Discord its mentions as `<@…>`, `<#…>` and custom emoji as `<:name:id>`,
// and Teams its mentions as `<at>…</at>`.
const NOT_PROSE: readonly RegExp[] = [
	/```[\s\S]*?(?:```|$)/g,
	/`[^`\n]*`/g,
	/<at>[\s\S]*?<\/at>/gi,
	/<[^<>\s]*>/g,
	/\bhttps?:\/\/\S+/gi,
	/\bwww\.\S+/gi,
	/(?<![\p{L}\p{N}])@[\w.-]+/gu,
	/:[a-z0-9_+-]+:/gi,
	/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u{FE0F}|\u{200D}|\u{20E3}/gu,
];

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const LATIN_WORD = /\p{Script=Latin}{2,}/u;

/**
 * Tells the language a post is written in, from its text without the mentions, links, code and emoji in it.
 *
 * Any hiragana, katakana or kanji makes it Japanese, as Japanese posts often carry English words; otherwise a word
 * of two or more Latin letters makes it English.
 *
 * @param text The post as the chat platform gave it.
 * @returns `ja`, `en`, or `null` when the post says nothing to tell by (only a mention, a link, code or emoji).
 */
export function detectLocale(text: string): Locale | null {
	let prose = text;
	for (const pattern of NOT_PROSE) {
		prose = prose.replace(pattern, " ");
	}
	if (JAPANESE.test(prose)) {
		return "ja";
	}
	return LATIN_WORD.test(prose) ? "en" : null;
}

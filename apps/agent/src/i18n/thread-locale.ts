import type { SqlRun } from "../agents/thread-schema";
import {
	DEFAULT_LOCALE,
	detectLocale,
	type Locale,
	parseLocale,
} from "./locale";

/**
 * Tells the language of a thread from its first turn: that of the turn's posts (see {@link detectLocale}), or,
 * when they tell none (only a link, a mention or code), the channel's, or else {@link DEFAULT_LOCALE}.
 *
 * @param posts The turn's posts, as the user wrote them.
 * @param channel The language the thread's channel names (`channelLocale`), or `null` when it names none.
 */
export function firstTurnLocale(
	posts: readonly string[],
	channel: Locale | null,
): Locale {
	return detectLocale(posts.join("\n")) ?? channel ?? DEFAULT_LOCALE;
}

/**
 * The language of one thread, over the thread Agent's SQLite table `thread_locale` (schema in
 * src/agents/thread-schema.ts). It is decided once, from the thread's first turn, and kept for the thread's life,
 * so that its cards do not switch language halfway. Tests build one over node:sqlite.
 */
export class ThreadLocaleStore {
	readonly #run: SqlRun;

	/** @param run Executes one statement; see {@link SqlRun}. The schema must already be migrated. */
	constructor(run: SqlRun) {
		this.#run = run;
	}

	/** Returns the thread's language, or `null` while it is not decided. */
	get(): Locale | null {
		const [row] = this.#run("SELECT locale FROM thread_locale WHERE id = 1");
		return row === undefined ? null : parseLocale(row.locale);
	}

	/**
	 * Decides the thread's language as `locale`, unless it is decided already.
	 *
	 * @returns The thread's language from now on: `locale`, or the one decided before.
	 */
	decide(locale: Locale): Locale {
		this.#run(
			"INSERT INTO thread_locale (id, locale) VALUES (1, ?) ON CONFLICT (id) DO NOTHING",
			locale,
		);
		return this.get() ?? locale;
	}
}

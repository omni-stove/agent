import { googleAccessTokensFor } from "../google/credentials";
import type { LocaleSource } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { FigmaReferenceReader } from "./figma";
import { GoogleReferenceReader } from "./google";
import { referenceWords } from "./messages";
import { NotionReferenceReader } from "./notion";
import { SentryReferenceReader } from "./sentry";
import { SlackReferenceReader } from "./slack";
import {
	ReferenceReadError,
	type ReferenceReader,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

/**
 * Reads materials from every source the agent supports, giving each URL to the first source that handles it.
 *
 * A URL no source handles is refused with a reason for the thread that lists what can be read. Build it with
 * {@link referenceReaderFor} in the Worker, or with fake sources in tests.
 */
export class SourceReferenceReader implements ReferenceReader {
	readonly #sources: readonly SourceReader[];
	readonly #locale: LocaleSource;

	/**
	 * @param sources Tried in order, so a source that handles a narrower set of URLs goes before a broader one.
	 * @param locale The language of the reasons it throws itself.
	 */
	constructor(sources: readonly SourceReader[], locale: LocaleSource) {
		this.#sources = sources;
		this.#locale = locale;
	}

	/** @throws {ReferenceReadError} See {@link ReferenceReader.read}. */
	async read(url: string, requester: ChatUser): Promise<ReferenceSnapshot> {
		const words = referenceWords(this.#locale());
		let parsed: URL;
		try {
			parsed = new URL(url.trim());
		} catch {
			throw new ReferenceReadError(words.notUrl(url));
		}
		const source = this.#sources.find((candidate) => candidate.handles(parsed));
		if (source !== undefined) {
			return source.read(url, requester);
		}
		throw new ReferenceReadError(
			words.unsupportedHost(
				parsed.host,
				this.#sources.map((candidate) => candidate.sourceName),
			),
		);
	}
}

/**
 * Returns the reader over the real sources with the Worker's secrets: Slack threads with `SLACK_BOT_TOKEN`,
 * Notion pages with `NOTION_TOKEN`, Google files with the requester's linked Google account (D1's
 * `google_links`), Figma frames with `FIGMA_TOKEN` and Sentry issues with `SENTRY_TOKEN`. A source whose secrets are unset still takes its links, and refuses them as not set up.
 *
 * @param deps `fetch` for every source's API and Google's token endpoint, defaulting to the global one; `now`
 *   (Unix epoch milliseconds) defaults to `Date.now`. Tests pass fake APIs. `locale` is the thread's language,
 *   which every source's reasons and snapshot titles are in.
 */
export function referenceReaderFor(
	env: Env,
	deps: {
		fetch?: typeof fetch;
		now?: () => number;
		locale: LocaleSource;
	},
): ReferenceReader {
	const { fetch, locale } = deps;
	return new SourceReferenceReader(
		[
			new SlackReferenceReader({
				botToken: env.SLACK_BOT_TOKEN ?? "",
				fetch,
				locale,
			}),
			new NotionReferenceReader({ token: env.NOTION_TOKEN, fetch, locale }),
			new GoogleReferenceReader({
				tokens: googleAccessTokensFor(env, deps),
				fetch,
				locale,
			}),
			new FigmaReferenceReader({ token: env.FIGMA_TOKEN, fetch, locale }),
			new SentryReferenceReader({ token: env.SENTRY_TOKEN, fetch, locale }),
		],
		locale,
	);
}

import type { ChatUser, Env } from "../types";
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

	/** @param sources Tried in order, so a source that handles a narrower set of URLs goes before a broader one. */
	constructor(sources: readonly SourceReader[]) {
		this.#sources = sources;
	}

	/** @throws {ReferenceReadError} See {@link ReferenceReader.read}. */
	async read(url: string, requester: ChatUser): Promise<ReferenceSnapshot> {
		let parsed: URL;
		try {
			parsed = new URL(url.trim());
		} catch {
			throw new ReferenceReadError(`${url} は URL として読めません`);
		}
		const source = this.#sources.find((candidate) => candidate.handles(parsed));
		if (source !== undefined) {
			return source.read(url, requester);
		}
		const names = this.#sources.map((candidate) => candidate.sourceName);
		throw new ReferenceReadError(
			names.length === 0
				? `${parsed.host} の資料はまだ読めません`
				: `${parsed.host} の資料はまだ読めません。読めるのは ${names.join("、")}だけです`,
		);
	}
}

/** Returns the reader over the real sources with the Worker's secrets. */
export function referenceReaderFor(env: Env): ReferenceReader {
	return new SourceReferenceReader([
		new SlackReferenceReader({ botToken: env.SLACK_BOT_TOKEN }),
	]);
}

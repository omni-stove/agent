import type { ChatUser, Env } from "../types";
import { SlackReferenceReader } from "./slack";
import {
	ReferenceReadError,
	type ReferenceReader,
	type ReferenceSnapshot,
} from "./types";

/**
 * Reads materials from every source the agent supports, choosing the source by the URL's host.
 *
 * Only Slack is read so far; any other URL is refused with a reason for the thread. Build it with
 * {@link referenceReaderFor} in the Worker, or with a fake Slack reader in tests.
 */
export class SourceReferenceReader implements ReferenceReader {
	readonly #slack: ReferenceReader;

	constructor(deps: { slack: ReferenceReader }) {
		this.#slack = deps.slack;
	}

	/** @throws {ReferenceReadError} See {@link ReferenceReader.read}. */
	async read(url: string, requester: ChatUser): Promise<ReferenceSnapshot> {
		let parsed: URL;
		try {
			parsed = new URL(url.trim());
		} catch {
			throw new ReferenceReadError(`${url} は URL として読めません`);
		}
		if (SlackReferenceReader.handles(parsed)) {
			return this.#slack.read(url, requester);
		}
		throw new ReferenceReadError(
			`${parsed.host} の資料はまだ読めません。読めるのは Slack のスレッドだけです`,
		);
	}
}

/** Returns the reader over the real sources with the Worker's secrets. */
export function referenceReaderFor(env: Env): ReferenceReader {
	return new SourceReferenceReader({
		slack: new SlackReferenceReader({ botToken: env.SLACK_BOT_TOKEN }),
	});
}

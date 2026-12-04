import type { ChannelBindingEntry, ChannelsConfig, RepoName } from "../types";
import { type ChatChannel, validateChannelsConfig } from "./resolver";

/**
 * The channels' bindings to repos, as kept in D1. `link_channel` and `unlink_channel` change them through
 * {@link ChannelBindingStore.bind} and {@link ChannelBindingStore.unbind}, and every change is recorded with who
 * made it.
 */
export interface ChannelBindingStore {
	/**
	 * Returns every binding.
	 *
	 * @throws If a stored binding is not valid (see `validateChannelsConfig`), so that the requests that need the
	 *   bindings fail rather than go to a wrong repo.
	 */
	load(): Promise<ChannelsConfig>;
	/**
	 * Binds `channel` to `repo` in place of its binding, if any, keeping the binding's `locale` (its `sentry`
	 * belongs to the old repo and is dropped).
	 *
	 * @param actor The GitHub login of the person binding it, recorded with the binding and its event.
	 * @returns The repo the channel was bound to before, or `null` if it was not.
	 */
	bind(input: {
		channel: ChatChannel;
		repo: RepoName;
		actor: string;
	}): Promise<RepoName | null>;
	/**
	 * Removes `channel`'s binding.
	 *
	 * @param actor The GitHub login of the person unbinding it, recorded with the event.
	 * @returns The repo the channel was bound to, or `null` (nothing changed or recorded) if it was not.
	 */
	unbind(input: {
		channel: ChatChannel;
		actor: string;
	}): Promise<RepoName | null>;
}

interface BindingRow {
	platform: string;
	channel_id: string;
	repo: string;
	sentry_org: string | null;
	sentry_project: string | null;
	locale: string | null;
}

/** {@link ChannelBindingStore} over D1's `channel_bindings` and `channel_binding_events` (migrations/0014_channel_bindings.sql). */
export class D1ChannelBindings implements ChannelBindingStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async load(): Promise<ChannelsConfig> {
		const { results } = await this.#db
			.prepare(
				// Ordered as they were bound, so that the digests post to the channels in a steady order.
				"SELECT platform, channel_id, repo, sentry_org, sentry_project, locale FROM channel_bindings ORDER BY bound_at, rowid",
			)
			.all<BindingRow>();
		return validateChannelsConfig({ channels: results.map(entryOf) });
	}

	async bind(input: {
		channel: ChatChannel;
		repo: RepoName;
		actor: string;
	}): Promise<RepoName | null> {
		const previous = await this.#repoOf(input.channel);
		const at = this.#now();
		const { platform, channelId } = input.channel;
		await this.#db.batch([
			this.#db
				.prepare(
					`INSERT INTO channel_bindings (platform, channel_id, repo, bound_by, bound_at) VALUES (?1, ?2, ?3, ?4, ?5)
					ON CONFLICT (platform, channel_id) DO UPDATE SET repo = excluded.repo, sentry_org = NULL,
						sentry_project = NULL, bound_by = excluded.bound_by, bound_at = excluded.bound_at`,
				)
				.bind(platform, channelId, input.repo, input.actor, at),
			this.#event({ ...input, action: "bind", previous, at }),
		]);
		return previous;
	}

	async unbind(input: {
		channel: ChatChannel;
		actor: string;
	}): Promise<RepoName | null> {
		const previous = await this.#repoOf(input.channel);
		if (previous === null) {
			return null;
		}
		const { platform, channelId } = input.channel;
		await this.#db.batch([
			this.#db
				.prepare(
					"DELETE FROM channel_bindings WHERE platform = ? AND channel_id = ?",
				)
				.bind(platform, channelId),
			this.#event({
				...input,
				action: "unbind",
				repo: null,
				previous,
				at: this.#now(),
			}),
		]);
		return previous;
	}

	async #repoOf(channel: ChatChannel): Promise<RepoName | null> {
		const repo = await this.#db
			.prepare(
				"SELECT repo FROM channel_bindings WHERE platform = ? AND channel_id = ?",
			)
			.bind(channel.platform, channel.channelId)
			.first<string>("repo");
		return repo as RepoName | null;
	}

	#event(input: {
		channel: ChatChannel;
		action: "bind" | "unbind";
		repo: RepoName | null;
		previous: RepoName | null;
		actor: string;
		at: number;
	}): D1PreparedStatement {
		return this.#db
			.prepare(
				"INSERT INTO channel_binding_events (platform, channel_id, action, repo, previous_repo, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			)
			.bind(
				input.channel.platform,
				input.channel.channelId,
				input.action,
				input.repo,
				input.previous,
				input.actor,
				input.at,
			);
	}
}

function entryOf(row: BindingRow): ChannelBindingEntry {
	return {
		platform: row.platform,
		channelId: row.channel_id,
		repo: row.repo,
		...(row.sentry_org === null || row.sentry_project === null
			? {}
			: { sentry: { org: row.sentry_org, project: row.sentry_project } }),
		...(row.locale === null ? {} : { locale: row.locale }),
	};
}

/** Returns the {@link ChannelBindingStore} over the Worker's D1. */
export function channelBindingsFor(env: {
	DB: D1Database;
}): ChannelBindingStore {
	return new D1ChannelBindings(env.DB);
}

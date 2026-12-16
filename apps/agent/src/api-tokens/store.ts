import type { ChatChannel } from "../channels/resolver";
import { parsePlatform } from "../chat/platforms";
import { DEFAULT_LOCALE, type Locale, parseLocale } from "../i18n/locale";
import type { ChatUser, Env, Platform } from "../types";

/** What every API token starts with, so that one found in a log or a repository is told for what it is. */
export const API_TOKEN_PREFIX = "agt_";

const TOKEN_BYTES = 32;

/** An API token as stored, without the token itself, which is never stored. */
export interface ApiToken {
	id: number;
	/** What the admin called it; shown in the channel with each turn it asks for. */
	name: string;
	/** Who issued it; its turns run as them. */
	issuedBy: ChatUser;
	/** The only channel its turns are posted in. */
	channel: ChatChannel;
	/** The language of what is posted for its turns. */
	locale: Locale;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** Unix epoch milliseconds; `null` until it is first used. */
	lastUsedAt: number | null;
	/** Unix epoch milliseconds; `null` while it may be used. */
	revokedAt: number | null;
}

/** A token just issued: the record, and the token to show its issuer once. */
export interface IssuedApiToken {
	token: ApiToken;
	/** The bearer token. Not stored anywhere: show it to the issuer alone and drop it. */
	secret: string;
}

/**
 * The API tokens of the deployment, over D1's `api_tokens` (migrations/0031_api_tokens.sql). Get the Worker's with
 * {@link apiTokensFor}.
 */
export interface ApiTokenStore {
	/**
	 * Issues a token named `name` for `channel`, as `issuedBy`.
	 *
	 * @returns The token, or `null`, with nothing stored, when a token of the platform still in use has that name.
	 */
	issue(input: {
		name: string;
		issuedBy: ChatUser;
		channel: ChatChannel;
		locale: Locale;
	}): Promise<IssuedApiToken | null>;
	/** Returns the tokens of `platform` still in use, oldest first. */
	list(platform: Platform): Promise<ApiToken[]>;
	/**
	 * Revokes the token of `platform` named `name` that is still in use.
	 *
	 * @returns What it was, now revoked, or `null` when no token in use has that name.
	 */
	revoke(platform: Platform, name: string): Promise<ApiToken | null>;
	/**
	 * Finds the token whose bearer token is `secret`.
	 *
	 * @returns The token, revoked or not, or `null` when no token was ever issued as `secret`.
	 */
	authenticate(secret: string): Promise<ApiToken | null>;
	/** Records that token `id` was used now. */
	touch(id: number): Promise<void>;
}

/**
 * Returns a token's name as it is stored and compared: without spaces around it, with runs of spaces as one, and
 * with full-width letters and digits as half-width ones.
 */
export function normalizeTokenName(name: string): string {
	return name.normalize("NFKC").trim().replace(/\s+/g, " ");
}

/** Returns the lowercase hex SHA-256 of `text` as UTF-8. */
export async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Makes a new bearer token: {@link API_TOKEN_PREFIX} and 32 random bytes in base64url. */
export function newApiTokenSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
	const base64 = btoa(String.fromCharCode(...bytes));
	return `${API_TOKEN_PREFIX}${base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

interface TokenRow {
	id: number;
	name: string;
	platform: string;
	issued_by: string;
	channel_id: string;
	locale: string;
	created_at: number;
	last_used_at: number | null;
	revoked_at: number | null;
}

const COLUMNS =
	"id, name, platform, issued_by, channel_id, locale, created_at, last_used_at, revoked_at";

/** {@link ApiTokenStore} over D1. Get the Worker's with {@link apiTokensFor}; construct one directly only in tests. */
export class D1ApiTokenStore implements ApiTokenStore {
	readonly #db: D1Database;
	readonly #now: () => number;
	readonly #newSecret: () => string;

	/**
	 * @param options `now` (Unix epoch milliseconds) defaults to `Date.now`, and `newSecret` to
	 *   {@link newApiTokenSecret}.
	 */
	constructor(options: {
		db: D1Database;
		now?: () => number;
		newSecret?: () => string;
	}) {
		this.#db = options.db;
		this.#now = options.now ?? Date.now;
		this.#newSecret = options.newSecret ?? newApiTokenSecret;
	}

	async issue(input: {
		name: string;
		issuedBy: ChatUser;
		channel: ChatChannel;
		locale: Locale;
	}): Promise<IssuedApiToken | null> {
		const secret = this.#newSecret();
		const row = await this.#db
			.prepare(
				`INSERT INTO api_tokens (name, token_sha256, platform, issued_by, channel_id, locale, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT DO NOTHING
				RETURNING ${COLUMNS}`,
			)
			.bind(
				normalizeTokenName(input.name),
				await sha256Hex(secret),
				input.channel.platform,
				input.issuedBy.userId,
				input.channel.channelId,
				input.locale,
				this.#now(),
			)
			.first<TokenRow>();
		return row === null ? null : { token: toToken(row), secret };
	}

	async list(platform: Platform): Promise<ApiToken[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM api_tokens WHERE platform = ? AND revoked_at IS NULL ORDER BY created_at, id`,
			)
			.bind(platform)
			.all<TokenRow>();
		return results.map(toToken);
	}

	async revoke(platform: Platform, name: string): Promise<ApiToken | null> {
		const row = await this.#db
			.prepare(
				`UPDATE api_tokens SET revoked_at = ?
				WHERE platform = ? AND name = ? AND revoked_at IS NULL
				RETURNING ${COLUMNS}`,
			)
			.bind(this.#now(), platform, normalizeTokenName(name))
			.first<TokenRow>();
		return row === null ? null : toToken(row);
	}

	async authenticate(secret: string): Promise<ApiToken | null> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM api_tokens WHERE token_sha256 = ?`)
			.bind(await sha256Hex(secret))
			.first<TokenRow>();
		return row === null ? null : toToken(row);
	}

	async touch(id: number): Promise<void> {
		await this.#db
			.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?")
			.bind(this.#now(), id)
			.run();
	}
}

/** Returns the {@link ApiTokenStore} over the Worker's D1. */
export function apiTokensFor(env: Pick<Env, "DB">): ApiTokenStore {
	return new D1ApiTokenStore({ db: env.DB });
}

function toToken(row: TokenRow): ApiToken {
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(
			`api token ${row.id} is of unknown platform ${row.platform}`,
		);
	}
	return {
		id: row.id,
		name: row.name,
		issuedBy: { platform, userId: row.issued_by },
		channel: { platform, channelId: row.channel_id },
		locale: parseLocale(row.locale) ?? DEFAULT_LOCALE,
		createdAt: row.created_at,
		lastUsedAt: row.last_used_at,
		revokedAt: row.revoked_at,
	};
}

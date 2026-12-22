import {
	decodeBase64Url,
	encodeBase64Url,
	importTokenKeys,
} from "../google/keys";
import type { PreviewLogin, RepoName } from "../types";

/**
 * A repo's sign-in cannot be read: `PREVIEW_LOGIN_KEY` is unset or was replaced, or the stored row is malformed.
 * The message never quotes the values, so that it can be logged.
 */
export class PreviewLoginsError extends Error {
	override readonly name = "PreviewLoginsError";
}

/** A sign-in asked for with `preview_login`'s `set`, whose values are still to be typed into its modal. */
export interface PreviewLoginDraft {
	id: string;
	repo: RepoName;
	loginPath: string;
	submit: string;
	/** The CSS selectors of the fields, in the order the modal asks their values. */
	selectors: string[];
	/** The host the sign-in may be typed into, as {@link parseLoginHost} returns it. */
	host: string;
}

/**
 * The repos' sign-ins to their preview deployments, kept in D1 (migrations/0016_preview_logins.sql) with the typed
 * values encrypted. Get the deployment's with {@link previewLoginsFor}.
 */
export interface PreviewLoginStore {
	/** Whether `PREVIEW_LOGIN_KEY` is set, without which no sign-in can be saved or read. */
	readonly ready: boolean;
	/**
	 * Finds `repo`'s sign-in, matching the repo without regard to case, as GitHub does.
	 *
	 * @returns The sign-in, or `null` when the repo has none (its previews are shot signed out).
	 * @throws {PreviewLoginsError} If the repo has one that cannot be read.
	 */
	find(repo: RepoName): Promise<PreviewLogin | null>;
	/**
	 * Sets `repo`'s sign-in in place of the one it had.
	 *
	 * @param actor The GitHub login of the person who set it.
	 * @throws {PreviewLoginsError} If `PREVIEW_LOGIN_KEY` is unset.
	 */
	save(repo: RepoName, login: PreviewLogin, actor: string): Promise<void>;
	/** Removes `repo`'s sign-in. @returns `false` if it had none. */
	remove(repo: RepoName): Promise<boolean>;
	/** Lists the repos that have a sign-in, in name order. */
	repos(): Promise<RepoName[]>;
	/** Keeps a draft for its modal, and drops the drafts too old to be used. @returns The draft's ID. */
	createDraft(draft: Omit<PreviewLoginDraft, "id">): Promise<string>;
	/** @returns The draft, or `null` if there is none or it is too old to be used. */
	draft(id: string): Promise<PreviewLoginDraft | null>;
	/** Drops the draft, once its values are saved. */
	dropDraft(id: string): Promise<void>;
}

/**
 * How long a draft can be filled in: as long as the platforms keep a modal's context.
 *
 * @feature preview_login
 */
export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;

const IV_BYTES = 12;
const CIPHERTEXT_VERSION = "v1";

interface LoginRow {
	repo: string;
	login_path: string;
	submit: string;
	fields: string;
	host: string | null;
}

interface DraftRow {
	id: string;
	repo: string;
	login_path: string;
	submit: string;
	selectors: string;
	host: string | null;
	created_at: number;
}

/** {@link PreviewLoginStore} over D1's `preview_logins` and `preview_login_drafts`. */
export class D1PreviewLogins implements PreviewLoginStore {
	readonly #db: D1Database;
	readonly #secret: string;
	readonly #now: () => number;
	#key: Promise<CryptoKey> | null = null;

	/**
	 * @param options `secret` is `PREVIEW_LOGIN_KEY` (32 random bytes in base64), or empty when unset; `now` (Unix
	 *   epoch milliseconds) defaults to `Date.now`.
	 */
	constructor(options: {
		db: D1Database;
		secret?: string;
		now?: () => number;
	}) {
		this.#db = options.db;
		this.#secret = options.secret?.trim() ?? "";
		this.#now = options.now ?? Date.now;
	}

	get ready(): boolean {
		return this.#secret !== "";
	}

	async find(repo: RepoName): Promise<PreviewLogin | null> {
		const row = await this.#db
			.prepare(
				"SELECT repo, login_path, submit, fields, host FROM preview_logins WHERE repo = ?",
			)
			.bind(repo)
			.first<LoginRow>();
		if (row === null) {
			return null;
		}
		const plain = await this.#decrypt(row.repo, row.fields);
		const fields = plain === null ? null : fieldsOf(plain);
		if (fields === null) {
			throw new PreviewLoginsError(
				`the sign-in of ${row.repo} cannot be read; set it again with preview_login (operation set)`,
			);
		}
		return {
			loginPath: row.login_path,
			fields,
			submit: row.submit,
			host: row.host,
		};
	}

	async save(
		repo: RepoName,
		login: PreviewLogin,
		actor: string,
	): Promise<void> {
		const fields = await this.#encrypt(repo, JSON.stringify(login.fields));
		await this.#db
			.prepare(
				`INSERT INTO preview_logins (repo, login_path, submit, fields, host, updated_by, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
				ON CONFLICT (repo) DO UPDATE SET repo = excluded.repo, login_path = excluded.login_path,
					submit = excluded.submit, fields = excluded.fields, host = excluded.host,
					updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
			)
			.bind(
				repo,
				login.loginPath,
				login.submit,
				fields,
				login.host,
				actor,
				this.#now(),
			)
			.run();
	}

	async remove(repo: RepoName): Promise<boolean> {
		const result = await this.#db
			.prepare("DELETE FROM preview_logins WHERE repo = ?")
			.bind(repo)
			.run();
		return result.meta.changes > 0;
	}

	async repos(): Promise<RepoName[]> {
		const { results } = await this.#db
			.prepare("SELECT repo FROM preview_logins ORDER BY repo")
			.all<{ repo: RepoName }>();
		return results.map((row) => row.repo);
	}

	async createDraft(draft: Omit<PreviewLoginDraft, "id">): Promise<string> {
		const id = crypto.randomUUID();
		const at = this.#now();
		await this.#db.batch([
			this.#db
				.prepare("DELETE FROM preview_login_drafts WHERE created_at <= ?")
				.bind(at - DRAFT_LIFETIME_MS),
			this.#db
				.prepare(
					"INSERT INTO preview_login_drafts (id, repo, login_path, submit, selectors, host, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
				)
				.bind(
					id,
					draft.repo,
					draft.loginPath,
					draft.submit,
					JSON.stringify(draft.selectors),
					draft.host,
					at,
				),
		]);
		return id;
	}

	async draft(id: string): Promise<PreviewLoginDraft | null> {
		const row = await this.#db
			.prepare(
				"SELECT id, repo, login_path, submit, selectors, host, created_at FROM preview_login_drafts WHERE id = ?",
			)
			.bind(id)
			.first<DraftRow>();
		if (
			row === null ||
			row.host === null ||
			row.created_at <= this.#now() - DRAFT_LIFETIME_MS
		) {
			return null;
		}
		const selectors: unknown = JSON.parse(row.selectors);
		if (
			!Array.isArray(selectors) ||
			!selectors.every((each) => typeof each === "string")
		) {
			throw new Error(`preview_login_drafts ${id} has no list of selectors`);
		}
		return {
			id: row.id,
			repo: row.repo as RepoName,
			loginPath: row.login_path,
			submit: row.submit,
			selectors,
			host: row.host,
		};
	}

	async dropDraft(id: string): Promise<void> {
		await this.#db
			.prepare("DELETE FROM preview_login_drafts WHERE id = ?")
			.bind(id)
			.run();
	}

	#cryptoKey(): Promise<CryptoKey> {
		if (!this.ready) {
			return Promise.reject(
				new PreviewLoginsError("PREVIEW_LOGIN_KEY is not set"),
			);
		}
		this.#key ??= importTokenKeys(this.#secret, {
			secretName: "PREVIEW_LOGIN_KEY",
			tokenInfo: "omni-stove-agent preview login fields",
			stateInfo: "omni-stove-agent preview login unused",
		}).then((keys) => keys.token);
		return this.#key;
	}

	async #encrypt(repo: string, plain: string): Promise<string> {
		const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
		const ciphertext = await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData: associatedData(repo) },
			await this.#cryptoKey(),
			new TextEncoder().encode(plain),
		);
		return [
			CIPHERTEXT_VERSION,
			encodeBase64Url(iv),
			encodeBase64Url(new Uint8Array(ciphertext)),
		].join(".");
	}

	/** @returns The plain text, or `null` if it was encrypted under another key or for another repo. */
	async #decrypt(repo: string, stored: string): Promise<string | null> {
		const [version, ivPart, ciphertextPart, ...rest] = stored.split(".");
		const iv = decodeBase64Url(ivPart ?? "");
		const ciphertext = decodeBase64Url(ciphertextPart ?? "");
		if (
			version !== CIPHERTEXT_VERSION ||
			rest.length > 0 ||
			iv === null ||
			ciphertext === null
		) {
			return null;
		}
		const key = await this.#cryptoKey();
		try {
			const plain = await crypto.subtle.decrypt(
				{ name: "AES-GCM", iv, additionalData: associatedData(repo) },
				key,
				ciphertext,
			);
			return new TextDecoder().decode(plain);
		} catch {
			return null;
		}
	}
}

/** Returns the {@link D1PreviewLogins} over the Worker's D1, with its `PREVIEW_LOGIN_KEY`. */
export function previewLoginsFor(env: {
	DB: D1Database;
	PREVIEW_LOGIN_KEY?: string;
}): PreviewLoginStore {
	return new D1PreviewLogins({ db: env.DB, secret: env.PREVIEW_LOGIN_KEY });
}

/**
 * Tells whether `path` may be a sign-in page's path: one on the preview's own origin, starting with a single `/`,
 * so that the values are never typed into another host's page.
 */
export function isLoginPath(path: string): boolean {
	return path.startsWith("/") && !path.startsWith("//");
}

// A bare `*.com` would let any host under a top-level domain through, so a suffix needs two labels at least.
const HOST_PATTERN = /^(\*\.)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$/;

/**
 * Reads the host a sign-in may be typed into, as an admin gives it to `preview_login`'s `set`: a host as is
 * (`pr.example.com`), or `*.` and a suffix (`*.example.pages.dev`) for every host under it. No scheme, port or
 * path; case is ignored.
 *
 * @returns The host lowercased, or `null` if it is not one of those forms.
 * @feature preview_login
 */
export function parseLoginHost(input: string): string | null {
	const host = input.trim().toLowerCase();
	return HOST_PATTERN.test(host) ? host : null;
}

/**
 * Tells whether the sign-in for `host` (as {@link parseLoginHost} returns it) may be typed into a page at `url`: it
 * is https on the default port, and its host is `host`, or one under the suffix when `host` starts with `*.`.
 */
export function isLoginHost(host: string, url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== "https:" || parsed.port !== "") {
		return false;
	}
	return host.startsWith("*.")
		? parsed.hostname.endsWith(host.slice(1))
		: parsed.hostname === host;
}

// The repo is bound into the ciphertext, so that values copied to another repo's row do not decrypt there.
function associatedData(repo: string): Uint8Array {
	return new TextEncoder().encode(`preview-login:${repo.toLowerCase()}`);
}

function fieldsOf(plain: string): Record<string, string> | null {
	try {
		const value: unknown = JSON.parse(plain);
		return typeof value === "object" &&
			value !== null &&
			!Array.isArray(value) &&
			Object.values(value).every((each) => typeof each === "string")
			? (value as Record<string, string>)
			: null;
	} catch {
		return null;
	}
}

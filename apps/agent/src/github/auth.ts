import type { Locale } from "../i18n/locale";
import type { RepoName } from "../types";
import { GitHubError, gitHubError, inLocale } from "./errors";
import { type Fetch, sendGitHubRequest } from "./http";

/**
 * Signs a GitHub App JWT (RS256) with WebCrypto, as `GET /repos/{repo}/installation` and
 * `POST /app/installations/{id}/access_tokens` require.
 *
 * @param appId The App ID (`AGENT_GH_APP_ID`).
 * @param key The App's private key, from {@link importAppPrivateKey}.
 * @param nowSeconds Unix epoch seconds. The JWT is backdated 60 s against clock drift and lives 9 minutes,
 *   under GitHub's 10-minute limit.
 * @returns The compact JWT.
 */
export async function createAppJwt(
	appId: string,
	key: CryptoKey,
	nowSeconds: number,
): Promise<string> {
	const encoder = new TextEncoder();
	const header = base64Url(
		encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })),
	);
	const payload = base64Url(
		encoder.encode(
			JSON.stringify({
				iat: nowSeconds - 60,
				exp: nowSeconds + 9 * 60,
				iss: appId,
			}),
		),
	);
	const signature = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		key,
		encoder.encode(`${header}.${payload}`),
	);
	return `${header}.${payload}.${base64Url(new Uint8Array(signature))}`;
}

/**
 * Imports the App's PEM private key for {@link createAppJwt}.
 *
 * Accepts the PKCS#1 key GitHub hands out (`BEGIN RSA PRIVATE KEY`) and PKCS#8 (`BEGIN PRIVATE KEY`).
 * Literal `\n` sequences are read as line breaks, so a key pasted on one line into a secret still works.
 *
 * @throws {Error} If the text is not one of those PEM keys.
 */
export async function importAppPrivateKey(pem: string): Promise<CryptoKey> {
	const match =
		/-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]*?)-----END \1?PRIVATE KEY-----/.exec(
			pem.replace(/\\n/g, "\n"),
		);
	if (match === null) {
		throw new Error(
			"AGENT_GH_APP_PRIVATE_KEY is not a PEM RSA private key (BEGIN RSA PRIVATE KEY or BEGIN PRIVATE KEY)",
		);
	}
	const der = Uint8Array.from(atob(match[2].replace(/\s+/g, "")), (c) =>
		c.charCodeAt(0),
	);
	// WebCrypto imports only PKCS#8, so a PKCS#1 key is wrapped in a PKCS#8 PrivateKeyInfo first.
	const pkcs8 = match[1] === undefined ? der : wrapPkcs1(der);
	return crypto.subtle.importKey(
		"pkcs8",
		pkcs8,
		{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
		false,
		["sign"],
	);
}

/** An installation token and when GitHub stops accepting it. */
interface CachedToken {
	token: string;
	/** Unix epoch milliseconds. */
	expiresAt: number;
}

/**
 * Hands out installation tokens of the agent App, reusing each one until shortly before it expires.
 *
 * Keep one instance per isolate (see `gitHubClientFor`) so that tokens survive across requests. The
 * installation of each repo owner and its token are cached; concurrent callers share one in-flight request.
 */
export class InstallationTokens {
	/** A token is replaced this long before GitHub's `expires_at`, so that a request started with it still lands in time. */
	static readonly REFRESH_MARGIN_MS = 5 * 60 * 1000;

	readonly #appId: string;
	readonly #privateKey: string;
	readonly #fetch: Fetch;
	readonly #apiUrl: string;
	readonly #now: () => number;
	#key: Promise<CryptoKey> | undefined;
	readonly #installations = new Map<string, Promise<number>>();
	readonly #tokens = new Map<number, Promise<CachedToken>>();

	/**
	 * @param options `now` returns Unix epoch milliseconds.
	 */
	constructor(options: {
		appId: string;
		privateKey: string;
		fetch: Fetch;
		apiUrl: string;
		now: () => number;
	}) {
		this.#appId = options.appId;
		this.#privateKey = options.privateKey;
		this.#fetch = options.fetch;
		this.#apiUrl = options.apiUrl;
		this.#now = options.now;
	}

	/**
	 * Returns a token that can act on `repo`.
	 *
	 * @param locale The language of the reason of a failure.
	 * @throws {GitHubError} If the App is not installed on the repo or GitHub refuses the token.
	 */
	async tokenFor(repo: RepoName, locale: Locale): Promise<string> {
		try {
			return await this.#tokenFor(repo, locale);
		} catch (error) {
			// The request may have been started by a caller of another language and shared with this one.
			throw inLocale(error, locale);
		}
	}

	async #tokenFor(repo: RepoName, locale: Locale): Promise<string> {
		const installation = await this.#installationFor(repo, locale);
		const cached = this.#tokens.get(installation);
		if (cached !== undefined) {
			// A failed request is dropped from the cache as it fails, so its error goes to the callers that shared
			// it and the next call asks again, instead of every waiting caller sending its own retry.
			const token = await cached;
			if (
				token.expiresAt - InstallationTokens.REFRESH_MARGIN_MS >
				this.#now()
			) {
				return token.token;
			}
			// Another caller may already have replaced the expired entry while this one was waiting.
			if (this.#tokens.get(installation) !== cached) {
				return this.#tokenFor(repo, locale);
			}
		}
		const fresh = this.#createToken(installation, locale);
		this.#tokens.set(installation, fresh);
		fresh.catch((error) => {
			if (this.#tokens.get(installation) === fresh) {
				this.#tokens.delete(installation);
			}
			// A reinstalled App gets a new installation ID, so a 401/404 here may mean the cached ID is stale.
			if (
				error instanceof GitHubError &&
				(error.status === 401 || error.status === 404)
			) {
				this.#installations.delete(ownerKey(repo));
			}
		});
		return (await fresh).token;
	}

	/**
	 * Drops `token` from the cache if it is still the one cached for `repo`'s installation, so the next
	 * {@link tokenFor} asks GitHub for a new one. Call it when GitHub answers 401 to a request made with the
	 * token (it was revoked).
	 */
	async invalidate(repo: RepoName, token: string): Promise<void> {
		const installation = await this.#installations
			.get(ownerKey(repo))
			?.catch(() => undefined);
		if (installation === undefined) {
			return;
		}
		const cached = this.#tokens.get(installation);
		const current = await cached?.catch(() => undefined);
		if (current?.token === token && this.#tokens.get(installation) === cached) {
			this.#tokens.delete(installation);
		}
	}

	/**
	 * Returns a JWT of the App itself, for the endpoints that act as the App rather than an installation
	 * (`GET /app`). It lives 9 minutes; ask again rather than keeping it.
	 *
	 * @param locale The language of the reason of a failure.
	 * @throws {GitHubError} If `AGENT_GH_APP_PRIVATE_KEY` is not a usable key.
	 */
	appJwt(locale: Locale): Promise<string> {
		return this.#jwt(locale);
	}

	#installationFor(repo: RepoName, locale: Locale): Promise<number> {
		const key = ownerKey(repo);
		const cached = this.#installations.get(key);
		if (cached !== undefined) {
			return cached;
		}
		const lookup = (async () => {
			const response = await sendGitHubRequest(this.#fetch, {
				apiUrl: this.#apiUrl,
				operation: (words) => words.checkInstallation(repo),
				locale,
				method: "GET",
				path: `/repos/${repoPath(repo)}/installation`,
				authorization: `Bearer ${await this.#jwt(locale)}`,
			});
			const { id } = (await response.json()) as { id: number };
			return id;
		})();
		this.#installations.set(key, lookup);
		lookup.catch(() => {
			if (this.#installations.get(key) === lookup) {
				this.#installations.delete(key);
			}
		});
		return lookup;
	}

	async #createToken(
		installation: number,
		locale: Locale,
	): Promise<CachedToken> {
		const response = await sendGitHubRequest(this.#fetch, {
			apiUrl: this.#apiUrl,
			operation: (words) => words.createToken,
			locale,
			method: "POST",
			path: `/app/installations/${installation}/access_tokens`,
			authorization: `Bearer ${await this.#jwt(locale)}`,
		});
		const body = (await response.json()) as {
			token: string;
			expires_at: string;
		};
		const expiresAt = Date.parse(body.expires_at);
		if (typeof body.token !== "string" || Number.isNaN(expiresAt)) {
			throw gitHubError(
				{
					operation: (words) => words.createToken,
					reason: (words, operation) =>
						words.failed(operation, words.unexpectedTokenAnswer),
					status: response.status,
					message: `POST /app/installations/${installation}/access_tokens returned no token or expires_at`,
				},
				locale,
			);
		}
		return { token: body.token, expiresAt };
	}

	async #jwt(locale: Locale): Promise<string> {
		if (this.#key === undefined) {
			this.#key = importAppPrivateKey(this.#privateKey);
			this.#key.catch(() => {
				this.#key = undefined;
			});
		}
		let key: CryptoKey;
		try {
			key = await this.#key;
		} catch (cause) {
			throw gitHubError(
				{
					operation: (words) => words.authenticate,
					reason: (words, operation) =>
						words.failed(operation, words.unreadableKey),
					status: null,
					message: cause instanceof Error ? cause.message : String(cause),
					cause,
				},
				locale,
			);
		}
		return createAppJwt(this.#appId, key, Math.floor(this.#now() / 1000));
	}
}

/** Formats `owner/name` for a URL path, escaping each part. */
export function repoPath(repo: RepoName): string {
	const [owner, name] = repo.split("/");
	return `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

// GitHub logins are case-insensitive, and an App has one installation per account.
function ownerKey(repo: RepoName): string {
	return repo.split("/")[0].toLowerCase();
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

const RSA_ALGORITHM_IDENTIFIER = Uint8Array.of(
	// SEQUENCE { OID 1.2.840.113549.1.1.1 (rsaEncryption), NULL }
	0x30,
	0x0d,
	0x06,
	0x09,
	0x2a,
	0x86,
	0x48,
	0x86,
	0xf7,
	0x0d,
	0x01,
	0x01,
	0x01,
	0x05,
	0x00,
);

function wrapPkcs1(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
	return derElement(
		0x30,
		concat(
			Uint8Array.of(0x02, 0x01, 0x00),
			RSA_ALGORITHM_IDENTIFIER,
			derElement(0x04, pkcs1),
		),
	);
}

function derElement(tag: number, content: Uint8Array): Uint8Array<ArrayBuffer> {
	const length: number[] = [];
	if (content.length < 0x80) {
		length.push(content.length);
	} else {
		for (let rest = content.length; rest > 0; rest >>= 8) {
			length.unshift(rest & 0xff);
		}
		length.unshift(0x80 | length.length);
	}
	return concat(Uint8Array.of(tag, ...length), content);
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const result = new Uint8Array(
		parts.reduce((total, part) => total + part.length, 0),
	);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

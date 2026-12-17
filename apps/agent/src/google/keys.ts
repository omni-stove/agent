import { DEFAULT_LOCALE, type Locale, parseLocale } from "../i18n/locale";
import type { ChatUser, Env, Platform } from "../types";
import { parsePlatform } from "../users/registry";

/** How long a link from `googleConnectUrl` and the OAuth flow it starts stay usable. */
export const STATE_LIFETIME_MS = 10 * 60 * 1000;

const KEY_BYTES = 32;
const IV_BYTES = 12;
const CIPHERTEXT_VERSION = "v1";

/** The Google OAuth client and the key of the stored tokens, from the Worker's secrets. */
export interface GoogleConfig {
	clientId: string;
	clientSecret: string;
	/** `GOOGLE_TOKEN_KEY`: 32 bytes in base64. */
	tokenKey: string;
}

/**
 * Returns the Google secrets of `env`, or `null` if any of `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`
 * and `GOOGLE_TOKEN_KEY` is unset or blank, in which case users cannot link Google accounts.
 */
export function googleConfig(env: Env): GoogleConfig | null {
	const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? "";
	const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? "";
	const tokenKey = env.GOOGLE_TOKEN_KEY?.trim() ?? "";
	if (clientId === "" || clientSecret === "" || tokenKey === "") {
		return null;
	}
	return { clientId, clientSecret, tokenKey };
}

/** The keys derived from `GOOGLE_TOKEN_KEY`, one per use. Get them with {@link importGoogleKeys}. */
export interface GoogleKeys {
	/** AES-GCM-256 for the refresh tokens in `google_links`. */
	readonly token: CryptoKey;
	/** HMAC-SHA256 for the OAuth `state`. */
	readonly state: CryptoKey;
}

/**
 * Derives {@link GoogleKeys} from `GOOGLE_TOKEN_KEY` with HKDF-SHA256.
 *
 * @throws If `secret` is not base64 of exactly 32 bytes.
 */
export function importGoogleKeys(secret: string): Promise<GoogleKeys> {
	return importTokenKeys(secret, {
		secretName: "GOOGLE_TOKEN_KEY",
		tokenInfo: "omni-stove-agent google refresh token",
		stateInfo: "omni-stove-agent google oauth state",
	});
}

/**
 * Derives a token key (AES-GCM-256) and a state key (HMAC-SHA256) from one secret of 32 random bytes in base64
 * with HKDF-SHA256. Each linked service passes its own `tokenInfo` and `stateInfo`, so that keys of one service
 * never open or verify another's tokens or states even if the same secret were configured for both.
 *
 * @param purpose `secretName` names the secret in the error; the infos are the HKDF `info` of each key.
 * @throws If `secret` is not base64 of exactly 32 bytes.
 */
export async function importTokenKeys(
	secret: string,
	purpose: { secretName: string; tokenInfo: string; stateInfo: string },
): Promise<GoogleKeys> {
	const raw = decodeBase64(secret.trim());
	if (raw === null || raw.byteLength !== KEY_BYTES) {
		throw new Error(
			`${purpose.secretName} must be ${KEY_BYTES} random bytes in base64 (openssl rand -base64 32)`,
		);
	}
	const master = await crypto.subtle.importKey("raw", raw, "HKDF", false, [
		"deriveKey",
	]);
	// One secret is configured, but AES-GCM and HMAC must not share a key, so each gets its own derived one.
	const derive = (
		info: string,
		algorithm: SubtleCryptoImportKeyAlgorithm,
		usages: string[],
	) =>
		crypto.subtle.deriveKey(
			{
				name: "HKDF",
				hash: "SHA-256",
				salt: new Uint8Array(0),
				info: new TextEncoder().encode(info),
			},
			master,
			algorithm,
			false,
			usages,
		);
	const [token, state] = await Promise.all([
		derive(purpose.tokenInfo, { name: "AES-GCM", length: 256 }, [
			"encrypt",
			"decrypt",
		]),
		derive(purpose.stateInfo, { name: "HMAC", hash: "SHA-256", length: 256 }, [
			"sign",
			"verify",
		]),
	]);
	return { token, state };
}

/**
 * Encrypts a token for `user`'s row of `google_links`, `freee_links` or `microsoft_links`: a refresh token, or freee's
 * or Microsoft's access token.
 *
 * @returns `v1.<iv>.<ciphertext>` in base64url. The user is bound in as associated data, so the ciphertext cannot
 *   be moved to another user's row.
 */
export async function encryptRefreshToken(
	keys: GoogleKeys,
	user: ChatUser,
	refreshToken: string,
): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: associatedData(user) },
		keys.token,
		new TextEncoder().encode(refreshToken),
	);
	return [
		CIPHERTEXT_VERSION,
		encodeBase64Url(iv),
		encodeBase64Url(new Uint8Array(ciphertext)),
	].join(".");
}

/**
 * Decrypts what {@link encryptRefreshToken} stored for `user`.
 *
 * @returns The token, or `null` if it cannot be decrypted (it was encrypted under a replaced `GOOGLE_TOKEN_KEY`,
 *   `FREEE_TOKEN_KEY` or `MICROSOFT_TOKEN_KEY`, for another user, or is malformed).
 */
export async function decryptRefreshToken(
	keys: GoogleKeys,
	user: ChatUser,
	stored: string,
): Promise<string | null> {
	const [version, ivPart, ciphertextPart, ...rest] = stored.split(".");
	const iv = decodeBase64Url(ivPart ?? "");
	const ciphertext = decodeBase64Url(ciphertextPart ?? "");
	if (
		version !== CIPHERTEXT_VERSION ||
		rest.length > 0 ||
		iv === null ||
		iv.byteLength !== IV_BYTES ||
		ciphertext === null
	) {
		return null;
	}
	try {
		const plain = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv, additionalData: associatedData(user) },
			keys.token,
			ciphertext,
		);
		return new TextDecoder().decode(plain);
	} catch {
		return null;
	}
}

function associatedData(user: ChatUser): Uint8Array {
	return new TextEncoder().encode(JSON.stringify([user.platform, user.userId]));
}

/**
 * Who is linking an account (Google or freee), until when (Unix epoch milliseconds) the flow may finish, and the
 * language of the thread the link was sent to, which the callback's page is written in.
 */
export interface OAuthState {
	platform: Platform;
	userId: string;
	exp: number;
	/** {@link DEFAULT_LOCALE} for a state signed before states carried it. */
	locale: Locale;
	/**
	 * The ID of the link in `connect_links` the flow was started from (see `issueConnectLink`); absent from a state
	 * signed before links had one.
	 */
	link?: string;
}

/** What {@link verifyState} found: the state, or why it is refused. */
export type VerifiedState =
	| { ok: true; state: OAuthState }
	| { ok: false; reason: "invalid" | "expired" };

/**
 * Returns the OAuth `state` for `user`, valid for {@link STATE_LIFETIME_MS} from `now`, as `<payload>.<HMAC>`.
 *
 * @param locale The language of the thread the link goes to, carried to the callback's page.
 * @param link The ID of the link in `connect_links` the state belongs to.
 */
export async function signState(
	keys: GoogleKeys,
	user: ChatUser,
	now: number,
	locale: Locale,
	link?: string,
): Promise<string> {
	const state: OAuthState = {
		platform: user.platform,
		userId: user.userId,
		exp: now + STATE_LIFETIME_MS,
		locale,
		...(link === undefined ? {} : { link }),
	};
	const payload = encodeBase64Url(
		new TextEncoder().encode(JSON.stringify(state)),
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		keys.state,
		new TextEncoder().encode(payload),
	);
	return `${payload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

/**
 * Checks a `state` made by {@link signState}.
 *
 * @returns The state, or `invalid` (malformed or not signed with this key) or `expired` (past its `exp` at `now`).
 */
export async function verifyState(
	keys: GoogleKeys,
	value: string,
	now: number,
): Promise<VerifiedState> {
	const [payload, signaturePart, ...rest] = value.split(".");
	const signature = decodeBase64Url(signaturePart ?? "");
	if (!payload || rest.length > 0 || signature === null) {
		return { ok: false, reason: "invalid" };
	}
	// crypto.subtle.verify compares in constant time; comparing the encoded signatures would not.
	const verified = await crypto.subtle.verify(
		"HMAC",
		keys.state,
		signature,
		new TextEncoder().encode(payload),
	);
	if (!verified) {
		return { ok: false, reason: "invalid" };
	}
	const state = parseState(decodeBase64Url(payload));
	if (state === null) {
		return { ok: false, reason: "invalid" };
	}
	return state.exp <= now
		? { ok: false, reason: "expired" }
		: { ok: true, state };
}

function parseState(bytes: Uint8Array | null): OAuthState | null {
	if (bytes === null) {
		return null;
	}
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const { platform, userId, exp, locale, link } = value as Record<
		string,
		unknown
	>;
	const parsedPlatform =
		typeof platform === "string" ? parsePlatform(platform) : null;
	if (
		parsedPlatform === null ||
		typeof userId !== "string" ||
		userId === "" ||
		typeof exp !== "number" ||
		!Number.isFinite(exp) ||
		(link !== undefined && (typeof link !== "string" || link === ""))
	) {
		return null;
	}
	return {
		platform: parsedPlatform,
		userId,
		exp,
		locale: parseLocale(locale) ?? DEFAULT_LOCALE,
		...(link === undefined ? {} : { link }),
	};
}

/** Encodes bytes as base64url without padding, as used in JWTs and PKCE. */
export function encodeBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/** Decodes base64url with or without padding; `null` if `value` is not base64url. */
export function decodeBase64Url(value: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) {
		return null;
	}
	return decodeBase64(value.replaceAll("-", "+").replaceAll("_", "/"));
}

function decodeBase64(value: string): Uint8Array | null {
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
		return null;
	}
	const padded = value.replace(/=+$/, "");
	if (padded.length % 4 === 1) {
		return null;
	}
	try {
		const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		return null;
	}
}

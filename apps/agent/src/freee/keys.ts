import { type GoogleKeys, importTokenKeys } from "../google/keys";
import type { Env } from "../types";

/** The freee app and the key of the stored tokens, from the Worker's secrets. */
export interface FreeeConfig {
	clientId: string;
	clientSecret: string;
	/** `FREEE_TOKEN_KEY`: 32 bytes in base64. */
	tokenKey: string;
}

/**
 * The keys derived from `FREEE_TOKEN_KEY`: `token` (AES-GCM) for the tokens in `freee_links`, `state` (HMAC) for
 * the OAuth `state`. The same shape as Google's, so the encryption and state helpers of `../google/keys` take
 * them.
 */
export type FreeeKeys = GoogleKeys;

/**
 * Returns the freee secrets of `env`, or `null` if any of `FREEE_OAUTH_CLIENT_ID`, `FREEE_OAUTH_CLIENT_SECRET`
 * and `FREEE_TOKEN_KEY` is unset or blank, in which case users cannot link freee accounts.
 */
export function freeeConfig(env: Env): FreeeConfig | null {
	const clientId = env.FREEE_OAUTH_CLIENT_ID?.trim() ?? "";
	const clientSecret = env.FREEE_OAUTH_CLIENT_SECRET?.trim() ?? "";
	const tokenKey = env.FREEE_TOKEN_KEY?.trim() ?? "";
	if (clientId === "" || clientSecret === "" || tokenKey === "") {
		return null;
	}
	return { clientId, clientSecret, tokenKey };
}

/**
 * Derives {@link FreeeKeys} from `FREEE_TOKEN_KEY` with HKDF-SHA256.
 *
 * @throws If `secret` is not base64 of exactly 32 bytes.
 */
export function importFreeeKeys(secret: string): Promise<FreeeKeys> {
	return importTokenKeys(secret, {
		secretName: "FREEE_TOKEN_KEY",
		tokenInfo: "omni-stove-agent freee token",
		stateInfo: "omni-stove-agent freee oauth state",
	});
}

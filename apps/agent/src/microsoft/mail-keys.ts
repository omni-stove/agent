import { type GoogleKeys, importTokenKeys } from "../google/keys";
import type { Env } from "../types";

/** The Entra app users link their Outlook mailbox with, and the key of the stored tokens, from the Worker's secrets. */
export interface MicrosoftMailConfig {
	clientId: string;
	clientSecret: string;
	/** `MICROSOFT_TOKEN_KEY`: 32 bytes in base64. */
	tokenKey: string;
}

/**
 * The keys derived from `MICROSOFT_TOKEN_KEY`: `token` (AES-GCM) for the tokens in `microsoft_links`, `state` (HMAC)
 * for the OAuth `state`. The same shape as Google's, so the encryption and state helpers of `../google/keys` take
 * them.
 */
export type MicrosoftKeys = GoogleKeys;

/**
 * Returns the Microsoft mail secrets of `env`, or `null` if any of `MICROSOFT_MAIL_CLIENT_ID`,
 * `MICROSOFT_MAIL_CLIENT_SECRET` and `MICROSOFT_TOKEN_KEY` is unset or blank, in which case users cannot link an
 * Outlook mailbox.
 */
export function microsoftMailConfig(env: Env): MicrosoftMailConfig | null {
	const clientId = env.MICROSOFT_MAIL_CLIENT_ID?.trim() ?? "";
	const clientSecret = env.MICROSOFT_MAIL_CLIENT_SECRET?.trim() ?? "";
	const tokenKey = env.MICROSOFT_TOKEN_KEY?.trim() ?? "";
	if (clientId === "" || clientSecret === "" || tokenKey === "") {
		return null;
	}
	return { clientId, clientSecret, tokenKey };
}

/**
 * Derives {@link MicrosoftKeys} from `MICROSOFT_TOKEN_KEY` with HKDF-SHA256.
 *
 * @throws If `secret` is not base64 of exactly 32 bytes.
 */
export function importMicrosoftKeys(secret: string): Promise<MicrosoftKeys> {
	return importTokenKeys(secret, {
		secretName: "MICROSOFT_TOKEN_KEY",
		tokenInfo: "omni-stove-agent microsoft token",
		stateInfo: "omni-stove-agent microsoft oauth state",
	});
}

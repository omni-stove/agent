const SIGNATURE = /^[0-9a-f]{128}$/i;
const PUBLIC_KEY = /^[0-9a-f]{64}$/i;
const TIMESTAMP = /^[0-9]{1,12}$/;
// Discord does not state a window, but sends the timestamp so that one can be kept; Slack's five minutes is used, so
// that a captured interaction cannot be replayed later.
const MAX_SKEW_SECONDS = 5 * 60;

/**
 * The header the Chat SDK's Discord adapter reads the bot token from on an event its Gateway listener forwarded
 * (src/agents/discord-gateway.ts sends the same).
 */
export const GATEWAY_TOKEN_HEADER = "x-discord-gateway-token";

/**
 * Verifies a Discord interaction's signature (`X-Signature-Ed25519`: hex Ed25519 over
 * `<X-Signature-Timestamp><raw body>`, by the application's key), and that the timestamp is within five minutes of
 * `now`.
 *
 * @param input `publicKey` is the application's public key in hex (`DISCORD_PUBLIC_KEY`); `timestamp` / `signature`
 *   the header values as received (`undefined` if absent); `body` the raw bytes as sent; `now` Unix epoch
 *   milliseconds, defaulting to `Date.now`.
 * @returns Whether the request comes from Discord. A malformed key never verifies.
 */
export async function verifyDiscordSignature(input: {
	publicKey: string;
	timestamp: string | undefined;
	signature: string | undefined;
	body: Uint8Array;
	now?: () => number;
}): Promise<boolean> {
	const publicKey = input.publicKey.trim();
	const timestamp = input.timestamp?.trim() ?? "";
	const signature = input.signature?.trim() ?? "";
	if (
		!PUBLIC_KEY.test(publicKey) ||
		!TIMESTAMP.test(timestamp) ||
		!SIGNATURE.test(signature)
	) {
		return false;
	}
	const nowSeconds = Math.floor((input.now ?? Date.now)() / 1000);
	if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) {
		return false;
	}
	const prefix = new TextEncoder().encode(timestamp);
	const signed = new Uint8Array(prefix.length + input.body.length);
	signed.set(prefix);
	signed.set(input.body, prefix.length);
	try {
		const key = await crypto.subtle.importKey(
			"raw",
			hexBytes(publicKey),
			{ name: "Ed25519" },
			false,
			["verify"],
		);
		return await crypto.subtle.verify(
			{ name: "Ed25519" },
			key,
			hexBytes(signature),
			signed,
		);
	} catch (error) {
		// A key of the right length that is not a point on the curve is refused by importKey.
		console.error("the Discord public key could not be used", error);
		return false;
	}
}

/**
 * Checks the bot token an event forwarded from the Gateway carries in {@link GATEWAY_TOKEN_HEADER} against the bot's
 * own, in constant time.
 *
 * @returns Whether they are the same. An empty token on either side never matches.
 */
export async function verifyGatewayToken(
	received: string | undefined,
	botToken: string,
): Promise<boolean> {
	if (received === undefined || received === "" || botToken === "") {
		return false;
	}
	const encoder = new TextEncoder();
	// Hashing first gives both sides the same length, so that the comparison does not reveal the token's length.
	const [left, right] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(received)),
		crypto.subtle.digest("SHA-256", encoder.encode(botToken)),
	]);
	const a = new Uint8Array(left);
	const b = new Uint8Array(right);
	let difference = 0;
	for (let index = 0; index < a.length; index++) {
		difference |= a[index] ^ b[index];
	}
	return difference === 0;
}

function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(hex.length / 2);
	for (let index = 0; index < bytes.length; index++) {
		bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
	}
	return bytes;
}

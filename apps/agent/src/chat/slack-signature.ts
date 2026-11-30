const SIGNATURE = /^v0=([0-9a-f]{64})$/i;
const TIMESTAMP = /^[0-9]{1,12}$/;
// Slack's own guidance: refuse requests more than five minutes off, so a captured request cannot be replayed later.
const MAX_SKEW_SECONDS = 5 * 60;

/**
 * Verifies a Slack request's signature (`X-Slack-Signature: v0=<hex HMAC-SHA256>` over
 * `v0:<X-Slack-Request-Timestamp>:<raw body>`, keyed with the app's signing secret), and that the timestamp is
 * within five minutes of `now`.
 *
 * @param input `timestamp` / `signature` are the header values as received (`undefined` if absent); `body` the
 *   raw bytes as sent; `now` Unix epoch milliseconds, defaulting to `Date.now`.
 * @returns Whether the request comes from Slack. An empty `secret` never verifies.
 */
export async function verifySlackSignature(input: {
	secret: string;
	timestamp: string | undefined;
	signature: string | undefined;
	body: Uint8Array;
	now?: () => number;
}): Promise<boolean> {
	if (input.secret === "") {
		return false;
	}
	const timestamp = input.timestamp?.trim() ?? "";
	const signature = SIGNATURE.exec(input.signature?.trim() ?? "");
	if (!TIMESTAMP.test(timestamp) || signature === null) {
		return false;
	}
	const nowSeconds = Math.floor((input.now ?? Date.now)() / 1000);
	if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) {
		return false;
	}
	const encoder = new TextEncoder();
	const prefix = encoder.encode(`v0:${timestamp}:`);
	const signed = new Uint8Array(prefix.length + input.body.length);
	signed.set(prefix);
	signed.set(input.body, prefix.length);
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(input.secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const hex = signature[1];
	const expected = new Uint8Array(hex.length / 2);
	for (let index = 0; index < expected.length; index++) {
		expected[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
	}
	// crypto.subtle.verify compares in constant time, unlike comparing hex strings.
	return crypto.subtle.verify("HMAC", key, expected, signed);
}

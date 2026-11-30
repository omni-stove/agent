const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;

/** What {@link readSignedJson} read: the parsed body, or how to refuse the request. */
export type SignedJson =
	| { ok: true; value: unknown }
	| { ok: false; status: 400 | 401; error: string };

/**
 * Verifies a webhook signature of the form `sha256=<hex HMAC-SHA256 of the raw body>`. The workflows key it with
 * `AGENT_WEBHOOK_SECRET` (the planner as `X-Planner-Signature`, the post-json action as `X-Signature-256`, the
 * old notifications as `X-Agent-Signature`); GitHub keys the agent App's webhook with `GITHUB_WEBHOOK_SECRET`
 * (`X-Hub-Signature-256`).
 *
 * Call it before parsing the body, with the bytes as received: the HMAC covers them, not a re-serialization.
 *
 * @param input `secret` the key; `signature` the header value as received (`undefined` if absent); `body` the
 *   raw body.
 * @returns Whether the signature is well-formed and matches. An empty `secret` never verifies, because HMAC
 *   accepts an empty key and anyone could then sign with it.
 */
export async function verifyWebhookSignature(input: {
	secret: string;
	signature: string | undefined;
	body: Uint8Array;
}): Promise<boolean> {
	if (input.secret === "") {
		return false;
	}
	const signature = SIGNATURE.exec(input.signature?.trim() ?? "");
	if (signature === null) {
		return false;
	}
	const hex = signature[1];
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(input.secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const expected = new Uint8Array(hex.length / 2);
	for (let index = 0; index < expected.length; index++) {
		expected[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
	}
	// crypto.subtle.verify compares in constant time; comparing hex strings would not.
	return crypto.subtle.verify("HMAC", key, expected, input.body);
}

/**
 * Reads a signed webhook's body: verifies the signature in `header` with {@link verifyWebhookSignature}, then
 * parses the body as UTF-8 JSON. Shared by every signed webhook, so that they answer the failures alike.
 *
 * @param input `request` the incoming request, whose body is consumed; `secret` the key of `header`;
 *   `header` the signature header's name.
 * @returns The parsed body, or the status (401 for a missing or wrong signature, 400 for a body that is not
 *   JSON) and message to answer with.
 */
export async function readSignedJson(input: {
	request: Request;
	secret: string;
	header: string;
}): Promise<SignedJson> {
	// The signature covers the bytes as sent, so the body is read raw and only parsed once it is verified.
	const body = new Uint8Array(await input.request.arrayBuffer());
	const verified = await verifyWebhookSignature({
		secret: input.secret,
		signature: input.request.headers.get(input.header) ?? undefined,
		body,
	});
	if (!verified) {
		return {
			ok: false,
			status: 401,
			error: `missing or invalid ${input.header}`,
		};
	}
	try {
		const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
		return { ok: true, value: JSON.parse(decoder.decode(body)) };
	} catch {
		return { ok: false, status: 400, error: "the body is not UTF-8 JSON" };
	}
}

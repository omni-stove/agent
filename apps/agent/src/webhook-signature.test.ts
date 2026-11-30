import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "./webhook-signature";

const SECRET = "webhook-secret";
const BODY = '{"repo":"omni-stove/agent","issue":3}';

function sign(body: string, secret = SECRET) {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function verify(signature: string | undefined, secret = SECRET, body = BODY) {
	return verifyWebhookSignature({
		secret,
		signature,
		body: new TextEncoder().encode(body),
	});
}

describe("verifyWebhookSignature", () => {
	it("本文と鍵の HMAC-SHA256 なら通す", async () => {
		expect(await verify(sign(BODY))).toBe(true);
	});

	it("16進の大文字と前後の空白は許す", async () => {
		const hex = sign(BODY).slice("sha256=".length).toUpperCase();
		expect(await verify(` sha256=${hex} `)).toBe(true);
	});

	it("日本語を含む本文もバイト列のまま検証する", async () => {
		const body = '{"reason":"画面を置き換えるか"}';
		expect(await verify(sign(body), SECRET, body)).toBe(true);
	});

	it.each([
		["署名が無い", undefined],
		["鍵が違う", sign(BODY, "other-secret")],
		["本文が違う", sign(`${BODY} `)],
		["sha256= が無い", sign(BODY).slice("sha256=".length)],
		["別のアルゴリズム", sign(BODY).replace("sha256=", "sha1=")],
		["16進でない", `sha256=${"z".repeat(64)}`],
		["長さが違う", sign(BODY).slice(0, -2)],
		["空", ""],
	])("%s なら通さない", async (_, signature) => {
		expect(await verify(signature)).toBe(false);
	});

	it("鍵が空なら、空の鍵で作った署名も通さない", async () => {
		expect(await verify(sign(BODY, ""), "")).toBe(false);
	});
});

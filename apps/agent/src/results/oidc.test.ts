import { describe, expect, it } from "vitest";
import {
	bearerToken,
	CachedJwks,
	GITHUB_ACTIONS_JWKS_URL,
	verifyActionsToken,
} from "./oidc";
import {
	actionsToken,
	keySet,
	localKeys,
	signingKey,
} from "./oidc.test-helper";

const AUD = "https://agent.example.com/webhooks/results";
const key = signingKey("key-1");

function verify(token: string, keys = localKeys(key)) {
	return verifyActionsToken({ token, audience: AUD, keys });
}

describe("verifyActionsToken", () => {
	it("GitHub の鍵で署名された omni-stove の run のトークンから、repo と run を読む", async () => {
		const token = actionsToken(key, {
			aud: AUD,
			repository: "omni-stove/agent",
			runId: "123",
			runAttempt: "2",
		});
		expect(await verify(token)).toEqual({
			ok: true,
			claims: { repository: "omni-stove/agent", runId: "123", runAttempt: 2 },
		});
	});

	it("aud が配列でも受け口の URL を含めば通す", async () => {
		const token = actionsToken(key, {
			aud: AUD,
			claims: { aud: ["https://other.example.com", AUD] },
		});
		expect((await verify(token)).ok).toBe(true);
	});

	const now = Math.floor(Date.now() / 1000);
	const unsigned = () => {
		const token = actionsToken(key, { aud: AUD, header: { alg: "none" } });
		return `${token.split(".").slice(0, 2).join(".")}.`;
	};
	it.each<[string, () => string]>([
		[
			"別の鍵で署名した",
			() => actionsToken(signingKey("key-1"), { aud: AUD }),
		],
		[
			"知らない kid の",
			() => actionsToken(signingKey("key-9"), { aud: AUD }),
		],
		["alg が none の", unsigned],
		[
			"alg を HS256 にした",
			() => actionsToken(key, { aud: AUD, header: { alg: "HS256" } }),
		],
		[
			"iss が違う",
			() =>
				actionsToken(key, {
					aud: AUD,
					claims: { iss: "https://example.com" },
				}),
		],
		[
			"aud が別の URL の",
			() => actionsToken(key, { aud: "https://agent.example.com/webhooks/x" }),
		],
		[
			"aud の無い",
			() => actionsToken(key, { aud: AUD, claims: { aud: undefined } }),
		],
		[
			"repository_owner が omni-stove でない",
			() => actionsToken(key, { aud: AUD, repository: "someone/agent" }),
		],
		[
			"期限の切れた",
			() =>
				actionsToken(key, {
					aud: AUD,
					claims: { iat: now - 600, nbf: now - 600, exp: now - 1 },
				}),
		],
		[
			"exp の無い",
			() => actionsToken(key, { aud: AUD, claims: { exp: undefined } }),
		],
		[
			"まだ有効でない",
			() => actionsToken(key, { aud: AUD, claims: { nbf: now + 600 } }),
		],
		[
			"run_id の無い",
			() => actionsToken(key, { aud: AUD, claims: { run_id: undefined } }),
		],
		["JWT でない", () => "not-a-jwt"],
	])("%sトークンは通さない", async (_, token) => {
		expect((await verify(token())).ok).toBe(false);
	});

	it("署名した後に中身を書き換えたトークンは通さない", async () => {
		const [header, , signature] = actionsToken(key, { aud: AUD }).split(".");
		const forged = actionsToken(key, {
			aud: AUD,
			repository: "omni-stove/other",
		}).split(".")[1];
		expect((await verify(`${header}.${forged}.${signature}`)).ok).toBe(false);
	});
});

describe("CachedJwks", () => {
	function counting(...sets: ReturnType<typeof keySet>[]) {
		let fetches = 0;
		let clock = 0;
		const keys = new CachedJwks(
			async () => {
				const set = sets[Math.min(fetches, sets.length - 1)];
				fetches += 1;
				return set;
			},
			{ now: () => clock, refetchAfterMs: 1000 },
		);
		return {
			keys,
			fetches: () => fetches,
			advance: (ms: number) => {
				clock += ms;
			},
		};
	}

	it("知っている kid では取り直さない", async () => {
		const jwks = counting(keySet(key));
		await jwks.keys.key("key-1");
		await jwks.keys.key("key-1");
		expect(jwks.fetches()).toBe(1);
	});

	it("知らない kid のときだけ取り直し、新しい鍵を使えるようにする", async () => {
		const rotated = signingKey("key-2");
		const jwks = counting(keySet(key), keySet(key, rotated));
		expect(await jwks.keys.key("key-1")).not.toBeNull();
		jwks.advance(1000);
		expect(await jwks.keys.key("key-2")).not.toBeNull();
		expect(await jwks.keys.key("key-1")).not.toBeNull();
		expect(jwks.fetches()).toBe(2);
	});

	it("取ったばかりなら、知らない kid でも取り直さない", async () => {
		const jwks = counting(keySet(key));
		await jwks.keys.key("key-1");
		expect(await jwks.keys.key("made-up")).toBeNull();
		expect(jwks.fetches()).toBe(1);
		jwks.advance(1000);
		expect(await jwks.keys.key("made-up")).toBeNull();
		expect(jwks.fetches()).toBe(2);
	});

	it("同時に来ても1回しか取らない", async () => {
		const jwks = counting(keySet(key));
		await Promise.all([jwks.keys.key("key-1"), jwks.keys.key("key-1")]);
		expect(jwks.fetches()).toBe(1);
	});

	it("取れなければ投げ、次は取り直す", async () => {
		let fail = true;
		const keys = new CachedJwks(async () => {
			if (fail) {
				throw new Error(`${GITHUB_ACTIONS_JWKS_URL} is down`);
			}
			return keySet(key);
		});
		await expect(keys.key("key-1")).rejects.toThrow(/down/);
		fail = false;
		expect(await keys.key("key-1")).not.toBeNull();
	});

	it("壊れた鍵や RSA でない鍵は飛ばし、残りの鍵は使う", async () => {
		const keys = new CachedJwks(async () => ({
			keys: [
				{ kty: "EC", kid: "ec", crv: "P-256", x: "x", y: "y" },
				{ kty: "RSA", kid: "broken", n: "", e: "" },
				"not a key",
				key.jwk,
			],
		}));
		expect(await keys.key("key-1")).not.toBeNull();
		expect(await keys.key("ec")).toBeNull();
	});
});

describe("bearerToken", () => {
	it.each<[string | undefined, string | null]>([
		["Bearer abc.def.ghi", "abc.def.ghi"],
		["bearer abc.def.ghi", "abc.def.ghi"],
		[undefined, null],
		["Basic abc", null],
		["Bearer ", null],
		["Bearer a b", null],
	])("%s から %s を読む", (header, token) => {
		expect(bearerToken(header)).toBe(token);
	});
});

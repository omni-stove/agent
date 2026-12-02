import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAppJwt, InstallationTokens, importAppPrivateKey } from "./auth";
import { GitHubError } from "./errors";
import { API_URL, fakeGitHub, generateAppKey } from "./fake-github.test-helper";

const { privateKey, publicKey } = generateAppKey();

function decode(part: string): unknown {
	return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

function verifies(jwt: string, key: string): boolean {
	const [header, payload, signature] = jwt.split(".");
	return verify(
		"sha256",
		Buffer.from(`${header}.${payload}`),
		createPublicKey(key),
		Buffer.from(signature, "base64url"),
	);
}

describe("createAppJwt", () => {
	it("App ID を iss にした RS256 の JWT を、時計のずれを見込んで 10 分未満の期限で作る", async () => {
		const jwt = await createAppJwt(
			"12345",
			await importAppPrivateKey(privateKey),
			1_800_000_000,
		);
		const [header, payload] = jwt.split(".");
		expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
		expect(decode(payload)).toEqual({
			iat: 1_800_000_000 - 60,
			exp: 1_800_000_000 + 540,
			iss: "12345",
		});
		expect(verifies(jwt, publicKey)).toBe(true);
	});

	it("PKCS#8 の鍵と、改行を \\n と書いた1行の鍵でも署名できる", async () => {
		const pkcs8 = generateKeyPairSync("rsa", {
			modulusLength: 2048,
			publicKeyEncoding: { type: "spki", format: "pem" },
			privateKeyEncoding: { type: "pkcs8", format: "pem" },
		});
		const fromPkcs8 = await createAppJwt(
			"1",
			await importAppPrivateKey(pkcs8.privateKey),
			0,
		);
		expect(verifies(fromPkcs8, pkcs8.publicKey)).toBe(true);

		const oneLine = privateKey.trim().replace(/\n/g, "\\n");
		const fromOneLine = await createAppJwt(
			"1",
			await importAppPrivateKey(oneLine),
			0,
		);
		expect(verifies(fromOneLine, publicKey)).toBe(true);
	});

	it("PEM の秘密鍵でなければ拒む", async () => {
		await expect(importAppPrivateKey("not a key")).rejects.toThrow(
			/not a PEM RSA private key/,
		);
	});
});

describe("InstallationTokens", () => {
	function setup(start = Date.parse("2026-11-30T00:00:00Z")) {
		let now = start;
		const github = fakeGitHub({}, () => now);
		const tokens = new InstallationTokens({
			appId: "12345",
			privateKey,
			fetch: github.fetch,
			apiUrl: API_URL,
			now: () => now,
		});
		return {
			github,
			tokens,
			advance: (ms: number) => {
				now += ms;
			},
		};
	}

	it("repo のインストールを JWT で引き、そのインストールトークンを返す", async () => {
		const { github, tokens } = setup();
		await expect(tokens.tokenFor("acme/app", "ja")).resolves.toBe("ghs_1");
		expect(github.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
			"GET /repos/acme/app/installation",
			"POST /app/installations/7/access_tokens",
		]);
		for (const request of github.requests) {
			const jwt = request.headers.Authorization.replace(/^Bearer /, "");
			expect(verifies(jwt, publicKey)).toBe(true);
		}
	});

	it("期限の 5 分前までは同じトークンを使い回し、同じ owner の別の repo でもインストールを引き直さない", async () => {
		const { github, tokens, advance } = setup();
		await tokens.tokenFor("acme/app", "ja");
		advance(54 * 60 * 1000);
		await expect(tokens.tokenFor("acme/app", "ja")).resolves.toBe("ghs_1");
		await expect(tokens.tokenFor("ACME/other", "ja")).resolves.toBe("ghs_1");
		expect(github.requests).toHaveLength(2);

		advance(1 * 60 * 1000 + 1);
		await expect(tokens.tokenFor("acme/app", "ja")).resolves.toBe("ghs_2");
		expect(github.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
			"GET /repos/acme/app/installation",
			"POST /app/installations/7/access_tokens",
			"POST /app/installations/7/access_tokens",
		]);
	});

	it("同時に頼まれても GitHub への要求は1回にまとめる", async () => {
		const { github, tokens } = setup();
		const results = await Promise.all([
			tokens.tokenFor("acme/app", "ja"),
			tokens.tokenFor("acme/app", "ja"),
			tokens.tokenFor("acme/app", "ja"),
		]);
		expect(results).toEqual(["ghs_1", "ghs_1", "ghs_1"]);
		expect(github.requests).toHaveLength(2);
	});

	it("invalidate したトークンは使わず、次は新しいものを取る", async () => {
		const { tokens } = setup();
		await tokens.tokenFor("acme/app", "ja");
		await tokens.invalidate("acme/app", "ghs_other");
		await expect(tokens.tokenFor("acme/app", "ja")).resolves.toBe("ghs_1");
		await tokens.invalidate("acme/app", "ghs_1");
		await expect(tokens.tokenFor("acme/app", "ja")).resolves.toBe("ghs_2");
	});

	it("App が入っていない repo は理由つきのエラーにし、失敗は覚えずに次で引き直す", async () => {
		const github = fakeGitHub({
			"GET /repos/acme/app/installation": [
				{ status: 404, body: { message: "Not Found" } },
				{ status: 200, body: { id: 7 } },
			],
		});
		const tokens = new InstallationTokens({
			appId: "12345",
			privateKey,
			fetch: github.fetch,
			apiUrl: API_URL,
			now: Date.now,
		});
		const error = await tokens
			.tokenFor("acme/app", "ja")
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GitHubError);
		expect((error as GitHubError).status).toBe(404);
		expect((error as GitHubError).reason).toMatch(
			/^acme\/app の GitHub App のインストールの確認に失敗しました: .*インストールされていません/,
		);
		await expect(tokens.tokenFor("acme/app", "ja")).resolves.toBe("ghs_1");
	});

	it("秘密鍵が読めなければ、設定を指す理由つきのエラーにする", async () => {
		const github = fakeGitHub({});
		const tokens = new InstallationTokens({
			appId: "12345",
			privateKey: "",
			fetch: github.fetch,
			apiUrl: API_URL,
			now: Date.now,
		});
		await expect(tokens.tokenFor("acme/app", "ja")).rejects.toMatchObject({
			name: "GitHubError",
			reason: expect.stringContaining("AGENT_GH_APP_PRIVATE_KEY"),
		});
		expect(github.requests).toHaveLength(0);
	});

	it("英語で頼まれれば英語の理由にする", async () => {
		const tokens = new InstallationTokens({
			appId: "12345",
			privateKey: "",
			fetch: fakeGitHub({}).fetch,
			apiUrl: API_URL,
			now: Date.now,
		});
		await expect(tokens.tokenFor("acme/app", "en")).rejects.toMatchObject({
			reason:
				"Failed to authenticate as the GitHub App: AGENT_GH_APP_PRIVATE_KEY could not be read as a private key",
		});
	});

	it("同時に頼まれた要求の失敗は、頼んだそれぞれの言語の理由にする", async () => {
		const github = fakeGitHub({
			"GET /repos/acme/app/installation": {
				status: 404,
				body: { message: "Not Found" },
			},
		});
		const tokens = new InstallationTokens({
			appId: "12345",
			privateKey,
			fetch: github.fetch,
			apiUrl: API_URL,
			now: Date.now,
		});
		const [ja, en] = await Promise.all([
			tokens.tokenFor("acme/app", "ja").catch((e: unknown) => e),
			tokens.tokenFor("acme/app", "en").catch((e: unknown) => e),
		]);
		expect(
			github.requests.filter((r) => r.path.endsWith("/installation")),
		).toHaveLength(1);
		expect((ja as GitHubError).reason).toMatch(
			/^acme\/app の GitHub App のインストールの確認に失敗しました: /,
		);
		expect((en as GitHubError).status).toBe(404);
		expect((en as GitHubError).reason).toBe(
			"Failed to check the GitHub App's installation on acme/app: The repo, issue or branch was not found, or the agent's GitHub App is not installed on the repo (GitHub: Not Found)",
		);
	});
});

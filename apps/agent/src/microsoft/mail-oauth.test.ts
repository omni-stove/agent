import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import {
	decryptRefreshToken,
	encodeBase64Url,
	encryptRefreshToken,
	importGoogleKeys,
	signState,
} from "../google/keys";
import type { Locale } from "../i18n/locale";
import { MailboxError } from "../mail-replies/errors";
import type { ChatUser, Env } from "../types";
import { microsoftMailCredentialsFor } from "./mail-credentials";
import { importMicrosoftKeys } from "./mail-keys";
import { microsoftMailConnectUrl } from "./mail-link";
import { GRAPH_ME_URL, microsoftMailOAuth } from "./mail-oauth";
import {
	MICROSOFT_AUTHORIZE_URL,
	MICROSOFT_TOKEN_URL,
} from "./mail-token-endpoint";

const ORIGIN = "https://agent.example.com";
const CLIENT_ID = "11111111-2222-3333-4444-555555555555";
const CLIENT_SECRET = "entra-secret";
const TOKEN_KEY = Buffer.alloc(32, 5).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 6).toString("base64");
const TENANT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const START = 1_800_000_000_000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

type Answer = (
	params: URLSearchParams,
) => Response | object | Promise<Response | object>;

let env: Env;
let sqlite: DatabaseSync;
let clock: number;
let tokenAnswer: Answer;
let meAnswer: () => Response | object;
let tokenRequests: URLSearchParams[];
let meRequests: Request[];

/** Entra ID's token endpoint and Graph's `/me`, answering with `tokenAnswer` and `meAnswer`. */
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	if (String(input) === GRAPH_ME_URL) {
		meRequests.push(new Request(String(input), init));
		const answer = meAnswer();
		return answer instanceof Response ? answer : Response.json(answer);
	}
	expect(String(input)).toBe(MICROSOFT_TOKEN_URL);
	expect(init?.method).toBe("POST");
	const params = new URLSearchParams(String(init?.body));
	tokenRequests.push(params);
	const answer = await tokenAnswer(params);
	return answer instanceof Response ? answer : Response.json(answer);
}) as typeof fetch;

const now = () => clock;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	clock = START;
	tokenRequests = [];
	meRequests = [];
	tokenAnswer = () => Response.json({ error: "unexpected" }, { status: 500 });
	meAnswer = () => ({
		mail: "alice@contoso.com",
		userPrincipalName: "alice@contoso.com",
	});
	env = {
		DB: d1.db,
		MICROSOFT_MAIL_CLIENT_ID: CLIENT_ID,
		MICROSOFT_MAIL_CLIENT_SECRET: CLIENT_SECRET,
		MICROSOFT_TOKEN_KEY: TOKEN_KEY,
	} as unknown as Env;
	register(alice);
});

function register(user: ChatUser) {
	sqlite
		.prepare(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, ?, 0)",
		)
		.run(user.platform, user.userId, user.userId.toLowerCase());
}

function idToken(claims: Record<string, unknown> = {}): string {
	const part = (value: object) =>
		encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
	return [
		part({ alg: "RS256", typ: "JWT" }),
		part({
			iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
			aud: CLIENT_ID,
			tid: TENANT,
			...claims,
		}),
		"signature",
	].join(".");
}

function tokens(overrides: Record<string, unknown> = {}) {
	return {
		token_type: "Bearer",
		scope:
			"https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read",
		expires_in: 3600,
		access_token: "access-1",
		refresh_token: "refresh-1",
		id_token: idToken(),
		...overrides,
	};
}

function get(path: string, cookie?: string) {
	const headers = cookie === undefined ? undefined : { Cookie: cookie };
	return microsoftMailOAuth({ fetch: fakeFetch, now }).request(
		path.startsWith("http") ? path : `${ORIGIN}${path}`,
		{ headers },
		env,
	);
}

/** A browser pressing the button of the page before the consent screen, which posts `state`. */
function press(state: string, headers: Record<string, string> = {}) {
	return microsoftMailOAuth({ fetch: fakeFetch, now }).request(
		`${ORIGIN}/oauth/microsoft/start`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				"Sec-Fetch-Site": "same-origin",
				...headers,
			},
			body: new URLSearchParams({ state }).toString(),
		},
		env,
	);
}

function stateOf(link: string | null): string {
	return new URL(link ?? "").searchParams.get("state") ?? "";
}

/** Opens `user`'s link, presses its button, and returns the consent screen URL and the verifier cookie it set. */
async function startFlow(
	user: ChatUser & { name?: string } = alice,
	locale: Locale = "ja",
) {
	const link = await microsoftMailConnectUrl(env, ORIGIN, user, locale, clock);
	if (link === null) {
		throw new Error("Microsoft is not configured");
	}
	expect((await get(link)).status).toBe(200);
	const response = await press(stateOf(link));
	expect(response.status).toBe(303);
	const location = new URL(response.headers.get("Location") ?? "");
	const setCookie = response.headers.get("Set-Cookie") ?? "";
	const cookie = /microsoft_oauth_verifier=([^;]+)/.exec(setCookie)?.[1] ?? "";
	return { location, setCookie, cookie };
}

function callback(
	state: string,
	query: Record<string, string>,
	cookie?: string,
) {
	const params = new URLSearchParams({ state, ...query });
	return get(`/oauth/microsoft/callback?${params}`, cookie);
}

/** Starts linking `user`, then comes back to the callback with `query` (a code by default). */
async function linkThroughFlow(
	user: ChatUser & { name?: string } = alice,
	locale: Locale = "ja",
	query: Record<string, string> = { code: "code-1" },
) {
	const { location, cookie } = await startFlow(user, locale);
	const state = location.searchParams.get("state") ?? "";
	return callback(state, query, `microsoft_oauth_verifier=${cookie}`);
}

function storedLinks() {
	return sqlite
		.prepare(
			"SELECT user_id, email, tenant_id, refresh_token, access_token, access_expires_at, scopes, created_at, updated_at FROM microsoft_links ORDER BY user_id",
		)
		.all() as Record<string, string | number>[];
}

async function decrypt(stored: string | number | undefined, user = alice) {
	return decryptRefreshToken(
		await importMicrosoftKeys(TOKEN_KEY),
		user,
		String(stored),
	);
}

describe("MICROSOFT_TOKEN_KEY", () => {
	it.each([
		["base64 でない", "not base64!"],
		["32 bytes でない", Buffer.alloc(16).toString("base64")],
	])("%s鍵は使わない", async (_, key) => {
		await expect(importMicrosoftKeys(key)).rejects.toThrow(
			/MICROSOFT_TOKEN_KEY/,
		);
	});

	it("同じ secret でも Google の鍵とは別の鍵になる", async () => {
		const microsoft = await importMicrosoftKeys(TOKEN_KEY);
		const google = await importGoogleKeys(TOKEN_KEY);
		const sealed = await encryptRefreshToken(microsoft, alice, "token");
		expect(await decryptRefreshToken(microsoft, alice, sealed)).toBe("token");
		expect(await decryptRefreshToken(google, alice, sealed)).toBeNull();
	});
});

describe("/oauth/microsoft/start", () => {
	it("開いただけでは Microsoft へ送らず、連携先のチャットの利用者を出してボタンを待つ", async () => {
		const link = await microsoftMailConnectUrl(
			env,
			ORIGIN,
			{ ...alice, name: "Alice" },
			"ja",
			START,
		);

		const response = await get(link ?? "");

		expect(response.status).toBe(200);
		expect(response.headers.get("Location")).toBeNull();
		expect(response.headers.get("Set-Cookie")).toBeNull();
		expect(response.headers.get("Content-Security-Policy")).toBe(
			"default-src 'none'; form-action 'self' https://login.microsoftonline.com",
		);
		const html = await response.text();
		expect(html).toContain(
			"SlackのAliceさんのアカウントに、これから選ぶ Microsoft アカウントの Outlook のメールボックスを連携します",
		);
		expect(html).toContain(
			'<form method="post" action="/oauth/microsoft/start">',
		);
		expect(html).toContain(`value="${stateOf(link)}"`);
		expect(sqlite.prepare("SELECT service FROM connect_links").all()).toEqual([
			{ service: "microsoft" },
		]);
	});

	it("リンクは1度だけ使え、別のサイトから押されたボタンは 403 でリンクを使わない", async () => {
		const link = await microsoftMailConnectUrl(env, ORIGIN, alice, "ja", START);
		const crossSite = await press(stateOf(link), {
			"Sec-Fetch-Site": "cross-site",
		});
		expect(crossSite.status).toBe(403);
		expect(sqlite.prepare("SELECT used_at FROM connect_links").all()).toEqual([
			{ used_at: null },
		]);

		expect((await press(stateOf(link))).status).toBe(303);
		const again = await press(stateOf(link));
		expect(again.status).toBe(400);
		expect(await again.text()).toContain("このリンクはもう使われました");
	});

	it("common の同意画面へ、決めた scope と PKCE で送り、verifier を callback だけの cookie に入れる", async () => {
		const { location, setCookie, cookie } = await startFlow();

		expect(location.origin + location.pathname).toBe(MICROSOFT_AUTHORIZE_URL);
		expect(MICROSOFT_AUTHORIZE_URL).toBe(
			"https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
		);
		const params = Object.fromEntries(location.searchParams);
		expect(params).toMatchObject({
			client_id: CLIENT_ID,
			redirect_uri: `${ORIGIN}/oauth/microsoft/callback`,
			response_type: "code",
			code_challenge_method: "S256",
		});
		expect(params.scope?.split(" ")).toEqual(
			expect.arrayContaining(["offline_access", "User.Read", "Mail.ReadWrite"]),
		);
		const challenge = encodeBase64Url(
			new Uint8Array(
				await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cookie)),
			),
		);
		expect(params.code_challenge).toBe(challenge);
		expect(setCookie).toMatch(/HttpOnly/i);
		expect(setCookie).toMatch(/Secure/i);
		expect(setCookie).toMatch(/Path=\/oauth\/microsoft\/callback/i);
	});

	it("期限の切れた state と、改ざんした state と、別の鍵で署名した state は断る", async () => {
		const link = await microsoftMailConnectUrl(env, ORIGIN, alice, "ja", START);
		clock = START + 10 * MINUTE;
		const expired = await get(link ?? "");
		expect(expired.status).toBe(400);
		expect(await expired.text()).toContain("期限");

		clock = START;
		const [payload, signature] = stateOf(link).split(".");
		const forged = JSON.parse(
			Buffer.from(payload ?? "", "base64url").toString(),
		) as Record<string, unknown>;
		forged.userId = "U0MALLORY";
		const tampered = `${encodeBase64Url(new TextEncoder().encode(JSON.stringify(forged)))}.${signature}`;
		const tamperedPage = await get(
			`/oauth/microsoft/start?state=${encodeURIComponent(tampered)}`,
		);
		expect(tamperedPage.status).toBe(400);
		expect(await tamperedPage.text()).toContain("リンクが正しくありません");
		expect((await press(tampered)).status).toBe(400);

		const foreign = await signState(
			await importMicrosoftKeys(OTHER_KEY),
			alice,
			START,
			"ja",
			"link",
		);
		const foreignCallback = await callback(
			foreign,
			{ code: "c" },
			"microsoft_oauth_verifier=v",
		);
		expect(foreignCallback.status).toBe(400);
		expect(tokenRequests).toEqual([]);
	});

	it("GitHub を登録していない人には、登録するよう案内する", async () => {
		const link = await microsoftMailConnectUrl(env, ORIGIN, bob, "ja", START);
		const response = await get(link ?? "");
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("GitHub のユーザー名");
	});

	it("Microsoft の secret が無ければ 500 で、リンクも作らない", async () => {
		const link = await microsoftMailConnectUrl(env, ORIGIN, alice, "ja", START);
		env = { ...env, MICROSOFT_MAIL_CLIENT_SECRET: undefined };
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect((await get(link ?? "")).status).toBe(500);
		expect(
			await microsoftMailConnectUrl(env, ORIGIN, alice, "ja", START),
		).toBeNull();
	});
});

describe("GET /oauth/microsoft/callback", () => {
	it("code を交換し、/me のアドレスと ID トークンの tid と、暗号化した token を保存する", async () => {
		tokenAnswer = () => tokens();

		const response = await linkThroughFlow({ ...alice, name: "Alice" });

		expect(response.status).toBe(200);
		expect(await response.text()).toContain(
			"SlackのAliceさんのアカウントに、Outlook のメールボックス alice@contoso.com を連携しました",
		);
		const exchange = Object.fromEntries(tokenRequests[0] ?? []);
		expect(exchange).toMatchObject({
			grant_type: "authorization_code",
			code: "code-1",
			redirect_uri: `${ORIGIN}/oauth/microsoft/callback`,
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
		});
		expect(exchange.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(meRequests[0]?.headers.get("Authorization")).toBe("Bearer access-1");
		const [row] = storedLinks();
		expect(row).toMatchObject({
			user_id: "U0ALICE",
			email: "alice@contoso.com",
			tenant_id: TENANT,
			access_expires_at: START + HOUR,
			scopes:
				"https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read",
			created_at: START,
			updated_at: START,
		});
		expect(String(row?.refresh_token)).not.toContain("refresh-1");
		expect(String(row?.access_token)).not.toContain("access-1");
		expect(String(row?.refresh_token)).toMatch(/^v1\./);
		expect(await decrypt(row?.refresh_token)).toBe("refresh-1");
		expect(await decrypt(row?.access_token)).toBe("access-1");
		expect(await decrypt(row?.refresh_token, bob)).toBeNull();
		expect(response.headers.get("Set-Cookie")).toMatch(
			/microsoft_oauth_verifier=;/,
		);
	});

	it("mail の無い個人のアカウントは userPrincipalName をアドレスにし、ゲストの名前は使わない", async () => {
		tokenAnswer = () => tokens();
		meAnswer = () => ({ mail: null, userPrincipalName: "alice@outlook.com" });
		expect((await linkThroughFlow()).status).toBe(200);
		expect(storedLinks()[0]).toMatchObject({ email: "alice@outlook.com" });

		sqlite.exec("DELETE FROM microsoft_links");
		meAnswer = () => ({
			mail: null,
			userPrincipalName: "alice_fabrikam.com#EXT#@contoso.onmicrosoft.com",
		});
		const guest = await linkThroughFlow();
		expect(guest.status).toBe(400);
		expect(await guest.text()).toContain(
			"メールボックス（メールアドレス）がありません",
		);
		expect(storedLinks()).toEqual([]);
	});

	it("同意を拒むと、そう伝えるページになり何も保存しない", async () => {
		const response = await linkThroughFlow(alice, "ja", {
			error: "access_denied",
			error_description:
				"AADSTS65004: User declined to consent to access the app.",
		});
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("同意が拒否されました");
		expect(tokenRequests).toEqual([]);
		expect(storedLinks()).toEqual([]);
	});

	it.each([
		["consent_required", { error: "consent_required" }],
		[
			"AADSTS65001",
			{
				error: "access_denied",
				error_description:
					"AADSTS65001: The user or administrator has not consented to use the application.",
			},
		],
		[
			"AADSTS90094",
			{
				error: "access_denied",
				error_description: "AADSTS90094: Admin consent is required.",
			},
		],
	])(
		"管理者の同意が要るテナント（%s）では、管理者に同意を頼むよう案内する",
		async (_, query) => {
			const response = await linkThroughFlow(alice, "ja", query);
			expect(response.status).toBe(400);
			const html = await response.text();
			expect(html).toContain("管理者の同意が要ります");
			expect(html).toContain(CLIENT_ID);
			expect(tokenRequests).toEqual([]);
			expect(storedLinks()).toEqual([]);
		},
	);

	it("code の交換で AADSTS65001 が返っても、管理者の同意の案内を英語のスレッドなら英語で出す", async () => {
		tokenAnswer = () =>
			Response.json(
				{
					error: "invalid_grant",
					error_description:
						"AADSTS65001: The user or administrator has not consented to use the application.\r\nTrace ID: x",
					error_codes: [65001],
					suberror: "consent_required",
				},
				{ status: 400 },
			);
		const response = await linkThroughFlow(alice, "en");
		expect(response.status).toBe(400);
		expect(await response.text()).toContain(
			"Your organization (Microsoft Entra tenant) requires an administrator to consent to this app.",
		);
		expect(storedLinks()).toEqual([]);
	});

	it("Microsoft が code を受け付けなければ 400、落ちていれば 502、/me が読めなければ 502", async () => {
		tokenAnswer = () =>
			Response.json(
				{ error: "invalid_grant", error_description: "AADSTS70008: expired" },
				{ status: 400 },
			);
		expect((await linkThroughFlow()).status).toBe(400);

		vi.spyOn(console, "error").mockImplementation(() => {});
		tokenAnswer = () => new Response("down", { status: 503 });
		expect((await linkThroughFlow()).status).toBe(502);

		tokenAnswer = () => tokens();
		meAnswer = () => new Response("down", { status: 500 });
		expect((await linkThroughFlow()).status).toBe(502);
		expect(storedLinks()).toEqual([]);
	});

	it("別のアプリ向けの ID トークンや tid の無い ID トークンは受け取らない", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		tokenAnswer = () => tokens({ id_token: idToken({ aud: "other-app" }) });
		expect((await linkThroughFlow()).status).toBe(502);
		tokenAnswer = () => tokens({ id_token: idToken({ tid: undefined }) });
		expect((await linkThroughFlow()).status).toBe(502);
		tokenAnswer = () => tokens({ id_token: undefined });
		expect((await linkThroughFlow()).status).toBe(502);
		expect(storedLinks()).toEqual([]);
	});

	it("Mail.ReadWrite が許可されなければ 400 で何も保存しない", async () => {
		tokenAnswer = () => tokens({ scope: "User.Read openid" });
		const response = await linkThroughFlow();
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("Mail.ReadWrite");
		expect(storedLinks()).toEqual([]);
	});

	it("start と別のブラウザ（verifier の cookie が無い）なら Microsoft に問い合わせずに 400", async () => {
		const { location } = await startFlow();
		const state = location.searchParams.get("state") ?? "";
		const response = await callback(state, { code: "c" });
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("別のブラウザ");
		expect(tokenRequests).toEqual([]);
	});

	it("連携し直すとアドレスと token を上書きし、最初に連携した時刻は残す", async () => {
		tokenAnswer = () => tokens();
		await linkThroughFlow();
		clock = START + MINUTE;
		tokenAnswer = () =>
			tokens({ access_token: "access-2", refresh_token: "refresh-2" });
		meAnswer = () => ({ mail: "alice@fabrikam.com" });

		expect((await linkThroughFlow()).status).toBe(200);

		const [row] = storedLinks();
		expect(row).toMatchObject({
			email: "alice@fabrikam.com",
			created_at: START,
			updated_at: START + MINUTE,
		});
		expect(await decrypt(row?.refresh_token)).toBe("refresh-2");
	});
});

describe("D1MicrosoftMailCredentials", () => {
	async function credentials() {
		const result = await microsoftMailCredentialsFor(env, {
			fetch: fakeFetch,
			now,
		});
		if (result === null) {
			throw new Error("Microsoft is not configured");
		}
		return result;
	}

	async function link(user: ChatUser = alice) {
		await (await credentials()).save({
			user,
			email: `${user.userId}@contoso.com`,
			tokens: {
				accessToken: "access-1",
				refreshToken: "refresh-1",
				expiresIn: 3600,
				scopes: "Mail.ReadWrite User.Read",
				tenantId: TENANT,
			},
		});
	}

	async function failure(user: ChatUser = alice) {
		return (await credentials())
			.accessToken(user)
			.catch((thrown: unknown) => thrown);
	}

	it("Microsoft の secret が無ければ作らない", async () => {
		env = { ...env, MICROSOFT_TOKEN_KEY: undefined };
		expect(await microsoftMailCredentialsFor(env)).toBeNull();
	});

	it("連携していない人は MailboxError の notLinked", async () => {
		const error = await failure();
		expect(error).toBeInstanceOf(MailboxError);
		expect((error as MailboxError).kind).toBe("notLinked");
		expect(tokenRequests).toEqual([]);
	});

	it("find は token を除いた連携の中身を返す", async () => {
		await link();
		expect(await (await credentials()).find(alice)).toEqual({
			platform: "slack",
			userId: "U0ALICE",
			email: "U0ALICE@contoso.com",
			tenantId: TENANT,
			scopes: "Mail.ReadWrite User.Read",
			createdAt: START,
			updatedAt: START,
		});
	});

	it("期限まで5分より余裕のある access token は取り直さずに使う", async () => {
		await link();
		clock = START + HOUR - 6 * MINUTE;
		expect(await (await credentials()).accessToken(alice)).toBe("access-1");
		expect(tokenRequests).toEqual([]);
	});

	it("期限が近ければ取り直し、受けた新しい refresh token を保存する", async () => {
		await link();
		clock = START + HOUR - 4 * MINUTE;
		tokenAnswer = () =>
			tokens({
				access_token: "access-2",
				refresh_token: "refresh-2",
				scope: "Mail.ReadWrite User.Read profile openid",
			});
		const store = await credentials();

		expect(await store.accessToken(alice)).toBe("access-2");
		expect(Object.fromEntries(tokenRequests[0] ?? [])).toMatchObject({
			grant_type: "refresh_token",
			refresh_token: "refresh-1",
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
		});
		const [row] = storedLinks();
		expect(await decrypt(row?.refresh_token)).toBe("refresh-2");
		expect(await decrypt(row?.access_token)).toBe("access-2");
		expect(row).toMatchObject({
			access_expires_at: clock + HOUR,
			scopes: "Mail.ReadWrite User.Read profile openid",
			created_at: START,
			updated_at: clock,
		});

		expect(await store.accessToken(alice)).toBe("access-2");
		expect(tokenRequests).toHaveLength(1);
	});

	it("refresh token が返らなければ今のものを残す", async () => {
		await link();
		clock = START + HOUR;
		tokenAnswer = () =>
			tokens({ access_token: "access-2", refresh_token: undefined });
		expect(await (await credentials()).accessToken(alice)).toBe("access-2");
		expect(await decrypt(storedLinks()[0]?.refresh_token)).toBe("refresh-1");
	});

	it("取り直す間に別の要求が先に入れ替えていたら、そちらの access token を使って連携は消さない", async () => {
		await link();
		clock = START + HOUR;
		const keys = await importMicrosoftKeys(TOKEN_KEY);
		tokenAnswer = async () => {
			const [refresh, access] = await Promise.all([
				encryptRefreshToken(keys, alice, "refresh-other"),
				encryptRefreshToken(keys, alice, "access-other"),
			]);
			sqlite
				.prepare(
					"UPDATE microsoft_links SET refresh_token = ?, access_token = ?, access_expires_at = ?",
				)
				.run(refresh, access, clock + HOUR);
			return Response.json({ error: "invalid_grant" }, { status: 400 });
		};

		const token = await (await credentials()).accessToken(alice);
		expect(token).toBe("access-other");
		expect(storedLinks()).toHaveLength(1);
	});

	it("取り直した後に保存で負けたら、先に保存された access token を使い、そちらの refresh token を残す", async () => {
		await link();
		clock = START + HOUR;
		const keys = await importMicrosoftKeys(TOKEN_KEY);
		tokenAnswer = async () => {
			const [refresh, access] = await Promise.all([
				encryptRefreshToken(keys, alice, "refresh-other"),
				encryptRefreshToken(keys, alice, "access-other"),
			]);
			sqlite
				.prepare(
					"UPDATE microsoft_links SET refresh_token = ?, access_token = ?, access_expires_at = ?",
				)
				.run(refresh, access, clock + HOUR);
			return tokens({
				access_token: "access-mine",
				refresh_token: "refresh-mine",
			});
		};

		const token = await (await credentials()).accessToken(alice);
		expect(token).toBe("access-other");
		expect(await decrypt(storedLinks()[0]?.refresh_token)).toBe(
			"refresh-other",
		);
	});

	it("invalid_grant なら連携を消し、notLinked にする", async () => {
		await link();
		clock = START + HOUR;
		tokenAnswer = () =>
			Response.json(
				{
					error: "invalid_grant",
					error_description: "AADSTS700082: The refresh token has expired.",
				},
				{ status: 400 },
			);

		const error = await failure();

		expect(error).toBeInstanceOf(MailboxError);
		expect((error as MailboxError).kind).toBe("notLinked");
		expect(storedLinks()).toEqual([]);
	});

	it("サインインし直しを求められたら連携を残して unauthorized、落ちていれば unreachable", async () => {
		await link();
		clock = START + HOUR;
		tokenAnswer = () =>
			Response.json(
				{ error: "interaction_required", error_description: "AADSTS50076" },
				{ status: 400 },
			);
		expect(((await failure()) as MailboxError).kind).toBe("unauthorized");

		tokenAnswer = () => new Response("down", { status: 503 });
		expect(((await failure()) as MailboxError).kind).toBe("unreachable");
		expect(storedLinks()).toHaveLength(1);

		vi.spyOn(console, "error").mockImplementation(() => {});
		tokenAnswer = () =>
			Response.json({ error: "invalid_client" }, { status: 401 });
		expect(((await failure()) as MailboxError).kind).toBe("failed");
		expect(storedLinks()).toHaveLength(1);
	});

	it("MICROSOFT_TOKEN_KEY を入れ替えて読めなくなった token は Microsoft に送らずに消す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		await link();
		clock = START + HOUR;
		env = { ...env, MICROSOFT_TOKEN_KEY: OTHER_KEY };

		expect(((await failure()) as MailboxError).kind).toBe("notLinked");
		expect(tokenRequests).toEqual([]);
		expect(storedLinks()).toEqual([]);
	});

	it("連携を解除すると、その人の連携だけが消える", async () => {
		register(bob);
		await link(alice);
		await link(bob);
		const store = await credentials();

		expect(await store.unlink(alice)).toBe(true);
		expect(await store.unlink(alice)).toBe(false);

		expect(storedLinks().map((row) => row.user_id)).toEqual(["U0BOB"]);
		expect(((await failure(alice)) as MailboxError).kind).toBe("notLinked");
	});

	it("GitHub の登録を外すと連携も消える", async () => {
		await link();
		sqlite.prepare("DELETE FROM user_links").run();
		expect(storedLinks()).toEqual([]);
	});
});

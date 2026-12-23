import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { ToolError } from "../conversation/errors";
import { postedRejection } from "../conversation/posted-error.test-helper";
import {
	type GoogleAccountConnectOutput,
	type GoogleAccountDisconnectOutput,
	type GoogleAccountInput,
	googleAccountTool,
} from "../conversation/tools/google-account";
import { fakeD1 } from "../d1.test-helper";
import type { Locale } from "../i18n/locale";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env, ToolContext } from "../types";
import { D1UserRegistry } from "../users/registry";
import {
	GOOGLE_LINK_LOST_REASON,
	googleAccessTokensFor,
	googleCredentialsFor,
} from "./credentials";
import {
	decryptRefreshToken,
	encryptRefreshToken,
	importGoogleKeys,
	signState,
	verifyState,
} from "./keys";
import { googleConnectUrl } from "./link";
import { GOOGLE_AUTHORIZE_URL, googleOAuth } from "./oauth";
import { GOOGLE_TOKEN_URL } from "./token-endpoint";

const ORIGIN = "https://agent.example.com";
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const CLIENT_SECRET = "client-secret";
const TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const DRIVE = "https://www.googleapis.com/auth/drive.readonly";
const SHEETS = "https://www.googleapis.com/auth/spreadsheets.readonly";
const DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
const DOCUMENTS = "https://www.googleapis.com/auth/documents";
const SPREADSHEETS = "https://www.googleapis.com/auth/spreadsheets";
const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_COMPOSE = "https://www.googleapis.com/auth/gmail.compose";
const CALENDAR_EVENTS = "https://www.googleapis.com/auth/calendar.events";
const CALENDAR_FREEBUSY = "https://www.googleapis.com/auth/calendar.freebusy";
const CALENDAR_LIST =
	"https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const TASKS = "https://www.googleapis.com/auth/tasks";
const GRANTED = `openid https://www.googleapis.com/auth/userinfo.email ${DRIVE} ${SHEETS}`;
const START = 1_800_000_000_000;
const TEN_MINUTES = 10 * 60 * 1000;

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

type Answer = (params: URLSearchParams) => Response | object;

let env: Env;
let sqlite: DatabaseSync;
let clock: number;
let google: Answer;
let tokenRequests: URLSearchParams[];

/** Google's token endpoint, answering with `google` and recording each request's form. */
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	expect(String(input)).toBe(GOOGLE_TOKEN_URL);
	expect(init?.method).toBe("POST");
	const params = new URLSearchParams(String(init?.body));
	tokenRequests.push(params);
	const answer = google(params);
	return answer instanceof Response ? answer : Response.json(answer);
}) as typeof fetch;

const now = () => clock;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	clock = START;
	tokenRequests = [];
	google = () => Response.json({ error: "unexpected" }, { status: 500 });
	env = {
		DB: d1.db,
		GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
		GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
		GOOGLE_TOKEN_KEY: TOKEN_KEY,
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

function idToken(claims: Record<string, unknown>): string {
	const part = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${part({ alg: "RS256", kid: "k" })}.${part(claims)}.signature`;
}

function codeExchange(overrides: Record<string, unknown> = {}) {
	return {
		access_token: "ya29.first",
		expires_in: 3599,
		refresh_token: "1//refresh-alice",
		scope: GRANTED,
		token_type: "Bearer",
		id_token: idToken({
			iss: "https://accounts.google.com",
			aud: CLIENT_ID,
			sub: "1234",
			email: "alice@example.com",
			email_verified: true,
		}),
		...overrides,
	};
}

function oauth() {
	return googleOAuth({ fetch: fakeFetch, now });
}

function get(path: string, cookie?: string) {
	const headers = cookie === undefined ? undefined : { Cookie: cookie };
	return oauth().request(
		path.startsWith("http") ? path : `${ORIGIN}${path}`,
		{ headers },
		env,
	);
}

/** A browser pressing the button of the page before the consent screen, which posts `state`. */
function press(state: string, headers: Record<string, string> = {}) {
	return oauth().request(
		`${ORIGIN}/oauth/google/start`,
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
	const link = await googleConnectUrl(env, ORIGIN, user, locale, clock);
	if (link === null) {
		throw new Error("Google is not configured");
	}
	expect((await get(link)).status).toBe(200);
	const response = await press(stateOf(link));
	expect(response.status).toBe(303);
	const location = new URL(response.headers.get("Location") ?? "");
	const setCookie = response.headers.get("Set-Cookie") ?? "";
	const verifier = /google_oauth_verifier=([^;]+)/.exec(setCookie)?.[1] ?? "";
	return { location, setCookie, verifier };
}

function callback(
	state: string,
	query: Record<string, string>,
	cookie?: string,
) {
	const params = new URLSearchParams({ state, ...query });
	return get(`/oauth/google/callback?${params}`, cookie);
}

/** Changes the first character of a state's signature, which every bit of counts. */
function tamper(state: string): string {
	const [payload, signature] = state.split(".");
	const first = signature?.[0] === "A" ? "B" : "A";
	return `${payload}.${first}${signature?.slice(1) ?? ""}`;
}

function storedLinks() {
	return sqlite
		.prepare(
			"SELECT platform, user_id, google_email, refresh_token, scopes, created_at, updated_at FROM google_links ORDER BY user_id",
		)
		.all();
}

describe("GOOGLE_TOKEN_KEY", () => {
	it.each([
		["base64 でない", "not base64!"],
		["32 bytes でない", Buffer.alloc(16).toString("base64")],
	])("%s鍵は使わない", async (_, key) => {
		await expect(importGoogleKeys(key)).rejects.toThrow(/GOOGLE_TOKEN_KEY/);
	});

	it("暗号化した refresh token は同じ鍵・同じユーザーでだけ戻せる", async () => {
		const keys = await importGoogleKeys(TOKEN_KEY);
		const stored = await encryptRefreshToken(keys, alice, "1//secret");
		expect(stored).not.toContain("secret");
		expect(await decryptRefreshToken(keys, alice, stored)).toBe("1//secret");
		expect(await decryptRefreshToken(keys, bob, stored)).toBeNull();
		const other = await importGoogleKeys(OTHER_KEY);
		expect(await decryptRefreshToken(other, alice, stored)).toBeNull();
		expect(await decryptRefreshToken(keys, alice, "v1.broken")).toBeNull();
	});
});

describe("state", () => {
	it("署名した state は10分間だけ通る", async () => {
		const keys = await importGoogleKeys(TOKEN_KEY);
		const state = await signState(keys, alice, START, "ja");
		expect(await verifyState(keys, state, START + TEN_MINUTES - 1)).toEqual({
			ok: true,
			state: { ...alice, exp: START + TEN_MINUTES, locale: "ja" },
		});
		expect(await verifyState(keys, state, START + TEN_MINUTES)).toEqual({
			ok: false,
			reason: "expired",
		});
	});

	it("state はスレッドの言語を運び、言語の無い古い state は日本語とみなす", async () => {
		const keys = await importGoogleKeys(TOKEN_KEY);
		const english = await signState(keys, alice, START, "en");
		expect(await verifyState(keys, english, START)).toMatchObject({
			ok: true,
			state: { locale: "en" },
		});
		const payload = Buffer.from(
			JSON.stringify({ ...alice, exp: START + TEN_MINUTES }),
		).toString("base64url");
		const signature = await crypto.subtle.sign(
			"HMAC",
			keys.state,
			new TextEncoder().encode(payload),
		);
		const old = `${payload}.${Buffer.from(signature).toString("base64url")}`;
		expect(await verifyState(keys, old, START)).toEqual({
			ok: true,
			state: { ...alice, exp: START + TEN_MINUTES, locale: "ja" },
		});
	});

	it("書き換えた state と別の鍵の state は通さない", async () => {
		const keys = await importGoogleKeys(TOKEN_KEY);
		const state = await signState(keys, alice, START, "ja");
		const [, signature] = state.split(".");
		const forged = `${Buffer.from(
			JSON.stringify({ ...bob, exp: START + TEN_MINUTES }),
		).toString("base64url")}.${signature}`;
		expect(await verifyState(keys, forged, START)).toEqual({
			ok: false,
			reason: "invalid",
		});
		const other = await importGoogleKeys(OTHER_KEY);
		const foreign = await signState(other, alice, START, "ja");
		expect(await verifyState(keys, foreign, START)).toMatchObject({
			ok: false,
		});
		expect(await verifyState(keys, "", START)).toMatchObject({ ok: false });
		expect(await verifyState(keys, "a.b.c", START)).toMatchObject({
			ok: false,
		});
	});
});

describe("googleConnectUrl", () => {
	it("start に署名した state を付けたリンクを作る", async () => {
		const link = await googleConnectUrl(
			env,
			`${ORIGIN}/ignored`,
			alice,
			"ja",
			START,
		);
		const url = new URL(link ?? "");
		expect(url.origin + url.pathname).toBe(`${ORIGIN}/oauth/google/start`);
		const keys = await importGoogleKeys(TOKEN_KEY);
		expect(
			await verifyState(keys, url.searchParams.get("state") ?? "", START),
		).toMatchObject({ ok: true, state: alice });
	});

	it("リンクごとに ID を持たせ、スレッドでの名前と合わせて控える", async () => {
		const named = { ...alice, name: " Alice " };
		const first = stateOf(
			await googleConnectUrl(env, ORIGIN, named, "ja", START),
		);
		const second = stateOf(
			await googleConnectUrl(env, ORIGIN, alice, "ja", START),
		);
		const keys = await importGoogleKeys(TOKEN_KEY);
		const ids = await Promise.all(
			[first, second].map(async (state) => {
				const verified = await verifyState(keys, state, START);
				return verified.ok ? verified.state.link : undefined;
			}),
		);
		expect(ids[0]).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(ids[1]).not.toBe(ids[0]);
		expect(
			sqlite
				.prepare(
					"SELECT id, service, platform, user_id, user_name, expires_at, used_at FROM connect_links ORDER BY user_name",
				)
				.all(),
		).toEqual(
			expect.arrayContaining([
				{
					id: ids[0],
					service: "google",
					platform: "slack",
					user_id: "U0ALICE",
					user_name: "Alice",
					expires_at: START + TEN_MINUTES,
					used_at: null,
				},
				expect.objectContaining({ id: ids[1], user_name: null }),
			]),
		);
	});

	it("期限の切れたリンクは新しいリンクを作るときに消す", async () => {
		await googleConnectUrl(env, ORIGIN, alice, "ja", START);
		await googleConnectUrl(env, ORIGIN, alice, "ja", START + TEN_MINUTES);
		expect(
			sqlite.prepare("SELECT created_at FROM connect_links").all(),
		).toEqual([{ created_at: START + TEN_MINUTES }]);
	});

	it.each([
		"GOOGLE_OAUTH_CLIENT_ID",
		"GOOGLE_OAUTH_CLIENT_SECRET",
		"GOOGLE_TOKEN_KEY",
	] as const)("%s が無ければ null", async (name) => {
		env = { ...env, [name]: "" };
		expect(await googleConnectUrl(env, ORIGIN, alice, "ja")).toBeNull();
	});
});

describe("/oauth/google/start", () => {
	it("開いただけでは Google へ送らず、連携先のチャットの利用者を出してボタンを待つ", async () => {
		const link = await googleConnectUrl(
			env,
			ORIGIN,
			{ ...alice, name: "Alice <Smith>" },
			"ja",
			START,
		);

		const response = await get(link ?? "");

		expect(response.status).toBe(200);
		expect(response.headers.get("Location")).toBeNull();
		expect(response.headers.get("Set-Cookie")).toBeNull();
		expect(response.headers.get("Content-Security-Policy")).toBe(
			"default-src 'none'; form-action 'self' https://accounts.google.com",
		);
		const html = await response.text();
		expect(html).toContain(
			"SlackのAlice &lt;Smith&gt;さんのアカウントに、これから選ぶ Google アカウントを連携します",
		);
		expect(html).toContain('<form method="post" action="/oauth/google/start">');
		expect(html).toContain(`value="${stateOf(link)}"`);
		expect(html).toContain("Google アカウントを選ぶ");
		expect(sqlite.prepare("SELECT used_at FROM connect_links").all()).toEqual([
			{ used_at: null },
		]);
	});

	it("名前の分からない人は ID で出し、英語のスレッドなら英語で出す", async () => {
		const link = await googleConnectUrl(env, ORIGIN, alice, "en", START);
		const html = await (await get(link ?? "")).text();
		expect(html).toContain(
			"This links the Google account you choose next to U0ALICE's account on Slack.",
		);
		expect(html).toContain("Choose a Google account");
	});

	it("PKCE つきで Google の同意画面へ送る", async () => {
		const { location, setCookie, verifier } = await startFlow();

		expect(location.origin + location.pathname).toBe(GOOGLE_AUTHORIZE_URL);
		const params = Object.fromEntries(location.searchParams);
		expect(params).toMatchObject({
			client_id: CLIENT_ID,
			redirect_uri: `${ORIGIN}/oauth/google/callback`,
			response_type: "code",
			scope: `openid email ${DRIVE} ${SHEETS} ${DRIVE_FILE} ${DOCUMENTS} ${SPREADSHEETS} ${GMAIL} ${GMAIL_COMPOSE} ${CALENDAR_EVENTS} ${CALENDAR_FREEBUSY} ${CALENDAR_LIST} ${TASKS}`,
			access_type: "offline",
			prompt: "consent",
			code_challenge_method: "S256",
		});
		expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(params.code_challenge).toBe(
			createHash("sha256").update(verifier).digest("base64url"),
		);
		expect(params.state).not.toContain(verifier);
		expect(setCookie).toMatch(/HttpOnly/i);
		expect(setCookie).toMatch(/Secure/i);
		expect(setCookie).toMatch(/Path=\/oauth\/google\/callback/i);
	});

	it("リンクは1度だけ使え、使ったリンクは開き直してもボタンを押し直しても断る", async () => {
		const link = await googleConnectUrl(env, ORIGIN, alice, "ja", START);
		expect((await get(link ?? "")).status).toBe(200);
		clock = START + 9 * 60_000;
		const first = await press(stateOf(link));
		expect(first.status).toBe(303);
		const consent = new URL(first.headers.get("Location") ?? "");
		const keys = await importGoogleKeys(TOKEN_KEY);
		const ids = await Promise.all(
			[stateOf(link), consent.searchParams.get("state") ?? ""].map(
				async (state) => {
					const verified = await verifyState(keys, state, clock);
					return verified.ok ? verified.state : null;
				},
			),
		);
		expect(ids[1]).toMatchObject({
			link: ids[0]?.link,
			exp: START + 9 * 60_000 + TEN_MINUTES,
		});
		expect(sqlite.prepare("SELECT used_at FROM connect_links").all()).toEqual([
			{ used_at: START + 9 * 60_000 },
		]);

		const again = await press(stateOf(link));
		expect(again.status).toBe(400);
		expect(again.headers.get("Location")).toBeNull();
		expect(again.headers.get("Set-Cookie")).toBeNull();
		expect(await again.text()).toContain("このリンクはもう使われました");
		const reopened = await get(link ?? "");
		expect(reopened.status).toBe(400);
		expect(await reopened.text()).toContain(
			"このリンクはもう使われました。スレッドでもう一度「Google と連携して」と頼んでください",
		);
		expect((await press(consent.searchParams.get("state") ?? "")).status).toBe(
			400,
		);
	});

	it("ID の無い古いリンクと、別の人のリンクの ID を載せた state は断る", async () => {
		const keys = await importGoogleKeys(TOKEN_KEY);
		const old = await signState(keys, alice, START, "ja");
		expect((await get(`/oauth/google/start?state=${old}`)).status).toBe(400);
		expect((await press(old)).status).toBe(400);

		const bobs = await googleConnectUrl(env, ORIGIN, bob, "ja", START);
		const verified = await verifyState(keys, stateOf(bobs), START);
		const forged = await signState(
			keys,
			alice,
			START,
			"ja",
			verified.ok ? verified.state.link : undefined,
		);
		expect((await get(`/oauth/google/start?state=${forged}`)).status).toBe(400);
		expect((await press(forged)).status).toBe(400);
		expect((await press(stateOf(bobs))).status).toBe(303);
	});

	it("別のサイトから押されたボタンは 403 で、リンクを使わない", async () => {
		const link = await googleConnectUrl(env, ORIGIN, alice, "ja", START);
		const crossSite = await press(stateOf(link), {
			"Sec-Fetch-Site": "cross-site",
		});
		expect(crossSite.status).toBe(403);
		const noHeaders = await oauth().request(
			`${ORIGIN}/oauth/google/start`,
			{
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ state: stateOf(link) }).toString(),
			},
			env,
		);
		expect(noHeaders.status).toBe(403);
		expect(sqlite.prepare("SELECT used_at FROM connect_links").all()).toEqual([
			{ used_at: null },
		]);
		const fromOrigin = await oauth().request(
			`${ORIGIN}/oauth/google/start`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Origin: ORIGIN,
				},
				body: new URLSearchParams({ state: stateOf(link) }).toString(),
			},
			env,
		);
		expect(fromOrigin.status).toBe(303);
	});

	it("期限の切れたリンクは開いてもボタンを押しても 400", async () => {
		const link = await googleConnectUrl(env, ORIGIN, alice, "ja", START);
		expect((await get(link ?? "")).status).toBe(200);
		clock = START + TEN_MINUTES;
		const pressed = await press(stateOf(link));
		expect(pressed.status).toBe(400);
		expect(await pressed.text()).toContain("期限");
	});

	it("期限の切れたリンクは 400", async () => {
		const link = await googleConnectUrl(env, ORIGIN, alice, "ja", START);
		clock = START + TEN_MINUTES;
		const response = await get(link ?? "");
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("期限");
	});

	it("改ざんした state と state の無いリンクは 400", async () => {
		const link = new URL(
			(await googleConnectUrl(env, ORIGIN, alice, "ja", START)) ?? "",
		);
		link.searchParams.set(
			"state",
			tamper(link.searchParams.get("state") ?? ""),
		);
		expect((await get(link.href)).status).toBe(400);
		expect((await get("/oauth/google/start")).status).toBe(400);
	});

	it("Google の secret が無ければ 500", async () => {
		const link = await googleConnectUrl(env, ORIGIN, alice, "ja", START);
		env = { ...env, GOOGLE_OAUTH_CLIENT_SECRET: undefined };
		expect((await get(link ?? "")).status).toBe(500);
	});
});

describe("GET /oauth/google/callback", () => {
	it("code を交換し、メールと暗号化した refresh token を保存する", async () => {
		google = () => codeExchange();
		const { location, verifier } = await startFlow({ ...alice, name: "Alice" });
		const state = location.searchParams.get("state") ?? "";
		clock = START + 60_000;

		const response = await callback(
			state,
			{ code: "4/code" },
			`google_oauth_verifier=${verifier}`,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toMatch(/text\/html/);
		expect(await response.text()).toContain(
			"SlackのAliceさんのアカウントに、Google アカウント alice@example.com を連携しました。スレッドに戻ってください",
		);
		expect(Object.fromEntries(tokenRequests[0] ?? [])).toEqual({
			grant_type: "authorization_code",
			code: "4/code",
			code_verifier: verifier,
			redirect_uri: `${ORIGIN}/oauth/google/callback`,
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
		});
		const [row] = storedLinks() as { refresh_token: string }[];
		expect(row).toMatchObject({
			platform: "slack",
			user_id: "U0ALICE",
			google_email: "alice@example.com",
			scopes: GRANTED,
			created_at: START + 60_000,
			updated_at: START + 60_000,
		});
		expect(row.refresh_token).not.toContain("refresh-alice");
		const keys = await importGoogleKeys(TOKEN_KEY);
		expect(await decryptRefreshToken(keys, alice, row.refresh_token)).toBe(
			"1//refresh-alice",
		);
		expect(response.headers.get("Set-Cookie")).toMatch(
			/google_oauth_verifier=;/,
		);
	});

	it("連携し直すと account と token を上書きし、最初に連携した時刻は残す", async () => {
		google = () => codeExchange();
		const first = await startFlow();
		await callback(
			first.location.searchParams.get("state") ?? "",
			{ code: "4/first" },
			`google_oauth_verifier=${first.verifier}`,
		);
		clock = START + 3_600_000;
		google = () =>
			codeExchange({
				refresh_token: "1//refresh-again",
				id_token: idToken({
					iss: "accounts.google.com",
					aud: CLIENT_ID,
					email: "alice@work.example.com",
				}),
			});
		const second = await startFlow();
		const response = await callback(
			second.location.searchParams.get("state") ?? "",
			{ code: "4/second" },
			`google_oauth_verifier=${second.verifier}`,
		);

		expect(response.status).toBe(200);
		const rows = storedLinks() as {
			google_email: string;
			refresh_token: string;
			created_at: number;
			updated_at: number;
		}[];
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			google_email: "alice@work.example.com",
			created_at: START,
			updated_at: START + 3_600_000,
		});
		const keys = await importGoogleKeys(TOKEN_KEY);
		expect(
			await decryptRefreshToken(keys, alice, rows[0]?.refresh_token ?? ""),
		).toBe("1//refresh-again");
	});

	it("期限切れ・改ざんの state は Google に問い合わせずに 400", async () => {
		google = () => codeExchange();
		const { location, verifier } = await startFlow();
		const state = location.searchParams.get("state") ?? "";
		const cookie = `google_oauth_verifier=${verifier}`;

		clock = START + TEN_MINUTES;
		expect((await callback(state, { code: "4/code" }, cookie)).status).toBe(
			400,
		);
		clock = START;
		expect(
			(await callback(tamper(state), { code: "4/code" }, cookie)).status,
		).toBe(400);
		expect(tokenRequests).toEqual([]);
		expect(storedLinks()).toEqual([]);
	});

	it("start と別のブラウザ（verifier の cookie が無い）なら 400", async () => {
		google = () => codeExchange();
		const { location } = await startFlow();
		const response = await callback(location.searchParams.get("state") ?? "", {
			code: "4/code",
		});
		expect(response.status).toBe(400);
		expect(tokenRequests).toEqual([]);
	});

	it("同意を断ったら 400 で何も保存しない", async () => {
		const { location, verifier } = await startFlow();
		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ error: "access_denied" },
			`google_oauth_verifier=${verifier}`,
		);
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("取りやめました");
		expect(storedLinks()).toEqual([]);
	});

	it("Drive か Sheets の権限を外されたら 400 で保存しない", async () => {
		google = () => codeExchange({ scope: `openid email ${DRIVE}` });
		const { location, verifier } = await startFlow();
		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ code: "4/code" },
			`google_oauth_verifier=${verifier}`,
		);
		expect(response.status).toBe(400);
		expect(storedLinks()).toEqual([]);
	});

	it("Google が code を受け付けなければ 400、Google が落ちていれば 502", async () => {
		const { location, verifier } = await startFlow();
		const state = location.searchParams.get("state") ?? "";
		const cookie = `google_oauth_verifier=${verifier}`;

		google = () => Response.json({ error: "invalid_grant" }, { status: 400 });
		expect((await callback(state, { code: "4/used" }, cookie)).status).toBe(
			400,
		);
		google = () => new Response("down", { status: 503 });
		expect((await callback(state, { code: "4/code" }, cookie)).status).toBe(
			502,
		);
		expect(storedLinks()).toEqual([]);
	});

	it("別のクライアント宛ての id_token は受け取らない", async () => {
		google = () =>
			codeExchange({
				id_token: idToken({
					iss: "https://accounts.google.com",
					aud: "someone-else",
					email: "mallory@example.com",
				}),
			});
		const { location, verifier } = await startFlow();
		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ code: "4/code" },
			`google_oauth_verifier=${verifier}`,
		);
		expect(response.status).toBe(502);
		expect(storedLinks()).toEqual([]);
	});

	it("GitHub を登録していない人も連携できる", async () => {
		google = () =>
			codeExchange({
				refresh_token: "1//refresh-bob",
				id_token: idToken({
					iss: "https://accounts.google.com",
					aud: CLIENT_ID,
					sub: "5678",
					email: "bob@example.com",
					email_verified: true,
				}),
			});
		const { location, verifier } = await startFlow(bob);
		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ code: "4/code" },
			`google_oauth_verifier=${verifier}`,
		);
		expect(response.status).toBe(200);
		expect(storedLinks()).toMatchObject([
			{ platform: "slack", user_id: "U0BOB", google_email: "bob@example.com" },
		]);
	});

	it("日本語のスレッドから来たページは日本語の html にする", async () => {
		google = () => codeExchange();
		const { location, verifier } = await startFlow();
		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ code: "4/code" },
			`google_oauth_verifier=${verifier}`,
		);
		const html = await response.text();
		expect(html).toContain('<html lang="ja">');
		expect(html).toContain("<title>Google との連携</title>");
	});

	it("英語のスレッドから来たページは英語で答える", async () => {
		google = () => codeExchange();
		const english = async (query: Record<string, string>) => {
			const { location, verifier } = await startFlow(alice, "en");
			const response = await callback(
				location.searchParams.get("state") ?? "",
				query,
				`google_oauth_verifier=${verifier}`,
			);
			return { status: response.status, html: await response.text() };
		};

		const linked = await english({ code: "4/code" });
		expect(linked.status).toBe(200);
		expect(linked.html).toContain('<html lang="en">');
		expect(linked.html).toContain("<title>Linking Google</title>");
		expect(linked.html).toContain(
			"<p>Linked the Google account alice@example.com to U0ALICE's account on Slack. Please go back to the thread.</p>",
		);

		const declined = await english({ error: "access_denied" });
		expect(declined.status).toBe(400);
		expect(declined.html).toContain(
			"<p>You cancelled linking your Google account. To link it, ask again in the thread with &quot;Link my Google account&quot;.</p>",
		);

		google = () => codeExchange({ scope: `openid email ${DRIVE}` });
		const narrowed = await english({ code: "4/code" });
		expect(narrowed.status).toBe(400);
		expect(narrowed.html).toContain(
			"<p>Permission to read Google Drive and Sheets was not granted. Please ask again in the thread with &quot;Link my Google account&quot;, and allow every item on the consent screen.</p>",
		);
		for (const { html } of [linked, declined, narrowed]) {
			expect(html).not.toMatch(
				/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,
			);
		}
	});
});

describe("D1GoogleCredentials", () => {
	async function credentials() {
		const result = await googleCredentialsFor(env, {
			fetch: fakeFetch,
			now,
			locale: () => "ja",
		});
		if (result === null) {
			throw new Error("Google is not configured");
		}
		return result;
	}

	async function link(user: ChatUser, refreshToken: string) {
		await (await credentials()).save({
			user,
			googleEmail: `${user.userId}@example.com`,
			refreshToken,
			scopes: GRANTED,
		});
	}

	it("Google の secret が無ければ作らない", async () => {
		env = { ...env, GOOGLE_TOKEN_KEY: undefined };
		expect(await googleCredentialsFor(env, { locale: () => "ja" })).toBeNull();
	});

	it("連携していない人は null", async () => {
		expect(await (await credentials()).accessToken(alice)).toBeNull();
		expect(tokenRequests).toEqual([]);
	});

	it("保存した refresh token で毎回 access token を取り直す", async () => {
		await link(alice, "1//refresh-alice");
		let issued = 0;
		google = () => ({
			access_token: `ya29.${++issued}`,
			expires_in: 3599,
			token_type: "Bearer",
		});
		const store = await credentials();

		expect(await store.accessToken(alice)).toBe("ya29.1");
		expect(await store.accessToken(alice)).toBe("ya29.2");
		expect(tokenRequests.map((params) => Object.fromEntries(params))).toEqual([
			{
				grant_type: "refresh_token",
				refresh_token: "1//refresh-alice",
				client_id: CLIENT_ID,
				client_secret: CLIENT_SECRET,
			},
			{
				grant_type: "refresh_token",
				refresh_token: "1//refresh-alice",
				client_id: CLIENT_ID,
				client_secret: CLIENT_SECRET,
			},
		]);
	});

	it("Google が refresh token を入れ替えたら新しいほうを保存する", async () => {
		await link(alice, "1//old");
		google = (params) =>
			params.get("refresh_token") === "1//old"
				? { access_token: "ya29.a", refresh_token: "1//new" }
				: { access_token: "ya29.b" };
		const store = await credentials();
		clock = START + 1000;

		expect(await store.accessToken(alice)).toBe("ya29.a");
		expect(await store.accessToken(alice)).toBe("ya29.b");
		expect(tokenRequests.map((params) => params.get("refresh_token"))).toEqual([
			"1//old",
			"1//new",
		]);
		expect((await store.find(alice))?.updatedAt).toBe(START + 1000);
	});

	it("invalid_grant なら紐付けを消し、連携し直すよう伝える", async () => {
		await link(alice, "1//revoked");
		google = () =>
			Response.json(
				{
					error: "invalid_grant",
					error_description: "Token has been revoked.",
				},
				{ status: 400 },
			);
		const store = await credentials();

		const failure = store.accessToken(alice);
		await expect(failure).rejects.toThrow(ReferenceReadError);
		await expect(failure).rejects.toThrow(GOOGLE_LINK_LOST_REASON);
		expect(await store.find(alice)).toBeNull();
		expect(await store.accessToken(alice)).toBeNull();
	});

	it("GOOGLE_TOKEN_KEY を入れ替えて読めなくなった token は Google に送らずに消す", async () => {
		await link(alice, "1//refresh-alice");
		env = { ...env, GOOGLE_TOKEN_KEY: OTHER_KEY };
		const store = await credentials();

		await expect(store.accessToken(alice)).rejects.toThrow(
			GOOGLE_LINK_LOST_REASON,
		);
		expect(tokenRequests).toEqual([]);
		expect(storedLinks()).toEqual([]);
	});

	it.each([
		[
			"Google が落ちている",
			() => new Response("unavailable", { status: 503 }),
			"しばらくしてから",
		],
		[
			"クライアントが拒まれた",
			() => Response.json({ error: "invalid_client" }, { status: 401 }),
			"管理者",
		],
	])("%s ときは紐付けを残して理由を返す", async (_, answer, reason) => {
		await link(alice, "1//refresh-alice");
		google = answer;
		const store = await credentials();

		await expect(store.accessToken(alice)).rejects.toThrow(reason);
		expect(await store.find(alice)).toMatchObject({
			googleEmail: "U0ALICE@example.com",
		});
	});

	it("英語のスレッドでは理由を英語で返す", async () => {
		await link(alice, "1//revoked");
		google = () => Response.json({ error: "invalid_grant" }, { status: 400 });
		const store = await googleCredentialsFor(env, {
			fetch: fakeFetch,
			now,
			locale: () => "en",
		});
		await expect(store?.accessToken(alice)).rejects.toThrow(
			'Your Google account is no longer linked. Please ask again with "Link my Google account".',
		);

		env = { ...env, GOOGLE_TOKEN_KEY: undefined };
		const tokens = googleAccessTokensFor(env, { locale: () => "en" });
		await expect(tokens.accessToken(alice)).rejects.toThrow(
			"Reading Google materials is not set up yet. Please ask an administrator to set up the Google OAuth client.",
		);
	});

	it("GitHub の登録を外しても紐付けは残る", async () => {
		await link(alice, "1//refresh-alice");
		register(bob);
		const users = new D1UserRegistry({ db: env.DB });
		const input = { user: alice, unregisteredBy: bob };
		expect(await users.unregister(input)).toBe(true);
		expect(await (await credentials()).find(alice)).toMatchObject({
			googleEmail: "U0ALICE@example.com",
		});
	});

	it("GitHub を登録していない人の紐付けも保存する", async () => {
		await link(bob, "1//refresh-bob");
		expect(await (await credentials()).find(bob)).toMatchObject({
			platform: "slack",
			userId: "U0BOB",
			googleEmail: "U0BOB@example.com",
		});
	});
});

describe("google_account", () => {
	function context(user: ChatUser, locale: Locale = "ja"): ToolContext {
		return {
			env,
			threadId: "slack:C1:1.0",
			user,
			files: [],
			locale,
			timeZone: "Asia/Tokyo",
		};
	}

	async function connect(
		run: Promise<unknown>,
	): Promise<GoogleAccountConnectOutput> {
		const output = (await run) as GoogleAccountConnectOutput;
		expect(output).toHaveProperty("ephemeral");
		return output;
	}

	it.each([
		["GitHub を登録済みの人", alice],
		["GitHub を登録していない人", bob],
	])("connect は%sに本人だけに見せるリンクを返す", async (_, user) => {
		const tool = googleAccountTool({ origin: ORIGIN });

		const output = await connect(
			tool.run({ operation: "connect" }, context(user)),
		);

		expect(output.reply).toBe("リンクをあなたにだけ送りました");
		expect(output.reply).not.toContain(ORIGIN);
		const url = /https:\/\/\S+/.exec(output.ephemeral)?.[0] ?? "";
		expect(url.startsWith(`${ORIGIN}/oauth/google/start?state=`)).toBe(true);
		const keys = await importGoogleKeys(TOKEN_KEY);
		const state = new URL(url).searchParams.get("state") ?? "";
		expect(await verifyState(keys, state, Date.now())).toMatchObject({
			ok: true,
			state: user,
		});
	});

	it("connect のリンクの案内で、メールも使うなら Gmail も許可するよう頼む", async () => {
		const tool = googleAccountTool({ origin: ORIGIN });

		const output = await connect(
			tool.run({ operation: "connect" }, context(alice)),
		);

		const [sentence] = output.ephemeral.split("\n");
		expect(sentence).toBe(
			"Google と連携するには、10分以内に次のリンクを開いて許可してください。メールも使うなら、同意画面で Gmail の閲覧と下書きの作成も許可してください（あなた専用の、1度だけ使えるリンクです。ほかの人に渡さないでください）",
		);
	});

	it("リンクのページにスレッドでの名前を出す", async () => {
		const tool = googleAccountTool({ origin: ORIGIN });

		const named = { ...context(alice), userName: "Alice" };
		const output = await connect(
			tool.run({ operation: "connect" }, named),
		);

		clock = Date.now();
		const url = /https:\/\/\S+/.exec(output.ephemeral)?.[0] ?? "";
		expect(await (await get(url)).text()).toContain(
			"SlackのAliceさんのアカウントに",
		);
	});

	it("Google の secret が無ければ設定されていないと返す", async () => {
		env = { ...env, GOOGLE_OAUTH_CLIENT_ID: undefined };
		const tool = googleAccountTool({ origin: ORIGIN });
		const failure = tool.run({ operation: "connect" }, context(alice));
		await expect(failure).rejects.toThrow(ToolError);
		await expect(postedRejection(failure)).resolves.toMatch(
			"まだ設定されていません",
		);
	});

	it("英語のスレッドではリンクの案内と断る理由を英語で返し、リンクに言語を載せる", async () => {
		const tool = googleAccountTool({ origin: ORIGIN });

		const output = await connect(
			tool.run({ operation: "connect" }, context(alice, "en")),
		);

		expect(output.reply).toBe("I sent the link to you only.");
		const [sentence, url] = output.ephemeral.split("\n");
		expect(sentence).toBe(
			"To link your Google account, open this link within 10 minutes and allow access. To use mail as well, also allow reading Gmail and creating drafts on the consent screen. The link is yours alone and works once; do not share it with anyone.",
		);
		const keys = await importGoogleKeys(TOKEN_KEY);
		const state = new URL(url ?? "").searchParams.get("state") ?? "";
		expect(await verifyState(keys, state, Date.now())).toMatchObject({
			ok: true,
			state: { locale: "en" },
		});

		env = { ...env, GOOGLE_OAUTH_CLIENT_ID: undefined };
		await expect(
			tool.run({ operation: "connect" }, context(alice, "en")),
		).rejects.toThrow(
			"Linking Google is not set up yet. Please ask an administrator to set up the Google OAuth client.",
		);
	});

	it("disconnect は Google のアクセスを外す URL と、Google を使う機能がすべて止まることをスレッドに返す", async () => {
		const tool = googleAccountTool({ origin: ORIGIN });

		const output = (await tool.run(
			{ operation: "disconnect" },
			context(alice),
		)) as GoogleAccountDisconnectOutput;

		expect(output).toEqual({
			reply:
				"Google の連携を外すには、https://myaccount.google.com/connections を開き、agent のアクセスを削除してください。外すと、メール（Gmail）・カレンダー・Google ドライブやスプレッドシートの資料・ToDo など、Google を使う機能がすべて使えなくなります",
			status: "manual",
		});
		expect(output).not.toHaveProperty("ephemeral");
	});

	it("英語のスレッドでは disconnect の案内を英語で返す", async () => {
		const tool = googleAccountTool({ origin: ORIGIN });

		const output = (await tool.run(
			{ operation: "disconnect" },
			context(alice, "en"),
		)) as GoogleAccountDisconnectOutput;

		expect(output.reply).toBe(
			"To unlink your Google account, open https://myaccount.google.com/connections and remove the agent's access. Once it is removed, everything that uses Google stops working: mail (Gmail), the calendar, Google Drive and Sheets materials, tasks and the rest.",
		);
	});

	it("Google の secret が無くても disconnect は案内を返す", async () => {
		env = { ...env, GOOGLE_OAUTH_CLIENT_ID: undefined };
		const tool = googleAccountTool({ origin: ORIGIN });

		const output = await tool.run({ operation: "disconnect" }, context(alice));

		expect(output).toMatchObject({ status: "manual" });
	});

	it("origin が分からないときは operation の enum が disconnect だけになり、connect を断る", async () => {
		const tool = googleAccountTool({ origin: null });

		expect(tool.name).toBe("google_account");
		expect(tool.inputSchema).toMatchObject({
			required: ["operation"],
			additionalProperties: false,
			properties: { operation: { enum: ["disconnect"] } },
		});
		await expect(
			tool.run({ operation: "connect" }, context(alice)),
		).rejects.toThrow(
			'operation は disconnect のどれかで指定してください: "connect"',
		);
		await expect(
			tool.run({ operation: "disconnect" }, context(alice)),
		).resolves.toMatchObject({ status: "manual" });
	});

	it("origin があれば enum は connect と disconnect で、それ以外の operation は断る", async () => {
		const tool = googleAccountTool({ origin: ORIGIN });

		expect(tool.inputSchema).toMatchObject({
			properties: { operation: { enum: ["connect", "disconnect"] } },
		});
		const failure = tool.run(
			{ operation: "remove" } as unknown as GoogleAccountInput,
			context(alice, "en"),
		);
		await expect(failure).rejects.toThrow(ToolError);
		await expect(failure).rejects.toThrow(
			'Give the operation as connect or disconnect: "remove"',
		);
	});
});

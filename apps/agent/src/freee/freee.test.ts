import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToolError } from "../conversation/errors";
import { connectFreeeTool } from "../conversation/tools/connect-freee";
import { fakeD1 } from "../d1.test-helper";
import {
	decryptRefreshToken,
	encryptRefreshToken,
	importGoogleKeys,
	verifyState,
} from "../google/keys";
import type { ChatUser, Env, ToolContext } from "../types";
import { D1UserRegistry } from "../users/registry";
import { FREEE_API_ORIGIN } from "./accounting";
import {
	FREEE_LINK_LOST_REASON,
	FreeeSessionError,
	freeeCredentialsFor,
} from "./credentials";
import { importFreeeKeys } from "./keys";
import { freeeConnectUrl } from "./link";
import { FREEE_AUTHORIZE_URL, freeeOAuth } from "./oauth";
import { FREEE_TOKEN_URL } from "./token-endpoint";

const ORIGIN = "https://agent.example.com";
const CLIENT_ID = "freee-client";
const CLIENT_SECRET = "freee-secret";
const TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const START = 1_800_000_000_000;
const MINUTE = 60 * 1000;
const SIX_HOURS = 6 * 60 * MINUTE;

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

type Answer = (
	params: URLSearchParams,
) => Response | object | Promise<Response>;

let env: Env;
let sqlite: DatabaseSync;
let clock: number;
let tokenAnswer: Answer;
let meAnswer: () => Response | object;
let tokenRequests: URLSearchParams[];
let meRequests: Request[];

/** freee's token endpoint and `users/me`, answering with `tokenAnswer` and `meAnswer`. */
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	if (url.origin + url.pathname === `${FREEE_API_ORIGIN}/api/1/users/me`) {
		meRequests.push(new Request(url, init));
		const answer = meAnswer();
		return answer instanceof Response ? answer : Response.json(answer);
	}
	expect(String(input)).toBe(FREEE_TOKEN_URL);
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
		user: {
			id: 42,
			email: "alice@example.com",
			display_name: "Alice",
			companies: [
				{ id: 1001, display_name: "株式会社テスト", role: "admin" },
				{ id: 1002, display_name: "別の事業所", role: "self_only" },
			],
		},
	});
	env = {
		DB: d1.db,
		FREEE_OAUTH_CLIENT_ID: CLIENT_ID,
		FREEE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
		FREEE_TOKEN_KEY: TOKEN_KEY,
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

function tokens(overrides: Record<string, unknown> = {}) {
	return {
		access_token: "access-1",
		token_type: "bearer",
		expires_in: 21600,
		refresh_token: "refresh-1",
		scope: "read write",
		created_at: 1_800_000_000,
		company_id: "1001",
		...overrides,
	};
}

function get(path: string, cookie?: string) {
	const headers = cookie === undefined ? undefined : { Cookie: cookie };
	return freeeOAuth({ fetch: fakeFetch, now }).request(
		path.startsWith("http") ? path : `${ORIGIN}${path}`,
		{ headers },
		env,
	);
}

/** Opens `user`'s link and returns the consent screen URL and the state cookie it set. */
async function startFlow(user: ChatUser = alice) {
	const link = await freeeConnectUrl(env, ORIGIN, user, clock);
	if (link === null) {
		throw new Error("freee is not configured");
	}
	const response = await get(link);
	expect(response.status).toBe(302);
	const location = new URL(response.headers.get("Location") ?? "");
	const setCookie = response.headers.get("Set-Cookie") ?? "";
	const cookie = /freee_oauth_state=([^;]+)/.exec(setCookie)?.[1] ?? "";
	return { location, setCookie, cookie };
}

function callback(
	state: string,
	query: Record<string, string>,
	cookie?: string,
) {
	const params = new URLSearchParams({ state, ...query });
	return get(`/oauth/freee/callback?${params}`, cookie);
}

/** Starts and finishes linking `user`, returning the callback's response. */
async function linkThroughFlow(user: ChatUser = alice) {
	const { location, cookie } = await startFlow(user);
	const state = location.searchParams.get("state") ?? "";
	return callback(state, { code: "code-1" }, `freee_oauth_state=${cookie}`);
}

function storedLinks() {
	return sqlite
		.prepare(
			"SELECT user_id, freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at FROM freee_links ORDER BY user_id",
		)
		.all() as Record<string, string | number>[];
}

async function decrypt(stored: string | number | undefined, user = alice) {
	return decryptRefreshToken(
		await importFreeeKeys(TOKEN_KEY),
		user,
		String(stored),
	);
}

describe("FREEE_TOKEN_KEY", () => {
	it.each([
		["base64 でない", "not base64!"],
		["32 bytes でない", Buffer.alloc(16).toString("base64")],
	])("%s鍵は使わない", async (_, key) => {
		await expect(importFreeeKeys(key)).rejects.toThrow(/FREEE_TOKEN_KEY/);
	});

	it("同じ secret でも Google の鍵とは別の鍵になる", async () => {
		const freee = await importFreeeKeys(TOKEN_KEY);
		const google = await importGoogleKeys(TOKEN_KEY);
		const sealed = await encryptRefreshToken(freee, alice, "token");
		expect(await decryptRefreshToken(freee, alice, sealed)).toBe("token");
		expect(await decryptRefreshToken(google, alice, sealed)).toBeNull();
	});
});

describe("GET /oauth/freee/start", () => {
	it("事業所を選ばせる freee の同意画面へ送り、state を callback だけの cookie に入れる", async () => {
		const { location, setCookie, cookie } = await startFlow();

		expect(location.origin + location.pathname).toBe(FREEE_AUTHORIZE_URL);
		const params = Object.fromEntries(location.searchParams);
		expect(params).toMatchObject({
			client_id: CLIENT_ID,
			redirect_uri: `${ORIGIN}/oauth/freee/callback`,
			response_type: "code",
			prompt: "select_company",
		});
		expect(cookie).toBe(params.state);
		expect(setCookie).toMatch(/HttpOnly/i);
		expect(setCookie).toMatch(/Secure/i);
		expect(setCookie).toMatch(/Path=\/oauth\/freee\/callback/i);
	});

	it("期限の切れたリンクと Google の鍵で署名した state は 400", async () => {
		const link = await freeeConnectUrl(env, ORIGIN, alice, START);
		clock = START + 10 * MINUTE;
		const expired = await get(link ?? "");
		expect(expired.status).toBe(400);
		expect(await expired.text()).toContain("期限");

		clock = START;
		const googleEnv = { ...env, FREEE_TOKEN_KEY: OTHER_KEY };
		const foreign = await freeeConnectUrl(googleEnv, ORIGIN, alice, START);
		expect((await get(foreign ?? "")).status).toBe(400);
	});

	it("freee の secret が無ければ 500", async () => {
		const link = await freeeConnectUrl(env, ORIGIN, alice, START);
		env = { ...env, FREEE_OAUTH_CLIENT_SECRET: undefined };
		expect((await get(link ?? "")).status).toBe(500);
	});
});

describe("GET /oauth/freee/callback", () => {
	it("code を交換し、freee のアカウント・選んだ事業所・暗号化した token を保存する", async () => {
		tokenAnswer = () => tokens();

		const response = await linkThroughFlow();

		expect(response.status).toBe(200);
		expect(await response.text()).toContain(
			"freee の「株式会社テスト」と連携しました",
		);
		expect(Object.fromEntries(tokenRequests[0] ?? [])).toEqual({
			grant_type: "authorization_code",
			code: "code-1",
			redirect_uri: `${ORIGIN}/oauth/freee/callback`,
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
		});
		expect(meRequests[0]?.headers.get("Authorization")).toBe("Bearer access-1");
		expect(
			new URL(meRequests[0]?.url ?? "").searchParams.get("companies"),
		).toBe("true");
		const [row] = storedLinks();
		expect(row).toMatchObject({
			user_id: "U0ALICE",
			freee_user_id: 42,
			freee_email: "alice@example.com",
			company_id: 1001,
			company_name: "株式会社テスト",
			access_expires_at: START + SIX_HOURS,
			refresh_issued_at: START,
			created_at: START,
			updated_at: START,
		});
		expect(String(row?.refresh_token)).not.toContain("refresh-1");
		expect(await decrypt(row?.refresh_token)).toBe("refresh-1");
		expect(await decrypt(row?.access_token)).toBe("access-1");
		expect(response.headers.get("Set-Cookie")).toMatch(/freee_oauth_state=;/);
	});

	it("連携し直すと事業所と token を上書きし、最初に連携した時刻は残す", async () => {
		tokenAnswer = () => tokens();
		await linkThroughFlow();
		clock = START + MINUTE;
		tokenAnswer = () =>
			tokens({
				access_token: "access-2",
				refresh_token: "refresh-2",
				company_id: "1002",
			});

		expect((await linkThroughFlow()).status).toBe(200);

		const [row] = storedLinks();
		expect(row).toMatchObject({
			company_id: 1002,
			company_name: "別の事業所",
			created_at: START,
			updated_at: START + MINUTE,
		});
		expect(await decrypt(row?.refresh_token)).toBe("refresh-2");
	});

	it("start と別のブラウザ（state の cookie が無いか違う）なら freee に問い合わせずに 400", async () => {
		const { location } = await startFlow();
		const state = location.searchParams.get("state") ?? "";

		expect((await callback(state, { code: "c" })).status).toBe(400);
		const other = await callback(
			state,
			{ code: "c" },
			"freee_oauth_state=someone-else",
		);
		expect(other.status).toBe(400);
		expect(await other.text()).toContain("別のブラウザ");
		expect(tokenRequests).toEqual([]);
	});

	it("同意を断ったら 400 で何も保存しない", async () => {
		const { location, cookie } = await startFlow();
		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ error: "access_denied" },
			`freee_oauth_state=${cookie}`,
		);
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("取りやめました");
		expect(storedLinks()).toEqual([]);
	});

	it("事業所が決まらなければ 400、事業所が1つだけなら company_id が無くてもそれにする", async () => {
		tokenAnswer = () => tokens({ company_id: undefined });
		const response = await linkThroughFlow();
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("事業所が選ばれませんでした");
		expect(storedLinks()).toEqual([]);

		meAnswer = () => ({
			user: {
				id: 42,
				email: "alice@example.com",
				companies: [{ id: 1001, display_name: "株式会社テスト" }],
			},
		});
		expect((await linkThroughFlow()).status).toBe(200);
		expect(storedLinks()[0]).toMatchObject({ company_id: 1001 });
	});

	it("freee が code を受け付けなければ 400、freee が落ちていれば 502", async () => {
		tokenAnswer = () =>
			Response.json({ error: "invalid_grant" }, { status: 401 });
		expect((await linkThroughFlow()).status).toBe(400);

		vi.spyOn(console, "error").mockImplementation(() => {});
		tokenAnswer = () => new Response("down", { status: 503 });
		expect((await linkThroughFlow()).status).toBe(502);

		tokenAnswer = () => tokens();
		meAnswer = () => new Response("down", { status: 500 });
		expect((await linkThroughFlow()).status).toBe(502);
		expect(storedLinks()).toEqual([]);
	});

	it("リンクを出した後に登録を外された人は 403 で保存しない", async () => {
		tokenAnswer = () => tokens();
		const { location, cookie } = await startFlow();
		sqlite.prepare("DELETE FROM user_links WHERE user_id = 'U0ALICE'").run();

		const response = await callback(
			location.searchParams.get("state") ?? "",
			{ code: "c" },
			`freee_oauth_state=${cookie}`,
		);

		expect(response.status).toBe(403);
		expect(storedLinks()).toEqual([]);
	});
});

describe("D1FreeeCredentials", () => {
	async function credentials() {
		const result = await freeeCredentialsFor(env, { fetch: fakeFetch, now });
		if (result === null) {
			throw new Error("freee is not configured");
		}
		return result;
	}

	async function link(user: ChatUser = alice) {
		const saved = await (await credentials()).save({
			user,
			freeeUserId: 42,
			freeeEmail: `${user.userId}@example.com`,
			companyId: 1001,
			companyName: "株式会社テスト",
			tokens: {
				accessToken: "access-1",
				refreshToken: "refresh-1",
				expiresIn: 21600,
				companyId: 1001,
			},
		});
		expect(saved).toBe(true);
	}

	it("freee の secret が無ければ作らない", async () => {
		env = { ...env, FREEE_TOKEN_KEY: undefined };
		expect(await freeeCredentialsFor(env)).toBeNull();
	});

	it("連携していない人は null", async () => {
		expect(await (await credentials()).session(alice)).toBeNull();
		expect(tokenRequests).toEqual([]);
	});

	it("find は token を除いた連携の中身を返す", async () => {
		await link();
		expect(await (await credentials()).find(alice)).toEqual({
			platform: "slack",
			userId: "U0ALICE",
			freeeUserId: 42,
			freeeEmail: "U0ALICE@example.com",
			companyId: 1001,
			companyName: "株式会社テスト",
			refreshIssuedAt: START,
			createdAt: START,
			updatedAt: START,
		});
	});

	it("期限まで5分より余裕のある access token は取り直さずに使う", async () => {
		await link();
		clock = START + SIX_HOURS - 6 * MINUTE;

		expect(await (await credentials()).session(alice)).toEqual({
			accessToken: "access-1",
			companyId: 1001,
			companyName: "株式会社テスト",
		});
		expect(tokenRequests).toEqual([]);
	});

	it("期限が近ければ取り直し、使い捨ての refresh token を新しいものに入れ替える", async () => {
		await link();
		clock = START + SIX_HOURS - 4 * MINUTE;
		tokenAnswer = () =>
			tokens({ access_token: "access-2", refresh_token: "refresh-2" });
		const store = await credentials();

		expect((await store.session(alice))?.accessToken).toBe("access-2");
		expect(Object.fromEntries(tokenRequests[0] ?? [])).toEqual({
			grant_type: "refresh_token",
			refresh_token: "refresh-1",
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
		});
		const [row] = storedLinks();
		expect(await decrypt(row?.refresh_token)).toBe("refresh-2");
		expect(await decrypt(row?.access_token)).toBe("access-2");
		expect(row).toMatchObject({
			access_expires_at: clock + SIX_HOURS,
			refresh_issued_at: clock,
			updated_at: clock,
		});

		expect((await store.session(alice))?.accessToken).toBe("access-2");
		expect(tokenRequests).toHaveLength(1);
	});

	it("取り直す間に別の要求が先に入れ替えていたら、そちらの access token を使う", async () => {
		await link();
		clock = START + SIX_HOURS;
		const keys = await importFreeeKeys(TOKEN_KEY);
		tokenAnswer = () => {
			// Another request refreshed with the same token and stored its tokens first.
			const raceRefresh = encryptRefreshToken(keys, alice, "refresh-other");
			const raceAccess = encryptRefreshToken(keys, alice, "access-other");
			return Promise.all([raceRefresh, raceAccess]).then(
				([refresh, access]) => {
					sqlite
						.prepare(
							"UPDATE freee_links SET refresh_token = ?, access_token = ?, access_expires_at = ?",
						)
						.run(refresh, access, clock + SIX_HOURS);
					return Response.json({ error: "invalid_grant" }, { status: 401 });
				},
			);
		};

		const session = await (await credentials()).session(alice);

		expect(session?.accessToken).toBe("access-other");
		expect(storedLinks()).toHaveLength(1);
	});

	it("取り直した後に保存で負けたら、先に保存された access token を使う", async () => {
		await link();
		clock = START + SIX_HOURS;
		const keys = await importFreeeKeys(TOKEN_KEY);
		tokenAnswer = () => {
			const raceRefresh = encryptRefreshToken(keys, alice, "refresh-other");
			const raceAccess = encryptRefreshToken(keys, alice, "access-other");
			return Promise.all([raceRefresh, raceAccess]).then(
				([refresh, access]) => {
					sqlite
						.prepare(
							"UPDATE freee_links SET refresh_token = ?, access_token = ?, access_expires_at = ?",
						)
						.run(refresh, access, clock + SIX_HOURS);
					return Response.json(
						tokens({
							access_token: "access-mine",
							refresh_token: "refresh-mine",
						}),
					);
				},
			);
		};

		const session = await (await credentials()).session(alice);

		expect(session?.accessToken).toBe("access-other");
		expect(await decrypt(storedLinks()[0]?.refresh_token)).toBe(
			"refresh-other",
		);
	});

	it("invalid_grant なら紐付けを消し、連携し直すよう伝える", async () => {
		await link();
		clock = START + SIX_HOURS;
		tokenAnswer = () =>
			Response.json({ error: "invalid_grant" }, { status: 401 });

		const error = await (await credentials())
			.session(alice)
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(FreeeSessionError);
		expect((error as Error).message).toBe(FREEE_LINK_LOST_REASON);
		expect(storedLinks()).toEqual([]);
	});

	it("freee が落ちていれば紐付けを残し、時間をおくよう伝える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		await link();
		clock = START + SIX_HOURS;
		tokenAnswer = () => new Response("down", { status: 503 });

		await expect((await credentials()).session(alice)).rejects.toThrow(
			"しばらくしてから",
		);
		expect(storedLinks()).toHaveLength(1);
	});

	it("FREEE_TOKEN_KEY を入れ替えて読めなくなった token は freee に送らずに消す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		await link();
		clock = START + SIX_HOURS;
		env = { ...env, FREEE_TOKEN_KEY: OTHER_KEY };

		await expect((await credentials()).session(alice)).rejects.toThrow(
			FREEE_LINK_LOST_REASON,
		);
		expect(tokenRequests).toEqual([]);
		expect(storedLinks()).toEqual([]);
	});

	it("登録されていない人の紐付けは保存せず、登録を外すと紐付けも消える", async () => {
		const saved = await (await credentials()).save({
			user: bob,
			freeeUserId: 1,
			freeeEmail: "bob@example.com",
			companyId: 1,
			companyName: "x",
			tokens: {
				accessToken: "a",
				refreshToken: "r",
				expiresIn: 21600,
				companyId: 1,
			},
		});
		expect(saved).toBe(false);

		await link();
		sqlite.prepare("DELETE FROM user_links WHERE user_id = 'U0ALICE'").run();
		expect(storedLinks()).toEqual([]);
	});
});

describe("connect_freee", () => {
	const users = () => new D1UserRegistry({ db: env.DB, initialUsers: [] });

	function context(user: ChatUser): ToolContext {
		return { env, threadId: "slack:C1:1.0", user, files: [] };
	}

	it("登録済みの人に本人だけに見せるリンクを返す", async () => {
		const tool = connectFreeeTool({ users: users(), origin: ORIGIN });

		const output = await tool.run({}, context(alice));

		expect(output.reply).toBe("リンクをあなたにだけ送りました");
		expect(output.reply).not.toContain(ORIGIN);
		const url = /https:\/\/\S+/.exec(output.ephemeral)?.[0] ?? "";
		expect(url.startsWith(`${ORIGIN}/oauth/freee/start?state=`)).toBe(true);
		const keys = await importFreeeKeys(TOKEN_KEY);
		const state = new URL(url).searchParams.get("state") ?? "";
		expect(await verifyState(keys, state, Date.now())).toMatchObject({
			ok: true,
			state: alice,
		});
	});

	it("登録されていない人には出さない", async () => {
		const tool = connectFreeeTool({ users: users(), origin: ORIGIN });
		await expect(tool.run({}, context(bob))).rejects.toThrow(ToolError);
	});

	it("freee の secret が無ければ設定されていないと返す", async () => {
		env = { ...env, FREEE_OAUTH_CLIENT_ID: undefined };
		const tool = connectFreeeTool({ users: users(), origin: ORIGIN });
		await expect(tool.run({}, context(alice))).rejects.toThrow(
			"まだ設定されていません",
		);
	});
});

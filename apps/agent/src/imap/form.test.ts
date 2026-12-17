import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser, Env } from "../types";
import {
	D1ImapAccounts,
	type ImapLogin,
	imapAccountsFor,
	importImapKeys,
} from "./accounts";
import { fakeDoh, type Zone } from "./doh.test-helper";
import { type FakeFolder, fakeImapServer } from "./fake-server.test-helper";
import {
	type ImapLoginCheck,
	type ImapLoginResult,
	imapForm,
	imapLoginCheck,
} from "./form";
import { IMAP_CONNECT_PATH, imapConnectUrl } from "./link";

const ORIGIN = "https://agent.example.com";
const TOKEN_KEY = Buffer.alloc(32, 5).toString("base64");
const START = 1_800_000_000_000;
const MINUTE = 60 * 1000;
const PASSWORD = "app-pass-wo rd&<1>";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const zone: Zone = {
	"imap.example.com": { A: ["93.184.216.34"] },
	"imap.gmail.com": { A: ["142.250.1.108"] },
	"intranet.example.com": { A: ["10.0.0.5"] },
};

let env: Env;
let sqlite: DatabaseSync;
let clock: number;
let logins: ImapLogin[];
let loginAnswer: (login: ImapLogin) => Promise<ImapLoginResult>;
let logged: unknown[][];

const checkLogin: ImapLoginCheck = (login) => {
	logins.push(login);
	return loginAnswer(login);
};

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	clock = START;
	logins = [];
	loginAnswer = async () => ({ ok: true });
	logged = [];
	for (const level of ["log", "info", "warn", "error"] as const) {
		vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
			logged.push(args);
		});
	}
	env = { DB: d1.db, IMAP_TOKEN_KEY: TOKEN_KEY } as unknown as Env;
	sqlite
		.prepare(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, 'alice', 0)",
		)
		.run(alice.platform, alice.userId);
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function linkFor(user: ChatUser = alice): Promise<string> {
	const url = await imapConnectUrl(
		env,
		ORIGIN,
		{ ...user, name: "Alice" },
		"ja",
		clock,
	);
	if (url === null) {
		throw new Error("IMAP is not configured");
	}
	return url;
}

function stateOf(url: string): string {
	return new URL(url).searchParams.get("state") ?? "";
}

function app() {
	return imapForm({
		checkLogin,
		fetch: fakeDoh(zone),
		now: () => clock,
	});
}

function open(url: string) {
	return app().request(url, {}, env);
}

/** A browser sending the form of the page `url` opened. */
function send(
	url: string,
	fields: Partial<
		Record<"host" | "port" | "username" | "password", string>
	> = {},
	headers: Record<string, string> = { "Sec-Fetch-Site": "same-origin" },
) {
	return app().request(
		`${ORIGIN}${IMAP_CONNECT_PATH}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				...headers,
			},
			body: new URLSearchParams({
				state: stateOf(url),
				host: "imap.example.com",
				port: "993",
				username: "alice@example.com",
				password: PASSWORD,
				...fields,
			}).toString(),
		},
		env,
	);
}

function storedRows() {
	return sqlite
		.prepare(
			"SELECT platform, user_id, host, port, username, password, drafts_folder, created_at, updated_at FROM imap_accounts",
		)
		.all();
}

async function accounts() {
	return new D1ImapAccounts({
		db: env.DB,
		keys: await importImapKeys(TOKEN_KEY),
		now: () => clock,
	});
}

function expectNoPassword(text: string) {
	expect(text).not.toContain(PASSWORD);
	expect(text).not.toContain(encodeURIComponent(PASSWORD));
	expect(text).not.toContain("app-pass-wo rd&amp;");
}

describe("フォームを開く", () => {
	it("リンクで、名前と 993 の入ったフォームを開く", async () => {
		const response = await open(await linkFor());
		expect(response.status).toBe(200);
		const body = await response.text();
		expect(body).toContain("SlackのAliceさん");
		expect(body).toContain('name="port"');
		expect(body).toContain('value="993"');
		expect(body).toContain('type="password"');
		expect(body).toContain("アプリパスワード");
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(response.headers.get("Content-Security-Policy")).toContain(
			"form-action 'self'",
		);
	});

	it("期限切れのリンクは開けない", async () => {
		const url = await linkFor();
		clock += 10 * MINUTE;
		const response = await open(url);
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("期限");
	});

	it("署名の壊れたリンクは開けない", async () => {
		const url = new URL(await linkFor());
		url.searchParams.set("state", `${stateOf(url.href)}x`);
		const response = await open(url.href);
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("リンクが正しくありません");
	});

	it("GitHub を登録していない人のリンクは開けない", async () => {
		const response = await open(await linkFor(bob));
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("GitHub");
	});

	it("IMAP_TOKEN_KEY が無ければリンクを作らず、フォームも開かない", async () => {
		const url = await linkFor();
		env = { DB: env.DB } as unknown as Env;
		expect(await imapConnectUrl(env, ORIGIN, alice, "ja", clock)).toBeNull();
		expect((await open(url)).status).toBe(500);
	});
});

describe("フォームを送る", () => {
	it("host を確かめ、ログインと INBOX を確かめてから、パスワードを暗号化して保存する", async () => {
		const url = await linkFor();
		const response = await send(url, { host: " IMAP.Example.com " });
		expect(response.status).toBe(200);
		const body = await response.text();
		expect(body).toContain("imap.example.com の alice@example.com");
		expectNoPassword(body);
		expect(logins).toEqual([
			{
				host: "imap.example.com",
				port: 993,
				username: "alice@example.com",
				password: PASSWORD,
			},
		]);
		const rows = storedRows() as { password: string }[];
		expect(rows).toEqual([
			{
				platform: "slack",
				user_id: "U0ALICE",
				host: "imap.example.com",
				port: 993,
				username: "alice@example.com",
				password: expect.stringMatching(/^v1\.[\w-]+\.[\w-]+$/),
				drafts_folder: null,
				created_at: START,
				updated_at: START,
			},
		]);
		expect(rows[0]?.password).not.toContain(PASSWORD);
		expect(await (await accounts()).read(alice)).toEqual({
			status: "found",
			account: {
				...alice,
				host: "imap.example.com",
				port: 993,
				username: "alice@example.com",
				password: PASSWORD,
				draftsFolder: null,
				createdAt: START,
				updatedAt: START,
			},
		});
		expect(JSON.stringify(logged)).not.toContain(PASSWORD);
	});

	it("使い終わったリンクは、開くことも送ることもできない", async () => {
		const url = await linkFor();
		expect((await send(url)).status).toBe(200);
		const reopened = await open(url);
		expect(reopened.status).toBe(400);
		expect(await reopened.text()).toContain("もう使われました");
		const resent = await send(url, { username: "other@example.com" });
		expect(resent.status).toBe(400);
		expect(logins).toHaveLength(1);
		expect(storedRows()).toMatchObject([{ username: "alice@example.com" }]);
	});

	it("期限切れのリンクからは送れない", async () => {
		const url = await linkFor();
		clock += 10 * MINUTE;
		expect((await send(url)).status).toBe(400);
		expect(logins).toEqual([]);
		expect(storedRows()).toEqual([]);
	});

	it.each([
		["127.0.0.1", "IP アドレス"],
		["[::1]", "IP アドレス"],
		["foo.internal", "localhost・.local・.internal"],
		["intranet.example.com", "プライベート"],
	])("host %s を、ログインを試さずに断る", async (host, reason) => {
		const url = await linkFor();
		const response = await send(url, { host });
		expect(response.status).toBe(400);
		const body = await response.text();
		expect(body).toContain(reason);
		expectNoPassword(body);
		expect(logins).toEqual([]);
		expect(storedRows()).toEqual([]);
	});

	it("IMAP_ALLOWED_HOSTS に無い host を断る", async () => {
		env = {
			...env,
			IMAP_ALLOWED_HOSTS: "mail.example.jp",
		} as unknown as Env;
		const response = await send(await linkFor());
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("IMAP_ALLOWED_HOSTS");
		expect(logins).toEqual([]);
	});

	it("ログインに失敗すると保存せず、理由を分けて出し、同じリンクで送り直せる", async () => {
		const url = await linkFor();

		loginAnswer = async () => ({ ok: false, reason: "unauthorized" });
		const unauthorized = await send(url);
		expect(unauthorized.status).toBe(400);
		const unauthorizedBody = await unauthorized.text();
		expect(unauthorizedBody).toContain("ログインできませんでした");
		expect(unauthorizedBody).toContain('value="alice@example.com"');
		expectNoPassword(unauthorizedBody);

		loginAnswer = async () => ({ ok: false, reason: "unreachable" });
		const unreachable = await send(url, { port: "143" });
		expect(unreachable.status).toBe(502);
		expect(await unreachable.text()).toContain(
			"ポート 143 に TLS でつながりませんでした",
		);

		loginAnswer = async () => ({ ok: false, reason: "no_inbox" });
		const noInbox = await send(url);
		expect(noInbox.status).toBe(400);
		expect(await noInbox.text()).toContain("INBOX");

		expect(storedRows()).toEqual([]);

		loginAnswer = async () => ({ ok: true });
		expect((await send(url)).status).toBe(200);
		expect(storedRows()).toHaveLength(1);
		expect(JSON.stringify(logged)).not.toContain(PASSWORD);
	});

	it("アプリパスワードが要る host でログインに失敗すると、その作り方を出す", async () => {
		loginAnswer = async () => ({ ok: false, reason: "unauthorized" });
		const response = await send(await linkFor(), { host: "imap.gmail.com" });
		expect(response.status).toBe(400);
		expect(await response.text()).toContain(
			"https://myaccount.google.com/apppasswords",
		);
	});

	it("ログインの試しが投げても、パスワードをログにも応答にも出さず、つながらないとして断る", async () => {
		loginAnswer = async (login) => {
			throw new Error(`LOGIN alice ${login.password} rejected by proxy`);
		};
		const response = await send(await linkFor());
		expect(response.status).toBe(502);
		expectNoPassword(await response.text());
		expect(logged.length).toBeGreaterThan(0);
		expect(JSON.stringify(logged)).not.toContain(PASSWORD);
		expect(storedRows()).toEqual([]);
	});

	it.each([
		[{ port: "0" }, "ポートは"],
		[{ port: "99999" }, "ポートは"],
		[{ port: "abc" }, "ポートは"],
		[{ username: "  " }, "ユーザー名を"],
		[{ password: "" }, "パスワードを"],
	])("入力 %j を断る", async (fields, reason) => {
		const response = await send(await linkFor(), fields);
		expect(response.status).toBe(400);
		expect(await response.text()).toContain(reason);
		expect(logins).toEqual([]);
	});

	it("ほかのサイトから送られたフォームは断る", async () => {
		const response = await send(
			await linkFor(),
			{},
			{ "Sec-Fetch-Site": "cross-site" },
		);
		expect(response.status).toBe(403);
		expect(logins).toEqual([]);
	});
});

describe("D1ImapAccounts", () => {
	const login: ImapLogin = {
		host: "imap.example.com",
		port: 993,
		username: "alice@example.com",
		password: PASSWORD,
	};

	it("登録の無い人のものは保存しない", async () => {
		expect(await (await accounts()).save(bob, login)).toBe(false);
		expect(storedRows()).toEqual([]);
	});

	it("保存し直すと最初の日時を残し、サーバーかユーザー名が変われば下書きフォルダを忘れる", async () => {
		const store = await accounts();
		await store.save(alice, login);
		sqlite.exec("UPDATE imap_accounts SET drafts_folder = 'Drafts'");
		clock += MINUTE;
		await store.save(alice, { ...login, password: "new-password" });
		expect(storedRows()).toMatchObject([
			{
				drafts_folder: "Drafts",
				created_at: START,
				updated_at: START + MINUTE,
			},
		]);
		await store.save(alice, { ...login, host: "mail.example.jp" });
		expect(storedRows()).toMatchObject([
			{ host: "mail.example.jp", drafts_folder: null, created_at: START },
		]);
	});

	it("連携を解除すると消え、もう読めない", async () => {
		const store = await accounts();
		await store.save(alice, login);
		expect(await store.disconnect(alice)).toBe(true);
		expect(await store.disconnect(alice)).toBe(false);
		expect(await store.read(alice)).toEqual({ status: "none" });
	});

	it("別の人の行に移したパスワードと、鍵を替えたあとのパスワードは読めず、消す", async () => {
		const store = await accounts();
		await store.save(alice, login);
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, 'bob', 0)",
			)
			.run(bob.platform, bob.userId);
		sqlite.exec(
			`INSERT INTO imap_accounts (platform, user_id, host, port, username, password, created_at, updated_at)
			SELECT platform, 'U0BOB', host, port, username, password, created_at, updated_at FROM imap_accounts`,
		);
		expect(await store.read(bob)).toEqual({ status: "lost" });

		env = {
			...env,
			IMAP_TOKEN_KEY: Buffer.alloc(32, 6).toString("base64"),
		} as unknown as Env;
		const replaced = await imapAccountsFor(env, () => clock);
		expect(await replaced?.read(alice)).toEqual({ status: "lost" });
		expect(storedRows()).toEqual([]);
	});
});

describe("imapLoginCheck", () => {
	const login: ImapLogin = {
		host: "imap.example.com",
		port: 993,
		username: "alice@example.com",
		password: "secret",
	};
	const inbox = (): FakeFolder => ({
		path: "INBOX",
		flags: [],
		uidValidity: 7,
		messages: [],
	});

	it("サインインして INBOX を開けたら ok にし、INBOX は読み取り専用で開く", async () => {
		const server = fakeImapServer({ folders: [inbox()] });
		await expect(imapLoginCheck(server.connect)(login)).resolves.toEqual({
			ok: true,
		});
		expect(server.commands.some((line) => / EXAMINE "?INBOX"?$/.test(line))).toBe(
			true,
		);
		expect(server.commands.some((line) => / SELECT /.test(line))).toBe(false);
	});

	it("サインインを断られたら unauthorized、INBOX を開けなければ no_inbox にする", async () => {
		const refused = fakeImapServer({ folders: [inbox()], password: "other" });
		await expect(imapLoginCheck(refused.connect)(login)).resolves.toEqual({
			ok: false,
			reason: "unauthorized",
		});
		const empty = fakeImapServer({ folders: [] });
		await expect(imapLoginCheck(empty.connect)(login)).resolves.toEqual({
			ok: false,
			reason: "no_inbox",
		});
	});

	it("つながらない・応答の無いサーバーは unreachable にする", async () => {
		const refused = imapLoginCheck(() => {
			throw new Error("connection refused");
		});
		await expect(refused(login)).resolves.toEqual({
			ok: false,
			reason: "unreachable",
		});
		const silent = fakeImapServer({ folders: [inbox()], silent: true });
		await expect(
			imapLoginCheck(silent.connect, { timeoutMs: 30 })(login),
		).resolves.toEqual({ ok: false, reason: "unreachable" });
	});
});

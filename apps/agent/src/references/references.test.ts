import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { GOOGLE_NOT_CONFIGURED_REASON } from "../google/credentials";
import type { LocaleSource } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { D1ReferenceLedger, type SnapshotBucket } from "./ledger";
import { referenceReaderFor, SourceReferenceReader } from "./reader";
import { parsePermalink, SlackReferenceReader } from "./slack";
import { ReferenceReadError, type ReferenceSnapshot } from "./types";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const permalink = "https://acme.slack.com/archives/C0SPEC/p1700000000000200";
const ja: LocaleSource = () => "ja";
const en: LocaleSource = () => "en";

type Handler = (params: URLSearchParams) => unknown;

const member: Handler = (params) => ({
	ok: true,
	user: { id: params.get("user") },
});

/**
 * A Slack Web API that answers each method with its handler and records the calls. `users.info` answers a
 * workspace member unless a handler is given for it.
 */
function fakeSlack(handlers: Record<string, Handler>, locale = ja) {
	const answers: Record<string, Handler> = {
		"users.info": member,
		...handlers,
	};
	const calls: { method: string; params: Record<string, string> }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = url.pathname.replace("/api/", "");
		calls.push({ method, params: Object.fromEntries(url.searchParams) });
		expect(new Headers(init?.headers).get("Authorization")).toBe(
			"Bearer xoxb-test",
		);
		const handler = answers[method];
		if (handler === undefined) {
			return Response.json({ ok: false, error: "unknown_method" });
		}
		const body = handler(url.searchParams);
		return body instanceof Response ? body : Response.json(body);
	}) as typeof fetch;
	return {
		calls,
		reader: new SlackReferenceReader({
			botToken: "xoxb-test",
			fetch: fetcher,
			locale,
		}),
	};
}

const publicChannel = () => ({
	ok: true,
	channel: { id: "C0SPEC", name: "spec", is_private: false },
});

describe("parsePermalink", () => {
	it("メッセージのリンクから channel と ts を取る", () => {
		expect(parsePermalink(permalink, "ja")).toEqual({
			channelId: "C0SPEC",
			threadTs: "1700000000.000200",
			linkedTs: "1700000000.000200",
		});
	});

	it("返信のリンクなら thread_ts のスレッドを指す", () => {
		expect(
			parsePermalink(
				"https://acme.slack.com/archives/C0SPEC/p1700000500000300?thread_ts=1700000000.000200&cid=C0SPEC",
				"ja",
			),
		).toEqual({
			channelId: "C0SPEC",
			threadTs: "1700000000.000200",
			linkedTs: "1700000500.000300",
		});
	});

	it.each([
		"https://acme.slack.com/archives/C0SPEC",
		"https://evil.example.com/archives/C0SPEC/p1700000000000200",
		"http://acme.slack.com/archives/C0SPEC/p1700000000000200",
		"not a url",
	])("メッセージのリンクでなければ断る: %s", (url) => {
		expect(() => parsePermalink(url, "ja")).toThrow(ReferenceReadError);
	});

	it("英語のスレッドでは理由を英語で返す", () => {
		expect(() =>
			parsePermalink("https://acme.slack.com/archives/C0SPEC", "en"),
		).toThrow(
			new ReferenceReadError(
				'Pass the link to a Slack message (the one "Copy link" on the message gives)',
			),
		);
		expect(() => parsePermalink("not a url", "en")).toThrow(
			new ReferenceReadError("not a url is not a valid URL"),
		);
	});
});

describe("SlackReferenceReader", () => {
	it("公開チャンネルのスレッドを全ページ読み、Slack の JSON のまま返す", async () => {
		const { reader, calls } = fakeSlack({
			"conversations.info": publicChannel,
			"conversations.replies": (params) =>
				params.get("cursor") === null
					? {
							ok: true,
							messages: [{ ts: "1700000000.000200", text: "通知の仕様\n詳細" }],
							response_metadata: { next_cursor: "page2" },
						}
					: { ok: true, messages: [{ ts: "1700000001.000000", text: "了解" }] },
		});

		const snapshot = await reader.read(` ${permalink} `, alice);

		expect(snapshot).toMatchObject({
			title: "Slack #spec のスレッド: 通知の仕様",
			url: permalink,
			contentType: "application/json",
		});
		expect(typeof snapshot.body).toBe("string");
		expect(JSON.parse(snapshot.body as string)).toEqual({
			channel: { id: "C0SPEC", name: "spec" },
			thread_ts: "1700000000.000200",
			truncated: false,
			messages: [
				{ ts: "1700000000.000200", text: "通知の仕様\n詳細" },
				{ ts: "1700000001.000000", text: "了解" },
			],
		});
		expect(calls.map((call) => call.method)).toEqual([
			"conversations.info",
			"users.info",
			"conversations.replies",
			"conversations.replies",
		]);
		expect(calls[1]?.params).toEqual({ user: "U0ALICE" });
		expect(calls[2]?.params).toMatchObject({
			channel: "C0SPEC",
			ts: "1700000000.000200",
		});
		expect(calls[3]?.params).toMatchObject({ cursor: "page2" });
	});

	it.each([
		["マルチチャンネルゲスト", { is_restricted: true }],
		["シングルチャンネルゲスト", { is_ultra_restricted: true }],
	])(
		"%sは、入っていない公開チャンネルのスレッドを読めない",
		async (_, flags) => {
			const { reader, calls } = fakeSlack({
				"conversations.info": publicChannel,
				"users.info": () => ({ ok: true, user: { id: "U0ALICE", ...flags } }),
				"conversations.members": () => ({ ok: true, members: ["U0BOB"] }),
			});

			await expect(reader.read(permalink, alice)).rejects.toThrow(
				"依頼した人はゲストで、このチャンネルに入っていないため読めません",
			);
			expect(calls.map((call) => call.method)).not.toContain(
				"conversations.replies",
			);
		},
	);

	it("ゲストも、入っている公開チャンネルのスレッドは読める", async () => {
		const { reader } = fakeSlack({
			"conversations.info": publicChannel,
			"users.info": () => ({
				ok: true,
				user: { id: "U0ALICE", is_restricted: true },
			}),
			"conversations.members": () => ({
				ok: true,
				members: ["U0BOB", "U0ALICE"],
			}),
			"conversations.replies": () => ({ ok: true, messages: [] }),
		});

		await expect(reader.read(permalink, alice)).resolves.toMatchObject({
			title: "Slack #spec のスレッド",
		});
	});

	it("非公開チャンネルは依頼した人がメンバーなら読む", async () => {
		const { reader } = fakeSlack({
			"conversations.info": () => ({
				ok: true,
				channel: { id: "C0SPEC", name: "secret", is_private: true },
			}),
			"conversations.members": (params) =>
				params.get("cursor") === null
					? {
							ok: true,
							members: ["U0BOB"],
							response_metadata: { next_cursor: "next" },
						}
					: { ok: true, members: ["U0ALICE"] },
			"conversations.replies": () => ({ ok: true, messages: [] }),
		});

		await expect(reader.read(permalink, alice)).resolves.toMatchObject({
			title: "Slack #secret のスレッド",
		});
	});

	it("非公開チャンネルに依頼した人がいなければ読まない", async () => {
		const { reader, calls } = fakeSlack({
			"conversations.info": () => ({
				ok: true,
				channel: { id: "C0SPEC", name: "secret", is_private: true },
			}),
			"conversations.members": () => ({ ok: true, members: ["U0BOB"] }),
		});

		await expect(reader.read(permalink, alice)).rejects.toThrow(
			"依頼した人が入っていない非公開チャンネルのため読めません",
		);
		expect(calls.map((call) => call.method)).not.toContain(
			"conversations.replies",
		);
	});

	it("DM は読まない", async () => {
		const { reader } = fakeSlack({
			"conversations.info": () => ({
				ok: true,
				channel: { id: "D0DM", is_im: true },
			}),
		});

		await expect(reader.read(permalink, alice)).rejects.toThrow(
			"DM のメッセージは読めません",
		);
	});

	it("bot がチャンネルにいなければ、招待するよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeSlack({
			"conversations.info": publicChannel,
			"conversations.replies": () => ({ ok: false, error: "not_in_channel" }),
		});

		await expect(reader.read(permalink, alice)).rejects.toThrow(
			"チャンネルに bot を招待してからやり直してください",
		);
	});

	it("呼び出し回数の上限なら、しばらく待つよう伝える", async () => {
		const { reader } = fakeSlack({
			"conversations.info": () => new Response("", { status: 429 }),
		});

		await expect(reader.read(permalink, alice)).rejects.toThrow(
			"Slack の API の呼び出し回数の上限に達しました",
		);
	});

	it("英語のスレッドでは題名と理由を英語で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeSlack(
			{
				"conversations.info": publicChannel,
				"conversations.replies": () => ({
					ok: true,
					messages: [{ ts: "1700000000.000200", text: "Checkout spec" }],
				}),
			},
			en,
		);
		const { reader: refusing } = fakeSlack(
			{
				"conversations.info": publicChannel,
				"conversations.replies": () => ({ ok: false, error: "not_in_channel" }),
			},
			en,
		);
		const { reader: limited } = fakeSlack(
			{ "conversations.info": () => new Response("", { status: 429 }) },
			en,
		);

		await expect(reader.read(permalink, alice)).resolves.toMatchObject({
			title: "Slack #spec thread: Checkout spec",
		});
		await expect(
			reader.read(permalink, { platform: "discord", userId: "D0ALICE" }),
		).rejects.toThrow(
			new ReferenceReadError(
				"Slack threads can only be read when a Slack user asks for them",
			),
		);
		await expect(refusing.read(permalink, alice)).rejects.toThrow(
			new ReferenceReadError(
				"The bot isn't in that channel, so it can't be read. Invite the bot to the channel and try again",
			),
		);
		await expect(limited.read(permalink, alice)).rejects.toThrow(
			new ReferenceReadError(
				"The Slack API's rate limit was reached. Try again in a while",
			),
		);
	});
});

describe("SlackReferenceReader.handles", () => {
	const { reader } = fakeSlack({});

	it.each([
		[permalink, true],
		["https://slack.com/archives/C0SPEC/p1700000000000200", true],
		["http://acme.slack.com/archives/C0SPEC/p1700000000000200", false],
		["https://acme.slack.com/messages/C0SPEC", false],
		["https://evil.example.com/archives/C0SPEC/p1700000000000200", false],
	])("%s → %s", (url, expected) => {
		expect(reader.handles(new URL(url))).toBe(expected);
	});
});

describe("SourceReferenceReader", () => {
	/** A source that takes the URLs on `host` and records what it was asked to read. */
	function fakeSource(host: string, sourceName: string) {
		return {
			sourceName,
			handles: vi.fn((url: URL) => url.hostname === host),
			read: vi.fn(async () => ({}) as ReferenceSnapshot),
		};
	}

	it("URL を handles した最初の source から読む", async () => {
		const slack = fakeSource("acme.slack.com", "Slack のスレッド");
		const other = fakeSource("acme.slack.com", "別の Slack");
		const reader = new SourceReferenceReader([slack, other], ja);

		await reader.read(permalink, alice);

		expect(slack.read).toHaveBeenCalledWith(permalink, alice);
		expect(other.handles).not.toHaveBeenCalled();
		expect(other.read).not.toHaveBeenCalled();
	});

	it("先の source が handles しなければ次の source に渡す", async () => {
		const slack = fakeSource("acme.slack.com", "Slack のスレッド");
		const notion = fakeSource("www.notion.so", "Notion のページ");
		const reader = new SourceReferenceReader([slack, notion], ja);
		const url = "https://www.notion.so/acme/spec-123";

		await reader.read(url, alice);

		expect(slack.read).not.toHaveBeenCalled();
		expect(notion.read).toHaveBeenCalledWith(url, alice);
	});

	it("どの source も handles しなければ、読める source を挙げてまだ読めないと伝える", async () => {
		const reader = new SourceReferenceReader(
			[
				fakeSource("acme.slack.com", "Slack のスレッド"),
				fakeSource("www.notion.so", "Notion のページ"),
			],
			ja,
		);

		await expect(
			reader.read("https://docs.google.com/document/d/abc", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"docs.google.com の資料はまだ読めません。読めるのは Slack のスレッド、Notion のページだけです",
			),
		);
	});

	it("英語のスレッドでは読める source を英語の並びで挙げる", async () => {
		const reader = new SourceReferenceReader(
			[
				fakeSource("acme.slack.com", "Slack threads"),
				fakeSource("www.notion.so", "Notion pages"),
				fakeSource("www.figma.com", "Figma frames"),
			],
			en,
		);
		const none = new SourceReferenceReader([], en);

		await expect(
			reader.read("https://docs.google.com/document/d/abc", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"Materials on docs.google.com can't be read yet. Only Slack threads, Notion pages, and Figma frames can be read",
			),
		);
		await expect(
			none.read("https://docs.google.com/document/d/abc", alice),
		).rejects.toThrow(
			new ReferenceReadError("Materials on docs.google.com can't be read yet"),
		);
	});

	it("実際の Slack の reader なら、Slack 以外はこれまでどおり断る", async () => {
		const { reader: slack } = fakeSlack({});
		const reader = new SourceReferenceReader([slack], ja);

		await expect(
			reader.read("https://www.notion.so/acme/spec-123", alice),
		).rejects.toThrow(
			"www.notion.so の資料はまだ読めません。読めるのは Slack のスレッドだけです",
		);
	});

	it("URL でなければ断る", async () => {
		const reader = new SourceReferenceReader(
			[fakeSource("acme.slack.com", "Slack のスレッド")],
			ja,
		);

		await expect(reader.read("not a url", alice)).rejects.toThrow(
			"not a url は URL として読めません",
		);
	});
});

describe("referenceReaderFor", () => {
	const unreachable = (async () => {
		throw new Error("no source should be called");
	}) as typeof fetch;
	const envWith = (secrets: Partial<Env> = {}) =>
		({
			DB: fakeD1().db,
			SLACK_BOT_TOKEN: "xoxb-test",
			...secrets,
		}) as unknown as Env;

	it("Slack・Notion・Google・Figma・Sentry 以外のリンクは、読めるものを挙げて断る", async () => {
		const reader = referenceReaderFor(envWith(), {
			fetch: unreachable,
			locale: ja,
		});

		await expect(
			reader.read("https://www.example.com/specs/payments", alice),
		).rejects.toThrow(
			"www.example.com の資料はまだ読めません。読めるのは Slack のスレッド、Notion のページ、Google ドキュメント・スプレッドシート・スライド・ドライブのファイル、Figma のフレーム、Sentry の issueだけです",
		);
	});

	it("Figma と Sentry のリンクはそれぞれの reader に振り分け、token が無ければ設定が無いとして断る", async () => {
		const reader = referenceReaderFor(envWith(), {
			fetch: unreachable,
			locale: ja,
		});

		await expect(
			reader.read(
				"https://www.figma.com/design/AbC123/Checkout?node-id=12-345",
				alice,
			),
		).rejects.toThrow("Figma はまだ設定されていません");
		await expect(
			reader.read("https://acme.sentry.io/issues/4567/", alice),
		).rejects.toThrow("Sentry はまだ設定されていません");
	});

	it("英語のスレッドでは、読めるものを英語で挙げて断る", async () => {
		const reader = referenceReaderFor(envWith(), {
			fetch: unreachable,
			locale: en,
		});

		await expect(
			reader.read("https://www.example.com/specs/payments", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"Materials on www.example.com can't be read yet. Only Slack threads, Notion pages, Google Docs, Sheets, Slides and Drive files, Figma frames, and Sentry issues can be read",
			),
		);
		await expect(
			reader.read(
				"https://www.figma.com/design/AbC123/Checkout?node-id=12-345",
				alice,
			),
		).rejects.toThrow(new ReferenceReadError("Figma is not set up yet"));
	});

	it("Notion と Google の secret が無ければ、それぞれのリンクを設定が無いとして断る", async () => {
		const reader = referenceReaderFor(envWith(), {
			fetch: unreachable,
			locale: ja,
		});

		await expect(
			reader.read(
				"https://www.notion.so/acme/Spec-0123456789abcdef0123456789abcdef",
				alice,
			),
		).rejects.toThrow("Notion はまだ設定されていません");
		await expect(
			reader.read("https://docs.google.com/document/d/DOC1/edit", alice),
		).rejects.toThrow(GOOGLE_NOT_CONFIGURED_REASON);
	});

	it("GOOGLE_TOKEN_KEY が使えなければ、Google のリンクだけを理由を付けて断る", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const reader = referenceReaderFor(
			envWith({
				GOOGLE_OAUTH_CLIENT_ID: "client",
				GOOGLE_OAUTH_CLIENT_SECRET: "secret",
				GOOGLE_TOKEN_KEY: "too-short",
			}),
			{ fetch: unreachable, locale: ja },
		);

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1/edit", alice),
		).rejects.toThrow(/GOOGLE_TOKEN_KEY を確かめて/);
	});

	it("連携していない人の Google のリンクは、連携するよう伝える", async () => {
		const reader = referenceReaderFor(
			envWith({
				GOOGLE_OAUTH_CLIENT_ID: "client",
				GOOGLE_OAUTH_CLIENT_SECRET: "secret",
				GOOGLE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
			}),
			{ fetch: unreachable, locale: ja },
		);

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1/edit", alice),
		).rejects.toThrow(/先に「Google と連携して」と頼んで/);
	});
});

describe("D1ReferenceLedger", () => {
	function setup(options: { failDelete?: boolean } = {}) {
		const { db, sqlite } = fakeD1();
		const objects = new Map<string, { body: unknown; contentType?: string }>();
		let nextId = 0;
		const ledger = new D1ReferenceLedger({
			db,
			bucket: {
				delete: async (keys: string | string[]) => {
					if (options.failDelete === true) {
						throw new Error("R2 is down");
					}
					for (const key of [keys].flat()) {
						objects.delete(key);
					}
				},
				put: async (
					key: string,
					value: unknown,
					options?: { httpMetadata?: unknown },
				) => {
					const httpMetadata = options?.httpMetadata as
						| { contentType?: string }
						| undefined;
					objects.set(key, {
						body: value,
						contentType: httpMetadata?.contentType,
					});
					return null;
				},
			} as unknown as SnapshotBucket,
			now: () => 5,
			newId: () => `ref${++nextId}`,
		});
		const rows = () =>
			sqlite
				.prepare(
					"SELECT id, repo, issue_number, position, title, url, snapshot_key FROM issue_references ORDER BY repo, issue_number, position",
				)
				.all();
		return { ledger, objects, rows };
	}

	const snapshot = (url: string, body = "{}"): ReferenceSnapshot => ({
		title: `title of ${url}`,
		url,
		contentType: "application/json",
		body,
	});

	it("Issue ごとに末尾へ足し、原文を R2 に置く", async () => {
		const { ledger, objects, rows } = setup();
		const issue = { repo: "acme/app", issueNumber: 3 };

		await ledger.add(issue, snapshot("https://a"));
		await ledger.add(
			{ repo: "acme/app", issueNumber: 4 },
			snapshot("https://a"),
		);
		const second = await ledger.add(issue, snapshot("https://b"));

		expect(second).toEqual({
			id: "ref3",
			title: "title of https://b",
			url: "https://b",
			refreshed: false,
		});
		expect(rows()).toEqual([
			{
				id: "ref1",
				repo: "acme/app",
				issue_number: 3,
				position: 0,
				title: "title of https://a",
				url: "https://a",
				snapshot_key: "references/ref1",
			},
			{
				id: "ref3",
				repo: "acme/app",
				issue_number: 3,
				position: 1,
				title: "title of https://b",
				url: "https://b",
				snapshot_key: "references/ref3",
			},
			{
				id: "ref2",
				repo: "acme/app",
				issue_number: 4,
				position: 0,
				title: "title of https://a",
				url: "https://a",
				snapshot_key: "references/ref2",
			},
		]);
		expect(objects.get("references/ref1")).toEqual({
			body: "{}",
			contentType: "application/json",
		});
	});

	it("同じ Issue の同じ URL は順番と ID を保ったまま原文を差し替える", async () => {
		const { ledger, objects, rows } = setup();
		const issue = { repo: "acme/app", issueNumber: 3 };
		await ledger.add(issue, snapshot("https://a"));
		await ledger.add(issue, snapshot("https://b"));

		const again = await ledger.add(
			{ repo: "Acme/App", issueNumber: 3 },
			snapshot("https://a", '{"new":true}'),
		);

		expect(again).toMatchObject({ id: "ref1", refreshed: true });
		expect(rows()).toMatchObject([
			{ id: "ref1", position: 0 },
			{ id: "ref2", position: 1 },
		]);
		expect(objects.get("references/ref1")?.body).toBe('{"new":true}');
	});

	it("バイナリの原文は Uint8Array のまま R2 に置く", async () => {
		const { ledger, objects } = setup();
		const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]);

		await ledger.add(
			{ repo: "acme/app", issueNumber: 3 },
			{
				title: "spec.pdf",
				url: "https://drive.google.com/file/d/abc/view",
				contentType: "application/pdf",
				body: pdf,
			},
		);

		const stored = objects.get("references/ref1");
		expect(stored?.contentType).toBe("application/pdf");
		expect(stored?.body).toBeInstanceOf(Uint8Array);
		expect(stored?.body).toEqual(pdf);
	});

	it("一覧は Issue ごとに登録順で、読み直した資料も元の位置に並ぶ", async () => {
		const { ledger } = setup();
		const issue = { repo: "acme/app", issueNumber: 3 };
		await ledger.add(issue, snapshot("https://a"));
		await ledger.add(issue, snapshot("https://b"));
		await ledger.add({ ...issue, issueNumber: 4 }, snapshot("https://c"));
		await ledger.add(issue, snapshot("https://a"));

		expect(await ledger.list({ repo: "Acme/App", issueNumber: 3 })).toEqual([
			{ id: "ref1", title: "title of https://a", url: "https://a" },
			{ id: "ref2", title: "title of https://b", url: "https://b" },
		]);
		expect(await ledger.list({ ...issue, issueNumber: 5 })).toEqual([]);
	});

	it("除外で D1 の行と R2 の原文を消し、残りの順番と次の登録位置は保つ", async () => {
		const { ledger, objects, rows } = setup();
		const issue = { repo: "acme/app", issueNumber: 3 };
		await ledger.add(issue, snapshot("https://a"));
		await ledger.add(issue, snapshot("https://b"));
		await ledger.add({ ...issue, issueNumber: 4 }, snapshot("https://a"));

		const removed = await ledger.remove(
			{ repo: "Acme/App", issueNumber: 3 },
			"https://a",
		);
		await ledger.add(issue, snapshot("https://d"));

		expect(removed).toEqual({
			id: "ref1",
			title: "title of https://a",
			url: "https://a",
		});
		expect(rows()).toMatchObject([
			{ id: "ref2", issue_number: 3, position: 1 },
			{ id: "ref4", issue_number: 3, position: 2 },
			{ id: "ref3", issue_number: 4, position: 0 },
		]);
		expect(objects.has("references/ref1")).toBe(false);
		expect(objects.has("references/ref2")).toBe(true);
		expect(objects.has("references/ref3")).toBe(true);
	});

	it("登録の無い URL の除外は何も消さずに null を返す", async () => {
		const { ledger, objects, rows } = setup();
		const issue = { repo: "acme/app", issueNumber: 3 };
		await ledger.add(issue, snapshot("https://a"));

		const otherIssue = await ledger.remove(
			{ ...issue, issueNumber: 4 },
			"https://a",
		);
		const otherUrl = await ledger.remove(issue, "https://b");

		expect(otherIssue).toBeNull();
		expect(otherUrl).toBeNull();
		expect(rows()).toHaveLength(1);
		expect(objects.has("references/ref1")).toBe(true);
	});

	it("原文を消せなくても行は消えたまま外したことを返し、ログに残す", async () => {
		const { ledger, objects, rows } = setup({ failDelete: true });
		const issue = { repo: "acme/app", issueNumber: 3 };
		await ledger.add(issue, snapshot("https://a"));
		const error = vi.spyOn(console, "error").mockImplementation(() => {});

		const removed = await ledger.remove(issue, "https://a");

		expect(removed).toMatchObject({ id: "ref1" });
		expect(rows()).toEqual([]);
		expect(objects.has("references/ref1")).toBe(true);
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("references/ref1"),
			expect.any(Error),
		);
		error.mockRestore();
	});
});

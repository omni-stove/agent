import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser } from "../types";
import { D1ReferenceLedger } from "./ledger";
import { SourceReferenceReader } from "./reader";
import { parsePermalink, SlackReferenceReader } from "./slack";
import { ReferenceReadError, type ReferenceSnapshot } from "./types";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const permalink = "https://acme.slack.com/archives/C0SPEC/p1700000000000200";

type Handler = (params: URLSearchParams) => unknown;

/** A Slack Web API that answers each method with its handler and records the calls. */
function fakeSlack(handlers: Record<string, Handler>) {
	const calls: { method: string; params: Record<string, string> }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = url.pathname.replace("/api/", "");
		calls.push({ method, params: Object.fromEntries(url.searchParams) });
		expect(new Headers(init?.headers).get("Authorization")).toBe(
			"Bearer xoxb-test",
		);
		const handler = handlers[method];
		if (handler === undefined) {
			return Response.json({ ok: false, error: "unknown_method" });
		}
		const body = handler(url.searchParams);
		return body instanceof Response ? body : Response.json(body);
	}) as typeof fetch;
	return {
		calls,
		reader: new SlackReferenceReader({ botToken: "xoxb-test", fetch: fetcher }),
	};
}

const publicChannel = () => ({
	ok: true,
	channel: { id: "C0SPEC", name: "spec", is_private: false },
});

describe("parsePermalink", () => {
	it("メッセージのリンクから channel と ts を取る", () => {
		expect(parsePermalink(permalink)).toEqual({
			channelId: "C0SPEC",
			threadTs: "1700000000.000200",
		});
	});

	it("返信のリンクなら thread_ts のスレッドを指す", () => {
		expect(
			parsePermalink(
				"https://acme.slack.com/archives/C0SPEC/p1700000500000300?thread_ts=1700000000.000200&cid=C0SPEC",
			),
		).toEqual({ channelId: "C0SPEC", threadTs: "1700000000.000200" });
	});

	it.each([
		"https://acme.slack.com/archives/C0SPEC",
		"https://evil.example.com/archives/C0SPEC/p1700000000000200",
		"http://acme.slack.com/archives/C0SPEC/p1700000000000200",
		"not a url",
	])("メッセージのリンクでなければ断る: %s", (url) => {
		expect(() => parsePermalink(url)).toThrow(ReferenceReadError);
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
		expect(JSON.parse(snapshot.body)).toEqual({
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
			"conversations.replies",
			"conversations.replies",
		]);
		expect(calls[1]?.params).toMatchObject({
			channel: "C0SPEC",
			ts: "1700000000.000200",
		});
		expect(calls[2]?.params).toMatchObject({ cursor: "page2" });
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
});

describe("SourceReferenceReader", () => {
	const slack = { read: vi.fn(async () => ({}) as ReferenceSnapshot) };
	const reader = new SourceReferenceReader({ slack });

	it("Slack のリンクは Slack から読む", async () => {
		await reader.read(permalink, alice);
		expect(slack.read).toHaveBeenCalledWith(permalink, alice);
	});

	it("Slack 以外はまだ読めないと伝える", async () => {
		await expect(
			reader.read("https://www.notion.so/acme/spec-123", alice),
		).rejects.toThrow("www.notion.so の資料はまだ読めません");
	});
});

describe("D1ReferenceLedger", () => {
	function setup() {
		const { db, sqlite } = fakeD1();
		const objects = new Map<string, { body: string; contentType?: string }>();
		let nextId = 0;
		const ledger = new D1ReferenceLedger({
			db,
			bucket: {
				put: async (
					key: string,
					value: unknown,
					options?: { httpMetadata?: unknown },
				) => {
					const httpMetadata = options?.httpMetadata as
						| { contentType?: string }
						| undefined;
					objects.set(key, {
						body: String(value),
						contentType: httpMetadata?.contentType,
					});
					return null;
				},
			} as unknown as Pick<R2Bucket, "put">,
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
});

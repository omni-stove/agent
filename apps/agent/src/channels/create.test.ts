import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatUser } from "../types";
import { channelCreatorFor, channelNameProblem } from "./create";

type Answer = Response | (() => Response | Promise<Response>);

interface Sent {
	method: string;
	path: string;
	query: URLSearchParams;
	body: unknown;
	headers: Headers;
}

/** A fake `fetch` that answers by `METHOD /path`, and records what was sent. */
function fakeFetch(answers: Record<string, Answer>) {
	const sent: Sent[] = [];
	const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		sent.push({
			method,
			path: url.pathname,
			query: url.searchParams,
			body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
			headers: new Headers(init?.headers),
		});
		const answer = answers[`${method} ${url.pathname}`];
		if (answer === undefined) {
			throw new Error(`unexpected request ${method} ${url}`);
		}
		return typeof answer === "function" ? answer() : answer.clone();
	}) as unknown as typeof globalThis.fetch;
	return { fetch, sent };
}

const SLACK_ENV = { SLACK_BOT_TOKEN: "xoxb-test" };
const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const LIST = "GET /api/conversations.list";
const CREATE = "POST /api/conversations.create";
const INVITE = "POST /api/conversations.invite";

function slackList(channels: Record<string, unknown>[], nextCursor = "") {
	return Response.json({
		ok: true,
		channels,
		response_metadata: { next_cursor: nextCursor },
	});
}

const createdSlack = () =>
	Response.json({ ok: true, channel: { id: "C0NEW", name: "proj-x" } });

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("channelNameProblem", () => {
	it.each([
		["proj-x_2", null],
		["開発-雑談", null],
		["", "empty"],
		["a".repeat(81), "too_long"],
		["proj x", "spaces"],
		["Proj-X", "uppercase"],
		["proj.x", "characters"],
		["proj!", "characters"],
	] as const)("%j は %s", (name, problem) => {
		expect(channelNameProblem(name, 80)).toBe(problem);
	});
});

describe("channelCreatorFor の Slack", () => {
	it("同じ名前の公開チャンネルが無ければ作り、頼んだ人を招待する", async () => {
		const { fetch, sent } = fakeFetch({
			[LIST]: slackList([{ id: "C0OLD", name: "general" }]),
			[CREATE]: createdSlack(),
			[INVITE]: Response.json({ ok: true }),
		});

		const creation = await channelCreatorFor(SLACK_ENV, { fetch })({
			name: "proj-x",
			requester: alice,
		});

		expect(creation).toEqual({
			status: "created",
			channel: {
				id: "C0NEW",
				name: "proj-x",
				url: "https://slack.com/archives/C0NEW",
			},
			invite: { status: "invited" },
		});
		expect(sent[0]?.query.get("types")).toBe("public_channel");
		expect(sent[0]?.query.get("exclude_archived")).toBe("false");
		expect(sent[1]?.body).toEqual({ name: "proj-x", is_private: false });
		expect(sent[2]?.body).toEqual({ channel: "C0NEW", users: "U0ALICE" });
		expect(sent[1]?.headers.get("Authorization")).toBe("Bearer xoxb-test");
	});

	it("同じ名前の公開チャンネルがあれば、作らずにそのリンクを返す", async () => {
		const { fetch, sent } = fakeFetch({
			[LIST]: slackList([{ id: "C0X", name: "proj-x" }]),
		});

		const creation = await channelCreatorFor(SLACK_ENV, { fetch })({
			name: "proj-x",
			requester: alice,
		});

		expect(creation).toEqual({
			status: "exists",
			channel: {
				id: "C0X",
				name: "proj-x",
				url: "https://slack.com/archives/C0X",
			},
			archived: false,
		});
		expect(sent.map((each) => each.path)).toEqual(["/api/conversations.list"]);
	});

	it("後のページにあるアーカイブ済みのチャンネルも見つけ、アーカイブ済みと返す", async () => {
		let page = 0;
		const { fetch, sent } = fakeFetch({
			[LIST]: () =>
				++page === 1
					? slackList([{ id: "C0A", name: "general" }], "next-page")
					: slackList([{ id: "C0X", name: "proj-x", is_archived: true }]),
		});

		const creation = await channelCreatorFor(SLACK_ENV, { fetch })({
			name: "proj-x",
			requester: alice,
		});

		expect(creation).toMatchObject({ status: "exists", archived: true });
		expect(sent[1]?.query.get("cursor")).toBe("next-page");
	});

	it("公開チャンネルに無い名前が取られていれば、どのチャンネルかを明かさず taken を返す", async () => {
		const { fetch } = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: Response.json({ ok: false, error: "name_taken" }),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "secret",
				requester: alice,
			}),
		).resolves.toEqual({ status: "taken" });
	});

	it("規則に合わない名前は、Slack に問い合わせずに理由を返す", async () => {
		const { fetch } = fakeFetch({});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "Proj X",
				requester: alice,
			}),
		).resolves.toEqual({ status: "invalid_name", problem: "spaces", max: 80 });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("作る scope が足りなければ、足りない scope を返す", async () => {
		const { fetch } = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: Response.json({
				ok: false,
				error: "missing_scope",
				needed: "channels:manage",
				provided: "channels:read,chat:write",
			}),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "missing_scope", scope: "channels:manage" });
	});

	it("探す scope が足りなければ、作らずに足りない scope を返す", async () => {
		const { fetch, sent } = fakeFetch({
			[LIST]: Response.json({
				ok: false,
				error: "missing_scope",
				needed: "channels:read",
			}),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "missing_scope", scope: "channels:read" });
		expect(sent).toHaveLength(1);
	});

	it("招待だけが失敗したら、作ったことと招待できなかったことを返す", async () => {
		const { fetch } = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: createdSlack(),
			[INVITE]: Response.json({ ok: false, error: "user_is_restricted" }),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toMatchObject({
			status: "created",
			channel: { id: "C0NEW" },
			invite: { status: "failed" },
		});
	});

	it("招待の scope が足りなければ、作ったことと足りない scope を返す", async () => {
		const { fetch } = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: createdSlack(),
			[INVITE]: Response.json({ ok: false, error: "missing_scope" }),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toMatchObject({
			status: "created",
			invite: { status: "missing_scope", scope: "channels:manage" },
		});
	});

	it("作る呼び出しに答えが無ければ、作り直さずに unknown を返す", async () => {
		const { fetch, sent } = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: () => {
				throw new DOMException("timed out", "TimeoutError");
			},
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "unknown" });
		expect(sent.filter((each) => each.method === "POST")).toHaveLength(1);
	});

	it("作る呼び出しにサーバーのエラーが返れば unknown、429 なら作られていないとして failed", async () => {
		const serverError = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: new Response("", { status: 503 }),
		});
		await expect(
			channelCreatorFor(SLACK_ENV, { fetch: serverError.fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "unknown" });

		const limited = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: new Response("", { status: 429 }),
		});
		await expect(
			channelCreatorFor(SLACK_ENV, { fetch: limited.fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "failed" });
	});

	it("探せなければ作らずに failed を返す", async () => {
		const { fetch, sent } = fakeFetch({
			[LIST]: new Response("", { status: 500 }),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "failed" });
		expect(sent).toHaveLength(1);
	});

	it("ワークスペースの設定で作れなければ restricted を返す", async () => {
		const { fetch } = fakeFetch({
			[LIST]: slackList([]),
			[CREATE]: Response.json({ ok: false, error: "restricted_action" }),
		});

		await expect(
			channelCreatorFor(SLACK_ENV, { fetch })({
				name: "proj-x",
				requester: alice,
			}),
		).resolves.toEqual({ status: "restricted" });
	});
});

const DISCORD_ENV = { DISCORD_BOT_TOKEN: "bot-token", DISCORD_GUILD_ID: "G1" };
const bob: ChatUser = { platform: "discord", userId: "200" };
const GUILD_CHANNELS = "/api/v10/guilds/G1/channels";
const ROLES = "GET /api/v10/guilds/G1/roles";
const VIEW_CHANNEL = String(1n << 10n);
const everyoneSees = () =>
	Response.json([{ id: "G1", permissions: VIEW_CHANNEL }]);

describe("channelCreatorFor の Discord", () => {
	it("同じ名前が無ければテキストチャンネルを作り、招待はしない", async () => {
		const { fetch, sent } = fakeFetch({
			[`GET ${GUILD_CHANNELS}`]: Response.json([
				{ id: "1", name: "general", type: 0 },
			]),
			[`POST ${GUILD_CHANNELS}`]: Response.json({
				id: "300",
				name: "proj-x",
				type: 0,
			}),
		});

		const creation = await channelCreatorFor(DISCORD_ENV, { fetch })({
			name: "proj-x",
			requester: bob,
		});

		expect(creation).toEqual({
			status: "created",
			channel: {
				id: "300",
				name: "proj-x",
				url: "https://discord.com/channels/G1/300",
			},
			invite: { status: "not_needed" },
		});
		expect(sent[1]?.body).toEqual({ name: "proj-x", type: 0 });
		expect(sent[1]?.headers.get("Authorization")).toBe("Bot bot-token");
	});

	it("全員が見られる同じ名前のチャンネルがあれば、作らずにそのリンクを返す", async () => {
		const { fetch, sent } = fakeFetch({
			[`GET ${GUILD_CHANNELS}`]: Response.json([
				{ id: "5", name: "proj-x", type: 0 },
			]),
			[ROLES]: everyoneSees(),
		});

		await expect(
			channelCreatorFor(DISCORD_ENV, { fetch })({
				name: "proj-x",
				requester: bob,
			}),
		).resolves.toEqual({
			status: "exists",
			channel: {
				id: "5",
				name: "proj-x",
				url: "https://discord.com/channels/G1/5",
			},
			archived: false,
		});
		expect(sent.some((each) => each.method === "POST")).toBe(false);
	});

	it("同じ名前のチャンネルが全員から見えなければ、作らずに taken を返す", async () => {
		const { fetch, sent } = fakeFetch({
			[`GET ${GUILD_CHANNELS}`]: Response.json([
				{
					id: "5",
					name: "proj-x",
					type: 0,
					permission_overwrites: [
						{ id: "G1", type: 0, allow: "0", deny: VIEW_CHANNEL },
					],
				},
			]),
			[ROLES]: everyoneSees(),
		});

		await expect(
			channelCreatorFor(DISCORD_ENV, { fetch })({
				name: "proj-x",
				requester: bob,
			}),
		).resolves.toEqual({ status: "taken" });
		expect(sent.some((each) => each.method === "POST")).toBe(false);
	});

	it("チャンネルの管理の権限が無ければ missing_permission を返す", async () => {
		const { fetch } = fakeFetch({
			[`GET ${GUILD_CHANNELS}`]: Response.json([]),
			[`POST ${GUILD_CHANNELS}`]: Response.json(
				{ code: 50013, message: "Missing Permissions" },
				{ status: 403 },
			),
		});

		await expect(
			channelCreatorFor(DISCORD_ENV, { fetch })({
				name: "proj-x",
				requester: bob,
			}),
		).resolves.toEqual({ status: "missing_permission" });
	});

	it("大文字の名前は、Discord が勝手に小文字にする前に断る", async () => {
		const { fetch } = fakeFetch({});

		await expect(
			channelCreatorFor(DISCORD_ENV, { fetch })({
				name: "Proj-X",
				requester: bob,
			}),
		).resolves.toEqual({
			status: "invalid_name",
			problem: "uppercase",
			max: 100,
		});
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("channelCreatorFor の Teams", () => {
	it("作れないと返す", async () => {
		const { fetch } = fakeFetch({});

		await expect(
			channelCreatorFor(
				{},
				{ fetch },
			)({
				name: "proj-x",
				requester: { platform: "teams", userId: "29:x" },
			}),
		).resolves.toEqual({ status: "unsupported" });
	});
});

import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	type MockInstance,
	vi,
} from "vitest";
import { readSlackJoin, type SlackJoinDeps, slackUserReader } from "./events";

const TEAM = "T0WORK000";
const BOT = "UAGENT000";

let users: Map<string, Record<string, unknown>>;
let user: Mock<SlackJoinDeps["user"]>;
let deps: SlackJoinDeps;

beforeEach(() => {
	users = new Map();
	user = vi.fn<SlackJoinDeps["user"]>(
		async (userId) => users.get(userId) ?? null,
	);
	deps = { identity: async () => ({ teamId: TEAM, userId: BOT }), user };
});

function person(
	id: string,
	values: Record<string, unknown> = {},
): Record<string, unknown> {
	return { id, team_id: TEAM, deleted: false, is_bot: false, ...values };
}

function teamJoin(joined: unknown, teamId: string = TEAM) {
	return {
		type: "event_callback",
		team_id: teamId,
		event: { type: "team_join", user: joined },
	};
}

function channelJoin(event: Record<string, unknown>) {
	return {
		type: "event_callback",
		team_id: TEAM,
		event: {
			type: "member_joined_channel",
			channel_type: "C",
			team: TEAM,
			...event,
		},
	};
}

describe("team_join", () => {
	it("ワークスペースの人の参加をきっかけにする", async () => {
		expect(await readSlackJoin(teamJoin(person("UNEW00000")), deps)).toEqual({
			kind: "event",
			event: { kind: "team_join", userId: "UNEW00000" },
		});
		expect(user).not.toHaveBeenCalled();
	});

	it.each([
		["bot", person("UBOT00000", { is_bot: true }), "bot"],
		["Slackbot", person("USLACKBOT"), "bot"],
		["ゲスト", person("UGUEST000", { is_restricted: true }), "guest"],
		[
			"1 チャンネルだけのゲスト",
			person("UGUEST001", { is_ultra_restricted: true }),
			"guest",
		],
		[
			"他のワークスペースの人",
			person("UOUTSIDE0", { team_id: "T0OTHER00" }),
			"other_workspace",
		],
		[
			"外部の組織の人",
			person("USTRANGE0", { is_stranger: true }),
			"other_workspace",
		],
		["消えた人", person("UGONE0000", { deleted: true }), "deleted"],
		["agent 自身", person(BOT, { is_bot: true }), "self"],
	])("%s の参加では何も始めない", async (_, joined, reason) => {
		expect(await readSlackJoin(teamJoin(joined), deps)).toEqual({
			kind: "ignored",
			reason,
		});
	});

	it("Enterprise Grid でこのワークスペースにも属する人は数える", async () => {
		const member = person("UGRID0000", {
			team_id: "T0ORG0000",
			enterprise_user: { teams: ["T0ORG0000", TEAM] },
		});
		expect(await readSlackJoin(teamJoin(member), deps)).toMatchObject({
			kind: "event",
		});
	});

	it("別のワークスペースから届いたものは数えない", async () => {
		expect(
			await readSlackJoin(teamJoin(person("UNEW00000"), "T0OTHER00"), deps),
		).toEqual({ kind: "ignored", reason: "other_workspace" });
	});
});

describe("member_joined_channel", () => {
	it("参加した人を Slack で確かめてからきっかけにする", async () => {
		users.set("UNEW00000", person("UNEW00000"));
		expect(
			await readSlackJoin(
				channelJoin({ user: "UNEW00000", channel: "CONBOARD0" }),
				deps,
			),
		).toEqual({
			kind: "event",
			event: {
				kind: "member_joined_channel",
				userId: "UNEW00000",
				channelId: "CONBOARD0",
			},
		});
	});

	it("bot とゲストの参加では何も始めない", async () => {
		users.set("UBOT00000", person("UBOT00000", { is_bot: true }));
		users.set("UGUEST000", person("UGUEST000", { is_restricted: true }));
		for (const [userId, reason] of [
			["UBOT00000", "bot"],
			["UGUEST000", "guest"],
		]) {
			expect(
				await readSlackJoin(
					channelJoin({ user: userId, channel: "CONBOARD0" }),
					deps,
				),
			).toEqual({ kind: "ignored", reason });
		}
	});

	it("agent 自身の参加は Slack に尋ねずに除く", async () => {
		expect(
			await readSlackJoin(
				channelJoin({ user: BOT, channel: "CONBOARD0" }),
				deps,
			),
		).toEqual({ kind: "ignored", reason: "self" });
		expect(user).not.toHaveBeenCalled();
	});

	it("Slack Connect の外の組織の人は Slack に尋ねずに除く", async () => {
		expect(
			await readSlackJoin(
				channelJoin({
					user: "UOUTSIDE0",
					channel: "CSHARED00",
					team: "T0OTHER00",
				}),
				deps,
			),
		).toEqual({ kind: "ignored", reason: "other_workspace" });
		expect(user).not.toHaveBeenCalled();
	});

	it("Slack が知らない人は除く", async () => {
		expect(
			await readSlackJoin(
				channelJoin({ user: "UNOBODY00", channel: "CONBOARD0" }),
				deps,
			),
		).toEqual({ kind: "ignored", reason: "not_found" });
	});
});

describe("形の崩れた payload", () => {
	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	});

	afterEach(() => {
		warn.mockRestore();
	});

	it.each([
		["user の無い team_join", teamJoin(undefined)],
		["user に ID の無い team_join", teamJoin({ name: "new" })],
		[
			"user の無い member_joined_channel",
			channelJoin({ channel: "C0ONE0000" }),
		],
		[
			"channel の無い member_joined_channel",
			channelJoin({ user: "UNEW00000" }),
		],
		[
			"ID の形でない user",
			channelJoin({ user: "<@UNEW00000>", channel: "C0ONE0000" }),
		],
	])("%s は記録して無視する", async (_, payload) => {
		expect(await readSlackJoin(payload, deps)).toEqual({
			kind: "ignored",
			reason: "malformed",
		});
		expect(warn).toHaveBeenCalledOnce();
		expect(user).not.toHaveBeenCalled();
	});

	it.each([
		["null", null],
		["文字列", "team_join"],
		["event の無いもの", { type: "event_callback" }],
		["ほかのイベント", { type: "event_callback", event: { type: "message" } }],
		["URL の確認", { type: "url_verification", challenge: "x" }],
	])("%s は参加のイベントではない", async (_, payload) => {
		expect(await readSlackJoin(payload, deps)).toEqual({
			kind: "ignored",
			reason: "not_a_join",
		});
	});
});

describe("slackUserReader", () => {
	it("users.info の user を返し、知らない人は null にする", async () => {
		const fetcher = vi.fn<typeof fetch>(async (input) => {
			const url = new URL(String(input));
			return url.searchParams.get("user") === "UNEW00000"
				? Response.json({ ok: true, user: person("UNEW00000") })
				: Response.json({ ok: false, error: "user_not_found" });
		});
		const read = slackUserReader("xoxb-test", fetcher);
		expect(await read("UNEW00000")).toMatchObject({ id: "UNEW00000" });
		expect(await read("UNOBODY00")).toBeNull();
		expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({
			Authorization: "Bearer xoxb-test",
		});
	});

	it("Slack が答えないときは投げる", async () => {
		const read = slackUserReader(
			"xoxb-test",
			async () => new Response("", { status: 503 }),
		);
		await expect(read("UNEW00000")).rejects.toThrow(/HTTP 503/);
	});
});

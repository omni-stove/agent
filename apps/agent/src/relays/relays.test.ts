import { describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import { fakeD1 } from "../d1.test-helper";
import type { Env } from "../types";
import { relayChannelCheckFor } from "./channels";
import { notifyRelayReply } from "./relays";
import { D1RelayStore } from "./store";

const SOURCE = "slack:C0SRC:1700000000.000100";
const RELAYED = "slack:C0DST:1700000100.000200";
const REPLY_TS = "1700000200.000300";
const LATER_TS = "1700000300.000400";

async function recorded(locale: "ja" | "en" = "ja") {
	const store = new D1RelayStore(fakeD1().db, () => 1000);
	await store.record({
		channel: { platform: "slack", channelId: "C0DST" },
		threadId: RELAYED,
		sourceThreadId: SOURCE,
		requestedBy: { platform: "slack", userId: "U0ALICE" },
		locale,
	});
	return store;
}

function poster() {
	return vi.fn(async (_threadId: string, _markdown: string) => {});
}

describe("D1RelayStore", () => {
	it("届けた投稿をスレッドで引ける", async () => {
		const store = await recorded();
		await expect(store.findByThread(RELAYED)).resolves.toEqual({
			id: 1,
			channel: { platform: "slack", channelId: "C0DST" },
			threadId: RELAYED,
			sourceThreadId: SOURCE,
			requestedBy: { platform: "slack", userId: "U0ALICE" },
			locale: "ja",
			createdAt: 1000,
			repliedAt: null,
			replyMessageId: null,
		});
		await expect(store.findByThread(SOURCE)).resolves.toBeNull();
	});

	it("最初の返信だけを取れ、取り消すとまた取れる", async () => {
		const store = await recorded();
		await expect(store.claimReply(RELAYED, "1.0")).resolves.toMatchObject({
			replyMessageId: "1.0",
			repliedAt: 1000,
		});
		await expect(store.claimReply(RELAYED, "2.0")).resolves.toBeNull();
		await store.releaseReply(RELAYED, "2.0");
		await expect(store.claimReply(RELAYED, "3.0")).resolves.toBeNull();
		await store.releaseReply(RELAYED, "1.0");
		await expect(store.claimReply(RELAYED, "3.0")).resolves.toMatchObject({
			replyMessageId: "3.0",
		});
	});

	it("同じスレッドを2度記録しない", async () => {
		const store = await recorded();
		await expect(
			store.record({
				channel: { platform: "slack", channelId: "C0DST" },
				threadId: RELAYED,
				sourceThreadId: SOURCE,
				requestedBy: { platform: "slack", userId: "U0BOB" },
				locale: "ja",
			}),
		).rejects.toThrow(/UNIQUE/);
	});
});

describe("notifyRelayReply", () => {
	it("最初の返信で、元スレッドに頼んだ人へのメンションと返信のリンクを投稿する", async () => {
		const store = await recorded();
		const post = poster();

		await expect(
			notifyRelayReply(
				{ store, post },
				{ threadId: RELAYED, messageId: REPLY_TS },
			),
		).resolves.toBe(true);

		expect(post).toHaveBeenCalledWith(
			SOURCE,
			"<@U0ALICE> <#C0DST> に届けた投稿に[返信](https://slack.com/archives/C0DST/p1700000200000300?thread_ts=1700000100.000200&cid=C0DST)が付きました",
		);
	});

	it("元スレッドの言語で知らせる", async () => {
		const store = await recorded("en");
		const post = poster();
		await notifyRelayReply(
			{ store, post },
			{ threadId: RELAYED, messageId: REPLY_TS },
		);
		expect(post.mock.calls[0]?.[1]).toMatch(
			/^<@U0ALICE> Someone \[replied\]\(https:\/\/slack\.com\/archives\/C0DST\//,
		);
	});

	it("2つ目からの返信と、届けた投稿でないスレッドの返信は知らせない", async () => {
		const store = await recorded();
		const post = poster();
		await notifyRelayReply(
			{ store, post },
			{ threadId: RELAYED, messageId: REPLY_TS },
		);

		await expect(
			notifyRelayReply(
				{ store, post },
				{ threadId: RELAYED, messageId: LATER_TS },
			),
		).resolves.toBe(false);
		await expect(
			notifyRelayReply(
				{ store, post },
				{ threadId: SOURCE, messageId: LATER_TS },
			),
		).resolves.toBe(false);
		expect(post).toHaveBeenCalledTimes(1);
	});

	it("投稿に失敗したら、次の返信で知らせられるよう取り消して投げる", async () => {
		const store = await recorded();
		const failing = vi.fn(async () => {
			throw new Error("Slack is down");
		});
		await expect(
			notifyRelayReply(
				{ store, post: failing },
				{ threadId: RELAYED, messageId: REPLY_TS },
			),
		).rejects.toThrow("Slack is down");

		await expect(
			notifyRelayReply(
				{ store, post: poster() },
				{ threadId: RELAYED, messageId: LATER_TS },
			),
		).resolves.toBe(true);
	});
});

type Answer = Response | (() => Response);

function fakeFetch(answers: Record<string, Answer>) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		const answer = answers[url.pathname];
		if (answer === undefined) {
			throw new Error(`unexpected request to ${url}`);
		}
		return typeof answer === "function" ? answer() : answer.clone();
	});
}

function check(
	env: Readonly<Partial<Env>>,
	answers: Record<string, Answer>,
	channel: ChatChannel,
) {
	return relayChannelCheckFor(env, { fetch: fakeFetch(answers) })(channel);
}

const SLACK_ENV = { SLACK_BOT_TOKEN: "xoxb-test" };
const SLACK_INFO = "/api/conversations.info";
const SLACK: ChatChannel = { platform: "slack", channelId: "C0DST" };

function slackChannel(fields: Record<string, unknown>) {
	return Response.json({
		ok: true,
		channel: { id: "C0DST", is_channel: true, ...fields },
	});
}

describe("relayChannelCheckFor の Slack", () => {
	it("workspace の公開チャンネルは届けてよい", async () => {
		const fetch = fakeFetch({ [SLACK_INFO]: slackChannel({}) });
		const verdict = await relayChannelCheckFor(SLACK_ENV, { fetch })(SLACK);
		expect(verdict).toEqual({ ok: true });
		expect(String(fetch.mock.calls[0]?.[0])).toContain("channel=C0DST");
	});

	it.each([
		[{ is_private: true }, "private"],
		[{ is_channel: false, is_im: true }, "direct"],
		[{ is_channel: false, is_mpim: true }, "direct"],
		[{ is_ext_shared: true }, "outside"],
		[{ is_archived: true }, "archived"],
	] as const)("%o は %s で断る", async (fields, reason) => {
		const answers = { [SLACK_INFO]: slackChannel(fields) };
		await expect(check(SLACK_ENV, answers, SLACK)).resolves.toEqual({
			ok: false,
			reason,
		});
	});

	it("見つからないチャンネル、Slack の失敗、token が無いときは確かめられないとして断る", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const notFound = {
			[SLACK_INFO]: Response.json({ ok: false, error: "channel_not_found" }),
		};
		const down = { [SLACK_INFO]: () => new Response("", { status: 500 }) };
		const refused = { ok: false, reason: "unknown" };

		await expect(check(SLACK_ENV, notFound, SLACK)).resolves.toEqual(refused);
		await expect(check(SLACK_ENV, down, SLACK)).resolves.toEqual(refused);
		await expect(check({}, down, SLACK)).resolves.toEqual(refused);
		expect(errors).toHaveBeenCalledTimes(2);
		errors.mockRestore();
	});
});

describe("relayChannelCheckFor の Discord", () => {
	const GUILD = "100000000000000001";
	const CHANNEL = "200000000000000002";
	const env = { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: GUILD };
	const discord: ChatChannel = { platform: "discord", channelId: CHANNEL };
	const VIEW = String(1 << 10);

	function answers(
		channel: Record<string, unknown>,
		everyone = VIEW,
	): Record<string, Answer> {
		return {
			[`/api/v10/channels/${CHANNEL}`]: Response.json({
				id: CHANNEL,
				type: 0,
				guild_id: GUILD,
				permission_overwrites: [],
				...channel,
			}),
			[`/api/v10/guilds/${GUILD}/roles`]: Response.json([
				{ id: "300000000000000003", permissions: "0" },
				{ id: GUILD, permissions: everyone },
			]),
		};
	}

	function overwrite(allow: string, deny: string) {
		return { permission_overwrites: [{ id: GUILD, type: 0, allow, deny }] };
	}

	it("@everyone が見られるサーバーのテキストチャンネルは届けてよい", async () => {
		await expect(check(env, answers({}), discord)).resolves.toEqual({
			ok: true,
		});
	});

	it("@everyone の閲覧を拒むチャンネルは非公開として断る", async () => {
		const denied = answers(overwrite("0", VIEW));
		await expect(check(env, denied, discord)).resolves.toEqual({
			ok: false,
			reason: "private",
		});
	});

	it("@everyone に閲覧がなくても、チャンネルで許していれば届けてよい", async () => {
		const allowed = answers(overwrite(VIEW, "0"), "0");
		await expect(check(env, allowed, discord)).resolves.toEqual({
			ok: true,
		});
	});

	it("ほかのサーバーのチャンネルと DM は断る", async () => {
		const other = answers({ guild_id: "999999999999999999" });
		await expect(check(env, other, discord)).resolves.toEqual({
			ok: false,
			reason: "outside",
		});
		const direct = answers({ type: 1, guild_id: null });
		await expect(check(env, direct, discord)).resolves.toEqual({
			ok: false,
			reason: "direct",
		});
	});

	it("bot が見られないチャンネルは確かめられないとして断る", async () => {
		const hidden = {
			[`/api/v10/channels/${CHANNEL}`]: () =>
				new Response("", { status: 403 }),
		};
		await expect(check(env, hidden, discord)).resolves.toEqual({
			ok: false,
			reason: "unknown",
		});
	});
});

describe("relayChannelCheckFor の Teams", () => {
	it("公開かどうかを確かめられないので断る", async () => {
		const fetch = fakeFetch({});
		const teams: ChatChannel = { platform: "teams", channelId: "19:a@thread" };
		await expect(relayChannelCheckFor({}, { fetch })(teams)).resolves.toEqual(
			{ ok: false, reason: "unknown" },
		);
		expect(fetch).not.toHaveBeenCalled();
	});
});

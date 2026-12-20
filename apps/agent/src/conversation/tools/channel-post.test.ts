import { describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../../channels/resolver";
import { fakeD1 } from "../../d1.test-helper";
import { alice } from "../../questions/thread.test-helper";
import type { RelayChannelVerdict } from "../../relays/channels";
import { D1RelayStore } from "../../relays/store";
import type { ToolContext } from "../../types";
import { postedRejection } from "../posted-error.test-helper";
import { channelPostTool } from "./channel-post";
import type { SendRelayDeps } from "./send-relay";

// Tuesday, December 8, 2026, 10:00 JST.
const NOW = Date.parse("2026-12-08T10:00+09:00");
const RELAYED = "slack:C0DST:1700000100.000200";

const context = () =>
	({
		threadId: "slack:C1:1.0",
		user: alice,
		locale: "ja",
		timeZone: "Asia/Tokyo",
	}) as unknown as ToolContext;

function relays(verdict: RelayChannelVerdict = { ok: true }) {
	const store = new D1RelayStore(fakeD1().db, () => NOW);
	const post = vi.fn(async (_channel: ChatChannel, _markdown: string) => {
		return RELAYED;
	});
	const check = vi.fn(async (_channel: ChatChannel) => verdict);
	const deps: SendRelayDeps = { check, post, store };
	return { deps, store, post, check };
}

describe("channel_post", () => {
	it("operation を取らず、text・channel_id・recipient_user_ids だけを受ける", () => {
		const tool = channelPostTool(relays().deps);
		expect(tool.name).toBe("channel_post");
		expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(
			["channel_id", "recipient_user_ids", "text"].sort(),
		);
	});

	it("公開チャンネルの直下に、頼んだ人と元スレッドのリンクつきで届け、元スレッドと対応づける", async () => {
		const { deps, store, post, check } = relays();
		const tool = channelPostTool(deps);

		const output = await tool.run(
			{
				text: "リリースは来週の火曜に決まりました",
				channel_id: "<#C0DST|release>",
				recipient_user_ids: ["<@U2>", "U2"],
			},
			context(),
		);

		const channel = { platform: "slack", channelId: "C0DST" };
		expect(check).toHaveBeenCalledWith(channel);
		expect(post).toHaveBeenCalledWith(
			channel,
			[
				"<@U2>",
				"リリースは来週の火曜に決まりました",
				"",
				"（<@U1> さんの依頼で agent が届けました: [元のスレッド](https://slack.com/archives/C1/p10)）",
			].join("\n"),
		);
		expect(output).toEqual({
			reply:
				"<#C0DST> に[届けました](https://slack.com/archives/C0DST/p1700000100000200)。返信が付いたらこのスレッドでお知らせします",
			channel_id: "C0DST",
			url: "https://slack.com/archives/C0DST/p1700000100000200",
		});
		await expect(store.findByThread(RELAYED)).resolves.toMatchObject({
			sourceThreadId: "slack:C1:1.0",
			requestedBy: alice,
			locale: "ja",
		});
	});

	it("非公開チャンネルは理由を返して届けず、そのままスレッドに伝える", async () => {
		const { deps, store, post } = relays({ ok: false, reason: "private" });
		const tool = channelPostTool(deps);

		await expect(
			postedRejection(
				tool.run({ text: "テストです", channel_id: "C0SECRET" }, context()),
			),
		).resolves.toBe(
			"<#C0SECRET> は非公開のチャンネルなので届けません。届けられるのは公開チャンネルだけです",
		);
		expect(post).not.toHaveBeenCalled();
		await expect(store.findByThread(RELAYED)).resolves.toBeNull();
	});

	it("チャンネルの名前や空の内容は、モデルに直させる理由で断る", async () => {
		const { deps, check, post } = relays();
		const tool = channelPostTool(deps);

		const named = tool.run(
			{ text: "テストです", channel_id: "#general" },
			context(),
		);
		await expect(postedRejection(named)).resolves.toBeNull();
		await expect(named).rejects.toThrow("チャンネルのメンションから ID");

		const empty = tool.run({ text: " ", channel_id: "C0DST" }, context());
		await expect(postedRejection(empty)).resolves.toBeNull();
		await expect(empty).rejects.toThrow("届ける内容が空です");

		expect(check).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
	});

	it("記録に失敗しても、届けたことは伝える", async () => {
		const { deps, post } = relays();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const tool = channelPostTool({
			...deps,
			store: {
				record: async () => {
					throw new Error("D1 is down");
				},
			},
		});

		await expect(
			tool.run({ text: "テストです", channel_id: "C0DST" }, context()),
		).resolves.toMatchObject({ channel_id: "C0DST" });
		expect(post).toHaveBeenCalledTimes(1);
		expect(errors).toHaveBeenCalledTimes(1);
		errors.mockRestore();
	});
});

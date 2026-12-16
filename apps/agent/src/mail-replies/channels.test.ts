import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { confidentialChannelCheckFor } from "./channels";

const env = { SLACK_BOT_TOKEN: "xoxb-test" } as Partial<Env>;

const PRIVATE = {
	id: "G1",
	is_channel: false,
	is_group: true,
	is_private: true,
	is_member: true,
	is_archived: false,
	is_ext_shared: false,
};

/** The check over a Slack that answers `conversations.info` with `body`, recording the requests. */
function check(body: object, status = 200) {
	const requests: { url: URL; authorization: string | null }[] = [];
	const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push({
			url: new URL(String(input)),
			authorization: new Headers(init?.headers).get("Authorization"),
		});
		return Response.json(body, { status });
	};
	const fetcher = vi.fn(respond) as unknown as typeof fetch;
	return {
		requests,
		check: confidentialChannelCheckFor(env, { fetch: fetcher }),
	};
}

describe("confidentialChannelCheckFor", () => {
	it("agent が入った、社外と共有していない、アーカイブされていない非公開チャンネルだけを通す", async () => {
		const { check: verdict, requests } = check({ ok: true, channel: PRIVATE });

		await expect(
			verdict({ platform: "slack", channelId: "G1" }),
		).resolves.toEqual({ ok: true });
		expect(requests[0]?.url.pathname).toBe("/api/conversations.info");
		expect(requests[0]?.url.searchParams.get("channel")).toBe("G1");
		expect(requests[0]?.authorization).toBe("Bearer xoxb-test");
	});

	it.each([
		[
			"public",
			{ ...PRIVATE, is_channel: true, is_group: false, is_private: false },
		],
		["outside", { ...PRIVATE, is_ext_shared: true }],
		["outside", { ...PRIVATE, is_pending_ext_shared: true }],
		["archived", { ...PRIVATE, is_archived: true }],
		["notMember", { ...PRIVATE, is_member: false }],
		["direct", { id: "D1", is_im: true }],
	])("%s のチャンネルを断る", async (reason, channel) => {
		const { check: verdict } = check({ ok: true, channel });

		await expect(
			verdict({ platform: "slack", channelId: "G1" }),
		).resolves.toEqual({ ok: false, reason });
	});

	it("見えないチャンネルは notFound、Slack が答えないときと Slack 以外は unknown", async () => {
		await expect(
			check({ ok: false, error: "channel_not_found" }).check({
				platform: "slack",
				channelId: "G1",
			}),
		).resolves.toEqual({ ok: false, reason: "notFound" });

		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(
			check({}, 500).check({ platform: "slack", channelId: "G1" }),
		).resolves.toEqual({ ok: false, reason: "unknown" });
		await expect(
			check({ ok: false, error: "missing_scope" }).check({
				platform: "slack",
				channelId: "G1",
			}),
		).resolves.toEqual({ ok: false, reason: "unknown" });
		error.mockRestore();

		const { check: verdict, requests } = check({ ok: true, channel: PRIVATE });
		await expect(
			verdict({ platform: "discord", channelId: "123456" }),
		).resolves.toEqual({ ok: false, reason: "unknown" });
		expect(requests).toEqual([]);
	});
});

import { describe, expect, it, vi } from "vitest";
import { D1ApiTokenStore } from "../api-tokens/store";
import { createApp, type Ingress } from "../app";
import type { ChatChannel } from "../channels/resolver";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser, Env } from "../types";
import type { ApiTurnJob, TurnApiChecks } from "./route";
import { D1ApiTurnStore } from "./store";

const SECRET = `agt_${"R0ute".repeat(8)}xyz`;
const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const channel: ChatChannel = { platform: "slack", channelId: "C0DEV" };
const THREAD_ID = "slack:C0DEV:1700000100.000001";

async function setup(checks: Partial<TurnApiChecks> = {}) {
	const { db } = fakeD1();
	const tokens = new D1ApiTokenStore({ db, newSecret: () => SECRET });
	const issued = await tokens.issue({
		name: "監視 bot",
		issuedBy: alice,
		channel,
		locale: "ja",
	});
	if (issued === null) {
		throw new Error("the token was not issued");
	}
	const channelPosts: { channel: ChatChannel; markdown: string }[] = [];
	const jobs: ApiTurnJob[] = [];
	const runUnattended = vi.fn<Ingress["runUnattended"]>(
		async () => "晴れです",
	);
	const ingress = {
		async postToChannel(to: ChatChannel, markdown: string) {
			channelPosts.push({ channel: to, markdown });
			return THREAD_ID;
		},
		async postToThread() {},
		runUnattended,
		async takeApiTurn(job: ApiTurnJob) {
			jobs.push(job);
		},
	} as unknown as Ingress;
	const app = createApp(() => ingress, {
		turnApiStoresFor: () => ({ tokens, turns: new D1ApiTurnStore({ db }) }),
		turnApiChecksFor: () => ({
			isAdmin: async () => true,
			mayUse: async () => true,
			isPublic: async () => true,
			allowsApi: async () => true,
			...checks,
		}),
	});
	const executionCtx = {
		waitUntil: () => {},
		passThroughOnException: () => {},
		props: {},
	} as unknown as ExecutionContext;
	const send = (key = "key-1") =>
		app.request(
			"https://agent.example.com/api/turns",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${SECRET}`,
					"Idempotency-Key": key,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ prompt: "東京の今日の天気は？" }),
			},
			{} as Env,
			executionCtx,
		);
	return {
		tokens,
		token: issued.token,
		channelPosts,
		jobs,
		runUnattended,
		send,
	};
}

describe("createApp の POST /api/turns", () => {
	it("トークンのチャンネルに依頼を投稿し、実行を ingress の予定に渡して 202 を返す", async () => {
		const t = await setup();
		const response = await t.send();
		expect(response.status).toBe(202);
		expect(t.channelPosts).toEqual([
			{ channel, markdown: expect.stringContaining("東京の今日の天気は？") },
		]);
		expect(t.jobs).toEqual([
			{
				id: expect.any(Number),
				token: t.token,
				threadId: THREAD_ID,
				prompt: "東京の今日の天気は？",
			},
		]);
		expect(t.runUnattended).not.toHaveBeenCalled();
	});

	it("同じ Idempotency-Key でもう 1 度呼んでも、投稿も実行も増えない", async () => {
		const t = await setup();
		await t.send();
		const again = await t.send();
		expect(again.status).toBe(202);
		expect(t.channelPosts).toHaveLength(1);
		expect(t.jobs).toHaveLength(1);
	});

	it("取り消したトークンは 401 で断る", async () => {
		const t = await setup();
		await t.tokens.revoke("slack", "監視 bot");
		const response = await t.send();
		expect(response.status).toBe(401);
		expect(t.channelPosts).toEqual([]);
	});

	it("チャンネルで API を止めていれば 403 で断る", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = await setup({ allowsApi: async () => false });
		const response = await t.send();
		expect(response.status).toBe(403);
		expect(t.channelPosts).toEqual([]);
		expect(t.jobs).toEqual([]);
	});
});

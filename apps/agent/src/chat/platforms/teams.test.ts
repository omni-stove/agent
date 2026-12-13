import type { TeamsAdapter } from "@chat-adapter/teams";
import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import type { Env } from "../../types";
import {
	DEFAULT_TEAMS_SERVICE_URL,
	teamsPlatform,
	withDisplayNames,
} from "./teams";
import { missingSecrets } from "./types";

const CHANNEL_ID = "19:a1b2c3d4e5f60718293a4b5c6d7e8f90@thread.tacv2";
const ROOT_ID = "1700000000000";
const SERVICE_URL = "https://smba.trafficmanager.net/apac/";

/** Writes a thread ID as the Teams adapter does from an activity's conversation ID and service URL. */
function adapterThreadId(conversationId: string, serviceUrl: string): string {
	const encode = (value: string) =>
		Buffer.from(value, "utf8").toString("base64url");
	return `teams:${encode(conversationId)}:${encode(serviceUrl)}`;
}

/** A thread ID of a reply thread in the channel, as an incoming channel message activity gives it. */
const THREAD_ID = adapterThreadId(
	`${CHANNEL_ID};messageid=${ROOT_ID}`,
	SERVICE_URL,
);

const TENANT_ID = "00000000-0000-0000-0000-0000000000aa";

const teamsEnv = {
	TEAMS_APP_ID: "00000000-0000-0000-0000-000000000001",
	TEAMS_APP_PASSWORD: "password",
	TEAMS_APP_TENANT_ID: TENANT_ID,
} as Env;

describe("teamsPlatform", () => {
	it("必須 secret はアプリの ID と password とテナント ID の3つで、service URL は任意", () => {
		expect(teamsPlatform.name).toBe("teams");
		expect(missingSecrets(teamsPlatform, teamsEnv)).toEqual([]);
		expect(
			missingSecrets(teamsPlatform, { TEAMS_APP_ID: "app" } as Env),
		).toEqual(["TEAMS_APP_PASSWORD", "TEAMS_APP_TENANT_ID"]);
		expect(
			missingSecrets(teamsPlatform, {
				...teamsEnv,
				TEAMS_APP_TENANT_ID: " ",
			}),
		).toEqual(["TEAMS_APP_TENANT_ID"]);
	});

	describe("parseThreadId", () => {
		it("チャンネルのスレッドから、チャンネル ID と最初の投稿へのリンクを返す", () => {
			expect(teamsPlatform.parseThreadId(THREAD_ID)).toEqual({
				channel: { platform: "teams", channelId: CHANNEL_ID },
				url: `https://teams.microsoft.com/l/message/${CHANNEL_ID}/${ROOT_ID}`,
			});
		});

		it("旧形式の @thread.skype のチャンネルも読む", () => {
			const channelId = "19:General_0123456789abcdef@thread.skype";
			expect(
				teamsPlatform.parseThreadId(
					adapterThreadId(`${channelId};messageid=42`, SERVICE_URL),
				),
			).toEqual({
				channel: { platform: "teams", channelId },
				url: `https://teams.microsoft.com/l/message/${channelId}/42`,
			});
		});

		it.each([
			[
				"チャンネル直下（スレッドの無い）",
				adapterThreadId(CHANNEL_ID, SERVICE_URL),
			],
			[
				"個人チャット",
				adapterThreadId("a:1AbCdEfGhIjKlMnOpQrStUvWxYz", SERVICE_URL),
			],
			[
				"グループチャット",
				adapterThreadId(
					"19:0123456789abcdef@thread.v2;messageid=1700000000000",
					SERVICE_URL,
				),
			],
			["他のプラットフォーム", "slack:C0DEV:1700000000.000100"],
			["base64url でない ID", `teams:${CHANNEL_ID};messageid=1:x`],
			["部分の足りない ID", THREAD_ID.slice(0, THREAD_ID.lastIndexOf(":"))],
			[
				"空の service URL",
				`${THREAD_ID.slice(0, THREAD_ID.lastIndexOf(":"))}:`,
			],
		])("%s のスレッドは読まない", (_, threadId) => {
			expect(teamsPlatform.parseThreadId(threadId)).toBeNull();
		});
	});

	describe("messageLink", () => {
		it("返信へのリンクは親の投稿を添えてスレッドの中で開く", () => {
			expect(teamsPlatform.messageLink(THREAD_ID, "1700000100000")).toBe(
				`https://teams.microsoft.com/l/message/${CHANNEL_ID}/1700000100000?parentMessageId=${ROOT_ID}`,
			);
		});

		it("最初の投稿へのリンクには親を添えない", () => {
			expect(teamsPlatform.messageLink(THREAD_ID, ROOT_ID)).toBe(
				`https://teams.microsoft.com/l/message/${CHANNEL_ID}/${ROOT_ID}`,
			);
		});

		it("メッセージ ID が空か、チャンネルのスレッドでなければ作らない", () => {
			expect(teamsPlatform.messageLink(THREAD_ID, "")).toBeNull();
			expect(
				teamsPlatform.messageLink(
					adapterThreadId(CHANNEL_ID, SERVICE_URL),
					"1700000100000",
				),
			).toBeNull();
		});
	});

	describe("メンション", () => {
		it("外へ出すメンションは、通知しないユーザー ID だけにする", () => {
			expect(teamsPlatform.mention("29:1AbC-dEf_GhI")).toBe("29:1AbC-dEf_GhI");
		});

		it("29: の形のユーザー ID を取り出す", () => {
			expect(teamsPlatform.mentionedUserId("29:1AbC-dEf_GhI")).toBe(
				"29:1AbC-dEf_GhI",
			);
			expect(teamsPlatform.mentionedUserId("@29:1AbC-dEf_GhI")).toBe(
				"29:1AbC-dEf_GhI",
			);
		});

		it.each([
			"<at>Taro</at>",
			"@taro",
			"<@U0TARO>",
			"28:bot-id",
			"29:",
			"29:abc def",
		])("%j からはユーザー ID を取り出さない", (text) => {
			expect(teamsPlatform.mentionedUserId(text)).toBeNull();
		});

		it("先頭の <at>…</at> と @name を外し、後のメンションは残す", () => {
			expect(teamsPlatform.stripLeadingMention("<at>agent</at> 直して")).toBe(
				"直して",
			);
			expect(
				teamsPlatform.stripLeadingMention(
					"<at>agent</at> <at>Taro</at> を登録して",
				),
			).toBe("<at>Taro</at> を登録して");
			expect(teamsPlatform.stripLeadingMention("@agent 直して")).toBe("直して");
			expect(teamsPlatform.stripLeadingMention("直して")).toBe("直して");
		});
	});

	describe("channelThreadId", () => {
		it("チャンネル ID と TEAMS_SERVICE_URL から、アダプタが読める形のスレッド ID を作る", () => {
			const threadId = teamsPlatform.channelThreadId(CHANNEL_ID, {
				TEAMS_SERVICE_URL: SERVICE_URL,
			});
			expect(threadId).toBe(adapterThreadId(CHANNEL_ID, SERVICE_URL));
		});

		it("TEAMS_SERVICE_URL が無ければ既定の service URL を使う", () => {
			const expected = adapterThreadId(CHANNEL_ID, DEFAULT_TEAMS_SERVICE_URL);
			expect(teamsPlatform.channelThreadId(CHANNEL_ID, {})).toBe(expected);
			expect(
				teamsPlatform.channelThreadId(CHANNEL_ID, { TEAMS_SERVICE_URL: " " }),
			).toBe(expected);
			expect(DEFAULT_TEAMS_SERVICE_URL).toBe(
				"https://smba.trafficmanager.net/teams/",
			);
		});
	});

	describe("postThreadId", () => {
		it("チャンネル直下の投稿への返信は、その投稿を根にしたチャンネルのスレッドになる", () => {
			const threadId = teamsPlatform.postThreadId(CHANNEL_ID, "1700000000001", {
				TEAMS_SERVICE_URL: SERVICE_URL,
			});
			expect(threadId).toBe(
				adapterThreadId(`${CHANNEL_ID};messageid=1700000000001`, SERVICE_URL),
			);
			expect(teamsPlatform.parseThreadId(threadId)?.channel).toEqual({
				platform: "teams",
				channelId: CHANNEL_ID,
			});
		});
	});

	describe("verifyWebhook", () => {
		const activity = (
			channelData: unknown,
			conversationTenantId: string | null = TENANT_ID,
		) =>
			new TextEncoder().encode(
				JSON.stringify({
					type: "message",
					id: "1700000100000",
					serviceUrl: SERVICE_URL,
					channelId: "msteams",
					conversation: {
						conversationType: "channel",
						id: `${CHANNEL_ID};messageid=${ROOT_ID}`,
						tenantId: conversationTenantId,
					},
					text: "<at>agent</at> 直して",
					channelData,
				}),
			);
		const standard = activity({
			teamsChannelId: CHANNEL_ID,
			teamsTeamId: "19:team@thread.tacv2",
			channel: { id: CHANNEL_ID },
			tenant: { id: TENANT_ID },
		});
		const bearer = new Headers({ Authorization: "Bearer eyJhbGciOi.x.y" });

		it("Bearer のあるものは JWT の検証をアダプタに任せて通す", async () => {
			await expect(
				teamsPlatform.verifyWebhook(
					{ headers: bearer, body: standard },
					teamsEnv,
				),
			).resolves.toEqual({ ok: true });
		});

		it.each([
			["Authorization が無い", new Headers()],
			["Bearer でない", new Headers({ Authorization: "Basic dXNlcjpwYXNz" })],
			["トークンが空", new Headers({ Authorization: "Bearer " })],
		])("%s ものは 401 で断る", async (_, headers) => {
			await expect(
				teamsPlatform.verifyWebhook({ headers, body: standard }, teamsEnv),
			).resolves.toMatchObject({ ok: false, status: 401 });
		});

		it.each([
			["private", { channel: { id: CHANNEL_ID, type: "private" } }],
			["shared", { channel: { id: CHANNEL_ID, type: "Shared" } }],
			["private", { channel: { id: CHANNEL_ID, membershipType: "private" } }],
		])(
			"channelData が %s チャンネルと示すものは 403 で断る",
			async (_, data) => {
				await expect(
					teamsPlatform.verifyWebhook(
						{ headers: bearer, body: activity(data) },
						teamsEnv,
					),
				).resolves.toMatchObject({ ok: false, status: 403 });
			},
		);

		it("standard チャンネルと示すものは通す", async () => {
			await expect(
				teamsPlatform.verifyWebhook(
					{
						headers: bearer,
						body: activity({ channel: { id: CHANNEL_ID, type: "standard" } }),
					},
					teamsEnv,
				),
			).resolves.toEqual({ ok: true });
		});

		it("conversation に tenant が無ければ channelData の tenant で確かめる", async () => {
			await expect(
				teamsPlatform.verifyWebhook(
					{
						headers: bearer,
						body: activity({ tenant: { id: TENANT_ID.toUpperCase() } }, null),
					},
					teamsEnv,
				),
			).resolves.toEqual({ ok: true });
		});

		it.each([
			[
				"conversation が他の tenant を示す",
				activity({ tenant: { id: TENANT_ID } }, "other-tenant"),
			],
			[
				"channelData が他の tenant を示す",
				activity({ tenant: { id: "other-tenant" } }, null),
			],
			["tenant を示さない", activity({}, null)],
			["JSON でない", new TextEncoder().encode("not json")],
		])("%s ものは 403 で断り、tenant ID だけをログに残す", async (_, body) => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				await expect(
					teamsPlatform.verifyWebhook({ headers: bearer, body }, teamsEnv),
				).resolves.toMatchObject({ ok: false, status: 403 });
				expect(warn).toHaveBeenCalledTimes(1);
				expect(warn.mock.calls[0]).toHaveLength(1);
				expect(String(warn.mock.calls[0][0])).not.toContain("直して");
			} finally {
				warn.mockRestore();
			}
		});
	});

	describe("添付ファイル", () => {
		it("ダウンローダを持たず、読めない理由を返す", () => {
			expect(teamsPlatform.fileDownloader(teamsEnv, () => "ja")).toBeNull();
			expect(teamsPlatform.unreadableFileReason?.("ja")).toBe(
				"Teams のチャンネルに添付されたファイルは読めません",
			);
			expect(teamsPlatform.unreadableFileReason?.("en")).toBe(
				"Files attached in a Teams channel can't be read",
			);
		});
	});

	it("アダプタを作る", () => {
		expect(teamsPlatform.createAdapter(teamsEnv).name).toBe("teams");
	});
});

describe("withDisplayNames", () => {
	const ALICE = "29:1AliceAbc-_";

	function setup(response = new Response(null, { status: 200 })) {
		const { db, sqlite } = fakeD1();
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('teams', ?, 'alice', 0)",
			)
			.run(ALICE);
		const sent: unknown[] = [];
		const adapter = {
			handleWebhook: async () => response,
			postMessage: async (_threadId: string, input: unknown) => {
				sent.push(input);
				return { id: "1" };
			},
			postEphemeral: async (
				_threadId: string,
				_userId: string,
				input: unknown,
			) => {
				sent.push(input);
				return { id: "1" };
			},
			postChannelMessage: async (_channelId: string, input: unknown) => {
				sent.push(input);
				return { id: "1" };
			},
			editMessage: async (
				_threadId: string,
				_messageId: string,
				input: unknown,
			) => {
				sent.push(input);
				return { id: "1" };
			},
		};
		const wrapped = withDisplayNames(adapter as unknown as TeamsAdapter, db);
		return { db, sqlite, sent, wrapped };
	}

	function activity(body: unknown): Request {
		return new Request("https://agent.example/webhooks/teams", {
			method: "POST",
			body: JSON.stringify(body),
		});
	}

	it("受け付けた投稿の送信者とメンション先の名前を保存し、以後の投稿で ID を名前に置き換える", async () => {
		const { sqlite, sent, wrapped } = setup();
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('teams', '29:bob', 'bob', 0)",
			)
			.run();
		const tasks: Promise<unknown>[] = [];
		await wrapped.handleWebhook(
			activity({
				type: "message",
				from: { id: ALICE, name: "山田 花子" },
				entities: [
					{ type: "mention", mentioned: { id: "28:bot", name: "agent" } },
					{ type: "mention", mentioned: { id: "29:bob", name: "佐藤 太郎" } },
				],
			}),
			{ waitUntil: (task) => tasks.push(task) },
		);
		await Promise.all(tasks);

		await wrapped.postMessage(THREAD_ID, {
			markdown: `${ALICE} と 29:bob と 29:unknown`,
		});
		expect(sent).toEqual([
			{ markdown: "山田 花子 と 佐藤 太郎 と 29:unknown" },
		]);
	});

	it("JWT の検証で断られた投稿の名前は保存しない", async () => {
		const { sent, wrapped } = setup(new Response(null, { status: 401 }));
		await wrapped.handleWebhook(
			activity({ type: "message", from: { id: ALICE, name: "偽物" } }),
		);
		await wrapped.postMessage(THREAD_ID, { markdown: ALICE });
		expect(sent).toEqual([{ markdown: ALICE }]);
	});

	it("カードは読む文字だけを置き換え、ボタンの ID と値は変えない", async () => {
		const { sqlite, sent, wrapped } = setup();
		sqlite.prepare("UPDATE user_links SET display_name = '山田 花子'").run();
		const card = {
			type: "card",
			title: `${ALICE} の依頼`,
			children: [
				{ type: "text", content: `押せるのは ${ALICE} だけです` },
				{ type: "field", label: "依頼者", value: ALICE },
				{
					type: "actions",
					children: [{ type: "button", id: ALICE, label: "OK", value: ALICE }],
				},
			],
		};
		await wrapped.editMessage(THREAD_ID, "1", card as never);
		await wrapped.postEphemeral?.(THREAD_ID, ALICE, `${ALICE} へ`);
		await wrapped.postChannelMessage?.(THREAD_ID, { markdown: ALICE });
		expect(sent).toEqual([
			{
				type: "card",
				title: "山田 花子 の依頼",
				children: [
					{ type: "text", content: "押せるのは 山田 花子 だけです" },
					{ type: "field", label: "依頼者", value: "山田 花子" },
					{
						type: "actions",
						children: [
							{ type: "button", id: ALICE, label: "OK", value: ALICE },
						],
					},
				],
			},
			"山田 花子 へ",
			{ markdown: "山田 花子" },
		]);
	});

	it("ID を含まない投稿はそのまま渡す", async () => {
		const { sent, wrapped } = setup();
		const message = { markdown: "a:29:x と abc29:def" };
		await wrapped.postMessage(THREAD_ID, message);
		expect(sent[0]).toBe(message);
	});
});

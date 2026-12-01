import { describe, expect, it } from "vitest";
import type { Env } from "../../types";
import { DEFAULT_TEAMS_SERVICE_URL, teamsPlatform } from "./teams";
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

const teamsEnv = {
	TEAMS_APP_ID: "00000000-0000-0000-0000-000000000001",
	TEAMS_APP_PASSWORD: "password",
} as Env;

describe("teamsPlatform", () => {
	it("必須 secret はアプリの ID と password の2つで、テナント ID と service URL は任意", () => {
		expect(teamsPlatform.name).toBe("teams");
		expect(missingSecrets(teamsPlatform, teamsEnv)).toEqual([]);
		expect(
			missingSecrets(teamsPlatform, { TEAMS_APP_ID: "app" } as Env),
		).toEqual(["TEAMS_APP_PASSWORD"]);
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

	describe("verifyWebhook", () => {
		const activity = (channelData: unknown) =>
			new TextEncoder().encode(
				JSON.stringify({
					type: "message",
					id: "1700000100000",
					serviceUrl: SERVICE_URL,
					channelId: "msteams",
					conversation: {
						conversationType: "channel",
						id: `${CHANNEL_ID};messageid=${ROOT_ID}`,
					},
					text: "<at>agent</at> 直して",
					channelData,
				}),
			);
		const standard = activity({
			teamsChannelId: CHANNEL_ID,
			teamsTeamId: "19:team@thread.tacv2",
			channel: { id: CHANNEL_ID },
			tenant: { id: "tenant" },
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

		it("standard チャンネルと示すものや、JSON でない本文は通す", async () => {
			for (const body of [
				activity({ channel: { id: CHANNEL_ID, type: "standard" } }),
				new TextEncoder().encode("not json"),
			]) {
				await expect(
					teamsPlatform.verifyWebhook({ headers: bearer, body }, teamsEnv),
				).resolves.toEqual({ ok: true });
			}
		});
	});

	describe("添付ファイル", () => {
		it("ダウンローダを持たず、読めない理由を返す", () => {
			expect(teamsPlatform.fileDownloader(teamsEnv)).toBeNull();
			expect(teamsPlatform.unreadableFileReason).toBe(
				"Teams のチャンネルに添付されたファイルは読めません",
			);
		});
	});

	it("アダプタを作る", () => {
		expect(teamsPlatform.createAdapter(teamsEnv).name).toBe("teams");
		expect(
			teamsPlatform.createAdapter({
				...teamsEnv,
				TEAMS_APP_TENANT_ID: "00000000-0000-0000-0000-0000000000aa",
			}).name,
		).toBe("teams");
	});
});

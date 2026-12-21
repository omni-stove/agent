import type { ModalElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationTurn } from "../conversation/conversation";
import { fakeD1 } from "../d1.test-helper";
import { imageTemplatesFor } from "../images/templates";
import { D1SettingsStore } from "../settings/store";
import { D1UserSettingsStore } from "../settings/user-settings";
import { D1UserRegistry } from "../users/registry";
import { type ChatCommand, commandsOn, commandWords } from "./commands";
import {
	ChatIngress,
	type ChatThread,
	DONE_REACTION,
	MENTION_REACTION,
	type ThreadHandle,
} from "./ingress";
import { chatWords } from "./messages";

const GUILD = "1200000000000000000";
const CHANNEL = "1300000000000000000";
const THREAD = "1400000000000000000";
const POST = "1600000000000000001";
const RESPONSE_URL = "https://hooks.slack.com/commands/T0/1/x";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** An ingress that records, in order, what is posted, answered, started, subscribed and reacted. */
function setup(
	options: {
		allowed?: boolean;
		postFails?: boolean;
		postId?: string;
		imagesOff?: boolean;
	} = {},
) {
	const turns: ConversationTurn[] = [];
	const log: string[] = [];
	const answers: { method?: string; url: string; body: unknown }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit) => {
			answers.push({
				method: init.method,
				url,
				body: init.body === undefined ? null : JSON.parse(String(init.body)),
			});
			return new Response(null, { status: 204 });
		}),
	);
	const handle = {
		locale: () => "ja",
		async converse(turn: ConversationTurn) {
			turns.push(turn);
			return {
				text: "答えです",
				ephemeral: null,
				posts: [],
				toolCalls: [],
				usage: [],
				card: null,
			};
		},
	} as unknown as ThreadHandle;
	const openThread = (id: string): ChatThread => ({
		id,
		post: async ({ markdown }) => log.push(`reply ${id} ${markdown}`),
		postEphemeral: async () => null,
		subscribe: async () => log.push(`subscribe ${id}`),
		unsubscribe: async () => undefined,
		adapter: {
			addReaction: async (_, messageId, emoji) => {
				log.push(`+${emoji} ${messageId}`);
			},
			removeReaction: async (_, messageId, emoji) => {
				log.push(`-${emoji} ${messageId}`);
			},
		},
	});
	const templates = imageTemplatesFor(
		{ DB: fakeD1().db },
		{ platform: "slack", channelId: "C0DEV" },
	);
	const { db } = fakeD1();
	const userSettings = new D1UserSettingsStore(db);
	const ingress = new ChatIngress({
		config: {
			users: new D1UserRegistry({ db }),
			admins: async () => false,
			root: async () => false,
			settings: new D1SettingsStore(db),
			userSettings,
		},
		imageTemplates: async () => (options.imagesOff === true ? null : templates),
		threads: async () => handle,
		poster: () => ({
			openDM: async () => "",
			editMessage: async () => undefined,
			postMessage: async (id, message) => {
				if (options.postFails === true) {
					throw new Error("not_in_channel");
				}
				log.push(`post ${id} ${(message as { markdown: string }).markdown}`);
				return { id: options.postId ?? POST };
			},
			startThread: async (id) => {
				log.push(`start ${id}`);
			},
		}),
		env: { DISCORD_GUILD_ID: GUILD, DISCORD_APPLICATION_ID: "11" },
		membership: async () => options.allowed ?? true,
		openThread,
	});
	return { ingress, turns, log, answers, templates, userSettings };
}

const onDiscord = (
	command: string,
	text: string,
	thread = "",
): ChatCommand => ({
	command,
	text,
	user: { userId: "15", fullName: "Alice" },
	channel: { id: `discord:${GUILD}:${CHANNEL}${thread}` },
	raw: { token: "tok" },
});
const onSlack = (
	command: string,
	text: string,
	channelId = "C0DEV",
): ChatCommand => ({
	command,
	text,
	user: { userId: "U0ALICE" },
	channel: { id: `slack:${channelId}` },
	raw: { response_url: RESPONSE_URL },
});

describe("ChatIngress.command", () => {
	it("Slack では依頼をチャンネルに投稿し、そのスレッドで答えて購読する", async () => {
		const ts = "1700000000.000100";
		const t = setup({ postId: ts });
		await t.ingress.command(onSlack("/plan", "設定画面を直したい <!channel>"));
		const threadId = `slack:C0DEV:${ts}`;
		expect(t.turns).toMatchObject([
			{
				threadId,
				channel: { platform: "slack", channelId: "C0DEV" },
				user: { platform: "slack", userId: "U0ALICE" },
				posts: ["次の開発を計画して: 設定画面を直したい <!channel>"],
			},
		]);
		expect(t.log[0]).toContain("post slack:C0DEV: <@U0ALICE> さんの依頼");
		expect(t.log[0]).not.toContain("<!channel>");
		expect(t.log.slice(1)).toEqual([
			`start ${threadId}`,
			`subscribe ${threadId}`,
			`+${MENTION_REACTION} ${ts}`,
			`reply ${threadId} 答えです`,
			`-${MENTION_REACTION} ${ts}`,
			`+${DONE_REACTION} ${ts}`,
		]);
		expect(t.answers).toEqual([]);
	});

	it("Discord では投稿からスレッドを始め、考え中の表示を消す", async () => {
		const t = setup();
		await t.ingress.command(onDiscord("/prs", ""));
		expect(t.log[1]).toBe(`start discord:${GUILD}:${CHANNEL}:${POST}`);
		expect(t.turns).toMatchObject([
			{ posts: ["開発状況は？"], userName: "Alice" },
		]);
		expect(t.answers).toMatchObject([{ method: "DELETE" }]);
	});

	it("Discord のスレッドの中ではそのスレッドで答える", async () => {
		const t = setup();
		await t.ingress.command(onDiscord("/ask", "仕様は？", `:${THREAD}`));
		const threadId = `discord:${GUILD}:${CHANNEL}:${THREAD}`;
		expect(t.log[0]).toContain(`post ${threadId} `);
		expect(t.log.some((line) => line.startsWith("start"))).toBe(false);
		expect(t.turns[0]?.threadId).toBe(threadId);
	});

	it.each(commandsOn("discord"))(
		"/%s だけでも、依頼として答える",
		async (name) => {
			const t = setup();
			await t.ingress.command(onDiscord(`/${name}`, " "));
			expect(t.turns.map(({ posts }) => posts)).toEqual([
				[commandWords("ja")[name].askAlone],
			]);
		},
	);

	it("英語で頼まれたら英語の依頼にする", async () => {
		const t = setup();
		await t.ingress.command(onSlack("/plan", "Rebuild the settings screen"));
		expect(t.turns[0]?.posts).toEqual([
			"Plan this development work: Rebuild the settings screen",
		]);
	});

	it.each([
		["DM", onSlack("/prs", "", "D0DM"), {}, chatWords("ja").commandElsewhere],
		[
			"投稿できない",
			onSlack("/prs", ""),
			{ postFails: true },
			chatWords("ja").commandFailed,
		],
	])("%s ときは本人にだけ理由を見せる", async (_, event, options, text) => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(options);
		await t.ingress.command(event);
		expect(t.answers).toEqual([
			{
				method: "POST",
				url: RESPONSE_URL,
				body: { response_type: "ephemeral", text },
			},
		]);
		expect(t.turns).toEqual([]);
		expect(t.log).toEqual([]);
	});

	it("agent を使えない人には何も見せず、Discord の考え中の表示だけ消す", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const t = setup({ allowed: false });
		await t.ingress.command(onDiscord("/prs", ""));
		expect(t.log).toEqual([]);
		expect(t.turns).toEqual([]);
		expect(t.answers).toMatchObject([{ method: "DELETE" }]);
	});

	it("Slack の /imagen-template だけなら登録のモーダルを開き、登録したら本人にだけ知らせる", async () => {
		const t = setup();
		const opened: ModalElement[] = [];
		await t.ingress.command({
			...onSlack("/imagen-template", ""),
			openModal: async (modal) => opened.push(modal),
		});
		expect(t.log).toEqual([]);
		expect(opened).toMatchObject([{ callbackId: "image_template" }]);

		const submit = () =>
			t.ingress.submitImageTemplate({
				privateMetadata: opened[0]?.privateMetadata,
				values: {
					template_name: "バナー",
					template_description: "フラット",
					template_use: "general",
					template_aspect: "landscape",
				},
				user: { userId: "U0ALICE" },
			});
		expect(await submit()).toBeUndefined();
		expect(await t.templates.list()).toEqual([
			{
				name: "バナー",
				description: "フラット",
				use: "general",
				aspect: "landscape",
			},
		]);
		expect(t.answers).toMatchObject([
			{
				url: RESPONSE_URL,
				body: {
					response_type: "ephemeral",
					text: expect.stringContaining("「バナー」を保存しました"),
				},
			},
		]);
		expect(await submit()).toMatchObject({ action: "errors" });
	});

	it("テンプレートがあれば /imagen-template は一覧を開き、選んだものを編集させる", async () => {
		const t = setup();
		const alice = { platform: "slack" as const, userId: "U0ALICE" };
		await t.templates.create(
			{ name: "バナー", description: "フラット", use: "general", aspect: null },
			alice,
		);
		const opened: ModalElement[] = [];
		await t.ingress.command({
			...onSlack("/imagen-template", ""),
			openModal: async (modal) => opened.push(modal),
		});
		expect(opened).toMatchObject([{ callbackId: "image_template_list" }]);
		expect(JSON.stringify(opened[0])).toContain("バナー");

		const pick = (value: string) =>
			t.ingress.submitImageTemplateList({
				privateMetadata: opened[0]?.privateMetadata,
				values: { template_pick: value },
				user: { userId: "U0ALICE" },
			});
		expect(await pick("new")).toMatchObject({
			action: "update",
			modal: { callbackId: "image_template", title: "画像テンプレートの登録" },
		});
		expect(await pick("template:なし")).toMatchObject({ action: "errors" });
		const edit = await pick("template:バナー");
		expect(edit).toMatchObject({
			action: "update",
			modal: { callbackId: "image_template", title: "画像テンプレートの編集" },
		});
		expect(JSON.stringify(edit)).toContain("フラット");

		const modal = edit?.action === "update" ? edit.modal : undefined;
		expect(
			await t.ingress.submitImageTemplate({
				privateMetadata: modal?.privateMetadata,
				values: {
					template_description: "水彩",
					template_use: "unused",
					template_aspect: "square",
				},
				user: { userId: "U0ALICE" },
			}),
		).toBeUndefined();
		expect(await t.templates.list()).toEqual([
			{ name: "バナー", description: "水彩", use: null, aspect: "square" },
		]);
		expect(t.answers).toMatchObject([
			{ body: { text: expect.stringContaining("「バナー」を変更しました") } },
		]);
	});

	it("/imagen-template の一覧で削除を選ぶと確認を挟んで消し、デフォルトからも外して本人にだけ知らせる", async () => {
		const t = setup();
		const alice = { platform: "slack" as const, userId: "U0ALICE" };
		await t.templates.create(
			{ name: "バナー", description: "フラット", use: "general", aspect: null },
			alice,
		);
		await t.templates.setDefault("バナー", alice);
		const opened: ModalElement[] = [];
		await t.ingress.command({
			...onSlack("/imagen-template", ""),
			openModal: async (modal) => opened.push(modal),
		});
		const pick = (value: string) =>
			t.ingress.submitImageTemplateList({
				privateMetadata: opened[0]?.privateMetadata,
				values: { template_pick: value, template_operation: "delete" },
				user: { userId: "U0ALICE" },
			});
		expect(await pick("new")).toEqual({
			action: "errors",
			errors: { template_pick: "削除するテンプレートを選んでください" },
		});
		const confirm = await pick("template:バナー");
		expect(confirm).toMatchObject({
			action: "update",
			modal: { callbackId: "image_template_delete" },
		});
		expect(JSON.stringify(confirm)).toContain("フラット");
		expect(await t.templates.list()).toHaveLength(1);

		const modal = confirm?.action === "update" ? confirm.modal : undefined;
		const submit = () =>
			t.ingress.submitImageTemplateDelete({
				privateMetadata: modal?.privateMetadata,
				user: { userId: "U0ALICE" },
			});
		expect(await submit()).toBeUndefined();
		expect(await t.templates.list()).toEqual([]);
		expect(await t.templates.findDefault()).toBeNull();
		expect(t.answers).toMatchObject([
			{
				url: RESPONSE_URL,
				body: {
					response_type: "ephemeral",
					text: expect.stringContaining("「バナー」を削除しました"),
				},
			},
		]);

		await submit();
		expect(t.answers[1]).toMatchObject({
			body: { text: expect.stringContaining("バナー") },
		});
	});

	it("Slack の /config だけなら設定のモーダルを開き、変えたら本人にだけ知らせる", async () => {
		const t = setup();
		const opened: ModalElement[] = [];
		await t.ingress.command({
			...onSlack("/config", ""),
			openModal: async (modal) => opened.push(modal),
		});
		expect(t.log).toEqual([]);
		expect(opened).toMatchObject([{ callbackId: "config" }]);

		const submit = (values: Record<string, string>) =>
			t.ingress.submitConfig({
				privateMetadata: opened[0]?.privateMetadata,
				values,
				user: { userId: "U0ALICE" },
			});
		expect(await submit({ other_time_zone: "Mars/Base" })).toEqual({
			action: "errors",
			errors: { other_time_zone: expect.stringContaining("Mars/Base") },
		});
		expect(await submit({ time_zone: "Europe/Paris" })).toBeUndefined();
		expect(
			await t.userSettings.timeZone({ platform: "slack", userId: "U0ALICE" }),
		).toBe("Europe/Paris");
		expect(t.answers).toMatchObject([
			{
				url: RESPONSE_URL,
				body: {
					response_type: "ephemeral",
					text: expect.stringContaining("Europe/Paris"),
				},
			},
		]);
	});

	it.each([
		["文を付けた", onSlack("/config", "タイムゾーンをパリにして")],
		["Discord の", onDiscord("/config", "")],
	])("%s /config は、モーダルを開かず会話で答える", async (_, event) => {
		const t = setup();
		const openModal = vi.fn(async () => undefined);
		await t.ingress.command({ ...event, openModal });
		expect(openModal).not.toHaveBeenCalled();
		expect(t.turns[0]?.posts[0]).toContain("設定");
	});

	it("/imagen-template のモーダルを開けなければ、本人にだけ伝える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup();
		await t.ingress.command({
			...onSlack("/imagen-template", ""),
			openModal: async () => {
				throw Object.assign(new Error("x"), {
					data: { error: "expired_trigger_id" },
				});
			},
		});
		expect(t.answers).toMatchObject([
			{ body: { text: expect.stringContaining("expired_trigger_id") } },
		]);
		expect(t.turns).toEqual([]);
	});

	it.each([
		["文を付けた", onSlack("/imagen-template", "一覧を見せて"), {}],
		["画像を止めた", onSlack("/imagen-template", ""), { imagesOff: true }],
		["Discord の", onDiscord("/imagen-template", ""), {}],
	])(
		"%s /imagen-template は、モーダルを開かず会話で答える",
		async (_, event, options) => {
			const t = setup(options);
			const openModal = vi.fn(async () => undefined);
			await t.ingress.command({ ...event, openModal });
			expect(openModal).not.toHaveBeenCalled();
			expect(t.turns[0]?.posts[0]).toContain("画像のテンプレート");
		},
	);
});

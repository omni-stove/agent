import { describe, expect, it, vi } from "vitest";
import { FEATURE_DOCS } from "../../../dist/feature-docs";
import { fakeD1 } from "../../d1.test-helper";
import { D1SettingsStore } from "../../settings/store";
import { ToolRegistry } from "../../tools";
import type { ToolContext } from "../../types";
import type { ConversationToolName } from "../conversation";
import {
	featureDocumentation,
	HELP_ENTRIES,
	HELP_FEATURES,
	HELP_LEAD,
	type HelpScope,
	helpText,
	showHelpTool,
} from "./show-help";
import { helpWords } from "./show-help-messages";

const NEEDS_GITHUB = helpWords("ja").needsGitHub;

const DEV_TOOLS: ConversationToolName[] = [
	"ask_repo",
	"request",
	"reference",
	"list_pull_requests",
	"proposal",
	"release_demo",
];

const full: HelpScope = {
	user: { registered: true, githubLogin: "alice-gh" },
	channel: { repo: "acme/app" },
	hidden: new Set(),
	unusable: new Set(),
	abilities: new Set([
		"open_requests",
		"read_links",
		"read_meeting_transcripts",
	]),
	unlinked: new Set(),
	needsGitHub: new Set<ConversationToolName>([...DEV_TOOLS, "channel_binding"]),
};

/** The text of the help's line on starting a request, in `locale`. */
function openLine(locale: "ja" | "en"): string {
	const line = helpWords(locale).extraLines.dev?.find(
		({ needs }) => needs === "open_requests",
	);
	if (line === undefined) {
		throw new Error("no line needs open_requests");
	}
	return line.text;
}

const admins = (any: boolean, root = any) => ({
	any: async () => any,
	root: async () => root,
});

const settings = () => ({
	store: new D1SettingsStore(fakeD1().db),
	channel: { platform: "slack", channelId: "C1" } as const,
});

describe("show_help: 機能の仕様", () => {
	const ask = (feature: string, scope: HelpScope = full) =>
		showHelpTool(scope, settings(), admins(true)).run({ feature }, {
			timeZone: "Asia/Tokyo",
			locale: "ja",
			user: { platform: "slack" },
		} as ToolContext);

	it("ヘルプに載るどの tool にも @feature の付いた JSDoc がある", () => {
		for (const [name, entry] of Object.entries(HELP_ENTRIES)) {
			if (entry !== null) {
				expect(FEATURE_DOCS[name]?.length, name).toBeGreaterThan(0);
			}
		}
	});

	it("どの機能の JSDoc も、会話の1ターンに載る量に収まる", () => {
		for (const feature of HELP_FEATURES) {
			expect(featureDocumentation(feature).length, feature).toBeLessThan(
				30_000,
			);
		}
	});

	it("聞かれた機能の JSDoc と上限の値を、同じ行の tool の分もあわせて返し、何も投稿しない", async () => {
		const thread = await ask("chat_thread");
		expect(thread).toMatchObject({
			feature: "chat_thread",
			available_here: true,
			needs_github_link: false,
			documentation: expect.stringContaining("MAX_TRANSCRIPT_LENGTH = 60_000"),
		});
		expect(thread).toMatchObject({
			documentation: expect.stringContaining("MAX_SHOWN_MESSAGES = 100"),
		});
		expect(thread).not.toHaveProperty("posts");
		expect(featureDocumentation("generate_image")).toContain(
			"Builds the conversation tool `image_template`",
		);
	});

	it("止めた機能と、GitHub の連携が要る機能はそう返す", async () => {
		await expect(
			ask("mail", { ...full, hidden: new Set(["mail"]) }),
		).resolves.toMatchObject({ available_here: false });
		await expect(ask("ask_repo")).resolves.toMatchObject({
			needs_github_link: true,
		});
	});

	it("Google のドキュメント・スプレッドシート・スライドは google_file の説明で返す", async () => {
		await expect(ask("google_file")).resolves.toMatchObject({
			feature: "google_file",
			available_here: true,
			documentation: expect.stringContaining(
				"Builds the conversation tool `google_file`",
			),
		});
	});

	it("知らない機能は、選べる名前を添えて断る", async () => {
		await expect(ask("edit_document")).rejects.toThrow("google_file");
	});
});

describe("show_help", () => {
	it("feature なしなら、前置きを reply に、ヘルプを投稿に返す", async () => {
		const tool = showHelpTool(full, settings(), admins(true, false));
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "show_help",
			input_schema: {
				properties: { feature: { type: "string" } },
				required: [],
			},
		});
		await expect(
			tool.run({}, {
				timeZone: "Asia/Tokyo",
				locale: "ja",
				user: { platform: "slack" },
			} as ToolContext),
		).resolves.toEqual({
			reply: HELP_LEAD,
			posts: [
				{
					kind: "markdown",
					text: expect.stringContaining(
						`${helpText(full, "ja")}\n\nツールの設定\n`,
					),
				},
			],
		});
	});

	it("紐付いた repo と、できること・まだできないことを種類ごとに並べる", () => {
		const text = helpText(full, "ja");
		expect(text).toContain(`**開発の依頼（acme/app、${NEEDS_GITHUB}）**`);
		expect(text).toMatch(/\*\*資料づくり\*\*\n- /);
		expect(text).toContain("予約ページを埋めて承認カード");
		expect(text).toContain("Google のアカウントとの連携");
		expect(text).toContain("freee のアカウントとの連携");
		expect(text).toContain("**まだできないこと**");
		expect(text).not.toMatch(/^#/m);
	});

	it("repo への質問は開発の依頼に、資料のリンクと Meet の議事録は GitHub の連携なしで資料づくりに出す", () => {
		const text = helpText(full, "ja");
		const dev = text.slice(
			text.indexOf("**開発の依頼"),
			text.indexOf("**資料づくり"),
		);
		expect(dev).toContain(helpWords("ja").lines.ask_repo);
		const documents = text.slice(text.indexOf("**資料づくり"));
		expect(documents).toContain(
			"Figma・Sentry のリンクを読んで、要点や質問に答える（「このドキュメントの要点は？」）\n",
		);
		expect(documents).toContain(
			"担当つきの TODO の議事録にする。Google との連携と、会議での文字起こしが要る（「さっきの定例を議事録にして」）\n",
		);
	});

	it("tool ごとの項目から行を作り、同じ行の tool はまとめて1行にする", () => {
		const lines = helpText(full, "ja").split("\n");
		const words = helpWords("ja");
		for (const [name, entry] of Object.entries(HELP_ENTRIES)) {
			if (entry === null) {
				continue;
			}
			if ("section" in entry) {
				const line = words.lines[name as keyof typeof words.lines];
				expect(
					lines.some((each) => each.startsWith(`- ${line}`)),
					name,
				).toBe(true);
			} else {
				expect(HELP_ENTRIES[entry.sameLineAs], name).toHaveProperty("section");
			}
		}
	});

	it("環境に無い tool の行は、その行の tool がすべて無いときだけ外す", () => {
		const without = (names: ConversationToolName[]) =>
			helpText({ ...full, hidden: new Set(names) }, "ja");
		const images: ConversationToolName[] = ["generate_image", "image_template"];
		const imageLine = helpWords("ja").lines.generate_image;
		expect(without(images)).not.toContain(imageLine);
		expect(without(images.slice(1))).toContain(imageLine);
		expect(without(images.slice(0, 1))).toContain(imageLine);
		expect(without(["google_file"])).not.toContain("Google のドキュメント");
		const unlinked = without(["google_account"]);
		expect(unlinked).not.toContain("Google のアカウントとの連携");
		expect(unlinked).toContain("楽天トラベル");
	});

	it("開発の節の起票は依頼を始める行に、直す・やり直す・取り消し・交代は request の行に出す", () => {
		const words = helpWords("ja");
		const lines = helpText(full, "ja").split("\n");
		const start = lines.indexOf(`**開発の依頼（acme/app、${NEEDS_GITHUB}）**`);
		const dev = lines.slice(start + 1, lines.indexOf("", start));
		expect(dev[0]).toBe(`- ${words.lines.request}`);
		expect(dev).toContain(`- ${openLine("ja")}`);
		for (const locale of ["ja", "en"] as const) {
			expect(helpWords(locale).lines.request).toMatch(
				locale === "ja" ? /^頼んだことを直す・やり直す。/ : /^Change or redo/,
			);
			expect(helpWords(locale).lines.request).not.toContain(
				openLine(locale).slice(0, 12),
			);
		}
		expect(words.lines.request).toContain("「この方針で計画し直して」");
		expect(words.lines.request).toContain("「#43 の前提が違う」");
		expect(lines.join("\n")).toContain("計画しないで Issue だけ作ること");
	});

	it("スレッドの要約と会議の文字起こし・日程調整・リマインダーの行を出し、読み手の無いときはスレッドの行を外す", () => {
		const text = helpText(full, "ja");
		expect(text).toContain("このスレッドの投稿を読んで");
		expect(text).toContain("Teams の会議チャットでは会議の文字起こしを読む");
		expect(helpText(full, "en")).toContain(
			"in a Teams meeting chat, read the meeting's transcript",
		);
		expect(text).toContain("会議の候補を出し");
		expect(text).toContain("リマインダーの設定・一覧・取り消し");
		const unreadable = helpText(
			{ ...full, hidden: new Set(["chat_thread"]) },
			"ja",
		);
		expect(unreadable).not.toContain("このスレッドの投稿を読んで");
		const noReminders = helpText(
			{ ...full, hidden: new Set(["reminder"]) },
			"ja",
		);
		expect(noReminders).not.toContain("リマインダーの設定・一覧・取り消し");
	});

	it("依頼のリマインドを止める・延ばす・再開することは、reminders を止めていても request の行に出す", () => {
		const devOf = (scope: HelpScope) => {
			const lines = helpText(scope, "ja").split("\n");
			const start = lines.findIndex((each) => each.startsWith("**開発の依頼"));
			const end = lines.indexOf("", start);
			return lines.slice(start + 1, end);
		};
		const hidden = new Set<ConversationToolName>(["reminder", "channel_post"]);
		expect(devOf({ ...full, hidden })).toContain(
			`- ${helpWords("ja").lines.request}`,
		);
		expect(helpWords("ja").lines.request).toContain(
			"質問・判断待ちのリマインドを止める・延ばす・再開する",
		);
		expect(helpWords("en").lines.request).toContain(
			"pause, postpone or resume the reminders about its pending questions and decisions",
		);
		expect(
			devOf({ ...full, unusable: new Set<ConversationToolName>(["request"]) }),
		).not.toContain(`- ${helpWords("ja").lines.request}`);
	});

	it("別のチャンネルへの投稿は channel_post の行に出し、channel_post が隠れていれば外す", () => {
		const line = `- ${helpWords("ja").lines.channel_post}`;
		expect(helpText(full, "ja")).toContain(line);
		expect(helpWords("ja").lines.reminder).not.toContain("#dev");
		expect(
			helpText(
				{ ...full, hidden: new Set<ConversationToolName>(["channel_post"]) },
				"ja",
			),
		).not.toContain(line);
	});

	it("予定の確認・Meet と議事録・担当へのリマインダー・Gmail の返信の下書きの行を出し、止めたものの行は外す", () => {
		const text = helpText(full, "ja");
		expect(text).toContain(`- ${helpWords("ja").lines.calendar}`);
		expect(text.match(/Google カレンダー/g)).toHaveLength(1);
		expect(text).toContain("「明日の予定は？」");
		expect(text).toContain("「明日の定例を30分後ろにずらして」");
		expect(text).toContain("「来週 @bob と1時間取りたい」");
		expect(helpText(full, "en")).toContain(
			`- ${helpWords("en").lines.calendar}`,
		);
		expect(text).toContain("Google Meet");
		expect(text).toContain("議事録のドキュメント");
		expect(text).toContain("TODO を担当ごとに知らせる");
		expect(text).toContain("返信を下書きに保存する");
		const noMail = helpText(
			{ ...full, hidden: new Set(["mail", "mail_watch"]) },
			"ja",
		);
		expect(noMail).not.toContain("返信を下書きに保存する");
		expect(text).toContain(`- ${helpWords("ja").lines.mail_watch}`);
		expect(noMail).not.toContain(helpWords("ja").lines.mail_watch);
		const noCalendar = helpText(
			{ ...full, hidden: new Set(["calendar"]) },
			"ja",
		);
		expect(noCalendar).not.toContain("Google カレンダー");
		expect(noCalendar).not.toContain("会議の候補を出し");
	});

	it("GitHub の連携が要る行に印を付け、節の行がすべてそうなら節の見出しに付ける", () => {
		const marked = helpText(full, "ja")
			.split("\n")
			.filter((line) => line.includes(NEEDS_GITHUB));
		expect(marked).toEqual([
			`**開発の依頼（acme/app、${NEEDS_GITHUB}）**`,
			expect.stringMatching(
				new RegExp(`^- このチャンネルと repo の紐付け.*（${NEEDS_GITHUB}）$`),
			),
		]);
	});

	it("未登録の人も使う登録の行には印を付けず、紐付けの行には付ける", () => {
		const lines = helpText(full, "ja").split("\n");
		const words = helpWords("ja");
		expect(lines).toContain(`- ${words.lines.access}`);
		expect(lines).toContain(
			`- ${words.withNotes(words.lines.channel_binding, [NEEDS_GITHUB])}`,
		);
	});

	it("行の tool のうち GitHub の連携が要らないものが出ていれば、その行に印を付けない", () => {
		const imageLine = helpWords("ja").lines.generate_image;
		const changes = (needsGitHub: ConversationToolName[]) =>
			helpText({ ...full, needsGitHub: new Set(needsGitHub) }, "ja")
				.split("\n")
				.find((line) => line.startsWith(`- ${imageLine}`));
		expect(changes(["generate_image"])).not.toContain(NEEDS_GITHUB);
		expect(changes(["generate_image", "image_template"])).toContain(
			NEEDS_GITHUB,
		);
	});

	it("未登録の人には登録の理由を、紐付いていないチャンネルでは紐付けの理由を末尾に添える", () => {
		const unregistered = helpText(
			{
				...full,
				user: { registered: false, reason: "登録してください" },
				channel: { repo: null, reason: "紐付けてください" },
			},
			"ja",
		);
		expect(unregistered.endsWith("\n\n登録してください")).toBe(true);
		expect(unregistered).not.toContain("紐付けてください");

		const unbound = helpText(
			{ ...full, channel: { repo: null, reason: "紐付けてください" } },
			"ja",
		);
		expect(unbound).toContain(`**開発の依頼（${NEEDS_GITHUB}）**\n`);
		expect(unbound.endsWith("\n\n紐付けてください")).toBe(true);
		expect(helpText(full, "ja")).not.toMatch(/ください$/);
	});

	it("今は使えない tool の行と、できないことの行を外し、行の無くなった節は見出しも出さない", () => {
		const words = helpWords("ja");
		const text = helpText(
			{ ...full, unusable: new Set(DEV_TOOLS), abilities: new Set() },
			"ja",
		);
		expect(text).not.toContain("開発の依頼");
		expect(text).not.toContain("質問・判断待ちのリマインドを止める");
		expect(text).not.toContain("Figma・Sentry のリンク");
		expect(text).not.toContain("Google Meet の会議の文字起こし");
		expect(text).toContain("投稿に付いた画像・PDF・テキスト");
		const noRequest = helpText(
			{ ...full, unusable: new Set(["request"]) },
			"ja",
		);
		expect(noRequest).not.toContain(words.lines.request);
		expect(noRequest).toContain(openLine("ja"));
	});

	it("依頼を始める行は、起票できるターンでだけ GitHub の連携が要る印つきで出す", () => {
		const unmarked = helpText(
			{ ...full, needsGitHub: new Set<ConversationToolName>() },
			"ja",
		).split("\n");
		expect(unmarked).toContain(
			`- ${helpWords("ja").withNotes(openLine("ja"), [NEEDS_GITHUB])}`,
		);
		const unbound = helpText(
			{
				...full,
				channel: { repo: null, reason: "紐付けてください" },
				abilities: new Set(["read_links"]),
			},
			"ja",
		);
		expect(unbound).not.toContain(openLine("ja"));
		expect(unbound).toContain(helpWords("ja").lines.request);
	});

	it("管理者だけの行は、頼んだ人がその管理者のときだけ出す", async () => {
		const words = helpWords("ja");
		const listFor = async (
			any: boolean,
			root: boolean,
			platform: "slack" | "teams" = "slack",
			scope: HelpScope = full,
		) => {
			const output = await showHelpTool(
				scope,
				settings(),
				admins(any, root),
			).run({}, {
				timeZone: "Asia/Tokyo",
				locale: "ja",
				user: { platform },
			} as ToolContext);
			const post = "posts" in output ? output.posts[0] : null;
			return post?.kind === "markdown" ? post.text : "";
		};
		const forAdmins = [
			words.lines.channel_binding,
			words.lines.set_disabled_tools,
			words.lines.preview_login,
		];
		const rootLine = (ability: "appoint_admins" | "set_access_rules") => {
			const line = words.extraLines.settings?.find(
				({ needs }) => needs === ability,
			);
			if (line === undefined) {
				throw new Error(`no line needs ${ability}`);
			}
			return words.withNotes(line.text, [NEEDS_GITHUB]);
		};
		const appoint = rootLine("appoint_admins");
		const rules = rootLine("set_access_rules");
		const [member, admin, root, teamsRoot, unregisteredRoot] =
			await Promise.all([
				listFor(false, false),
				listFor(true, false),
				listFor(true, true),
				listFor(true, true, "teams"),
				listFor(true, true, "slack", {
					...full,
					user: { registered: false, reason: "登録してください" },
				}),
			]);
		for (const line of forAdmins) {
			expect(member).not.toContain(line);
			expect(admin).toContain(line);
			expect(root).toContain(line);
		}
		for (const line of [appoint, rules]) {
			expect(member).not.toContain(line);
			expect(admin).not.toContain(line);
			expect(root).toContain(`- ${line}`);
			expect(unregisteredRoot).not.toContain(line);
		}
		expect(teamsRoot).toContain(appoint);
		expect(teamsRoot).not.toContain(rules);
		expect(member).toContain(words.lines.access);
	});

	it("連携していない Google・freee の行は外さずに印を付け、連携済みなら付けない", async () => {
		const words = helpWords("ja");
		const listFor = async (links: Parameters<typeof showHelpTool>[3]) => {
			const output = await showHelpTool(
				full,
				settings(),
				admins(true),
				links,
			).run({}, {
				timeZone: "Asia/Tokyo",
				locale: "ja",
				user: { platform: "slack" },
			} as ToolContext);
			const post = "posts" in output ? output.posts[0] : null;
			return post?.kind === "markdown" ? post.text.split("\n") : [];
		};
		const marked = (lines: string[], mark: string) =>
			lines.filter((line) => line.endsWith(`（${mark}）`));
		const { google, freee } = words.needsLink;

		const none = await listFor({
			google: async () => false,
			freee: async () => false,
		});
		expect(marked(none, google)).toEqual(
			(["google_file", "calendar", "task"] as const).map(
				(name) => `- ${words.withNotes(words.lines[name], [google])}`,
			),
		);
		expect(marked(none, freee)).toEqual([
			`- ${words.withNotes(words.lines.freee, [freee])}`,
		]);

		const linked = await listFor({
			google: async () => true,
			freee: async () => false,
		});
		expect(marked(linked, google)).toEqual([]);
		expect(marked(linked, freee)).toHaveLength(1);
	});

	it("連携を読めなくても、印を付けずにヘルプを出す", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const output = await showHelpTool(full, settings(), admins(true), {
			google: async () => {
				throw new Error("D1 is down");
			},
			freee: async () => true,
		}).run({}, {
			timeZone: "Asia/Tokyo",
			locale: "ja",
			user: { platform: "slack" },
		} as ToolContext);
		expect(errors).toHaveBeenCalledOnce();
		errors.mockRestore();
		const post = "posts" in output ? output.posts[0] : null;
		const list = post?.kind === "markdown" ? post.text : "";
		expect(list).toContain(helpWords("ja").lines.mail);
		expect(list).not.toContain(helpWords("ja").needsLink.google);
	});

	it("英語のスレッドでは前置きもヘルプも英語で返す", async () => {
		const tool = showHelpTool(full, settings(), admins(true, false));
		const output = await tool.run({}, {
			timeZone: "Asia/Tokyo",
			locale: "en",
			user: { platform: "slack" },
		} as ToolContext);
		if (!("posts" in output)) {
			throw new Error("the list was not posted");
		}
		expect(output.reply).toBe("Here is what I can do.");
		const text =
			output.posts[0].kind === "markdown" ? output.posts[0].text : "";
		expect(text.startsWith(`${helpText(full, "en")}\n\nTool settings\n`)).toBe(
			true,
		);
		const lines = text.split("\n");
		expect(lines[0]).toBe(helpWords("en").intro);
		expect(lines).toContain(
			"**Development requests (acme/app, GitHub link required)**",
		);
		expect(lines).toContain(
			'- Bind this channel to a repo, or unbind it ("Use owner/name for this channel"; admins only) (GitHub link required)',
		);
		expect(lines).toContain(
			'- Link and unlink your Google account ("Link my Google account", "Unlink my Google account")',
		);
		expect(lines).toContain("**Not available yet**");
		expect(text).not.toMatch(
			/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,
		);
	});

	it("英語のヘルプにも登録や紐付けの理由をそのまま添える", () => {
		const reason = "This channel is not bound to a repo yet.";
		const unbound = helpText(
			{ ...full, channel: { repo: null, reason } },
			"en",
		);
		expect(unbound).toContain(
			"**Development requests (GitHub link required)**\n",
		);
		expect(unbound.endsWith(`\n\n${reason}`)).toBe(true);
	});
});

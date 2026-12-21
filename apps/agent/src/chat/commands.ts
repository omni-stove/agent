import type { ModalElement } from "chat";
import { dictionary, type Locale } from "../i18n/locale";
import type { Platform } from "../types";

/** The words of one slash command in one language. */
interface CommandWords {
	/** What the command does, as the platform's list of commands shows it. */
	description: string;
	/** What is typed after the command, as an example. */
	example: string;
	/** The request the agent is given for `text`, what was typed after the command. */
	ask: (text: string) => string;
	/** The request the agent is given when nothing was typed. */
	askAlone: string;
}

/**
 * The words of each slash command, by the command's name without its slash.
 *
 * @example
 *   commandWords(locale).plan.description;
 */
export const commandWords = dictionary<Record<CommandName, CommandWords>>({
	ja: {
		plan: {
			description: "開発を依頼する",
			example: "通知設定の画面を作り直したい",
			ask: (text) => `次の開発を計画して: ${text}`,
			askAlone: "開発を依頼したい。何を作るか・直すかを聞いて",
		},
		ask: {
			description: "repo のコードに質問する",
			example: "退会した人のデータはどうなる？",
			ask: (text) => `repo のコードを調べて答えて: ${text}`,
			askAlone: "repo のコードについて質問したい。何を知りたいかを聞いて",
		},
		prs: {
			description: "開発状況を見る",
			example: "止まっているものだけ",
			ask: (text) => `repo の PR の開発状況を教えて: ${text}`,
			askAlone: "開発状況は？",
		},
		proposals: {
			description: "改善提案を見る・採否を答える",
			example: "#58 は採用で",
			ask: (text) => `repo の改善提案について: ${text}`,
			askAlone: "改善提案の一覧を見せて",
		},
		cal: {
			description: "予定を見る・変更する",
			example: "明日の予定は？",
			ask: (text) => `カレンダーの予定について: ${text}`,
			askAlone: "今日の予定は？",
		},
		meet: {
			description: "打ち合わせの日程を調整する",
			example: "来週 @bob と1時間",
			ask: (text) => `次の打ち合わせの候補を、参加者の空きから出して: ${text}`,
			askAlone:
				"打ち合わせの日程を調整したい。誰と、いつごろ、何分、何の件かを聞いて",
		},
		reminder: {
			description: "リマインダーを設定する・一覧を見る",
			example: "明日10時に請求書を送る",
			ask: (text) => `リマインダーについて: ${text}`,
			askAlone: "リマインダーを設定したい。何をいつ知らせるかを聞いて",
		},
		todo: {
			description: "ToDo を見る・足す",
			example: "請求書の送付を金曜期限で入れて",
			ask: (text) => `Google Tasks の ToDo について: ${text}`,
			askAlone: "残っている ToDo は？",
		},
		mail: {
			description: "メールを探す・返信を下書きする",
			example: "〇〇さんからのメールに、来週で大丈夫ですと返信を下書きして",
			ask: (text) => `連携したメールボックスのメールについて: ${text}`,
			askAlone: "連携したメールボックスに、この3日間に届いたメールを探して",
		},
		shop: {
			description: "飲食店を探す",
			example: "新宿で個室のある焼き鳥屋",
			ask: (text) => `次の条件で飲食店を探して: ${text}`,
			askAlone: "飲食店を探したい。エリア・日時・人数・好みを聞いて",
		},
		imagen: {
			description: "画像を描く",
			example: "銀髪の騎士の三面図",
			ask: (text) => `次の画像を描いて: ${text}`,
			askAlone: "画像を描いて",
		},
		"imagen-template": {
			description: "画像のテンプレートを登録する・編集する・一覧を見る",
			example: "「バナー」をこのチャンネルのデフォルトにして",
			ask: (text) => `画像のテンプレートについて: ${text}`,
			askAlone: "画像のテンプレートを一覧にして",
		},
		find: {
			description: "過去の投稿を検索する",
			example: "先月のリリースの話",
			ask: (text) => `過去の投稿を検索して: ${text}`,
			askAlone: "過去の投稿を検索したい。何を探すかを聞いて",
		},
		note: {
			description: "このチャンネルの決まりを覚えさせる・一覧を見る",
			example: "要約は箇条書き3つで",
			ask: (text) =>
				`このチャンネルの覚え書きについて（変更・削除・一覧の頼みでなければ、次の内容を覚えて）: ${text}`,
			askAlone: "このチャンネルで覚えていることを一覧にして",
		},
		config: {
			description: "設定を見る・変える",
			example: "タイムゾーンをニューヨークにして",
			ask: (text) => `agent の設定について: ${text}`,
			askAlone: "私の設定を見せて",
		},
		guide: {
			description: "agent にできることを見る",
			example: "リマインダーについて詳しく",
			ask: (text) => `agent の使い方を教えて: ${text}`,
			askAlone: "何ができる？",
		},
	},
	en: {
		plan: {
			description: "Ask for development work",
			example: "Rebuild the notification settings screen",
			ask: (text) => `Plan this development work: ${text}`,
			askAlone:
				"I want to ask for development work. Ask me what to build or fix",
		},
		ask: {
			description: "Ask about the repo's code",
			example: "What happens to the data of users who leave?",
			ask: (text) => `Look into the repo's code and answer: ${text}`,
			askAlone:
				"I have a question about the repo's code. Ask me what I want to know",
		},
		prs: {
			description: "See how development is going",
			example: "only the stalled ones",
			ask: (text) =>
				`Tell me the development status of the repo's PRs: ${text}`,
			askAlone: "What's the development status?",
		},
		proposals: {
			description: "See or answer the improvement proposals",
			example: "Adopt #58",
			ask: (text) => `About the repo's improvement proposals: ${text}`,
			askAlone: "List the improvement proposals",
		},
		cal: {
			description: "See or change your events",
			example: "What's on tomorrow?",
			ask: (text) => `About the events in my calendar: ${text}`,
			askAlone: "What's on my calendar today?",
		},
		meet: {
			description: "Find a time to meet",
			example: "An hour with @bob next week",
			ask: (text) =>
				`Propose times for this meeting when everyone is free: ${text}`,
			askAlone:
				"I want to set up a meeting. Ask me with whom, around when, for how long and what about",
		},
		reminder: {
			description: "Set or list reminders",
			example: "Send the invoice at 10 tomorrow",
			ask: (text) => `About reminders: ${text}`,
			askAlone:
				"I want to set a reminder. Ask me what to remind me of and when",
		},
		todo: {
			description: "See or add to-dos",
			example: "Add sending the invoice, due Friday",
			ask: (text) => `About my to-dos in Google Tasks: ${text}`,
			askAlone: "What to-dos do I have left?",
		},
		mail: {
			description: "Find mail or draft a reply",
			example: "Draft a reply to Alice's mail saying next week is fine",
			ask: (text) => `About the mail in my linked mailbox: ${text}`,
			askAlone:
				"Find the mail that reached my linked mailbox in the last 3 days",
		},
		shop: {
			description: "Find a restaurant",
			example: "Yakitori in Shinjuku with private rooms",
			ask: (text) => `Find restaurants that fit this: ${text}`,
			askAlone:
				"I want to find a restaurant. Ask me the area, the date and time, how many people and what we like",
		},
		imagen: {
			description: "Draw an image",
			example: "A silver-haired knight from three sides",
			ask: (text) => `Draw this image: ${text}`,
			askAlone: "Draw an image",
		},
		"imagen-template": {
			description: "Save, edit or list image templates",
			example: "Make Banner the default in this channel",
			ask: (text) => `About the image templates: ${text}`,
			askAlone: "List the image templates",
		},
		find: {
			description: "Search past posts",
			example: "last month's release",
			ask: (text) => `Search the past posts: ${text}`,
			askAlone: "I want to search the past posts. Ask me what to look for",
		},
		note: {
			description: "Have the agent remember this channel's rules, or list them",
			example: "Keep summaries to three bullets",
			ask: (text) =>
				`About this channel's notes (unless this asks to change, delete or list them, remember it): ${text}`,
			askAlone: "List what you remember for this channel",
		},
		config: {
			description: "See or change settings",
			example: "Set my time zone to New York",
			ask: (text) => `About the agent's settings: ${text}`,
			askAlone: "Show me my settings",
		},
		guide: {
			description: "See what the agent can do",
			example: "Tell me more about reminders",
			ask: (text) => `Tell me how to use the agent: ${text}`,
			askAlone: "What can you do?",
		},
	},
});

/** The slash commands, in the order they are listed to people. */
const COMMAND_NAMES = [
	"plan",
	"ask",
	"prs",
	"proposals",
	"cal",
	"meet",
	"reminder",
	"todo",
	"mail",
	"shop",
	"imagen",
	"imagen-template",
	"find",
	"note",
	"config",
	"guide",
] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

/**
 * Returns the slash commands `platform` has, in the order they are listed to people; none on a platform without
 * slash commands.
 */
export function commandsOn(platform: Platform): readonly CommandName[] {
	switch (platform) {
		case "discord":
			return COMMAND_NAMES;
		case "slack":
			// Slack searches only with the `action_token` of a post's event, which a slash command does not carry.
			return COMMAND_NAMES.filter((name) => name !== "find");
		default:
			return [];
	}
}

/** Returns the command typed as `command`, such as `/plan`, on `platform`, or `null` if it has no such command. */
export function parseCommand(
	platform: Platform,
	command: string,
): CommandName | null {
	const typed = command.replace(/^\//, "");
	return commandsOn(platform).find((name) => name === typed) ?? null;
}

/** Returns the request the agent is given for the command `name` followed by `text`, which may be blank. */
export function commandRequest(
	name: CommandName,
	text: string,
	locale: Locale,
): string {
	const words = commandWords(locale)[name];
	const trimmed = text.trim();
	return trimmed === "" ? words.askAlone : words.ask(trimmed);
}

/** The part of the Chat SDK's `SlashCommandEvent` that `ChatIngress.command` reads. The SDK's event satisfies it. */
export interface ChatCommand {
	/** The command with its slash, such as `/plan`. */
	command: string;
	/** What was typed after it. */
	text: string;
	user: { userId: string; fullName?: string; userName?: string };
	/** Its `id` is the Chat SDK's ID of the channel, or on Discord the thread, the command was used in. */
	channel: { id: string };
	/** The platform's own payload, with which `CommandSupport.answer` answers the command. */
	raw: unknown;
	/** Opens a modal in answer to the command, where the platform can (`CommandSupport.receipt`). */
	openModal?: (modal: ModalElement) => Promise<unknown>;
}

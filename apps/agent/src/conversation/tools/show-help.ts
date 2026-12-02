import type { ConversationTool, ThreadPost } from "../../types";
import type { ConversationToolName } from "../conversation";
import type { ChannelAccess, UserAccess } from "../prompt";

/** The line the model posts before the help. */
export const HELP_LEAD = "できることは次のとおりです";

/**
 * What `show_help` returns: the model sees `reply`, the line it posts; `posts` holds the help itself, posted to the
 * thread after that line.
 */
export interface ShowHelpOutput {
	reply: string;
	posts: [ThreadPost];
}

/** The groups the help lists its lines under, in this order. */
const SECTIONS = ["dev", "documents", "errands", "settings"] as const;
type HelpSection = (typeof SECTIONS)[number];

/**
 * What the help says about one tool: a line of its own under a section, a place on another tool's line (for tools
 * that only make sense together, such as `register_user` and `unregister_user`), or nothing (`null`).
 */
export type HelpEntry =
	| { section: HelpSection; line: string }
	| { sameLineAs: ConversationToolName }
	| null;

/**
 * The help's entry of every conversation tool, in the order the lines are listed. Keyed by every
 * `ConversationToolName`, so a new tool does not compile until it says what the help shows of it.
 */
export const HELP_ENTRIES: Record<ConversationToolName, HelpEntry> = {
	propose_plan: {
		section: "dev",
		line: "作りたい・直したいことを頼むと、planner が計画して Issue にします（「通知設定の画面を作り直したい」）",
	},
	answer_question: {
		section: "dev",
		line: "planner の質問や worker の判断待ちには、ボタンでも文章でも答えられます",
	},
	answer_decision: { sameLineAs: "answer_question" },
	replan: {
		section: "dev",
		line: "依頼の計画のやり直し・取り消し・依頼者の交代（「この方針で計画し直して」）",
	},
	cancel_request: { sameLineAs: "replan" },
	hand_over_request: { sameLineAs: "replan" },
	fetch_reference: {
		section: "dev",
		line: "依頼の資料（リンク・ファイル）の追加・一覧・取り外し",
	},
	list_references: { sameLineAs: "fetch_reference" },
	remove_reference: { sameLineAs: "fetch_reference" },
	read_tree: {
		section: "dev",
		line: "依頼の進み具合を知らせる（「今どうなってる？」）",
	},
	list_pull_requests: {
		section: "dev",
		line: "repo 全体の PR の状況と止まっている PR を知らせる（「開発状況は？」）",
	},
	amend_issue: {
		section: "dev",
		line: "起票済みの Issue の誤りを直す（「#43 の前提が違う」）",
	},
	retry: { section: "dev", line: "Issue の worker をやり直す" },
	pause_reminders: {
		section: "dev",
		line: "質問・判断待ちのリマインドを止める・延ばす（「金曜まで止めて」）",
	},
	create_notion_page: {
		section: "documents",
		line: "スレッドの内容から Notion のページを作る",
	},
	create_google_doc: {
		section: "documents",
		line: "スレッドの内容から Google のドキュメント・スプレッドシート・スライドを作る",
	},
	create_google_sheet: { sameLineAs: "create_google_doc" },
	create_google_slides: { sameLineAs: "create_google_doc" },
	create_freee_expense: {
		section: "errands",
		line: "レシートの画像から freee の経費申請の下書きを作る",
	},
	search_booking_slots: {
		section: "errands",
		line: "飲食店の空き枠を調べ、予約ページを埋めて承認カードを出す（確定はカードの「予約する」で）",
	},
	prepare_booking: { sameLineAs: "search_booking_slots" },
	submit_booking_code: { sameLineAs: "search_booking_slots" },
	cancel_booking: { sameLineAs: "search_booking_slots" },
	search_restaurants: {
		section: "errands",
		line: "ホットペッパーグルメで飲食店を探す（「新宿で個室のある焼き鳥屋」）",
	},
	search_hotels: {
		section: "errands",
		line: "楽天トラベルで空室のある宿を探す（予約は予約ページでご自身で）",
	},
	register_user: {
		section: "settings",
		line: "GitHub との連携（GitHub のユーザー名の登録）と解除（「GitHub は alice-gh です」「@bob を bob-gh で登録して」）",
	},
	unregister_user: { sameLineAs: "register_user" },
	link_channel: {
		section: "settings",
		line: "このチャンネルと repo の紐付けと解除（「このチャンネルは owner/name で」）",
	},
	unlink_channel: { sameLineAs: "link_channel" },
	connect_google: {
		section: "settings",
		line: "Google のアカウントとの連携（「Google と連携して」）",
	},
	connect_freee: {
		section: "settings",
		line: "freee のアカウントとの連携（「freee と連携して」）",
	},
	read_slack_thread: {
		section: "documents",
		line: "Slack の投稿のリンクを読んで、要約や質問に答える（「これ対応済み？」）",
	},
	search_messages: {
		section: "documents",
		line: "このワークスペース・サーバーの過去の投稿を検索して、リンクを添えて答える（「先月のリリースの話どこだっけ」）",
	},
	web_search: {
		section: "documents",
		line: "Web で調べたり、公開ページのリンクを読んだりして、出典のリンクを添えて答える（「この記事を要約して」）",
	},
	read_web_page: { sameLineAs: "web_search" },
	show_help: null,
};

const SECTION_TITLES: Record<HelpSection, string> = {
	dev: "開発の依頼",
	documents: "資料づくり",
	errands: "経費・予約・宿",
	settings: "設定",
};

// Reading the posts' files is done by the model itself, not by a tool, so no entry of HELP_ENTRIES covers it.
const EXTRA_LINES: Partial<Record<HelpSection, string[]>> = {
	documents: ["投稿に付いた画像・PDF・テキストを読んで、要約や質問に答える"],
};

/**
 * The mark on a help line whose tools all need the user's GitHub link; it goes on the section's title instead when
 * every line of the section has it.
 */
export const NEEDS_GITHUB = "GitHub の連携が要る";

const NOT_YET =
	"既存の文書・ページの編集、Issue を閉じる・PR を draft に戻すこと、過去の判断の説明";

/** What decides which parts of the help apply to the turn. */
export interface HelpScope {
	user: UserAccess;
	channel: ChannelAccess;
	/**
	 * The tools this deployment never offers (the booking tools without errand, `connect_*` without the Worker's
	 * origin). A line is left out when every tool on it is here. Tools held back only by the thread's state stay
	 * listed, since they open up as the request moves on.
	 */
	hidden: ReadonlySet<ConversationToolName>;
	/** The tools offered only to a user with a GitHub link (the conversation's `REGISTERED_TOOLS`). */
	needsGitHub: ReadonlySet<ConversationToolName>;
}

/**
 * Builds the help the agent posts when asked what it can do: a line per tool (or group of tools) of
 * {@link HELP_ENTRIES} not hidden, grouped by section with a sample ask where it helps, what it cannot do yet, and,
 * when the user is not registered or the channel is not bound, the reason given for that, for the part of the list
 * that waits on it. A line all of whose shown tools need the GitHub link is marked {@link NEEDS_GITHUB}; when every
 * line of a section is, the section's title carries the mark instead.
 *
 * @returns Markdown in the chat's subset (**bold** and `-` lists, no headings).
 */
export function helpText(scope: HelpScope): string {
	const tools = Object.keys(HELP_ENTRIES) as ConversationToolName[];
	const lineTools = new Map<ConversationToolName, ConversationToolName[]>();
	for (const name of tools) {
		if (scope.hidden.has(name)) {
			continue;
		}
		const entry = HELP_ENTRIES[name];
		if (entry !== null) {
			const owner = "sameLineAs" in entry ? entry.sameLineAs : name;
			lineTools.set(owner, [...(lineTools.get(owner) ?? []), name]);
		}
	}
	const lines = ["スレッドで話しかけてください（「」は頼み方の例です）"];
	for (const section of SECTIONS) {
		const items = tools.flatMap((name) => {
			const entry = HELP_ENTRIES[name];
			const on = lineTools.get(name);
			return entry !== null &&
				"section" in entry &&
				entry.section === section &&
				on !== undefined
				? [
						{
							text: entry.line,
							needsGitHub: on.every((tool) => scope.needsGitHub.has(tool)),
						},
					]
				: [];
		});
		items.push(
			...(EXTRA_LINES[section] ?? []).map((text) => ({
				text,
				needsGitHub: false,
			})),
		);
		if (items.length === 0) {
			continue;
		}
		const wholeSection = items.every((item) => item.needsGitHub);
		const notes = [
			...(section === "dev" && scope.channel.repo !== null
				? [scope.channel.repo]
				: []),
			...(wholeSection ? [NEEDS_GITHUB] : []),
		];
		const title =
			notes.length === 0
				? SECTION_TITLES[section]
				: `${SECTION_TITLES[section]}（${notes.join("、")}）`;
		lines.push(
			"",
			`**${title}**`,
			...items.map((item) =>
				item.needsGitHub && !wholeSection
					? `- ${item.text}（${NEEDS_GITHUB}）`
					: `- ${item.text}`,
			),
		);
	}
	lines.push("", "**まだできないこと**", `- ${NOT_YET}`);
	const note = !scope.user.registered
		? scope.user.reason
		: scope.channel.repo === null
			? scope.channel.reason
			: null;
	if (note !== null) {
		lines.push("", note);
	}
	return lines.join("\n");
}

/**
 * Builds the conversation tool `show_help`, which answers 「何ができる？」 or 「help」 with {@link helpText}.
 *
 * The help goes out as a post of its own rather than through the model: asked to copy a long `reply`, the model
 * at times answered only that the help was posted above.
 *
 * Offer it to everyone, registered or not, in the turn's `ToolRegistry`: it only reads what the turn already
 * knows, and an unregistered user is told in it what registering would open.
 */
export function showHelpTool(
	scope: HelpScope,
): ConversationTool<Record<string, never>, ShowHelpOutput> {
	return {
		name: "show_help",
		description: [
			"Post the help that lists what you can do in this chat, with a sample ask for each, after your reply.",
			"Call it when the user asks what you can do or how to use you, even when they are not registered, and",
			"post only its `reply`; never list what you can do yourself.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {},
			required: [],
			additionalProperties: false,
		},
		async run() {
			return {
				reply: HELP_LEAD,
				posts: [{ kind: "markdown", text: helpText(scope) }],
			};
		},
	};
}

import type { ChatChannel } from "../../channels/resolver";
import { DEFAULT_LOCALE, type Locale } from "../../i18n/locale";
import { toolSettingsView } from "../../settings/change";
import { settingsWords } from "../../settings/messages";
import type { SettingsStore } from "../../settings/store";
import type { ConversationTool, RepoName, ThreadPost } from "../../types";
import type { ConversationToolName } from "../conversation";
import type { UserAccess } from "../prompt";
import { helpWords } from "./show-help-messages";

/** The line, in Japanese, the model posts before the help. */
export const HELP_LEAD = helpWords(DEFAULT_LOCALE).lead;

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
export type HelpSection = (typeof SECTIONS)[number];

type OwnLine = { section: HelpSection };

/**
 * What the help says about one tool: a line of its own under a section (its words are in `helpWords`), a place on
 * another tool's line (for tools that only make sense together, such as `register_user` and `unregister_user`), or
 * nothing (`null`).
 */
export type HelpEntry = OwnLine | { sameLineAs: ConversationToolName } | null;

/**
 * The help's entry of every conversation tool, in the order the lines are listed. Keyed by every
 * `ConversationToolName`, so a new tool does not compile until it says what the help shows of it.
 */
export const HELP_ENTRIES = {
	propose_plan: { section: "dev" },
	change_request: { section: "dev" },
	cancel_request: { sameLineAs: "change_request" },
	hand_over_request: { sameLineAs: "change_request" },
	answer_question: { section: "dev" },
	fetch_reference: { section: "dev" },
	remove_reference: { sameLineAs: "fetch_reference" },
	read_tree: { section: "dev" },
	list_pull_requests: { section: "dev" },
	pause_request_reminders: { section: "dev" },
	create_notion_page: { section: "documents" },
	create_google_doc: { section: "documents" },
	create_google_sheet: { sameLineAs: "create_google_doc" },
	create_google_slides: { sameLineAs: "create_google_doc" },
	create_freee_expense: { section: "errands" },
	search_booking_slots: { section: "errands" },
	prepare_booking: { sameLineAs: "search_booking_slots" },
	submit_booking_code: { sameLineAs: "search_booking_slots" },
	cancel_booking: { sameLineAs: "search_booking_slots" },
	search_restaurants: { section: "errands" },
	search_hotels: { section: "errands" },
	find_meeting_slots: { section: "errands" },
	list_calendar_events: { section: "errands" },
	create_calendar_event: { section: "errands" },
	update_calendar_event: { sameLineAs: "create_calendar_event" },
	delete_calendar_event: { sameLineAs: "create_calendar_event" },
	respond_to_calendar_event: { sameLineAs: "create_calendar_event" },
	set_reminder: { section: "errands" },
	list_reminders: { sameLineAs: "set_reminder" },
	cancel_reminder: { sameLineAs: "set_reminder" },
	set_daily_agenda: { sameLineAs: "set_reminder" },
	list_tasks: { section: "errands" },
	add_task: { sameLineAs: "list_tasks" },
	update_task: { sameLineAs: "list_tasks" },
	delete_task: { sameLineAs: "list_tasks" },
	find_gmail_messages: { section: "errands" },
	draft_gmail_reply: { sameLineAs: "find_gmail_messages" },
	register_user: { section: "settings" },
	unregister_user: { sameLineAs: "register_user" },
	grant_admin: { section: "settings" },
	revoke_admin: { sameLineAs: "grant_admin" },
	link_channel: { section: "settings" },
	unlink_channel: { sameLineAs: "link_channel" },
	set_disabled_tools: { section: "settings" },
	set_access: { section: "settings" },
	set_preview_login: { section: "settings" },
	remove_preview_login: { sameLineAs: "set_preview_login" },
	connect_google: { section: "settings" },
	connect_freee: { section: "settings" },
	read_slack_thread: { section: "documents" },
	read_this_thread: { section: "documents" },
	search_messages: { section: "documents" },
	web_search: { section: "documents" },
	read_web_page: { sameLineAs: "web_search" },
	generate_image: { section: "documents" },
	show_help: null,
} as const satisfies Record<ConversationToolName, HelpEntry>;

/** The tools with a line of their own in the help, whose words every language must have. */
export type HelpLineTool = {
	[Name in ConversationToolName]: (typeof HELP_ENTRIES)[Name] extends OwnLine
		? Name
		: never;
}[ConversationToolName];

function hasOwnLine(name: ConversationToolName): name is HelpLineTool {
	const entry: HelpEntry = HELP_ENTRIES[name];
	return entry !== null && "section" in entry;
}

/** The channel's binding as the help shows it: the bound repository, or the reason to give for an unbound channel. */
export type HelpChannel = { repo: RepoName } | { repo: null; reason: string };

/** What decides which parts of the help apply to the turn. */
export interface HelpScope {
	user: UserAccess;
	channel: HelpChannel;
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
 * that waits on it. A line all of whose shown tools need the GitHub link is marked as needing it; when every line
 * of a section is, the section's title carries the mark instead.
 *
 * @param locale The language of the help; the reasons in `scope` are taken as they are.
 * @returns Markdown in the chat's subset (**bold** and `-` lists, no headings).
 */
export function helpText(scope: HelpScope, locale: Locale): string {
	const words = helpWords(locale);
	const tools = Object.keys(HELP_ENTRIES) as ConversationToolName[];
	const lineTools = new Map<ConversationToolName, ConversationToolName[]>();
	for (const name of tools) {
		if (scope.hidden.has(name)) {
			continue;
		}
		const entry: HelpEntry = HELP_ENTRIES[name];
		if (entry !== null) {
			const owner = "sameLineAs" in entry ? entry.sameLineAs : name;
			lineTools.set(owner, [...(lineTools.get(owner) ?? []), name]);
		}
	}
	const lines = [words.intro];
	for (const section of SECTIONS) {
		const items = tools.flatMap((name) => {
			const on = lineTools.get(name);
			return hasOwnLine(name) &&
				HELP_ENTRIES[name].section === section &&
				on !== undefined
				? [
						{
							text: words.lines[name],
							needsGitHub: on.every((tool) => scope.needsGitHub.has(tool)),
						},
					]
				: [];
		});
		items.push(
			...(words.extraLines[section] ?? []).map((text) => ({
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
			...(wholeSection ? [words.needsGitHub] : []),
		];
		const title =
			notes.length === 0
				? words.sectionTitles[section]
				: words.withNotes(words.sectionTitles[section], notes);
		lines.push(
			"",
			`**${title}**`,
			...items.map((item) =>
				item.needsGitHub && !wholeSection
					? `- ${words.withNotes(item.text, [words.needsGitHub])}`
					: `- ${item.text}`,
			),
		);
	}
	lines.push("", `**${words.notYetTitle}**`, `- ${words.notYet}`);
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
 * Builds the conversation tool `show_help`, which answers 「何ができる？」 or 「help」 with {@link helpText} in the
 * thread's language, followed by the tool groups turned off as seen from the turn's channel and the access settings
 * of the user's platform (none on Teams), so that 「何がオフになってる？」 needs no tool of its own. None of the
 * settings is secret.
 *
 * The help goes out as a post of its own rather than through the model: asked to copy a long `reply`, the model
 * at times answered only that the help was posted above.
 *
 * Offer it to everyone, registered or not, in the turn's `ToolRegistry`: it only reads what the turn already
 * knows, and an unregistered user is told in it what registering would open.
 */
export function showHelpTool(
	scope: HelpScope,
	settings: { store: SettingsStore; channel: ChatChannel },
): ConversationTool<Record<string, never>, ShowHelpOutput> {
	return {
		name: "show_help",
		description: [
			"Post the help that lists what you can do in this chat, which groups of tools are turned off here and who",
			"may use you.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {},
			required: [],
			additionalProperties: false,
		},
		async run(_input, context) {
			const [view, access] = await Promise.all([
				toolSettingsView(settings.store, settings.channel),
				context.user.platform === "teams" ? null : settings.store.access(),
			]);
			const text = [
				helpText(scope, context.locale),
				settingsWords(context.locale).shown(view, access),
			].join("\n\n");
			return {
				reply: helpWords(context.locale).lead,
				posts: [{ kind: "markdown", text }],
			};
		},
	};
}

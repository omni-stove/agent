import { FEATURE_DOCS } from "../../../dist/feature-docs";
import type { ChatChannel } from "../../channels/resolver";
import { DEFAULT_LOCALE, type Locale } from "../../i18n/locale";
import { toolSettingsView } from "../../settings/change";
import { settingsWords } from "../../settings/messages";
import type { SettingsStore } from "../../settings/store";
import type { ConversationTool, RepoName, ThreadPost } from "../../types";
import type { ConversationToolName } from "../conversation";
import { ToolError } from "../errors";
import type { UserAccess } from "../prompt";
import { helpWords } from "./show-help-messages";

/** The line, in Japanese, the model posts before the help. */
export const HELP_LEAD = helpWords(DEFAULT_LOCALE).lead;

/** The input of `show_help`, as the model sends it. */
export interface ShowHelpInput {
	/** The tool behind the feature asked about; left out for the list of what the agent can do. */
	feature?: string;
}

/** What `show_help` returns for the list: the model posts `reply`; `posts` holds the help, posted after that line. */
export interface HelpListOutput {
	reply: string;
	posts: [ThreadPost];
}

/** What `show_help` returns for a feature: what the model answers from, in its own words. */
export interface FeatureHelpOutput {
	feature: HelpLineTool;
	/** `false` when the feature is turned off in the channel or not set up in this deployment. */
	available_here: boolean;
	/** `true` when only a user with a GitHub link can use it. */
	needs_github_link: boolean;
	/** The docs in the code of the tools on the feature's line ({@link featureDocumentation}). */
	documentation: string;
	/** How to answer from `documentation`. */
	instructions: string;
}

/** What `show_help` returns. */
export type ShowHelpOutput = HelpListOutput | FeatureHelpOutput;

/** The groups the help lists its lines under, in this order. */
const SECTIONS = ["dev", "documents", "errands", "settings"] as const;
export type HelpSection = (typeof SECTIONS)[number];

type OwnLine = { section: HelpSection };

/**
 * What the help says about one tool: a line of its own under a section (its words are in `helpWords`), a place on
 * another tool's line (for tools that only make sense together, such as `generate_image` and `image_template`), or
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
	ask_repo: { section: "dev" },
	answer_question: { section: "dev" },
	fetch_reference: { section: "dev" },
	remove_reference: { sameLineAs: "fetch_reference" },
	read_tree: { section: "dev" },
	list_pull_requests: { section: "dev" },
	proposal: { section: "dev" },
	release_demo: { section: "dev" },
	notion_page: { section: "documents" },
	google_doc: { section: "documents" },
	create_google_sheet: { sameLineAs: "google_doc" },
	create_google_slides: { sameLineAs: "google_doc" },
	create_freee_expense: { section: "errands" },
	booking: { section: "errands" },
	search_restaurants: { section: "errands" },
	search_hotels: { section: "errands" },
	calendar: { section: "errands" },
	reminder: { section: "errands" },
	task: { section: "errands" },
	gmail: { section: "errands" },
	user_registration: { section: "settings" },
	admin: { section: "settings" },
	channel_binding: { section: "settings" },
	set_disabled_tools: { section: "settings" },
	set_access: { section: "settings" },
	preview_login: { section: "settings" },
	connect_google: { section: "settings" },
	connect_freee: { section: "settings" },
	read_slack_thread: { section: "documents" },
	read_this_thread: { section: "documents" },
	search_messages: { section: "documents" },
	web_search: { section: "documents" },
	read_web_page: { sameLineAs: "web_search" },
	generate_image: { section: "documents" },
	image_template: { sameLineAs: "generate_image" },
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
	 * The tools this deployment never offers (`booking` without errand, `connect_*` without the Worker's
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
 * that waits on it. The lines a section lists besides its tools' (`HelpWords.extraLines`) follow them, whatever
 * `scope.hidden` holds. A line all of whose shown tools need the GitHub link, or an extra line that says it does, is
 * marked as needing it; when every line of a section is, the section's title carries the mark instead.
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
			...(words.extraLines[section] ?? []).map((line) => ({
				text: line.text,
				needsGitHub: line.needsGitHub === true,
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

/** The tools a question can be about, in the order the help lists them. */
export const HELP_FEATURES: readonly HelpLineTool[] = (
	Object.keys(HELP_ENTRIES) as ConversationToolName[]
).filter(hasOwnLine);

const ANSWER_INSTRUCTIONS = [
	"Answer only what the user asked, from documentation, in words for someone who does not read code: no names of",
	"functions, files, types or tools. Say so when documentation does not tell; do not guess.",
].join(" ");

/** The tools on the help's line of `feature`, itself first. */
function toolsOnLine(feature: HelpLineTool): ConversationToolName[] {
	return (Object.keys(HELP_ENTRIES) as ConversationToolName[]).filter(
		(name) => {
			const entry: HelpEntry = HELP_ENTRIES[name];
			return (
				name === feature ||
				(entry !== null &&
					"sameLineAs" in entry &&
					entry.sameLineAs === feature)
			);
		},
	);
}

/**
 * Returns what the code's JSDoc says about `feature`: the docs, taken out of the sources when the Worker was bundled
 * (scripts/feature-docs.ts), of every file about a tool on its line of the help. Each file's docs follow its path.
 */
export function featureDocumentation(feature: HelpLineTool): string {
	const files = new Set(
		toolsOnLine(feature).flatMap((name) => FEATURE_DOCS.tools[name] ?? []),
	);
	return [...files]
		.map((file) => `## ${file}\n\n${FEATURE_DOCS.files[file]}`)
		.join("\n\n");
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
 * Given a `feature`, it posts nothing and gives the model what the code says about it ({@link featureDocumentation}),
 * to answer how the feature works, its limits and who may use it.
 *
 * Offer it to everyone, registered or not, in the turn's `ToolRegistry`: it only reads what the turn already
 * knows, and an unregistered user is told in it what registering would open.
 */
export function showHelpTool(
	scope: HelpScope,
	settings: { store: SettingsStore; channel: ChatChannel },
): ConversationTool<ShowHelpInput, ShowHelpOutput> {
	return {
		name: "show_help",
		description: [
			"Without feature, post the help that lists what you can do in this chat, which groups of tools are turned off",
			"here and who may use you. With feature, read what your own code says about one feature, to answer how it",
			"works, its limits, what it needs and who may use it.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				feature: {
					type: "string",
					enum: [...HELP_FEATURES],
					description:
						"The tool behind the feature the user asks about. Leave out for the list.",
				},
			},
			required: [],
			additionalProperties: false,
		},
		async run(input, context) {
			if (input.feature !== undefined) {
				const feature = HELP_FEATURES.find((name) => name === input.feature);
				if (feature === undefined) {
					throw new ToolError(
						`feature must be one of ${HELP_FEATURES.join(", ")}`,
					);
				}
				const shown = toolsOnLine(feature).filter(
					(name) => !scope.hidden.has(name),
				);
				return {
					feature,
					available_here: shown.length > 0,
					needs_github_link:
						shown.length > 0 &&
						shown.every((name) => scope.needsGitHub.has(name)),
					documentation: featureDocumentation(feature),
					instructions: ANSWER_INSTRUCTIONS,
				};
			}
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

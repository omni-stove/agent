import { slackChannelHistoryFor } from "../channel-history/slack";
import {
	ChannelHistoryError,
	type ChannelHistoryReader,
	MAX_HISTORY_CHANNELS,
} from "../channel-history/types";
import {
	anthropicMessages,
	type MessagesClient,
} from "../conversation/conversation";
import {
	D1ThreadDirectory,
	type RequesterDirectory,
} from "../conversation/thread-directory";
import { gitHubClientFor } from "../github/client";
import { GitHubError } from "../github/errors";
import {
	type AgendaEvent,
	type GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
	googleCalendarAgendaFor,
} from "../google/calendar-agenda";
import type { GoogleCredentialsDeps } from "../google/credentials";
import {
	type GoogleTasks,
	GoogleTasksError,
	googleTasksFor,
} from "../google/tasks";
import type { Locale } from "../i18n/locale";
import { usageLedgerFor } from "../metrics/ledger";
import type {
	ChatUser,
	Env,
	GitHubOperations,
	MergedPullRequest,
	RepoName,
	UserRegistry,
} from "../types";
import { D1UserRegistry } from "../users/registry";
import { weeklyReportWords } from "./messages";
import {
	AnthropicWeeklyReportModel,
	type DraftedItem,
	type DraftedReport,
	type Material,
	type MaterialKind,
	type WeeklyReportModel,
	WeeklyReportModelError,
	type WeeklyReportUsage,
} from "./model";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a week the report covers at most; the Slack read takes no more than a month either. */
export const MAX_REPORT_DAYS = 14;

/** How far after the week reported on the calendar is read for next week's events. */
export const NEXT_DAYS = 7;

// A week of meetings and next week's, with room to spare; past it the calendar is marked as read in part.
const MAX_EVENTS = 250;
const MAX_TASKS = 200;
// The most pull requests GitHub's search returns at once.
const MAX_PULLS_PER_REPO = 100;
// Each repo is one GitHub call, and each issue of a request one more; these keep a report within a Worker's
// subrequest limit.
const MAX_REPOS = 10;
const MAX_REQUESTS = 20;
const MAX_REQUESTED_ISSUES = 40;
/** How long before the week a request may have been made and still have its pull requests merged in the week. */
export const REQUEST_LOOKBACK_DAYS = 90;
const MAX_POSTS = 200;
// A long post is mostly quoted logs or code; its beginning tells what it was about.
const MAX_POST_CHARS = 1000;

/**
 * How one kind of material was read.
 *
 * - `read`: read in full; `partial`: read, but some was left out by a limit or a part could not be read.
 * - `notLinked`: the user has not linked the service (Google), is not registered with a GitHub login, or the
 *   platform has no channel reader.
 * - `failed`: it could not be read at all.
 * - `notAsked`: nothing of it was asked for (no channel was given).
 */
export type MaterialStatus =
	| "read"
	| "partial"
	| "notLinked"
	| "failed"
	| "notAsked";

/** A line of the draft, with the materials it was written from. */
export interface ReportItem {
	text: string;
	sources: { kind: MaterialKind; label: string; link: string | null }[];
}

/**
 * What {@link WeeklyReport.draft} came to.
 *
 * - `drafted`: `draft` is the report to show the user, ending with a line on what it lacks when anything was
 *   `notLinked`, `failed` or `partial`; `done`, `decided` and `next` are its items.
 * - `noMaterial`: nothing of the week was found to write from (every kind empty or unreadable), so nothing was
 *   drafted.
 * - `failed`: the model gave nothing to use.
 *
 * `statuses` tells how each kind of material was read.
 */
export type WeeklyReportOutcome =
	| {
			kind: "drafted";
			draft: string;
			done: ReportItem[];
			decided: ReportItem[];
			next: ReportItem[];
			statuses: Record<MaterialKind, MaterialStatus>;
	  }
	| { kind: "noMaterial"; statuses: Record<MaterialKind, MaterialStatus> }
	| { kind: "failed"; statuses: Record<MaterialKind, MaterialStatus> };

/** What {@link WeeklyReport.draft} drafts. */
export interface WeeklyReportRequest {
	user: ChatUser;
	/** The week reported on, `[from, until)` in Unix epoch milliseconds. */
	from: number;
	until: number;
	/** The IANA time zone the user reads times in. */
	timeZone: string;
	locale: Locale;
	/** The repositories whose merged pull requests authored by the user are looked at. */
	repos: readonly RepoName[];
	/**
	 * The public channels whose posts by the user are read (as `ChannelHistoryRequest.channels` takes them), at
	 * most `MAX_HISTORY_CHANNELS`; empty reads none.
	 */
	channels: readonly string[];
	usage: WeeklyReportUsage;
}

/** What {@link WeeklyReport} works with. */
export interface WeeklyReportDeps {
	calendar: Pick<GoogleCalendarAgenda, "listEvents">;
	tasks: Pick<GoogleTasks, "completedTasks">;
	github: Pick<
		GitHubOperations,
		"listMergedPullRequests" | "listMergedPullRequestsClosing"
	>;
	users: Pick<UserRegistry, "find">;
	requests: RequesterDirectory;
	/** Reads Slack's public channels; `null` when the deployment has no Slack bot token. */
	channels: ChannelHistoryReader | null;
	model: WeeklyReportModel;
}

/** One kind of material as it was read. */
interface Gathered {
	status: MaterialStatus;
	materials: Omit<Material, "id">[];
}

type Agenda = Awaited<ReturnType<GoogleCalendarAgenda["listEvents"]>>;
type CompletedTasks = Awaited<ReturnType<GoogleTasks["completedTasks"]>>;
type ClosingPulls = Awaited<
	ReturnType<GitHubOperations["listMergedPullRequestsClosing"]>
>;

/** A pull request counted as the user's, and whether it came of a request they made. */
interface OwnPull {
	pull: MergedPullRequest;
	requested: boolean;
}

/**
 * Drafts a user's weekly report — what they did, what was decided, and next week's plans — from their week: their
 * calendar events (those they declined left out, and next week's for the plans), the Google Tasks to-dos they
 * completed, the pull requests merged in the week that are theirs, and their own posts in the public channels
 * given.
 *
 * A pull request is theirs when its author is their GitHub login or it closes an issue of a request they made to
 * the agent (whose pull requests the App authors). Posts are read without Slack's search, which needs an
 * `action_token` an unattended run does not have.
 *
 * Every kind of material is read on its own: one not linked or not readable is left out, and the draft says so in
 * its last line. Each line of the draft links to the materials it was written from.
 */
export class WeeklyReport {
	readonly #deps: WeeklyReportDeps;

	constructor(deps: WeeklyReportDeps) {
		this.#deps = deps;
	}

	/**
	 * Reads the materials of `request.user`'s week and drafts the report from them, the model's tokens recorded as
	 * a turn of `request.usage`'s thread.
	 *
	 * @throws {RangeError} When the week is not finite times with `from` before `until`, or is longer than
	 *   {@link MAX_REPORT_DAYS} days.
	 */
	async draft(request: WeeklyReportRequest): Promise<WeeklyReportOutcome> {
		if (
			!Number.isFinite(request.from) ||
			!Number.isFinite(request.until) ||
			request.from >= request.until
		) {
			throw new RangeError(`not a week: ${request.from} – ${request.until}`);
		}
		if (request.until - request.from > MAX_REPORT_DAYS * DAY_MS + DAY_MS / 24) {
			throw new RangeError(
				`a weekly report covers at most ${MAX_REPORT_DAYS} days`,
			);
		}
		const [calendar, tasks, pulls, posts] = await Promise.all([
			this.#guard("calendar", request, () => this.#calendar(request)),
			this.#guard("tasks", request, () => this.#tasks(request)),
			this.#guard("pulls", request, () => this.#pulls(request)),
			this.#guard("posts", request, () => this.#posts(request)),
		]);
		const statuses: Record<MaterialKind, MaterialStatus> = {
			calendar: calendar.status,
			tasks: tasks.status,
			pulls: pulls.status,
			posts: posts.status,
		};
		const prefixes: Record<MaterialKind, string> = {
			calendar: "E",
			tasks: "T",
			pulls: "P",
			posts: "S",
		};
		const materials: Material[] = [calendar, tasks, pulls, posts].flatMap(
			(gathered) =>
				gathered.materials.map((material, index) => ({
					...material,
					id: `${prefixes[material.kind]}${index + 1}`,
				})),
		);
		if (!materials.some((material) => material.period === "week")) {
			return { kind: "noMaterial", statuses };
		}
		let drafted: DraftedReport;
		try {
			drafted = await this.#deps.model.draft(
				{
					from: request.from,
					until: request.until,
					timeZone: request.timeZone,
					locale: request.locale,
					materials,
				},
				request.usage,
			);
		} catch (error) {
			if (!(error instanceof WeeklyReportModelError)) {
				throw error;
			}
			console.error(
				`could not draft the weekly report of ${request.user.platform}:${request.user.userId}`,
				error,
			);
			return { kind: "failed", statuses };
		}
		const byId = new Map(materials.map((material) => [material.id, material]));
		const items = (part: DraftedItem[]): ReportItem[] =>
			part.map((item) => ({
				text: item.text,
				sources: item.sources.flatMap((id) => {
					const material = byId.get(id);
					return material === undefined
						? []
						: [
								{
									kind: material.kind,
									label: material.label,
									link: material.link,
								},
							];
				}),
			}));
		const report = {
			done: items(drafted.done),
			decided: items(drafted.decided),
			next: items(drafted.next),
		};
		return {
			kind: "drafted",
			draft: renderDraft(report, statuses, request.locale),
			...report,
			statuses,
		};
	}

	/** Runs `read`, taking an error it did not expect for the whole kind being unreadable. */
	async #guard(
		kind: MaterialKind,
		request: WeeklyReportRequest,
		read: () => Promise<Gathered>,
	): Promise<Gathered> {
		try {
			return await read();
		} catch (error) {
			console.error(
				`could not read the ${kind} of ${request.user.platform}:${request.user.userId} for the weekly report`,
				error,
			);
			return { status: "failed", materials: [] };
		}
	}

	async #calendar(request: WeeklyReportRequest): Promise<Gathered> {
		const nextUntil = request.until + NEXT_DAYS * DAY_MS;
		let agenda: Agenda;
		try {
			agenda = await this.#deps.calendar.listEvents(
				request.user,
				{ from: request.from, to: nextUntil },
				MAX_EVENTS,
			);
		} catch (error) {
			if (!(error instanceof GoogleCalendarAgendaError)) {
				throw error;
			}
			console.error("could not read the calendar for the weekly report", error);
			return { status: "failed", materials: [] };
		}
		if (agenda === null) {
			return { status: "notLinked", materials: [] };
		}
		const untilDay = localDay(request.until, request.timeZone);
		const materials = agenda.events
			.filter((event) => event.myResponse !== "declined")
			.map((event): Omit<Material, "id"> => {
				const week = event.allDay
					? event.startDate < untilDay
					: event.start < request.until;
				const title = event.title.trim();
				return {
					kind: "calendar",
					period: week ? "week" : "next",
					at: event.allDay
						? Date.parse(`${event.startDate}T00:00:00Z`)
						: event.start,
					text: title,
					detail: eventDetail(event),
					link: event.htmlLink ?? null,
					label: title === "" ? "—" : title,
				};
			});
		return { status: agenda.truncated ? "partial" : "read", materials };
	}

	async #tasks(request: WeeklyReportRequest): Promise<Gathered> {
		let read: CompletedTasks;
		try {
			read = await this.#deps.tasks.completedTasks(
				request.user,
				{ from: request.from, to: request.until },
				MAX_TASKS,
			);
		} catch (error) {
			if (!(error instanceof GoogleTasksError)) {
				throw error;
			}
			console.error("could not read Google Tasks for the weekly report", error);
			return { status: "failed", materials: [] };
		}
		if (read === null) {
			return { status: "notLinked", materials: [] };
		}
		const materials = read.tasks
			.filter((task) => task.title.trim() !== "")
			.map(
				(task): Omit<Material, "id"> => ({
					kind: "tasks",
					period: "week",
					at: task.completedAt,
					text: task.title.trim(),
					detail: [
						`list: ${task.taskListTitle}`,
						...(task.notes === undefined ? [] : [`notes: ${task.notes}`]),
					].join("\n"),
					link: task.link ?? null,
					label: task.title.trim(),
				}),
			);
		return { status: read.truncated ? "partial" : "read", materials };
	}

	async #pulls(request: WeeklyReportRequest): Promise<Gathered> {
		let partial = false;
		let login: string | null = null;
		let registryFailed = false;
		try {
			login = (await this.#deps.users.find(request.user))?.githubLogin ?? null;
		} catch (error) {
			console.error(
				"could not read the GitHub login for the weekly report",
				error,
			);
			registryFailed = true;
		}
		let requested: Awaited<ReturnType<RequesterDirectory["requestsBy"]>> = {
			requests: [],
			truncated: false,
		};
		let requestsFailed = false;
		try {
			requested = await this.#deps.requests.requestsBy({
				user: request.user,
				since: request.from - REQUEST_LOOKBACK_DAYS * DAY_MS,
				limit: MAX_REQUESTS,
			});
		} catch (error) {
			console.error(
				"could not read the user's requests for the weekly report",
				error,
			);
			requestsFailed = true;
		}
		if (login === null && requested.requests.length === 0) {
			return {
				status: registryFailed || requestsFailed ? "failed" : "notLinked",
				materials: [],
			};
		}
		partial ||= registryFailed || requestsFailed || requested.truncated;

		const repos = uniqueRepos([
			...(login === null ? [] : request.repos),
			...requested.requests.map((each) => each.repo),
		]);
		partial ||= repos.length > MAX_REPOS;
		const listed = new Map<string, MergedPullRequest>();
		let listedRepos = 0;
		for (const repo of repos.slice(0, MAX_REPOS)) {
			try {
				const read = await this.#deps.github.listMergedPullRequests({
					repo,
					since: request.from,
					until: request.until,
					limit: MAX_PULLS_PER_REPO,
				});
				// GitHub's search returns at most a page; the rest of the week's merges in a busy repo are not seen.
				partial ||= read.totalCount > read.pulls.length;
				for (const pull of read.pulls) {
					listed.set(pullKey(pull.repo, pull.number), pull);
				}
				listedRepos += 1;
			} catch (error) {
				if (!(error instanceof GitHubError)) {
					throw error;
				}
				console.error(
					`could not list the merged pull requests of ${repo} for the weekly report`,
					error,
				);
				partial = true;
			}
		}

		const mine = new Map<string, OwnPull>();
		if (login !== null) {
			const wanted = login.toLowerCase();
			for (const pull of listed.values()) {
				if (pull.author?.toLowerCase() === wanted) {
					mine.set(pullKey(pull.repo, pull.number), {
						pull,
						requested: false,
					});
				}
			}
		}

		const issues = requested.requests.flatMap((each) =>
			[each.issueNumber, ...each.children].map((issue) => ({
				repo: each.repo,
				issue,
			})),
		);
		partial ||= issues.length > MAX_REQUESTED_ISSUES;
		let readIssues = 0;
		for (const issue of issues.slice(0, MAX_REQUESTED_ISSUES)) {
			let closing: ClosingPulls;
			try {
				closing = await this.#deps.github.listMergedPullRequestsClosing(issue);
				readIssues += 1;
			} catch (error) {
				if (!(error instanceof GitHubError)) {
					throw error;
				}
				console.error(
					`could not read the pull requests closing ${issue.repo}#${issue.issue} for the weekly report`,
					error,
				);
				partial = true;
				continue;
			}
			for (const ref of closing) {
				if (ref.mergedAt < request.from || ref.mergedAt >= request.until) {
					continue;
				}
				const key = pullKey(ref.repo, ref.number);
				const known = mine.get(key);
				if (known !== undefined) {
					known.requested = true;
					continue;
				}
				mine.set(key, {
					pull: listed.get(key) ?? {
						repo: ref.repo,
						number: ref.number,
						title: "",
						url: ref.url,
						author: null,
						mergedAt: ref.mergedAt,
					},
					requested: true,
				});
			}
		}
		if (
			listedRepos === 0 &&
			readIssues === 0 &&
			(repos.length > 0 || issues.length > 0)
		) {
			return { status: "failed", materials: [] };
		}
		const materials = [...mine.values()]
			.sort((a, b) => a.pull.mergedAt - b.pull.mergedAt)
			.map(({ pull, requested }): Omit<Material, "id"> => {
				const name = `${pull.repo}#${pull.number}`;
				return {
					kind: "pulls",
					period: "week",
					at: pull.mergedAt,
					text: pull.title.trim() === "" ? name : pull.title.trim(),
					detail: [
						`repository: ${pull.repo}`,
						requested
							? "made by the agent for a request of this person"
							: "authored by this person",
					].join("\n"),
					link: pull.url,
					label: name,
				};
			});
		return { status: partial ? "partial" : "read", materials };
	}

	async #posts(request: WeeklyReportRequest): Promise<Gathered> {
		if (request.channels.length === 0) {
			return { status: "notAsked", materials: [] };
		}
		const reader = this.#deps.channels;
		if (reader === null || request.user.platform !== "slack") {
			return { status: "notLinked", materials: [] };
		}
		const channels = request.channels.slice(0, MAX_HISTORY_CHANNELS);
		let history: Awaited<ReturnType<ChannelHistoryReader["read"]>>;
		try {
			history = await reader.read({
				requesterId: request.user.userId,
				channels,
				from: request.from,
				until: request.until,
				authorId: request.user.userId,
			});
		} catch (error) {
			if (!(error instanceof ChannelHistoryError)) {
				throw error;
			}
			console.error("could not read the channels for the weekly report", error);
			return { status: "failed", materials: [] };
		}
		if (history.channels.length === 0) {
			return { status: "failed", materials: [] };
		}
		let partial =
			request.channels.length > channels.length ||
			history.unreadable.length > 0 ||
			history.channels.some((channel) => channel.truncated);
		// The reader keeps only the user's posts of the period when asked to; this does not rely on it.
		const posts = history.channels.flatMap((channel) =>
			channel.posts
				.filter(
					(post) =>
						post.authorId === request.user.userId &&
						post.period === "during" &&
						post.text.trim() !== "",
				)
				.map((post) => ({ channel, post })),
		);
		partial ||= posts.length > MAX_POSTS;
		const materials = posts
			.sort(
				(a, b) => Date.parse(a.post.postedAt) - Date.parse(b.post.postedAt),
			)
			.slice(0, MAX_POSTS)
			.map(({ channel, post }): Omit<Material, "id"> => {
				const name = channel.name === null ? channel.asked : `#${channel.name}`;
				return {
					kind: "posts",
					period: "week",
					at: Date.parse(post.postedAt),
					text: cut(post.text.trim(), MAX_POST_CHARS),
					detail: `channel: ${name}${post.threadId !== null && post.threadId !== post.id ? " (a reply in a thread)" : ""}`,
					link: post.link,
					label: name,
				};
			});
		return { status: partial ? "partial" : "read", materials };
	}
}

/**
 * Writes the draft the user is shown: the three parts as Markdown lists, each item followed by links to its
 * materials, and, when a kind of material was left out or read in part, a last line saying which.
 */
export function renderDraft(
	report: { done: ReportItem[]; decided: ReportItem[]; next: ReportItem[] },
	statuses: Record<MaterialKind, MaterialStatus>,
	locale: Locale,
): string {
	const words = weeklyReportWords(locale);
	const section = (heading: string, items: ReportItem[]) => [
		`**${heading}**`,
		...(items.length === 0
			? [`- ${words.none}`]
			: items.map(
					(item) =>
						`- ${words.withLinks(
							item.text,
							item.sources.flatMap((source) =>
								source.link === null
									? []
									: [`[${markdownLabel(source.label)}](${source.link})`],
							),
						)}`,
				)),
	];
	const kinds: MaterialKind[] = ["calendar", "tasks", "pulls", "posts"];
	const left = kinds.flatMap((kind) => {
		const status = statuses[kind];
		return status === "notLinked" || status === "failed"
			? [
					{
						name: words.material[kind],
						why: status === "notLinked" ? words.notLinked : words.failed,
					},
				]
			: [];
	});
	const partial = kinds
		.filter((kind) => statuses[kind] === "partial")
		.map((kind) => words.material[kind]);
	const lines = [
		...section(words.done, report.done),
		"",
		...section(words.decided, report.decided),
		"",
		...section(words.next, report.next),
	];
	if (left.length > 0 || partial.length > 0) {
		lines.push("", words.missing(left, partial));
	}
	return lines.join("\n");
}

function eventDetail(event: AgendaEvent): string {
	const lines = [`calendar: ${event.calendarName}`];
	if (event.allDay) {
		lines.push(
			`all day: ${event.startDate} – ${event.endDate} (end exclusive)`,
		);
	} else {
		lines.push(`ends: ${new Date(event.end).toISOString()}`);
	}
	if (event.attendeeCount > 0) {
		lines.push(`guests: ${event.attendeeCount}`);
	}
	if (event.myResponse !== undefined) {
		lines.push(`my answer: ${event.myResponse}`);
	}
	return lines.join("\n");
}

/** Returns the day (`YYYY-MM-DD`) `at` falls on in `timeZone`, or in UTC when the runtime does not know it. */
function localDay(at: number, timeZone: string): string {
	try {
		return new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		}).format(at);
	} catch {
		return new Date(at).toISOString().slice(0, 10);
	}
}

function uniqueRepos(repos: readonly RepoName[]): RepoName[] {
	const seen = new Set<string>();
	return repos.filter((repo) => {
		const key = repo.toLowerCase();
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

function pullKey(repo: string, number: number): string {
	return `${repo.toLowerCase()}#${number}`;
}

function cut(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

// A label with brackets would end the Markdown link's text early.
function markdownLabel(label: string): string {
	return label.replace(/[[\]]/g, (bracket) => `\\${bracket}`);
}

/**
 * Returns the {@link WeeklyReport} of the deployment: the users' Google links in D1 for the calendar and Google
 * Tasks, the GitHub App for the pull requests, D1's `user_links` and `request_requesters` for whose they are, the
 * Slack bot for the channels (none without `SLACK_BOT_TOKEN`), and the conversation's model on the Messages API,
 * whose tokens are recorded in `llm_usage`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Google APIs. `messages` defaults to the
 *   Messages API with `ANTHROPIC_API_KEY`, made on the first call so that a malformed key fails that call.
 *   `locale` is the language GitHub's and Slack's reasons are logged in.
 */
export function weeklyReportFor(
	env: Env,
	deps: GoogleCredentialsDeps & { messages?: MessagesClient; locale: Locale },
): WeeklyReport {
	const locale = () => deps.locale;
	let messages = deps.messages;
	return new WeeklyReport({
		calendar: googleCalendarAgendaFor(env, deps),
		tasks: googleTasksFor(env, deps),
		github: gitHubClientFor(env, locale),
		users: new D1UserRegistry({ db: env.DB }),
		requests: new D1ThreadDirectory(env.DB),
		channels: slackChannelHistoryFor(env, locale),
		model: new AnthropicWeeklyReportModel({
			messages: {
				create: (params) => {
					messages ??= anthropicMessages(env.ANTHROPIC_API_KEY);
					return messages.create(params);
				},
			},
			ledger: usageLedgerFor(env),
		}),
	});
}

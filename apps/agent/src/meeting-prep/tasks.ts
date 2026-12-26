import { classifyGoogleFailure, errorReason } from "../google/api";
import type { CalendarLinks } from "../google/calendar";
import { GOOGLE_TASKS_API, TASKS_SCOPE } from "../google/tasks";
import type { ChatUser } from "../types";

const READ_SCOPES = new Set([
	TASKS_SCOPE,
	"https://www.googleapis.com/auth/tasks.readonly",
]);

// The Tasks API's maxResults is at most 100.
const MAX_PAGE_SIZE = 100;
// Bound the calls one read makes, so that a day's prep stays within a Worker's subrequest limit.
const MAX_PAGES = 3;
const MAX_LISTS = 20;

const ID = /^[A-Za-z0-9_=-]{1,256}$/;
// The shorter of two titles must be at least this long to match by containment, so that a TODO of a word or two
// is not taken as done because some longer to-do happens to contain it.
const MIN_CONTAINED_LENGTH = 5;

/** A to-do of the user's Google Tasks changed since a time, as {@link GoogleMeetingTasks.recentTasks} returns it. */
export interface RecentTask {
	title: string;
	/** When it was completed (Unix epoch milliseconds); `null` while it is open. */
	completedAt: number | null;
}

/** Reads a user's to-dos for the meeting prep; {@link GoogleMeetingTasks} is one. */
export interface MeetingTasks {
	/**
	 * Returns `user`'s to-dos, open and completed, changed at or after `since` (Unix epoch milliseconds).
	 *
	 * @returns `null` when they have not linked Google Tasks.
	 * @throws {MeetingTasksError} When Google Tasks cannot be read.
	 */
	recentTasks(user: ChatUser, since: number): Promise<RecentTask[] | null>;
}

/** Raised when Google Tasks could not be read for a reason other than a missing link or scope. */
export class MeetingTasksError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "MeetingTasksError";
	}
}

interface ApiPage {
	items?: {
		id?: string;
		title?: string;
		status?: string;
		completed?: string;
		deleted?: boolean;
	}[];
	nextPageToken?: string;
}

/**
 * Reads the to-dos of the Google account a user linked with the Tasks API, of every task list (the first
 * {@link MAX_LISTS}), completed and cleared ones included, so that the prep can tell a TODO done.
 *
 * Needs `tasks` (or `tasks.readonly`) on the linked account and the Tasks API enabled on the Google Cloud project.
 */
export class GoogleMeetingTasks implements MeetingTasks {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Tasks API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns `user`'s to-dos updated at or after `since`, in Google's order of the lists and of each list.
	 *
	 * @returns `null` when they have not linked, or the link lacks a scope that reads Google Tasks (also when Google
	 *   says so).
	 * @throws {MeetingTasksError} When the link or its token cannot be read, the Tasks API cannot be reached, refuses
	 *   for another reason, or answers something that cannot be read.
	 */
	async recentTasks(
		user: ChatUser,
		since: number,
	): Promise<RecentTask[] | null> {
		if (!Number.isFinite(since)) {
			throw new RangeError(`not a time: ${since}`);
		}
		const token = await this.#token(user);
		if (token === null) {
			return null;
		}
		const lists = await this.#pages(
			token,
			"tasklists.list",
			`${GOOGLE_TASKS_API}/users/@me/lists`,
			{},
		);
		if (lists === null) {
			return null;
		}
		const ids = lists
			.map((list) => list.id)
			.filter((id): id is string => typeof id === "string" && ID.test(id))
			.slice(0, MAX_LISTS);
		const tasks: RecentTask[] = [];
		for (const id of ids) {
			const items = await this.#pages(
				token,
				"tasks.list",
				`${GOOGLE_TASKS_API}/lists/${encodeURIComponent(id)}/tasks`,
				{
					showCompleted: "true",
					showHidden: "true",
					updatedMin: new Date(since).toISOString(),
				},
			);
			if (items === null) {
				return null;
			}
			for (const item of items) {
				if (item?.deleted === true || typeof item?.title !== "string") {
					continue;
				}
				tasks.push({
					title: item.title,
					completedAt: completedTime(item, since),
				});
			}
		}
		return tasks;
	}

	async #token(user: ChatUser): Promise<string | null> {
		try {
			const link = await this.#links.find(user);
			if (
				link === null ||
				!link.scopes.split(/\s+/).some((scope) => READ_SCOPES.has(scope))
			) {
				return null;
			}
			return await this.#links.accessToken(user);
		} catch (error) {
			throw new MeetingTasksError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
	}

	/** Reads up to {@link MAX_PAGES} pages of `method`, or `null` when Google says the token lacks the scope. */
	async #pages(
		token: string,
		method: string,
		base: string,
		params: Record<string, string>,
	): Promise<NonNullable<ApiPage["items"]> | null> {
		const items: NonNullable<ApiPage["items"]> = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const url = new URL(base);
			for (const [name, value] of Object.entries(params)) {
				url.searchParams.set(name, value);
			}
			url.searchParams.set("maxResults", String(MAX_PAGE_SIZE));
			if (pageToken !== undefined) {
				url.searchParams.set("pageToken", pageToken);
			}
			let response: Response;
			try {
				response = await this.#fetch(url.toString(), {
					headers: { Authorization: `Bearer ${token}` },
				});
			} catch (error) {
				throw new MeetingTasksError(
					`Google Tasks API ${method} could not be called`,
					{ cause: error },
				);
			}
			if (!response.ok) {
				const reason = await errorReason(response);
				const failure = classifyGoogleFailure(response.status, reason);
				if (failure === "insufficientScope") {
					return null;
				}
				// A list deleted between listing the lists and reading it has no to-dos.
				if (method === "tasks.list" && response.status === 404) {
					return items;
				}
				throw new MeetingTasksError(
					`Google Tasks API ${method} failed: ${response.status} ${reason ?? failure}`,
				);
			}
			let body: ApiPage | null;
			try {
				body = (await response.json()) as ApiPage | null;
			} catch (error) {
				throw new MeetingTasksError(
					`Google Tasks API ${method} answered without JSON`,
					{ cause: error },
				);
			}
			if (
				body === null ||
				typeof body !== "object" ||
				(body.items !== undefined && !Array.isArray(body.items))
			) {
				throw new MeetingTasksError(
					`Google Tasks API ${method} answered without a list`,
				);
			}
			items.push(...(body.items ?? []));
			pageToken = body.nextPageToken || undefined;
			if (pageToken === undefined) {
				break;
			}
		}
		return items;
	}
}

/**
 * Tells what the user's Google Tasks say of a TODO of a meeting held at `since`: `done` when a to-do of the same
 * title was completed at or after then, `open` when one is still open, else `unknown`. Titles are compared
 * regardless of case, width, spaces and punctuation; one contained in the other matches only when the shorter has
 * at least {@link MIN_CONTAINED_LENGTH} characters left.
 */
export function taskCompletion(
	todo: string,
	tasks: readonly RecentTask[],
	since: number,
): "done" | "open" | "unknown" {
	const wanted = foldTitle(todo);
	if (wanted === "") {
		return "unknown";
	}
	const matching = tasks.filter((task) =>
		titlesMatch(wanted, foldTitle(task.title)),
	);
	if (
		matching.some(
			(task) => task.completedAt !== null && task.completedAt >= since,
		)
	) {
		return "done";
	}
	return matching.some((task) => task.completedAt === null)
		? "open"
		: "unknown";
}

/**
 * Returns when a to-do read with `updatedMin` of `since` was completed, or `null` while it is open. One completed
 * without a readable time is counted as completed at `since`, as it was changed no earlier.
 */
function completedTime(
	item: { status?: string; completed?: string },
	since: number,
): number | null {
	if (item.status !== "completed") {
		return null;
	}
	const completed = Date.parse(item.completed ?? "");
	return Number.isFinite(completed) ? completed : since;
}

function foldTitle(title: string): string {
	return title
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\s\p{P}\p{S}]/gu, "");
}

function titlesMatch(a: string, b: string): boolean {
	if (a === "" || b === "") {
		return false;
	}
	if (a === b) {
		return true;
	}
	const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
	return shorter.length >= MIN_CONTAINED_LENGTH && longer.includes(shorter);
}

import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import type { CalendarLinks } from "./calendar";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";

/** The OAuth scope that lets the agent read and write the user's Google Tasks. */
export const TASKS_SCOPE = "https://www.googleapis.com/auth/tasks";

/** The Tasks API's root, under which the task lists (`users/@me/lists`) and each list's tasks are. */
export const GOOGLE_TASKS_API = "https://tasks.googleapis.com/tasks/v1";

/** The id Google Tasks takes for the user's default task list. */
export const DEFAULT_TASK_LIST_ID = "@default";

// tasks.readonly is kept for the reads so that a user who granted only it can still see their to-dos.
const READ_SCOPES = new Set([
	TASKS_SCOPE,
	"https://www.googleapis.com/auth/tasks.readonly",
]);
const WRITE_SCOPES = new Set([TASKS_SCOPE]);

// The Tasks API's maxResults is at most 100 for both task lists and tasks.
const MAX_PAGE_SIZE = 100;
// Bounds the calls one read makes, whatever `limit` is given.
const MAX_PAGES = 10;
// dueTasks reads each list in turn; a user with more lists than this has the rest left out of the morning summary.
const MAX_DUE_LISTS = 20;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Keeps an id from reaching a URL as more than one path segment; Google's ids are base64url-like.
const ID = /^[A-Za-z0-9_=-]{1,256}$/;

/** A task list of the user's Google Tasks. */
export interface TaskList {
	id: string;
	title: string;
}

/** A to-do of the user's Google Tasks. */
export interface TaskItem {
	id: string;
	/** The task list it is on as it was read (`@default` when read from the default list), which, with `id`, names it. */
	taskListId: string;
	title: string;
	notes?: string;
	/** The day it is due, `YYYY-MM-DD`; Google Tasks keeps no time of day. */
	due?: string;
	completed: boolean;
}

/** A to-do the user completed, as {@link GoogleTasks.completedTasks} returns it. */
export interface CompletedTask {
	id: string;
	/** The task list it is on, which, with `id`, names it. */
	taskListId: string;
	/** The name of that task list. */
	taskListTitle: string;
	title: string;
	notes?: string;
	/** When it was completed (Unix epoch milliseconds). */
	completedAt: number;
	/** Its page in Google Tasks, when Google gives one. */
	link?: string;
}

/** A to-do to add with {@link GoogleTasks.addTask}. */
export interface NewTask {
	title: string;
	notes?: string;
	/** `YYYY-MM-DD`. */
	due?: string;
}

/** What {@link GoogleTasks.updateTask} changes; a field left out is kept, a `null` `due` removes it. */
export interface TaskChanges {
	title?: string;
	notes?: string;
	due?: string | null;
	completed?: boolean;
}

/** Names a to-do: its task list and its id. */
export interface TaskRef {
	taskListId: string;
	taskId: string;
}

/**
 * Why the Tasks API could not be used, besides a missing link or scope.
 *
 * - `notFound`: the task list or the to-do does not exist (deleted, or a wrong id).
 * - `failed`: the link or its token cannot be read, the Tasks API cannot be reached, refuses for another reason, or
 *   answers something that cannot be read.
 */
export type GoogleTasksFailure = "notFound" | "failed";

/** Raised when Google Tasks could not be used for a reason other than a missing link or scope. */
export class GoogleTasksError extends Error {
	readonly kind: GoogleTasksFailure;

	constructor(
		kind: GoogleTasksFailure,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "GoogleTasksError";
		this.kind = kind;
	}
}

/** A task as the Tasks API answers it, as far as it is read here. */
interface ApiTask {
	id?: string;
	title?: string;
	notes?: string;
	due?: string;
	status?: string;
	completed?: string;
	deleted?: boolean;
	hidden?: boolean;
	webViewLink?: string;
}

/** A page of `tasklists.list` or `tasks.list`. */
interface ApiPage<Item> {
	items?: Item[];
	nextPageToken?: string;
}

/**
 * Reads and writes the to-dos of the Google account a user linked, with the Tasks API, for the conversation's
 * `task`, for the morning summary ({@link dueTasks}) and for the weekly report ({@link completedTasks}).
 *
 * Every method answers `null` when the user has not linked a Google account or the link lacks a scope that reaches
 * Google Tasks (also when Google says so though the stored scopes include one, e.g. after the user revoked it).
 * Needs the Tasks API enabled on the Google Cloud project.
 */
export class GoogleTasks {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Tasks API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the user's task lists, in Google's order.
	 *
	 * @throws {GoogleTasksError} `failed`, as described in {@link GoogleTasksFailure}.
	 */
	async listTaskLists(user: ChatUser): Promise<TaskList[] | null> {
		const token = await this.#token(user, READ_SCOPES);
		if (token === null) {
			return null;
		}
		return this.#taskLists(token);
	}

	/**
	 * Returns the open to-dos of a task list, in Google's order (the user's).
	 *
	 * @param options `taskListId` defaults to {@link DEFAULT_TASK_LIST_ID}; `limit` is the most to-dos to return, at
	 *   least 1, and `truncated` tells whether there were more.
	 * @throws {RangeError} When `limit` is not a positive integer or `taskListId` is not an id.
	 * @throws {GoogleTasksError} `notFound` when the list does not exist, else `failed`.
	 */
	async listTasks(
		user: ChatUser,
		options: { taskListId?: string; limit: number },
	): Promise<{ tasks: TaskItem[]; truncated: boolean } | null> {
		const { limit } = options;
		if (!Number.isInteger(limit) || limit < 1) {
			throw new RangeError(`not a number of tasks: ${limit}`);
		}
		const taskListId = requireListId(options.taskListId);
		const token = await this.#token(user, READ_SCOPES);
		if (token === null) {
			return null;
		}
		return this.#openTasks(token, taskListId, { limit });
	}

	/**
	 * Returns the open to-dos due on `day` or before, of all the user's task lists (the first {@link MAX_DUE_LISTS}),
	 * earliest due first, for the morning summary.
	 *
	 * @param day `YYYY-MM-DD`.
	 * @throws {RangeError} When `day` is not a day.
	 * @throws {GoogleTasksError} `failed`, as described in {@link GoogleTasksFailure}.
	 */
	async dueTasks(user: ChatUser, day: string): Promise<TaskItem[] | null> {
		const dueMax = dueTime(nextDay(requireDay(day)));
		const token = await this.#token(user, READ_SCOPES);
		if (token === null) {
			return null;
		}
		const lists = await this.#taskLists(token);
		if (lists === null) {
			return null;
		}
		const due: TaskItem[] = [];
		for (const list of lists.slice(0, MAX_DUE_LISTS)) {
			let read: { tasks: TaskItem[] } | null;
			try {
				read = await this.#openTasks(token, list.id, {
					limit: MAX_PAGE_SIZE * MAX_PAGES,
					dueMax,
				});
			} catch (error) {
				// A list deleted between listing the lists and reading it has nothing due.
				if (error instanceof GoogleTasksError && error.kind === "notFound") {
					continue;
				}
				throw error;
			}
			if (read === null) {
				return null;
			}
			due.push(
				...read.tasks.filter(
					(task) => task.due !== undefined && task.due <= day,
				),
			);
		}
		// Array.prototype.sort is stable, so to-dos due on the same day keep each list's order.
		return due.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? ""));
	}

	/**
	 * Returns the to-dos completed in `[range.from, range.to)` on all the user's task lists (the first
	 * {@link MAX_DUE_LISTS}), earliest completed first, cleared ones (hidden in Google Tasks) included, for a weekly
	 * report.
	 *
	 * @param range Unix epoch milliseconds, `from` < `to`.
	 * @param limit The most to-dos to return, at least 1; `truncated` tells whether some were left out, by it, by
	 *   the lists beyond {@link MAX_DUE_LISTS}, or by a list with more pages than one read takes.
	 * @throws {RangeError} When the range is not finite times with `from` before `to`, or `limit` is not a positive
	 *   integer.
	 * @throws {GoogleTasksError} `failed`, as described in {@link GoogleTasksFailure}.
	 */
	async completedTasks(
		user: ChatUser,
		range: { from: number; to: number },
		limit: number,
	): Promise<{ tasks: CompletedTask[]; truncated: boolean } | null> {
		if (
			!Number.isFinite(range.from) ||
			!Number.isFinite(range.to) ||
			range.from >= range.to
		) {
			throw new RangeError(`not a range of time: ${range.from} – ${range.to}`);
		}
		if (!Number.isInteger(limit) || limit < 1) {
			throw new RangeError(`not a number of tasks: ${limit}`);
		}
		const token = await this.#token(user, READ_SCOPES);
		if (token === null) {
			return null;
		}
		const lists = await this.#taskLists(token);
		if (lists === null) {
			return null;
		}
		const tasks: CompletedTask[] = [];
		let truncated = lists.length > MAX_DUE_LISTS;
		for (const list of lists.slice(0, MAX_DUE_LISTS)) {
			let read: { tasks: CompletedTask[]; truncated: boolean } | null;
			try {
				read = await this.#completedOn(token, list, range);
			} catch (error) {
				// A list deleted between listing the lists and reading it has nothing completed.
				if (error instanceof GoogleTasksError && error.kind === "notFound") {
					continue;
				}
				throw error;
			}
			if (read === null) {
				return null;
			}
			tasks.push(...read.tasks);
			truncated ||= read.truncated;
		}
		// Array.prototype.sort is stable, so to-dos completed at the same time keep the lists' order.
		tasks.sort((a, b) => a.completedAt - b.completedAt);
		return {
			tasks: tasks.slice(0, limit),
			truncated: truncated || tasks.length > limit,
		};
	}

	/**
	 * Adds `task` to a task list and returns it.
	 *
	 * @param taskListId Defaults to {@link DEFAULT_TASK_LIST_ID}.
	 * @throws {RangeError} When the title is blank, `due` is not a day, or `taskListId` is not an id.
	 * @throws {GoogleTasksError} `notFound` when the list does not exist, else `failed`.
	 */
	async addTask(
		user: ChatUser,
		task: NewTask,
		taskListId?: string,
	): Promise<TaskItem | null> {
		const listId = requireListId(taskListId);
		if (task.title.trim() === "") {
			throw new RangeError("a task needs a title");
		}
		const body: Record<string, string> = { title: task.title };
		if (task.notes !== undefined && task.notes !== "") {
			body.notes = task.notes;
		}
		if (task.due !== undefined) {
			body.due = dueTime(requireDay(task.due));
		}
		const token = await this.#token(user, WRITE_SCOPES);
		if (token === null) {
			return null;
		}
		const answer = await this.#call(token, "tasks.insert", tasksUrl(listId), {
			method: "POST",
			body,
		});
		return answer === null ? null : readWritten(answer, listId);
	}

	/**
	 * Changes a to-do and returns it as it now is.
	 *
	 * @throws {RangeError} When there is nothing to change, the title is blank, `due` is not a day, or an id is not
	 *   one.
	 * @throws {GoogleTasksError} `notFound` when the list or the to-do does not exist, else `failed`.
	 */
	async updateTask(
		user: ChatUser,
		task: TaskRef,
		changes: TaskChanges,
	): Promise<TaskItem | null> {
		const listId = requireListId(task.taskListId);
		const taskId = requireTaskId(task.taskId);
		const body: Record<string, string | null> = {};
		if (changes.title !== undefined) {
			if (changes.title.trim() === "") {
				throw new RangeError("a task needs a title");
			}
			body.title = changes.title;
		}
		if (changes.notes !== undefined) {
			body.notes = changes.notes;
		}
		if (changes.due !== undefined) {
			body.due = changes.due === null ? null : dueTime(requireDay(changes.due));
		}
		if (changes.completed !== undefined) {
			body.status = changes.completed ? "completed" : "needsAction";
			if (!changes.completed) {
				// Google keeps the time it was completed unless it is cleared along with the status.
				body.completed = null;
			}
		}
		if (Object.keys(body).length === 0) {
			throw new RangeError("nothing to change on the task");
		}
		const token = await this.#token(user, WRITE_SCOPES);
		if (token === null) {
			return null;
		}
		const answer = await this.#call(
			token,
			"tasks.patch",
			`${tasksUrl(listId)}/${encodeURIComponent(taskId)}`,
			{ method: "PATCH", body },
		);
		return answer === null ? null : readWritten(answer, listId);
	}

	/**
	 * Deletes a to-do.
	 *
	 * @returns `false` when it was already gone, or `null` as described on the class.
	 * @throws {RangeError} When an id is not one.
	 * @throws {GoogleTasksError} `failed`, as described in {@link GoogleTasksFailure}.
	 */
	async deleteTask(user: ChatUser, task: TaskRef): Promise<boolean | null> {
		const listId = requireListId(task.taskListId);
		const taskId = requireTaskId(task.taskId);
		const token = await this.#token(user, WRITE_SCOPES);
		if (token === null) {
			return null;
		}
		try {
			const answer = await this.#call(
				token,
				"tasks.delete",
				`${tasksUrl(listId)}/${encodeURIComponent(taskId)}`,
				{ method: "DELETE", empty: true },
			);
			return answer === null ? null : true;
		} catch (error) {
			if (error instanceof GoogleTasksError && error.kind === "notFound") {
				return false;
			}
			throw error;
		}
	}

	/** Returns `user`'s access token, or `null` when they have not linked or the link lacks one of `scopes`. */
	async #token(
		user: ChatUser,
		scopes: ReadonlySet<string>,
	): Promise<string | null> {
		try {
			const link = await this.#links.find(user);
			if (
				link === null ||
				!link.scopes.split(/\s+/).some((scope) => scopes.has(scope))
			) {
				return null;
			}
			// `null` also when the user unlinked between reading the link and refreshing its token.
			return await this.#links.accessToken(user);
		} catch (error) {
			throw new GoogleTasksError(
				"failed",
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
	}

	async #taskLists(token: string): Promise<TaskList[] | null> {
		const lists: TaskList[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const url = new URL(`${GOOGLE_TASKS_API}/users/@me/lists`);
			url.searchParams.set("maxResults", String(MAX_PAGE_SIZE));
			if (pageToken !== undefined) {
				url.searchParams.set("pageToken", pageToken);
			}
			const answer = await this.#page<{ id?: string; title?: string }>(
				token,
				"tasklists.list",
				url,
			);
			if (answer === null) {
				return null;
			}
			for (const item of answer.items ?? []) {
				if (typeof item?.id === "string" && ID.test(item.id)) {
					lists.push({
						id: item.id,
						title: typeof item.title === "string" ? item.title : "",
					});
				}
			}
			pageToken = answer.nextPageToken || undefined;
			if (pageToken === undefined) {
				break;
			}
		}
		return lists;
	}

	async #openTasks(
		token: string,
		taskListId: string,
		options: { limit: number; dueMax?: string },
	): Promise<{ tasks: TaskItem[]; truncated: boolean } | null> {
		const tasks: TaskItem[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const url = new URL(tasksUrl(taskListId));
			url.searchParams.set("showCompleted", "false");
			url.searchParams.set("showHidden", "false");
			url.searchParams.set(
				"maxResults",
				String(Math.min(MAX_PAGE_SIZE, options.limit - tasks.length + 1)),
			);
			if (options.dueMax !== undefined) {
				url.searchParams.set("dueMax", options.dueMax);
			}
			if (pageToken !== undefined) {
				url.searchParams.set("pageToken", pageToken);
			}
			const answer = await this.#page<ApiTask>(token, "tasks.list", url);
			if (answer === null) {
				return null;
			}
			for (const item of answer.items ?? []) {
				const task = readTask(item, taskListId);
				if (task !== null && !task.completed) {
					tasks.push(task);
				}
			}
			pageToken = answer.nextPageToken || undefined;
			if (pageToken === undefined || tasks.length > options.limit) {
				break;
			}
		}
		return {
			tasks: tasks.slice(0, options.limit),
			truncated: tasks.length > options.limit || pageToken !== undefined,
		};
	}

	async #completedOn(
		token: string,
		list: TaskList,
		range: { from: number; to: number },
	): Promise<{ tasks: CompletedTask[]; truncated: boolean } | null> {
		const tasks: CompletedTask[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const url = new URL(tasksUrl(list.id));
			url.searchParams.set("showCompleted", "true");
			// A completed to-do the user cleared is hidden, and is still one they did.
			url.searchParams.set("showHidden", "true");
			url.searchParams.set("completedMin", new Date(range.from).toISOString());
			url.searchParams.set("completedMax", new Date(range.to).toISOString());
			url.searchParams.set("maxResults", String(MAX_PAGE_SIZE));
			if (pageToken !== undefined) {
				url.searchParams.set("pageToken", pageToken);
			}
			const answer = await this.#page<ApiTask>(token, "tasks.list", url);
			if (answer === null) {
				return null;
			}
			for (const item of answer.items ?? []) {
				const task = readCompleted(item, list, range);
				if (task !== null) {
					tasks.push(task);
				}
			}
			pageToken = answer.nextPageToken || undefined;
			if (pageToken === undefined) {
				break;
			}
		}
		return { tasks, truncated: pageToken !== undefined };
	}

	async #page<Item>(
		token: string,
		method: string,
		url: URL,
	): Promise<ApiPage<Item> | null> {
		const body = await this.#call(token, method, url.toString(), {
			method: "GET",
		});
		if (body === null) {
			return null;
		}
		const items = (body as ApiPage<Item>).items;
		if (items !== undefined && !Array.isArray(items)) {
			throw new GoogleTasksError(
				"failed",
				`Google Tasks API ${method} answered without a list`,
			);
		}
		return body as ApiPage<Item>;
	}

	/**
	 * Calls the Tasks API.
	 *
	 * @returns The answer's JSON object (`{}` for an `empty` answer), or `null` when Google says the token lacks the
	 *   scope.
	 */
	async #call(
		token: string,
		method: string,
		url: string,
		request: {
			method: "GET" | "POST" | "PATCH" | "DELETE";
			body?: object;
			empty?: boolean;
		},
	): Promise<object | null> {
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
		};
		if (request.body !== undefined) {
			headers["Content-Type"] = "application/json";
		}
		let response: Response;
		try {
			response = await this.#fetch(url, {
				method: request.method,
				headers,
				body:
					request.body === undefined ? undefined : JSON.stringify(request.body),
			});
		} catch (error) {
			throw new GoogleTasksError(
				"failed",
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
			throw new GoogleTasksError(
				response.status === 404 ? "notFound" : "failed",
				`Google Tasks API ${method} failed: ${response.status} ${reason ?? failure}`,
			);
		}
		if (request.empty === true) {
			return {};
		}
		let body: unknown;
		try {
			body = await response.json();
		} catch (error) {
			throw new GoogleTasksError(
				"failed",
				`Google Tasks API ${method} answered without JSON`,
				{ cause: error },
			);
		}
		if (body === null || typeof body !== "object") {
			throw new GoogleTasksError(
				"failed",
				`Google Tasks API ${method} answered without an object`,
			);
		}
		return body;
	}
}

/** Reads the task `tasks.insert` or `tasks.patch` answered with. */
function readWritten(answer: object, taskListId: string): TaskItem {
	const task = readTask(answer as ApiTask, taskListId);
	if (task === null) {
		throw new GoogleTasksError(
			"failed",
			"Google Tasks API answered without a task",
		);
	}
	return task;
}

/** Returns the URL of the tasks of a list, `@` kept as is since Google names the default list `@default`. */
function tasksUrl(taskListId: string): string {
	return `${GOOGLE_TASKS_API}/lists/${encodeURIComponent(taskListId).replace(/^%40/, "@")}/tasks`;
}

/**
 * Reads one task of the Tasks API.
 *
 * @returns `null` for a deleted or hidden task, or one without an id.
 */
function readTask(item: ApiTask, taskListId: string): TaskItem | null {
	if (
		typeof item?.id !== "string" ||
		!ID.test(item.id) ||
		item.deleted === true ||
		item.hidden === true
	) {
		return null;
	}
	const task: TaskItem = {
		id: item.id,
		taskListId,
		title: typeof item.title === "string" ? item.title : "",
		completed: item.status === "completed",
	};
	if (typeof item.notes === "string" && item.notes !== "") {
		task.notes = item.notes;
	}
	// Google keeps only the day of `due`, written as midnight UTC.
	const due = typeof item.due === "string" ? item.due.slice(0, 10) : "";
	if (isDay(due)) {
		task.due = due;
	}
	return task;
}

/**
 * Reads one completed task of `list` read with `completedMin` and `completedMax` of `range`.
 *
 * @returns `null` for a deleted or open task, one without an id or a readable completion time, or one completed
 *   outside `range` (Google's `completedMax` is not documented as exclusive).
 */
function readCompleted(
	item: ApiTask,
	list: TaskList,
	range: { from: number; to: number },
): CompletedTask | null {
	if (
		typeof item?.id !== "string" ||
		!ID.test(item.id) ||
		item.deleted === true ||
		item.status !== "completed"
	) {
		return null;
	}
	const completedAt = Date.parse(
		typeof item.completed === "string" ? item.completed : "",
	);
	if (
		!Number.isFinite(completedAt) ||
		completedAt < range.from ||
		completedAt >= range.to
	) {
		return null;
	}
	const task: CompletedTask = {
		id: item.id,
		taskListId: list.id,
		taskListTitle: list.title,
		title: typeof item.title === "string" ? item.title : "",
		completedAt,
	};
	if (typeof item.notes === "string" && item.notes !== "") {
		task.notes = item.notes;
	}
	const link = httpsLink(item.webViewLink);
	if (link !== undefined) {
		task.link = link;
	}
	return task;
}

function httpsLink(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	try {
		return new URL(value).protocol === "https:" ? value : undefined;
	} catch {
		return undefined;
	}
}

function isDay(text: string): boolean {
	const match = DATE.exec(text);
	if (match === null) {
		return false;
	}
	const [year, month, day] = match.slice(1).map(Number);
	const utc = new Date(Date.UTC(year, month - 1, day));
	return (
		utc.getUTCFullYear() === year &&
		utc.getUTCMonth() === month - 1 &&
		utc.getUTCDate() === day
	);
}

function requireDay(day: string): string {
	if (!isDay(day)) {
		throw new RangeError(`not a day: ${day}`);
	}
	return day;
}

function nextDay(day: string): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000)
		.toISOString()
		.slice(0, 10);
}

/** Writes a day as the Tasks API's `due`, which keeps only the date of an RFC 3339 time. */
function dueTime(day: string): string {
	return `${day}T00:00:00.000Z`;
}

function requireListId(taskListId: string | undefined): string {
	const id = taskListId ?? DEFAULT_TASK_LIST_ID;
	if (id !== DEFAULT_TASK_LIST_ID && !ID.test(id)) {
		throw new RangeError(`not a task list id: ${id}`);
	}
	return id;
}

function requireTaskId(taskId: string): string {
	if (!ID.test(taskId)) {
		throw new RangeError(`not a task id: ${taskId}`);
	}
	return taskId;
}

/** Whether `text` is a task list id or a task id the Tasks API could be called with. */
export function isTaskId(text: string): boolean {
	return text === DEFAULT_TASK_LIST_ID || ID.test(text);
}

/**
 * Reads and writes the requester's Google Tasks, for the conversation's `tasks`: {@link GoogleTasks}, or a fake in
 * tests.
 */
export type GoogleTasksClient = Pick<
	GoogleTasks,
	| "listTaskLists"
	| "listTasks"
	| "dueTasks"
	| "addTask"
	| "updateTask"
	| "deleteTask"
>;

/**
 * Returns the {@link GoogleTasks} over the users' links in D1 (`D1GoogleCredentials`), built on the first call.
 * While the Worker's Google secrets are not all set no one can have linked, so every call is `null`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Tasks API.
 */
export function googleTasksFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleTasks {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	// Built lazily so that a malformed GOOGLE_TOKEN_KEY fails only the call, as a GoogleTasksError.
	const built = () => {
		credentials ??= googleCredentialsFor(env, deps);
		return credentials;
	};
	return new GoogleTasks({
		links: {
			async find(user) {
				const links = await built();
				return links === null ? null : links.find(user);
			},
			async accessToken(user) {
				const links = await built();
				return links === null ? null : links.accessToken(user);
			},
		},
		fetch: deps.fetch,
	});
}

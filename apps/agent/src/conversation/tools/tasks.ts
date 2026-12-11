import {
	type GoogleTasksClient,
	GoogleTasksError,
	isTaskId,
	type TaskChanges,
	type TaskItem,
	type TaskRef,
} from "../../google/tasks";
import type { Locale } from "../../i18n/locale";
import { parseJstDate } from "../../meetings/slots";
import { ReferenceReadError } from "../../references/types";
import type { ChatUser, ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { tasksWords } from "./tasks-messages";

/** The most to-dos `list_tasks` returns; every one goes into each later round of the turn. */
export const MAX_TASKS = 100;
/** Google Tasks' own limits on a to-do's title and notes, in characters. */
export const MAX_TITLE_LENGTH = 1024;
export const MAX_NOTES_LENGTH = 8192;

/** A to-do as the model is shown it. */
export interface ShownTask {
	/** Names the to-do to `update_task` and `delete_task`: its task list and its own id. */
	id: string;
	title: string;
	notes?: string;
	/** `YYYY-MM-DD`. */
	due?: string;
}

/** The input of `list_tasks`, as the model sends it. */
export interface ListTasksInput {
	/** The title of a task list; the default list when absent. */
	list?: string;
}

/** What `list_tasks` returns to the model. */
export interface ListTasksOutput {
	/** The title of the list read, when one was asked for. */
	list?: string;
	/** The open to-dos, in the user's order. */
	tasks: ShownTask[];
	truncated: boolean;
}

/** The input of `add_task`, as the model sends it. */
export interface AddTaskInput {
	title: string;
	notes?: string;
	due?: string;
	list?: string;
}

/** The input of `update_task`, as the model sends it. */
export interface UpdateTaskInput {
	id: string;
	title?: string;
	notes?: string;
	due?: string;
	remove_due?: boolean;
	completed?: boolean;
}

/** The input of `delete_task`, as the model sends it. */
export interface DeleteTaskInput {
	id: string;
}

/** What `add_task` and `update_task` return to the model: the line posted to the thread, and the to-do. */
export interface TaskWriteOutput extends ShownTask {
	reply: string;
	completed: boolean;
}

/** What `delete_task` returns to the model. */
export interface DeleteTaskOutput {
	reply: string;
}

const LIST_PROPERTY = {
	type: "string",
	description:
		"The title of one of the user's task lists. Omit for the default list unless the user names another.",
} as const;

const ID_PROPERTY = {
	type: "string",
	description: "The `id` of the to-do from list_tasks or add_task.",
} as const;

/**
 * Builds the conversation tool `list_tasks`, with which a user has the agent read the open to-dos of their own Google
 * Tasks, with their notes and due dates, from the default list or one they name.
 *
 * @param deps `tasks` reaches the requester's Google Tasks (`googleTasksFor`).
 */
export function listTasksTool(deps: {
	tasks: Pick<GoogleTasksClient, "listTaskLists" | "listTasks">;
}): ConversationTool<ListTasksInput, ListTasksOutput> {
	return {
		name: "list_tasks",
		description: [
			"List the open to-dos of the user's own Google Tasks, with their notes and due dates (YYYY-MM-DD, JST).",
			"Use the returned `id` to change or delete one with update_task or delete_task.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: { list: LIST_PROPERTY },
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const list = await resolveList(deps.tasks, input.list, context);
			const read = notLinkedIfNull(
				await relay(
					() =>
						deps.tasks.listTasks(user, {
							taskListId: list?.id,
							limit: MAX_TASKS,
						}),
					locale,
				),
				locale,
			);
			const output: ListTasksOutput = {
				tasks: read.tasks.map((task) => showTask(task, locale)),
				truncated: read.truncated,
			};
			if (list !== null) {
				output.list = list.title;
			}
			return output;
		},
	};
}

/**
 * Builds the conversation tool `add_task`, with which a user has the agent add a to-do to their own Google Tasks at
 * once, without a card to confirm, as it touches no one else.
 *
 * @param deps `tasks` reaches the requester's Google Tasks (`googleTasksFor`).
 */
export function addTaskTool(deps: {
	tasks: Pick<GoogleTasksClient, "listTaskLists" | "addTask">;
}): ConversationTool<AddTaskInput, TaskWriteOutput> {
	return {
		name: "add_task",
		description: [
			"Add a to-do to the user's own Google Tasks right away, with a title, optional notes and an optional due date (YYYY-MM-DD, JST).",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: { type: "string", description: "What is to be done." },
				notes: { type: "string", description: "Details, if any." },
				due: { type: "string", description: "YYYY-MM-DD (JST)." },
				list: LIST_PROPERTY,
			},
			required: ["title"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const words = tasksWords(locale);
			const title = requireTitle(input.title, locale);
			const notes = optionalNotes(input.notes, locale);
			const due = optionalDue(input.due, locale);
			const list = await resolveList(deps.tasks, input.list, context);
			const added = notLinkedIfNull(
				await relay(
					() =>
						deps.tasks.addTask(
							user,
							{
								title,
								...(notes === undefined || notes === "" ? {} : { notes }),
								...(due === undefined ? {} : { due }),
							},
							list?.id,
						),
					locale,
				),
				locale,
			);
			const shown = showTask(added, locale);
			return {
				reply: words.added(shown.title, shown.due),
				...shown,
				completed: added.completed,
			};
		},
	};
}

/**
 * Builds the conversation tool `update_task`, with which a user has the agent change the title, notes or due date of
 * a to-do of their own Google Tasks, or mark it done or not done, at once, without a card to confirm.
 *
 * @param deps `tasks` reaches the requester's Google Tasks (`googleTasksFor`).
 */
export function updateTaskTool(deps: {
	tasks: Pick<GoogleTasksClient, "updateTask">;
}): ConversationTool<UpdateTaskInput, TaskWriteOutput> {
	return {
		name: "update_task",
		description: [
			"Change a to-do of the user's own Google Tasks right away: its title, notes or due date (YYYY-MM-DD, JST), or mark it done (completed: true) or not done.",
			"Give only what changes. Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				id: ID_PROPERTY,
				title: { type: "string" },
				notes: {
					type: "string",
					description: "Replaces the notes; an empty string removes them.",
				},
				due: { type: "string", description: "YYYY-MM-DD (JST)." },
				remove_due: {
					type: "boolean",
					description: "true to remove the due date.",
				},
				completed: { type: "boolean" },
			},
			required: ["id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const words = tasksWords(locale);
			const ref = requireTaskRef(input.id, locale);
			const changes: TaskChanges = {};
			if (input.title !== undefined) {
				changes.title = requireTitle(input.title, locale);
			}
			const notes = optionalNotes(input.notes, locale);
			if (notes !== undefined) {
				changes.notes = notes;
			}
			const due = optionalDue(input.due, locale);
			if (input.remove_due === true) {
				if (due !== undefined) {
					throw new ToolError(words.dueConflict);
				}
				changes.due = null;
			} else if (due !== undefined) {
				changes.due = due;
			}
			if (typeof input.completed === "boolean") {
				changes.completed = input.completed;
			}
			if (Object.keys(changes).length === 0) {
				throw new ToolError(words.nothingToChange);
			}
			const updated = notLinkedIfNull(
				await relay(() => deps.tasks.updateTask(user, ref, changes), locale),
				locale,
			);
			const shown = showTask(updated, locale);
			let reply: string;
			if (changes.completed === true) {
				reply = words.completed(shown.title);
			} else if (changes.completed === false) {
				reply = words.reopened(shown.title);
			} else {
				reply = words.updated(shown.title, shown.due);
			}
			return { reply, ...shown, completed: updated.completed };
		},
	};
}

/**
 * Builds the conversation tool `delete_task`, with which a user has the agent delete a to-do of their own Google
 * Tasks at once, without a card to confirm.
 *
 * @param deps `tasks` reaches the requester's Google Tasks (`googleTasksFor`).
 */
export function deleteTaskTool(deps: {
	tasks: Pick<GoogleTasksClient, "deleteTask">;
}): ConversationTool<DeleteTaskInput, DeleteTaskOutput> {
	return {
		name: "delete_task",
		description: [
			"Delete a to-do of the user's own Google Tasks right away. To mark one done, use update_task instead.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: { id: ID_PROPERTY },
			required: ["id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const words = tasksWords(locale);
			const ref = requireTaskRef(input.id, locale);
			const deleted = notLinkedIfNull(
				await relay(() => deps.tasks.deleteTask(user, ref), locale),
				locale,
			);
			if (!deleted) {
				throw new ToolError(words.notFound);
			}
			return { reply: words.deleted };
		},
	};
}

/** Writes the id the model is given for a to-do: its task list's id and its own, which Google needs both of. */
export function shownTaskId(task: TaskRef): string {
	return `${task.taskListId}:${task.taskId}`;
}

function showTask(task: TaskItem, locale: Locale): ShownTask {
	const shown: ShownTask = {
		id: shownTaskId({ taskListId: task.taskListId, taskId: task.id }),
		title: task.title.trim() === "" ? tasksWords(locale).untitled : task.title,
	};
	if (task.notes !== undefined) {
		shown.notes = task.notes;
	}
	if (task.due !== undefined) {
		shown.due = task.due;
	}
	return shown;
}

function requireTaskRef(value: unknown, locale: Locale): TaskRef {
	const parts = typeof value === "string" ? value.trim().split(":") : [];
	if (parts.length !== 2 || !parts.every(isTaskId) || parts[1] === "@default") {
		throw new ToolError(tasksWords(locale).idInvalid(JSON.stringify(value)));
	}
	return { taskListId: parts[0], taskId: parts[1] };
}

function requireTitle(value: unknown, locale: Locale): string {
	const words = tasksWords(locale);
	const title = typeof value === "string" ? value.trim() : "";
	if (title === "") {
		throw new ToolError(words.titleMissing);
	}
	if (title.length > MAX_TITLE_LENGTH) {
		throw new ToolError(words.titleTooLong(MAX_TITLE_LENGTH));
	}
	return title;
}

function optionalNotes(value: unknown, locale: Locale): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const notes = value.trim();
	if (notes.length > MAX_NOTES_LENGTH) {
		throw new ToolError(tasksWords(locale).notesTooLong(MAX_NOTES_LENGTH));
	}
	return notes;
}

function optionalDue(value: unknown, locale: Locale): string | undefined {
	if (
		value === undefined ||
		(typeof value === "string" && value.trim() === "")
	) {
		return undefined;
	}
	if (typeof value !== "string" || parseJstDate(value) === null) {
		throw new ToolError(tasksWords(locale).dateInvalid(JSON.stringify(value)));
	}
	return value.trim();
}

/**
 * Finds the task list the user named by its title, ignoring case and surrounding spaces.
 *
 * @returns `null` when no list was named, which means the default list.
 */
async function resolveList(
	tasks: Pick<GoogleTasksClient, "listTaskLists">,
	name: unknown,
	context: { user: ChatUser; locale: Locale },
): Promise<{ id: string; title: string } | null> {
	const wanted = typeof name === "string" ? name.trim() : "";
	if (wanted === "") {
		return null;
	}
	const lists = notLinkedIfNull(
		await relay(() => tasks.listTaskLists(context.user), context.locale),
		context.locale,
	);
	const key = (text: string) => text.trim().normalize("NFKC").toLowerCase();
	const found = lists.find((list) => key(list.title) === key(wanted));
	if (found === undefined) {
		throw new ToolError(
			tasksWords(context.locale).listNotFound(
				wanted,
				lists.map((list) => list.title),
			),
		);
	}
	return found;
}

/** Turns a `null` answer (no link, or no Tasks scope on it) into the {@link ToolError} that asks to link again. */
function notLinkedIfNull<T>(value: T | null, locale: Locale): T {
	if (value === null) {
		throw new ToolError(tasksWords(locale).notLinked, { final: true });
	}
	return value;
}

/** Runs `call`, turning a {@link GoogleTasksError} into a {@link ToolError} with the reason for the thread. */
async function relay<T>(call: () => Promise<T>, locale: Locale): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (!(error instanceof GoogleTasksError)) {
			throw error;
		}
		const words = tasksWords(locale);
		// A wrong or stale id is fixed by the model listing the to-dos again and passing the right one.
		if (error.kind === "notFound") {
			throw new ToolError(words.notFound);
		}
		// Its reason (the link was lost, Google's token endpoint failed) is already written for the user.
		if (error.cause instanceof ReferenceReadError) {
			throw error.cause;
		}
		console.error("Google Tasks could not be used", error);
		throw new ToolError(words.failed, { final: true });
	}
}

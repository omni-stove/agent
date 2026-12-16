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

/** The most to-dos `task` `list` returns; every one goes into each later round of the turn. */
export const MAX_TASKS = 100;
/** Google Tasks' own limits on a to-do's title and notes, in characters. */
export const MAX_TITLE_LENGTH = 1024;
export const MAX_NOTES_LENGTH = 8192;

/** A to-do as the model is shown it. */
export interface ShownTask {
	/** Names the to-do to `task` `update` and `delete`: its task list and its own id. */
	id: string;
	title: string;
	notes?: string;
	/** `YYYY-MM-DD`. */
	due?: string;
}

/** What `task` does: read the open to-dos, add a new one, or change or delete an existing one. */
export type TaskOperation = "list" | "add" | "update" | "delete";

const OPERATIONS: readonly TaskOperation[] = [
	"list",
	"add",
	"update",
	"delete",
];

/**
 * The input of `task`, as the model sends it. Which fields are read depends on `operation`: `list` reads only
 * `list`; `add` reads `title` and the optional `notes`, `due` and `list`; `update` reads `id` and the fields it
 * changes; `delete` reads `id`.
 */
export interface TaskInput {
	operation: TaskOperation;
	/** For `update` and `delete`: the `id` of the to-do from `list` or an earlier `add`. */
	id?: string;
	title?: string;
	notes?: string;
	due?: string;
	/** For `update`: `true` to remove the due date. */
	remove_due?: boolean;
	/** For `update`: mark it done or not done. */
	completed?: boolean;
	/** For `list` and `add`: the title of a task list; the default list when absent. */
	list?: string;
}

/** What `task` returns to the model on `list`. */
export interface ListTasksOutput {
	/** The title of the list read, when one was asked for. */
	list?: string;
	/** The open to-dos, in the user's order. */
	tasks: ShownTask[];
	truncated: boolean;
}

/** What `task` returns to the model on `add` and `update`: the line posted to the thread, and the to-do. */
export interface TaskWriteOutput extends ShownTask {
	reply: string;
	completed: boolean;
}

/** What `task` returns to the model on `delete`. */
export interface DeleteTaskOutput {
	reply: string;
}

/** What `task` returns to the model, by operation. */
export type TaskOutput = ListTasksOutput | TaskWriteOutput | DeleteTaskOutput;

/**
 * Builds the conversation tool `task`, with which a user has the agent read the open to-dos of their own Google
 * Tasks with their notes and due dates (`operation` `list`), add one (`add`), change one's title, notes or due
 * date or mark it done or not done (`update`), or delete one (`delete`). `list` only reads, so its repeat in a
 * turn reads again; the others are made at once, without a card to confirm, as they touch no one else, and their
 * result is posted as the tool's `reply`. `list` gives at most {@link MAX_TASKS}; a title is at most
 * {@link MAX_TITLE_LENGTH} characters and notes {@link MAX_NOTES_LENGTH}.
 *
 * @param deps `tasks` reaches the requester's Google Tasks (`googleTasksFor`).
 * @throws {ToolError} From `run`, when the operation is not one of the four, the input cannot be read for its
 *   operation, the list or the to-do is not found, the requester's link does not reach Google Tasks (final), or
 *   Google fails (final).
 * @feature task
 */
export function taskTool(deps: {
	tasks: Pick<
		GoogleTasksClient,
		"listTaskLists" | "listTasks" | "addTask" | "updateTask" | "deleteTask"
	>;
}): ConversationTool<TaskInput, TaskOutput> {
	return {
		name: "task",
		description: [
			"Read, add, change or delete the to-dos in the user's own Google Tasks; add, update and delete are made right away.",
			"list returns the open to-dos with their notes and due dates (YYYY-MM-DD, JST).",
			"add takes a title, optional notes, an optional due date (YYYY-MM-DD, JST) and an optional list.",
			"update and delete name the to-do by the `id` that list or an earlier add returned; update takes only what changes, and marks it done with completed: true (to mark one done, use update, not delete).",
			"Post `reply` as the result of add, update and delete.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"list: read the open to-dos; add: a new to-do; update: change one or mark it done; delete: remove one.",
				},
				id: {
					type: "string",
					description:
						"For update and delete: the `id` of the to-do that list or an earlier add returned.",
				},
				title: {
					type: "string",
					description:
						"What is to be done. Required for add; for update, only to change it.",
				},
				notes: {
					type: "string",
					description:
						"Details, if any. On update, replaces the notes; an empty string removes them.",
				},
				due: { type: "string", description: "YYYY-MM-DD (JST)." },
				remove_due: {
					type: "boolean",
					description: "For update: true to remove the due date.",
				},
				completed: {
					type: "boolean",
					description: "For update: true to mark it done, false not done.",
				},
				list: {
					type: "string",
					description:
						"For list and add: the title of one of the user's task lists. Omit for the default list unless the user names another.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		readOnly: (input) => input.operation === "list",
		async run(input, context) {
			const operation = OPERATIONS.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					tasksWords(context.locale).operationInvalid(
						String(JSON.stringify(input.operation)),
					),
				);
			}
			switch (operation) {
				case "list":
					return listTasks(deps.tasks, input, context);
				case "add":
					return addTask(deps.tasks, input, context);
				case "update":
					return updateTask(deps.tasks, input, context);
				case "delete":
					return deleteTask(deps.tasks, input, context);
			}
		},
	};
}

async function listTasks(
	tasks: Pick<GoogleTasksClient, "listTaskLists" | "listTasks">,
	input: TaskInput,
	context: { user: ChatUser; locale: Locale },
): Promise<ListTasksOutput> {
	const { locale, user } = context;
	const list = await resolveList(tasks, input.list, context);
	const read = notLinkedIfNull(
		await relay(
			() =>
				tasks.listTasks(user, {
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
}

async function addTask(
	tasks: Pick<GoogleTasksClient, "listTaskLists" | "addTask">,
	input: TaskInput,
	context: { user: ChatUser; locale: Locale },
): Promise<TaskWriteOutput> {
	const { locale, user } = context;
	const words = tasksWords(locale);
	const title = requireTitle(input.title, locale);
	const notes = optionalNotes(input.notes, locale);
	const due = optionalDue(input.due, locale);
	const list = await resolveList(tasks, input.list, context);
	const added = notLinkedIfNull(
		await relay(
			() =>
				tasks.addTask(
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
}

async function updateTask(
	tasks: Pick<GoogleTasksClient, "updateTask">,
	input: TaskInput,
	context: { user: ChatUser; locale: Locale },
): Promise<TaskWriteOutput> {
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
		await relay(() => tasks.updateTask(user, ref, changes), locale),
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
}

async function deleteTask(
	tasks: Pick<GoogleTasksClient, "deleteTask">,
	input: TaskInput,
	context: { user: ChatUser; locale: Locale },
): Promise<DeleteTaskOutput> {
	const { locale, user } = context;
	const words = tasksWords(locale);
	const ref = requireTaskRef(input.id, locale);
	const deleted = notLinkedIfNull(
		await relay(() => tasks.deleteTask(user, ref), locale),
		locale,
	);
	if (!deleted) {
		throw new ToolError(words.notFound);
	}
	return { reply: words.deleted };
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
		throw new ToolError(
			tasksWords(locale).idInvalid(String(JSON.stringify(value))),
		);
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

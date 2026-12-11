import type { ChatUser } from "../types";

/** A to-do of the user's Google Tasks. */
export interface TaskItem {
	id: string;
	/** The task list it is on, which, with `id`, names it to change it. */
	taskListId: string;
	title: string;
	notes?: string;
	/** The day it is due, `YYYY-MM-DD`; Google Tasks keeps no time of day. */
	due?: string;
	completed: boolean;
}

/** A to-do to add with {@link GoogleTasksClient.addTask}. */
export interface NewTask {
	title: string;
	notes?: string;
	/** `YYYY-MM-DD`. */
	due?: string;
}

/** What {@link GoogleTasksClient.updateTask} changes; a field left out is kept, a `null` `due` removes it. */
export interface TaskChanges {
	title?: string;
	notes?: string;
	due?: string | null;
	completed?: boolean;
}

/**
 * Reads and writes the to-dos of the Google account a user linked, for the conversation's `tasks`. Each method
 * answers `null` when the user has not linked a Google account or the link lacks a scope that reaches Google Tasks.
 */
export interface GoogleTasksClient {
	/**
	 * Returns the user's to-dos, the open ones unless `includeCompleted`.
	 *
	 * @param limit The most to-dos to return, at least 1; `truncated` tells whether there were more.
	 */
	listTasks(
		user: ChatUser,
		options: { includeCompleted: boolean; limit: number },
	): Promise<{ tasks: TaskItem[]; truncated: boolean } | null>;
	/** Adds `task` to the user's default task list and returns it. */
	addTask(user: ChatUser, task: NewTask): Promise<TaskItem | null>;
	/** Changes the to-do `taskId` on `taskListId` and returns it as it now is. */
	updateTask(
		user: ChatUser,
		task: { taskListId: string; taskId: string },
		changes: TaskChanges,
	): Promise<TaskItem | null>;
	/** Deletes the to-do; `false` when it was already gone. */
	deleteTask(
		user: ChatUser,
		task: { taskListId: string; taskId: string },
	): Promise<boolean | null>;
}

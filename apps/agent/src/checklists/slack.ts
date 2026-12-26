import type { CardElement } from "chat";
import type { InviteOutcome } from "../channels/create";
import {
	checklistCard,
	completedMessage,
	draftCard,
	reminderMessage,
} from "./card";
import type { ChecklistDraft } from "./drafts";
import type { ChecklistPoster } from "./ports";
import type { ChecklistPost, ChecklistRun, ChecklistRunItem } from "./types";

/**
 * Posts and rewrites in Slack in the agent's name, through the chat platform's adapter, which the ingress Agent owns:
 * directly inside it, and through its RPC elsewhere.
 */
export interface ChecklistChat {
	/**
	 * Posts in the Chat SDK thread `threadId`.
	 *
	 * @returns The post's message ID.
	 */
	postInThread(
		threadId: string,
		message: CardElement | { markdown: string },
	): Promise<string>;
	/** Posts `card` at the top level of the Slack channel `channelId`, and returns the post and the thread under it. */
	postInChannel(channelId: string, card: CardElement): Promise<ChecklistPost>;
	/** Rewrites the post `messageId` of the Chat SDK thread `threadId` as `card`. */
	edit(threadId: string, messageId: string, card: CardElement): Promise<void>;
}

/**
 * Adds `userId` to the channel `channelId` (`inviteToSlackChannel` of src/channels/create.ts with the bot's token).
 * Someone already in it is `invited`.
 */
export type ChecklistInviter = (input: {
	channelId: string;
	userId: string;
}) => Promise<InviteOutcome>;

/** Reads people's display names by user ID; one it cannot read is left out. */
export type ChecklistNameReader = (
	userIds: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

/**
 * {@link ChecklistPoster} over a {@link ChecklistChat}: the announcement ({@link checklistCard}) at the top level of the
 * checklist's channel, rewritten as it moves on, and the reminders and the completion under it.
 *
 * Before the announcement of a checklist about someone who joined, that person is invited to its channel, so that
 * they see the card that names them; an invitation that fails is logged and the card is posted all the same, as the
 * others on it still have to see it.
 */
export class SlackChecklistPoster implements ChecklistPoster {
	readonly #chat: ChecklistChat;
	readonly #invite: ChecklistInviter;

	constructor(deps: { chat: ChecklistChat; invite: ChecklistInviter }) {
		this.#chat = deps.chat;
		this.#invite = deps.invite;
	}

	async postStarted(input: {
		run: ChecklistRun;
		items: readonly ChecklistRunItem[];
	}): Promise<ChecklistPost> {
		const { run } = input;
		if (run.subjectId !== null) {
			await this.#inviteSubject(run, run.subjectId);
		}
		return this.#chat.postInChannel(run.channelId, checklistCard(input));
	}

	async remind(input: {
		run: ChecklistRun;
		assigneeId: string;
		items: readonly ChecklistRunItem[];
		today: string;
	}): Promise<void> {
		await this.#chat.postInThread(threadOf(input.run), {
			markdown: reminderMessage(input),
		});
	}

	async postCompleted(input: {
		run: ChecklistRun;
		items: readonly ChecklistRunItem[];
	}): Promise<void> {
		await this.#chat.postInThread(threadOf(input.run), {
			markdown: completedMessage(input.run),
		});
	}

	async refresh(input: {
		run: ChecklistRun;
		items: readonly ChecklistRunItem[];
	}): Promise<void> {
		const post = input.run.startPost;
		if (post === null) {
			return;
		}
		await this.#chat.edit(post.threadId, post.messageId, checklistCard(input));
	}

	async #inviteSubject(run: ChecklistRun, userId: string): Promise<void> {
		let outcome: InviteOutcome;
		try {
			outcome = await this.#invite({ channelId: run.channelId, userId });
		} catch (error) {
			console.error(
				`could not invite ${userId} to ${run.channelId} for the checklist ${run.id}`,
				error,
			);
			return;
		}
		if (outcome.status !== "invited" && outcome.status !== "not_needed") {
			console.warn(
				`${userId} was not invited to ${run.channelId} for the checklist ${run.id}: ${outcome.status}`,
			);
		}
	}
}

/**
 * Posts the confirmation card of `draft` in its thread.
 *
 * @returns The post's message ID.
 */
export async function postDraftCard(
	chat: Pick<ChecklistChat, "postInThread">,
	draft: ChecklistDraft,
	names: ReadonlyMap<string, string>,
): Promise<string> {
	return chat.postInThread(draft.threadId, draftCard({ draft, names }));
}

/** Returns the user IDs a draft's confirmation card names. */
export function draftPeople(draft: ChecklistDraft): string[] {
	return [
		...new Set(
			draft.content.items.flatMap((item) =>
				item.assignee.kind === "user" ? [item.assignee.userId] : [],
			),
		),
	];
}

/** Reads the names of `userIds` with `names`; when they cannot be read, the failure is logged and none is given. */
export async function namesOrNone(
	names: ChecklistNameReader,
	userIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
	if (userIds.length === 0) {
		return new Map();
	}
	try {
		return await names(userIds);
	} catch (error) {
		console.error("could not read the names a checklist shows", error);
		return new Map();
	}
}

function threadOf(run: ChecklistRun): string {
	if (run.startPost === null) {
		throw new Error(
			`the checklist ${run.id} has no announcement to post under`,
		);
	}
	return run.startPost.threadId;
}

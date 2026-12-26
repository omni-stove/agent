import type { CardElement } from "chat";
import {
	confirmationCard,
	escalationMessage,
	reminderMessage,
	requestCard,
	resultMessage,
} from "./card";
import { approvalWords } from "./card-messages";
import type { ApprovalCardInput, ApprovalPoster } from "./types";

/**
 * Posts and rewrites in the chat platform in the agent's name, through the platform's adapter, which the ingress Agent
 * owns: directly inside it, and through its RPC elsewhere.
 */
export interface ApprovalChat {
	/**
	 * Posts in the Chat SDK thread `threadId`.
	 *
	 * @returns The post's message ID.
	 */
	postInThread(
		threadId: string,
		message: CardElement | { markdown: string },
	): Promise<string>;
	/** Rewrites the post `messageId` of the Chat SDK thread `threadId` as `card`. */
	edit(threadId: string, messageId: string, card: CardElement): Promise<void>;
}

/**
 * {@link ApprovalPoster} over an {@link ApprovalChat}: every card and post goes in the thread the approval was asked
 * in. Only the approver's card and the reminders mention the approver, and only the escalation, the result and the
 * notices mention the requester; the confirmation card mentions no one.
 */
export class ChatApprovalPoster implements ApprovalPoster {
	readonly #chat: ApprovalChat;

	constructor(chat: ApprovalChat) {
		this.#chat = chat;
	}

	postConfirmation(input: ApprovalCardInput): Promise<string> {
		return this.#chat.postInThread(
			input.approval.threadId,
			confirmationCard(input),
		);
	}

	async updateConfirmation(input: ApprovalCardInput): Promise<void> {
		const { approval } = input;
		if (approval.confirmationMessageId === null) {
			return;
		}
		await this.#chat.edit(
			approval.threadId,
			approval.confirmationMessageId,
			confirmationCard(input),
		);
	}

	postRequest(input: ApprovalCardInput): Promise<string> {
		return this.#chat.postInThread(input.approval.threadId, requestCard(input));
	}

	async updateRequest(input: ApprovalCardInput): Promise<void> {
		const { approval } = input;
		if (approval.requestMessageId === null) {
			return;
		}
		await this.#chat.edit(
			approval.threadId,
			approval.requestMessageId,
			requestCard(input),
		);
	}

	postReminder(input: ApprovalCardInput): Promise<string> {
		return this.#chat.postInThread(input.approval.threadId, {
			markdown: reminderMessage(input.approval),
		});
	}

	postEscalation(input: ApprovalCardInput): Promise<string> {
		return this.#chat.postInThread(input.approval.threadId, {
			markdown: escalationMessage(input),
		});
	}

	postResult(input: ApprovalCardInput): Promise<string> {
		return this.#chat.postInThread(input.approval.threadId, {
			markdown: resultMessage(input),
		});
	}

	postNotice(input: ApprovalCardInput & { text: string }): Promise<string> {
		const { approval } = input;
		return this.#chat.postInThread(approval.threadId, {
			markdown: approvalWords(approval.locale).notice(
				`<@${approval.requester.userId}>`,
				input.text,
			),
		});
	}
}

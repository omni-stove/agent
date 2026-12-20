import type { CardElement } from "chat";
import {
	additionCard,
	additionMessage,
	confirmationCard,
	questionCard,
	reminderMessage,
	resultsMessages,
} from "./card";
import { surveyCardWords } from "./card-messages";
import type { SurveyLabelReader } from "./slack";
import type {
	Survey,
	SurveyAnswer,
	SurveyCardInput,
	SurveyPost,
	SurveyPoster,
	SurveyRecipient,
	SurveyTarget,
} from "./types";

/**
 * Posts and rewrites in Slack in the agent's name, through the chat platform's adapter, which the ingress Agent owns:
 * directly inside it, and through its RPC elsewhere.
 */
export interface SurveyChat {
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
	postInChannel(channelId: string, card: CardElement): Promise<SurveyPost>;
	/** Rewrites the post `messageId` of the Chat SDK thread `threadId` as `card`. */
	edit(threadId: string, messageId: string, card: CardElement): Promise<void>;
}

/**
 * {@link SurveyPoster} over a {@link SurveyChat}: the confirmation card and the card adding people in the thread the
 * question was asked in, the question card at the top level of its channel, the reminders and the posts telling the
 * people added under the question card, and the results and the notices in the thread it was asked in.
 *
 * Only what the question's cards decide is a mention is one (`questionCard`, `reminderMessage`, `additionMessage`,
 * `resultsMessages`), and the requester's in a notice; nothing posted before the question card mentions anyone. A
 * rewritten question card mentions the user groups it mentioned when sent that all their members asked still come from,
 * and the rest one by one, as Slack does not notify anyone mentioned in an edit.
 */
export class ChatSurveyPoster implements SurveyPoster {
	readonly #chat: SurveyChat;
	readonly #labels: SurveyLabelReader;

	constructor(deps: { chat: SurveyChat; labels: SurveyLabelReader }) {
		this.#chat = deps.chat;
		this.#labels = deps.labels;
	}

	async postConfirmation(input: SurveyCardInput): Promise<SurveyPost> {
		const { survey } = input;
		const messageId = await this.#chat.postInThread(
			survey.threadId,
			await this.#confirmation(input),
		);
		return { messageId, threadId: survey.threadId };
	}

	async updateConfirmation(
		input: SurveyCardInput & { messageId: string },
	): Promise<void> {
		await this.#chat.edit(
			input.survey.threadId,
			input.messageId,
			await this.#confirmation(input),
		);
	}

	async postQuestion(
		input: SurveyCardInput & { mentions: SurveyRecipient[] },
	): Promise<SurveyPost> {
		return this.#chat.postInChannel(
			input.survey.channelId,
			questionCard({ ...input, answers: answersOf(input) }),
		);
	}

	async updateQuestion(input: SurveyCardInput): Promise<void> {
		const post = input.survey.questionPost;
		if (post === null) {
			return;
		}
		await this.#chat.edit(
			post.threadId,
			post.messageId,
			questionCard({
				...input,
				mentions: mentionsOnEdit(
					input.recipients,
					input.targets,
					input.sentMentions,
				),
				answers: answersOf(input),
			}),
		);
	}

	async postReminder(input: {
		survey: Survey;
		userIds: string[];
	}): Promise<SurveyPost> {
		return this.#underQuestion(input.survey, reminderMessage(input));
	}

	async postAddition(input: {
		survey: Survey;
		userIds: string[];
	}): Promise<SurveyPost> {
		return this.#underQuestion(input.survey, additionMessage(input));
	}

	async postResults(
		input: SurveyCardInput & { answers: SurveyAnswer[] },
	): Promise<SurveyPost> {
		const { threadId } = input.survey;
		let first: SurveyPost | null = null;
		for (const markdown of resultsMessages(input)) {
			const messageId = await this.#chat.postInThread(threadId, { markdown });
			first ??= { messageId, threadId };
		}
		if (first === null) {
			throw new Error(`the results of the survey ${input.survey.id} are empty`);
		}
		return first;
	}

	async postAdditionConfirmation(
		input: SurveyCardInput & { userIds: string[] },
	): Promise<SurveyPost> {
		const { threadId } = input.survey;
		const messageId = await this.#chat.postInThread(
			threadId,
			additionCard(input),
		);
		return { messageId, threadId };
	}

	async postNotice(input: {
		survey: Survey;
		text: string;
	}): Promise<SurveyPost> {
		const { survey } = input;
		const messageId = await this.#chat.postInThread(survey.threadId, {
			markdown: surveyCardWords(survey.locale).notice(
				`<@${survey.requester.userId}>`,
				input.text,
			),
		});
		return { messageId, threadId: survey.threadId };
	}

	async #confirmation(input: SurveyCardInput): Promise<CardElement> {
		const asked = new Map<string, number>();
		for (const target of input.targets) {
			if (target.removedAt === null && target.via !== null) {
				asked.set(target.via.id, (asked.get(target.via.id) ?? 0) + 1);
			}
		}
		const { usernames, groups } = await this.#labels.labels(
			input.recipients,
			asked,
		);
		return confirmationCard({
			...input,
			usernames,
			groups,
			excluded: input.targets
				.filter((target) => target.removedAt !== null)
				.map((target) => target.userId),
			outsideChannel: input.notInChannel ?? [],
		});
	}

	async #underQuestion(survey: Survey, markdown: string): Promise<SurveyPost> {
		const post = survey.questionPost;
		if (post === null) {
			throw new Error(`the survey ${survey.id} has no question card`);
		}
		const messageId = await this.#chat.postInThread(post.threadId, {
			markdown,
		});
		return { messageId, threadId: post.threadId };
	}
}

/**
 * Stands in for the answers the question card counts: one blank answer for each of those asked who answered, as the
 * card shows only how many did.
 */
function answersOf(input: SurveyCardInput): SurveyAnswer[] {
	return (input.answeredUserIds ?? []).map((userId) => ({
		surveyId: input.survey.id,
		userId,
		choices: null,
		text: null,
		answeredAt: 0,
	}));
}

/**
 * Whom a rewritten question card names as mentions: each user group the card mentioned when it was sent (`sent`) whose
 * members asked still all come from it, then those asked who did not come from one of them.
 *
 * @param sent `null` or left out for a question sent before they were kept: its user groups are judged by `targets`
 *   alone then, and none is named when someone with no recipient they came from was taken off, as one left out before
 *   it was sent is kept that way.
 */
function mentionsOnEdit(
	recipients: readonly SurveyRecipient[],
	targets: readonly SurveyTarget[],
	sent: readonly SurveyRecipient[] | null | undefined,
): SurveyRecipient[] {
	const active = targets.filter((target) => target.removedAt === null);
	const mentioned = (recipient: SurveyRecipient) =>
		sent === null || sent === undefined
			? !targets.some(
					(target) => target.removedAt !== null && target.via === null,
				)
			: sent.some(
					(mention) =>
						mention.kind === "usergroup" && mention.id === recipient.id,
				);
	const groups = recipients.filter(
		(recipient) =>
			recipient.kind === "usergroup" &&
			mentioned(recipient) &&
			active.some((target) => target.via?.id === recipient.id) &&
			!targets.some(
				(target) =>
					target.removedAt !== null && target.via?.id === recipient.id,
			),
	);
	const grouped = new Set(groups.map((group) => group.id));
	return [
		...groups,
		...active
			.filter((target) => target.via === null || !grouped.has(target.via.id))
			.map((target): SurveyRecipient => ({ kind: "user", id: target.userId })),
	];
}

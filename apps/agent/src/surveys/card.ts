import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import { splitMessage } from "../chat/platforms/split-message";
import type { Locale } from "../i18n/locale";
import { formatClock, localTime, type TimeZone } from "../i18n/time-zone";
import type { SlackMembers } from "../people/slack";
import { surveyCardWords } from "./card-messages";
import type {
	Survey,
	SurveyAnswer,
	SurveyCardInput,
	SurveyConfirmationInput,
	SurveyQuestionInput,
	SurveyRecipient,
	SurveyTarget,
} from "./types";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

/** Every action ID on a question's cards starts with this, so the action handler can tell their buttons apart. */
export const SURVEY_ACTION_PREFIX = "survey:";

/** The action ID of the confirmation card's 送る. */
export const SURVEY_SEND_ACTION = `${SURVEY_ACTION_PREFIX}send`;

/** The action ID of the confirmation card's やめる. */
export const SURVEY_DISCARD_ACTION = `${SURVEY_ACTION_PREFIX}discard`;

/** The action ID of the question card's 回答する, which opens `answerModal`. */
export const SURVEY_ANSWER_ACTION = `${SURVEY_ACTION_PREFIX}answer`;

/** The action ID of 加える on the card that adds people to a question already sent ({@link additionCard}). */
export const SURVEY_ADD_ACTION = `${SURVEY_ACTION_PREFIX}add`;

/**
 * What a button of a question's cards asks for: to send, discard or answer the question `surveyId`, or to add
 * `userIds` to it.
 */
export type SurveyActionPayload =
	| { kind: "send" | "discard" | "answer"; surveyId: number }
	| { kind: "add"; surveyId: number; userIds: string[] };

const ACTION_KINDS = new Map<string, SurveyActionPayload["kind"]>([
	[SURVEY_SEND_ACTION, "send"],
	[SURVEY_DISCARD_ACTION, "discard"],
	[SURVEY_ANSWER_ACTION, "answer"],
	[SURVEY_ADD_ACTION, "add"],
]);

// Slack refuses a section's text longer than this, which a message's Markdown may be posted as.
const MAX_POST_LENGTH = 3000;
const ZERO_WIDTH_SPACE = "​";
// Slack's IDs of users (U…, W…) and user groups (S…); anything else is not written as a mention.
const SLACK_ID = /^[A-Z][A-Z0-9]+$/;

/**
 * Returns `text` as text that reads the same in Slack and notifies no one: no `<…>` markup (`<@U…>`,
 * `<!subteam^…>`, `<!channel>`) is left, and an `@` cannot become a mention of a bare name.
 *
 * Used on everything people wrote that a card or post shows: the question, its options, answers and names.
 */
// Escaping as &lt; would show as typed if the SDK escapes the text again, so the brackets become full-width.
export function inertText(text: string): string {
	return text
		.replaceAll("<", "＜")
		.replaceAll(">", "＞")
		.replace(/@(?=\S)/g, `@${ZERO_WIDTH_SPACE}`);
}

/** Formats `at` (Unix epoch milliseconds) in `zone` as the cards show it, e.g. 「12/20（金）18:00」. */
export function formatSurveyTime(
	at: number,
	locale: Locale,
	zone: TimeZone,
): string {
	const local = localTime(at, zone);
	return surveyCardWords(locale).time({
		month: local.getUTCMonth() + 1,
		day: local.getUTCDate(),
		weekday: local.getUTCDay(),
		clock: formatClock(at, zone),
		zone,
	});
}

/**
 * Decides whom the question card mentions: a user group itself when every member of it is asked, none of them was
 * left out or taken off, and its members could all be read; otherwise each person asked, one by one, as a mention of
 * the group would reach those left out too. A channel is never mentioned as a whole.
 *
 * @param input `groups` are the members of the user groups among the recipients, by group ID, as read from Slack when
 *   the question is sent.
 * @returns The groups first, in the order named, then the people not in one of them, in the order asked.
 */
export function questionMentions(input: {
	recipients: readonly SurveyRecipient[];
	targets: readonly SurveyTarget[];
	groups: ReadonlyMap<string, SlackMembers>;
}): SurveyRecipient[] {
	const asked = new Set(
		input.targets
			.filter((target) => target.removedAt === null)
			.map((target) => target.userId),
	);
	const covered = new Set<string>();
	const groups: SurveyRecipient[] = [];
	for (const recipient of input.recipients) {
		if (recipient.kind !== "usergroup") {
			continue;
		}
		const members = input.groups.get(recipient.id);
		if (
			members === undefined ||
			members.excludedMembers ||
			members.membersIncomplete ||
			members.members.length === 0 ||
			members.members.some((id) => !asked.has(id)) ||
			groups.some((group) => group.id === recipient.id)
		) {
			continue;
		}
		groups.push(recipient);
		for (const id of members.members) {
			covered.add(id);
		}
	}
	const people = [...asked]
		.filter((id) => !covered.has(id))
		.map((id): SurveyRecipient => ({ kind: "user", id }));
	return [...groups, ...people];
}

/**
 * Builds the confirmation card of a question, posted in the thread it was asked in before anything is sent: whom it
 * asks (user groups by name and size, people by name and username, channels by name), whom the requester left out, the
 * question, how it is answered and its options, the channel it is posted in, its deadline and how the results are
 * shown. No one is mentioned: every name is plain text ({@link inertText}), so the card notifies no one.
 *
 * While `pending`, it offers 送る and やめる and says that changes are replied in the thread; while anyone asked is
 * not in the channel, it names them, asks to change the channel or leave them out, and offers no 送る. Once replaced,
 * discarded, sent or failed, it says so and has no buttons.
 *
 * Button action IDs are {@link SURVEY_SEND_ACTION} and {@link SURVEY_DISCARD_ACTION}; read them with
 * {@link parseSurveyAction}.
 */
export function confirmationCard(input: SurveyConfirmationInput): CardElement {
	const { survey } = input;
	const words = surveyCardWords(survey.locale);
	const card = words.confirmation;
	const asked = activeTargets(input.targets);
	const children: CardPart[] = [
		CardText(
			[
				card.recipients,
				...input.recipients.map(
					(recipient) => `• ${recipientLabel(recipient, input)}`,
				),
				card.targets(asked.length),
				...(input.excluded.length === 0
					? []
					: [
							`${card.excluded}: ${words.list(
								input.excluded.map((id) => nameOf(id, input.names)),
							)}`,
						]),
			].join("\n"),
		),
		Divider(),
		CardText(`${card.question}\n${inertText(survey.question)}`),
		CardText(
			[
				`${card.answerType}: ${words.answerTypes[survey.answerType]}`,
				...(survey.options.length === 0
					? []
					: [
							card.options,
							...survey.options.map((option) => `• ${inertText(option)}`),
						]),
				`${card.channel}: <#${survey.channelId}>`,
				`${card.deadline}: ${formatSurveyTime(survey.deadlineAt, survey.locale, survey.timeZone)}`,
				`${card.visibility}: ${words.visibility[survey.visibility]}`,
			].join("\n"),
		),
		Divider(),
	];
	if (survey.status !== "pending") {
		children.push(CardText(confirmationEnding(survey)));
		// Card() is typed as the general ChatElement, but what it builds is always a card.
		return Card({ title: card.title, children }) as CardElement;
	}
	const outside = input.outsideChannel;
	if (outside.length > 0) {
		children.push(
			CardText(
				card.outsideChannel(
					words.list(outside.map((id) => nameOf(id, input.names))),
				),
			),
		);
	}
	const payload = (kind: "send" | "discard") =>
		JSON.stringify({ kind, surveyId: survey.id } satisfies SurveyActionPayload);
	children.push(
		Actions([
			...(outside.length > 0
				? []
				: [
						Button({
							id: SURVEY_SEND_ACTION,
							label: card.send,
							style: "primary",
							value: payload("send"),
						}),
					]),
			Button({
				id: SURVEY_DISCARD_ACTION,
				label: card.discard,
				value: payload("discard"),
			}),
		]),
		CardText(card.replyToFix),
	);
	return Card({ title: card.title, children }) as CardElement;
}

/**
 * Builds the question card, posted in the channel the question asks in: the mentions of whom it asks, who asked for
 * it, the question and its options, the deadline, how the results are shown, how many answered (「8 人中 5 人が回答」)
 * and 回答する. Once it stops taking answers (closed, withdrawn or failed), it says so and has no button.
 *
 * Only `mentions` are written as mentions (see {@link questionMentions}); what people wrote is plain text
 * ({@link inertText}), and the requester is named without being mentioned.
 *
 * The button's action ID is {@link SURVEY_ANSWER_ACTION}; read it with {@link parseSurveyAction}.
 */
export function questionCard(input: SurveyQuestionInput): CardElement {
	const { survey } = input;
	const words = surveyCardWords(survey.locale);
	const card = words.question;
	const asked = activeTargets(input.targets);
	const mentions = input.mentions.flatMap((recipient) => {
		const written = mentionOf(recipient);
		return written === null ? [] : [written];
	});
	const children: CardPart[] = [
		...(mentions.length === 0
			? []
			: [CardText(card.mentions(mentions.join(" ")))]),
		CardText(inertText(survey.question)),
		...(survey.options.length === 0
			? []
			: [
					CardText(
						survey.options.map((option) => `• ${inertText(option)}`).join("\n"),
					),
				]),
		CardText(
			[
				card.requester(nameOf(survey.requester.userId, input.names)),
				card.answerType(words.answerTypes[survey.answerType]),
				card.deadline(
					formatSurveyTime(survey.deadlineAt, survey.locale, survey.timeZone),
				),
				card.visibility(words.visibility[survey.visibility]),
				card.progress(answeredBy(input.answers, asked).size, asked.length),
			].join("\n"),
		),
	];
	if (survey.status === "open" || survey.status === "sending") {
		children.push(
			Actions([
				Button({
					id: SURVEY_ANSWER_ACTION,
					label: card.answer,
					style: "primary",
					value: JSON.stringify({
						kind: "answer",
						surveyId: survey.id,
					} satisfies SurveyActionPayload),
				}),
			]),
			CardText(card.answerHint),
		);
	} else {
		children.push(Divider(), CardText(questionEnding(survey)));
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: card.title, children }) as CardElement;
}

/**
 * Builds the card posted in the thread a question was asked in when people are to be added to it after it was sent:
 * the people to add by name, none of them mentioned ({@link inertText}), the question, its channel and deadline. Its
 * 加える (action ID {@link SURVEY_ADD_ACTION}, read with {@link parseSurveyAction}) carries the people, so that who is
 * added is who the card showed. With `added` it says they were added and has no button, as it does while the question
 * no longer takes answers.
 */
export function additionCard(
	input: SurveyCardInput & { userIds: readonly string[]; added?: boolean },
): CardElement {
	const { survey } = input;
	const words = surveyCardWords(survey.locale);
	const card = words.addition;
	const children: CardPart[] = [
		CardText(
			`${card.people}: ${words.list(input.userIds.map((id) => nameOf(id, input.names)))}`,
		),
		CardText(`${words.confirmation.question}\n${inertText(survey.question)}`),
		CardText(
			[
				`${words.confirmation.channel}: <#${survey.channelId}>`,
				`${words.confirmation.deadline}: ${formatSurveyTime(survey.deadlineAt, survey.locale, survey.timeZone)}`,
			].join("\n"),
		),
		Divider(),
	];
	if (input.added === true) {
		children.push(CardText(card.added));
	} else if (survey.status !== "open") {
		children.push(CardText(card.closed));
	} else {
		children.push(
			Actions([
				Button({
					id: SURVEY_ADD_ACTION,
					label: card.add,
					style: "primary",
					value: JSON.stringify({
						kind: "add",
						surveyId: survey.id,
						userIds: [...input.userIds],
					} satisfies SurveyActionPayload),
				}),
			]),
			CardText(card.hint),
		);
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: card.title, children }) as CardElement;
}

/**
 * Writes the reminder posted under the question card: mentions `userIds` alone (those who have not answered), and
 * names the question and its deadline.
 *
 * @returns The post's Markdown.
 */
export function reminderMessage(input: {
	survey: Survey;
	userIds: readonly string[];
}): string {
	const { survey } = input;
	return surveyCardWords(survey.locale).reminder(
		userMentions(input.userIds),
		inertText(survey.question),
		formatSurveyTime(survey.deadlineAt, survey.locale, survey.timeZone),
	);
}

/**
 * Writes the post under the question card that tells `userIds`, added after it was sent, that they are asked: mentions
 * them alone, and names the question and its deadline.
 *
 * @returns The post's Markdown.
 */
export function additionMessage(input: {
	survey: Survey;
	userIds: readonly string[];
}): string {
	const { survey } = input;
	return surveyCardWords(survey.locale).added(
		userMentions(input.userIds),
		inertText(survey.question),
		formatSurveyTime(survey.deadlineAt, survey.locale, survey.timeZone),
	);
}

/**
 * Writes the results posted in the thread the question was asked in, mentioning its requester: how many of those asked
 * answered, the count of each option, and who has not answered. With `named`, each option lists who chose it and free
 * text lists each answer with its author's name. With `aggregate`, no answer is tied to a name: options show counts
 * alone, and free text answers are listed sorted by their text, so that neither a name nor their order tells who wrote
 * which.
 *
 * Only the answers of those still asked count. The results are split into as many posts as Slack's limit needs, the
 * requester mentioned in the first alone.
 *
 * @returns The posts' Markdown, in order.
 */
export function resultsMessages(
	input: SurveyCardInput & { answers: readonly SurveyAnswer[] },
): string[] {
	const { survey } = input;
	const words = surveyCardWords(survey.locale);
	const results = words.results;
	const asked = activeTargets(input.targets);
	const answers = answeredBy(input.answers, asked);
	const named = survey.visibility === "named";
	const name = (userId: string) => nameOf(userId, input.names);
	const lines = [
		results.heading(
			userMentions([survey.requester.userId]),
			inertText(survey.question),
		),
		results.progress(answers.size, asked.length),
		...(named ? [] : [results.aggregateNote]),
		"",
	];
	if (answers.size === 0) {
		lines.push(results.noAnswers);
	} else if (survey.answerType === "free_text") {
		const texts = asked.flatMap((target) => {
			const text = answers.get(target.userId)?.text;
			return text === null || text === undefined
				? []
				: [{ userId: target.userId, text: indented(inertText(text)) }];
		});
		lines.push(
			results.textAnswers,
			...(named
				? texts.map(({ userId, text }) => results.namedText(name(userId), text))
				: texts
						.map(({ text }) => text)
						.sort(byCodeUnits)
						.map((text) => results.text(text))),
		);
	} else {
		for (const [option, userIds] of choiceCounts(
			survey.options,
			asked,
			answers,
		)) {
			const count = words.people(userIds.length);
			lines.push(
				named && userIds.length > 0
					? results.optionWithNames(
							inertText(option),
							count,
							words.list(userIds.map(name)),
						)
					: results.option(inertText(option), count),
			);
		}
	}
	const unanswered = asked.filter((target) => !answers.has(target.userId));
	lines.push(
		"",
		unanswered.length === 0
			? results.everyoneAnswered
			: results.unanswered(
					words.people(unanswered.length),
					words.list(unanswered.map((target) => name(target.userId))),
				),
	);
	const continued = `${results.continued}\n`;
	return splitMessage(lines.join("\n"), MAX_POST_LENGTH - continued.length).map(
		(part, index) => (index === 0 ? part : `${continued}${part}`),
	);
}

/**
 * Reads the payload of a button of a question's cards.
 *
 * @returns `null` if the action is not one of those buttons or its value is malformed (a forged request).
 */
export function parseSurveyAction(
	actionId: string,
	value: string | undefined,
): SurveyActionPayload | null {
	const kind = ACTION_KINDS.get(actionId);
	if (kind === undefined || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	const fields =
		typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: {};
	const { surveyId, userIds } = fields;
	if (typeof surveyId !== "number" || !Number.isSafeInteger(surveyId)) {
		return null;
	}
	if (kind !== "add") {
		return { kind, surveyId };
	}
	return Array.isArray(userIds) &&
		userIds.length > 0 &&
		userIds.every((id) => typeof id === "string" && SLACK_ID.test(id))
		? { kind, surveyId, userIds: userIds as string[] }
		: null;
}

/** The people still asked, in the order asked. */
function activeTargets(targets: readonly SurveyTarget[]): SurveyTarget[] {
	return targets.filter((target) => target.removedAt === null);
}

/** The answers of `asked`, by user ID; those of anyone else are left out. */
function answeredBy(
	answers: readonly SurveyAnswer[],
	asked: readonly SurveyTarget[],
): Map<string, SurveyAnswer> {
	const ids = new Set(asked.map((target) => target.userId));
	return new Map(
		answers
			.filter((answer) => ids.has(answer.userId))
			.map((answer) => [answer.userId, answer]),
	);
}

/**
 * Who chose each option, in the order of `options`, the people in the order asked. An option an answer chose that is
 * no longer offered follows them, those sorted by their text.
 */
function choiceCounts(
	options: readonly string[],
	asked: readonly SurveyTarget[],
	answers: ReadonlyMap<string, SurveyAnswer>,
): Map<string, string[]> {
	const chosen = new Map<string, string[]>(
		options.map((option) => [option, []]),
	);
	const gone = new Map<string, string[]>();
	for (const target of asked) {
		for (const choice of answers.get(target.userId)?.choices ?? []) {
			const into = chosen.has(choice) ? chosen : gone;
			into.set(choice, [...(into.get(choice) ?? []), target.userId]);
		}
	}
	for (const choice of [...gone.keys()].sort(byCodeUnits)) {
		chosen.set(choice, gone.get(choice) ?? []);
	}
	return chosen;
}

function recipientLabel(
	recipient: SurveyRecipient,
	input: SurveyConfirmationInput,
): string {
	const words = surveyCardWords(input.survey.locale);
	if (recipient.kind === "user") {
		const name = nameOf(recipient.id, input.names);
		const username = input.usernames.get(recipient.id);
		return username === undefined || inertText(username) === name
			? name
			: words.confirmation.person(name, inertText(username));
	}
	const group = input.groups.get(recipient.id);
	const members = words.people(
		group?.members ??
			activeTargets(input.targets).filter(
				(target) =>
					target.via?.kind === recipient.kind && target.via.id === recipient.id,
			).length,
	);
	const name = inertText(group?.name ?? recipient.id);
	return recipient.kind === "usergroup"
		? words.confirmation.group(name, members)
		: words.confirmation.channelMembers(name, members);
}

function confirmationEnding(survey: Survey): string {
	const ended = surveyCardWords(survey.locale).confirmation.ended;
	switch (survey.status) {
		case "superseded":
		case "discarded":
		case "failed":
			return ended[survey.status];
		default:
			return ended.sent;
	}
}

function questionEnding(survey: Survey): string {
	const ended = surveyCardWords(survey.locale).question.ended;
	switch (survey.status) {
		case "closing":
		case "closed":
		case "cancelled":
			return ended[survey.status];
		default:
			return ended.failed;
	}
}

/** The name of `userId` as plain text, or their bare user ID when the name is not known. */
function nameOf(userId: string, names: ReadonlyMap<string, string>): string {
	return inertText(names.get(userId) ?? userId);
}

/** How the question card mentions `recipient`; `null` for a channel, or an ID that is not Slack's. */
function mentionOf(recipient: SurveyRecipient): string | null {
	if (!SLACK_ID.test(recipient.id)) {
		return null;
	}
	switch (recipient.kind) {
		case "user":
			return `<@${recipient.id}>`;
		case "usergroup":
			return `<!subteam^${recipient.id}>`;
		default:
			return null;
	}
}

function userMentions(userIds: readonly string[]): string {
	return userIds
		.map((id) => (SLACK_ID.test(id) ? `<@${id}>` : inertText(id)))
		.join(" ");
}

/** Keeps the lines after the first of a free text answer inside its list item. */
function indented(text: string): string {
	return text.replace(/\n/g, "\n  ");
}

function byCodeUnits(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

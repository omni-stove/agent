import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import type { Locale } from "../i18n/locale";
import { inertText } from "../surveys/card";
import { checklistCardWords } from "./card-messages";
import type { ChecklistDraft } from "./drafts";
import type {
	ChecklistCondition,
	ChecklistItemTemplate,
	ChecklistRun,
	ChecklistRunItem,
	ChecklistTrigger,
} from "./types";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

/** Every action ID on a checklist's cards starts with this, so the action handler can tell their buttons apart. */
export const CHECKLIST_ACTION_PREFIX = "checklist:";

/**
 * The action ID of a step's ［完了］ starts with this and ends with `:` and the step's position, as Slack refuses a
 * message with two buttons of the same action ID.
 */
export const CHECKLIST_COMPLETE_ACTION = `${CHECKLIST_ACTION_PREFIX}complete`;

/** The action ID of the confirmation card's 登録する / 変える. */
export const CHECKLIST_CONFIRM_ACTION = `${CHECKLIST_ACTION_PREFIX}confirm`;

/** The action ID of the confirmation card's やめる. */
export const CHECKLIST_DISCARD_ACTION = `${CHECKLIST_ACTION_PREFIX}discard`;

/** What a button of a checklist's cards asks for: to complete a step, or to apply or discard a draft. */
export type ChecklistActionPayload =
	| { kind: "complete"; runId: number; position: number }
	| { kind: "confirm" | "discard"; draftId: number };

// Slack refuses an actions block of more buttons than this.
const MAX_BUTTONS_PER_ROW = 25;
// Slack refuses a section's text longer than 3000 characters; the rest is room for the markup the SDK adds.
const MAX_TEXT_LENGTH = 2800;
// Slack's IDs of users (U…, W…); anything else is not written as a mention.
const USER_ID = /^[UW][A-Z0-9]+$/;
const CHANNEL_ID = /^[CG][A-Z0-9]+$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Builds the announcement of a checklist, posted at the top level of its channel and rewritten each time it moves on:
 * whom it is about, each step with its assignee, its due day and whether it is done, how many are done, and a
 * ［完了］ for each step not done that has no condition. Once every step is done or it is called off, it says so and
 * has no buttons.
 *
 * The person it is about and the assignees are mentioned, so that the first post tells them; Slack does not notify
 * anyone again when it is rewritten. The checklist's name and its steps are plain text ({@link inertText}).
 *
 * Read the buttons with {@link parseChecklistAction}.
 */
export function checklistCard(input: {
	run: ChecklistRun;
	items: readonly ChecklistRunItem[];
}): CardElement {
	const { run, items } = input;
	const words = checklistCardWords(run.locale);
	const children: CardPart[] = [];
	if (run.subjectId !== null) {
		children.push(CardText(words.run.subject(userMention(run.subjectId))));
	}
	const lines = items.map((item) =>
		stepText(run.locale, {
			done: item.completedAt !== null,
			number: item.position + 1,
			text: item.text,
			details: [
				words.assignee(userMention(item.assigneeId)),
				words.due(formatChecklistDay(item.dueOn, run.locale)),
				...conditionText(item.condition, run.locale),
			],
		}),
	);
	for (const text of chunks(lines)) {
		children.push(CardText(text));
	}
	const done = items.filter((item) => item.completedAt !== null).length;
	children.push(CardText(words.run.progress(done, items.length)));
	if (run.status === "completed") {
		children.push(Divider(), CardText(words.run.completed));
	} else if (run.status === "cancelled") {
		children.push(Divider(), CardText(words.run.cancelled));
	} else {
		const open = items.filter(
			(item) => item.completedAt === null && item.condition === null,
		);
		for (let at = 0; at < open.length; at += MAX_BUTTONS_PER_ROW) {
			const row = open.slice(at, at + MAX_BUTTONS_PER_ROW);
			children.push(Actions(row.map((item) => completeButton(run, item))));
		}
		if (open.length > 0) {
			children.push(CardText(words.run.hint));
		}
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: words.run.title(inertText(run.name)),
		children,
	}) as CardElement;
}

/**
 * Builds the confirmation card of a template, or of a change of one, posted in the thread an admin asked in before it
 * takes effect: its name, what starts it, the channel it is posted in, its time zone, and each step with its
 * assignee, its due day and its condition. No one is mentioned: people are named by `names` as plain text, so that the
 * card notifies no one.
 *
 * While `pending`, it offers 登録する (変える for a change) and やめる, which only an admin may press; once applied,
 * discarded or failed, it says so and has no buttons. Read the buttons with {@link parseChecklistAction}.
 *
 * @param input `names` are display names by user ID; one missing is shown by its ID.
 */
export function draftCard(input: {
	draft: ChecklistDraft;
	names: ReadonlyMap<string, string>;
}): CardElement {
	const { draft } = input;
	const { content } = draft;
	const words = checklistCardWords(content.locale);
	const card = words.draft;
	const children: CardPart[] = [
		CardText(
			[
				`${card.name}: ${inertText(content.name)}`,
				`${card.trigger}: ${triggerText(content.trigger, content.locale)}`,
				`${card.channel}: ${channelMention(content.channelId)}`,
				card.timeZone(content.timeZone),
			].join("\n"),
		),
		Divider(),
		CardText(card.items),
	];
	const lines = content.items.map((item, index) =>
		templateStepText(item, index, content.locale, input.names),
	);
	for (const text of chunks(lines)) {
		children.push(CardText(text));
	}
	children.push(Divider());
	switch (draft.status) {
		case "pending": {
			const payload = (kind: "confirm" | "discard") =>
				JSON.stringify({
					kind,
					draftId: draft.id,
				} satisfies ChecklistActionPayload);
			children.push(
				Actions([
					Button({
						id: CHECKLIST_CONFIRM_ACTION,
						label: draft.base === null ? card.confirmNew : card.confirmRevise,
						style: "primary",
						value: payload("confirm"),
					}),
					Button({
						id: CHECKLIST_DISCARD_ACTION,
						label: card.discard,
						value: payload("discard"),
					}),
				]),
				CardText(card.hint),
			);
			break;
		}
		case "applied":
			children.push(
				CardText(draft.base === null ? card.applied : card.revised),
			);
			break;
		case "discarded":
			children.push(CardText(card.discarded));
			break;
		case "failed":
			children.push(CardText(card.failed(inertText(draft.failure ?? ""))));
			break;
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: draft.base === null ? card.newTitle : card.reviseTitle,
		children,
	}) as CardElement;
}

/**
 * Writes the reminder posted under a checklist's announcement: mentions `assigneeId` alone and lists their steps that
 * are due, with their due days.
 *
 * @returns The post's Markdown.
 */
export function reminderMessage(input: {
	run: ChecklistRun;
	assigneeId: string;
	items: readonly ChecklistRunItem[];
}): string {
	const { run } = input;
	const words = checklistCardWords(run.locale);
	return [
		words.remind(userMention(input.assigneeId), inertText(run.name)),
		...input.items.map((item) =>
			words.remindLine(
				item.position + 1,
				inertText(item.text),
				formatChecklistDay(item.dueOn, run.locale),
			),
		),
	].join("\n");
}

/**
 * Writes the post under a checklist's announcement that tells every step is done.
 *
 * @returns The post's Markdown.
 */
export function completedMessage(run: ChecklistRun): string {
	return checklistCardWords(run.locale).done(inertText(run.name));
}

/**
 * Reads the payload of a button of a checklist's cards.
 *
 * @returns `null` if the action is not one of those buttons or its value is malformed (a forged request).
 */
export function parseChecklistAction(
	actionId: string,
	value: string | undefined,
): ChecklistActionPayload | null {
	if (!actionId.startsWith(CHECKLIST_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const fields = parsed as Record<string, unknown>;
	if (
		actionId === CHECKLIST_CONFIRM_ACTION ||
		actionId === CHECKLIST_DISCARD_ACTION
	) {
		const kind = actionId === CHECKLIST_CONFIRM_ACTION ? "confirm" : "discard";
		return fields.kind === kind && isId(fields.draftId)
			? { kind, draftId: fields.draftId }
			: null;
	}
	const prefix = `${CHECKLIST_COMPLETE_ACTION}:`;
	if (!actionId.startsWith(prefix)) {
		return null;
	}
	const { runId, position } = fields;
	if (
		fields.kind !== "complete" ||
		!isId(runId) ||
		typeof position !== "number" ||
		!Number.isSafeInteger(position) ||
		position < 0 ||
		actionId !== `${prefix}${position}`
	) {
		return null;
	}
	return { kind: "complete", runId, position };
}

/** Formats a day kept as `YYYY-MM-DD` as the cards show it, e.g. 「11/12（木）」; one that is not a day is shown as is. */
export function formatChecklistDay(day: string, locale: Locale): string {
	const match = DAY.exec(day);
	if (match === null) {
		return day;
	}
	const [year, month, date] = [match[1], match[2], match[3]].map(Number);
	return checklistCardWords(locale).day({
		month,
		day: date,
		weekday: new Date(Date.UTC(year, month - 1, date)).getUTCDay(),
	});
}

/** Writes what starts a checklist of `trigger`, as the confirmation card shows it. */
export function triggerText(
	trigger: ChecklistTrigger,
	locale: Locale,
): string {
	const triggers = checklistCardWords(locale).draft.triggers;
	switch (trigger.kind) {
		case "team_join":
			return triggers.team_join;
		case "member_joined_channel":
			return triggers.member_joined_channel(channelMention(trigger.channelId));
		case "schedule":
			return triggers.schedule(inertText(trigger.cron));
	}
}

/** Writes what completes a step without its button; nothing for a step without a condition. */
export function conditionText(
	condition: ChecklistCondition | null,
	locale: Locale,
): string[] {
	if (condition === null) {
		return [];
	}
	const words = checklistCardWords(locale).condition;
	switch (condition.kind) {
		case "github":
			return [words.github];
		case "google":
			return [words.google];
		case "channel":
			return [words.channel(channelMention(condition.channelId))];
	}
}

function completeButton(run: ChecklistRun, item: ChecklistRunItem) {
	return Button({
		id: `${CHECKLIST_COMPLETE_ACTION}:${item.position}`,
		label: checklistCardWords(run.locale).run.complete(item.position + 1),
		value: JSON.stringify({
			kind: "complete",
			runId: run.id,
			position: item.position,
		} satisfies ChecklistActionPayload),
	});
}

function templateStepText(
	item: ChecklistItemTemplate,
	index: number,
	locale: Locale,
	names: ReadonlyMap<string, string>,
): string {
	const words = checklistCardWords(locale);
	const assignee =
		item.assignee.kind === "subject"
			? words.draft.subject
			: inertText(names.get(item.assignee.userId) ?? item.assignee.userId);
	return stepText(locale, {
		done: null,
		number: index + 1,
		text: item.text,
		details: [
			words.assignee(assignee),
			words.due(words.draft.due(item.dueBusinessDays)),
			...conditionText(item.condition, locale),
		],
	});
}

/** Writes one step as two lines: its mark and number with its text, then what is said of it. */
function stepText(
	locale: Locale,
	step: {
		/** `null` for a step of a template, which has no mark. */
		done: boolean | null;
		number: number;
		text: string;
		details: readonly string[];
	},
): string {
	const words = checklistCardWords(locale);
	const mark = step.done === null ? "" : step.done ? "✅ " : "⬜ ";
	return `${mark}${step.number}. ${inertText(step.text)}\n${words.indent}${step.details.join(words.separator)}`;
}

/** Joins `lines` into as few texts as fit Slack's limit, a line never split. */
function chunks(lines: readonly string[]): string[] {
	const texts: string[] = [];
	let current = "";
	for (const line of lines) {
		const next = current === "" ? line : `${current}\n${line}`;
		if (current !== "" && next.length > MAX_TEXT_LENGTH) {
			texts.push(current);
			current = line;
		} else {
			current = next;
		}
	}
	if (current !== "") {
		texts.push(current);
	}
	return texts;
}

function userMention(userId: string): string {
	return USER_ID.test(userId) ? `<@${userId}>` : inertText(userId);
}

function channelMention(channelId: string): string {
	return CHANNEL_ID.test(channelId) ? `<#${channelId}>` : inertText(channelId);
}

function isId(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

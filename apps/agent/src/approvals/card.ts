import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import { formatSurveyTime, inertText } from "../surveys/card";
import { approvalWords } from "./card-messages";
import {
	type Approval,
	type ApprovalCardInput,
	type ApprovalDecision,
	type ApprovalFinding,
	type ApprovalSource,
	MAX_APPROVAL_REMINDERS,
} from "./types";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

type Words = ReturnType<typeof approvalWords>;

/** Every action ID on an approval's cards starts with this, so the action handler can tell their buttons apart. */
export const APPROVAL_ACTION_PREFIX = "approval:";

/** The action ID of the confirmation card's 送る. */
export const APPROVAL_SEND_ACTION = `${APPROVAL_ACTION_PREFIX}send`;

/** The action ID of the confirmation card's やめる. */
export const APPROVAL_DISCARD_ACTION = `${APPROVAL_ACTION_PREFIX}discard`;

/** The action ID of the approver's card's 承認, which opens the decision modal. */
export const APPROVAL_APPROVE_ACTION = `${APPROVAL_ACTION_PREFIX}approve`;

/** The action ID of the approver's card's 差し戻し, which opens the decision modal. */
export const APPROVAL_REJECT_ACTION = `${APPROVAL_ACTION_PREFIX}reject`;

/** What a button of an approval's cards asks for, on the approval `approvalId`. */
export interface ApprovalActionPayload {
	kind: "send" | "discard" | "approve" | "reject";
	approvalId: number;
}

const ACTION_KINDS = new Map<string, ApprovalActionPayload["kind"]>([
	[APPROVAL_SEND_ACTION, "send"],
	[APPROVAL_DISCARD_ACTION, "discard"],
	[APPROVAL_APPROVE_ACTION, "approve"],
	[APPROVAL_REJECT_ACTION, "reject"],
]);

// Slack refuses a section's text longer than 3000 characters; these keep each part of a card within it.
const MAX_DETAILS_LENGTH = 2000;
const MAX_QUOTE_LENGTH = 300;
const MAX_ITEMS_SHOWN = 5;
// The reason is cut after escaping, which can lengthen it, so that the line above it still fits under the limit.
const MAX_REASON_SHOWN = 2800;
const MAX_FINDING_LENGTH = 2900;
// The subject shares its section with the approver and the deadline.
export const MAX_SUBJECT_SHOWN = 1000;
// Slack's IDs of users (U…, W…); anything else is not written as a mention.
const SLACK_USER_ID = /^[UW][A-Z0-9]+$/;

/**
 * Builds the requester's confirmation card, posted in the thread the approval was asked in before the approver is
 * told: the approver by name, the subject, details, terms and deadline, and the materials, each kind with its sources'
 * links and quotes, or why none was found or could be looked for. No one is mentioned.
 *
 * While `pending`, it offers 送る ({@link APPROVAL_SEND_ACTION}) and やめる ({@link APPROVAL_DISCARD_ACTION}); after,
 * it says whether it was sent, cancelled, withdrawn or failed, and has no buttons. Back at `gathering`, as the
 * requester changed it, it says that a new card follows.
 */
export function confirmationCard(input: ApprovalCardInput): CardElement {
	const { approval } = input;
	const words = approvalWords(approval.locale);
	const children: CardPart[] = [
		...summary(input, words),
		Divider(),
		...materials(approval, words),
		Divider(),
	];
	if (approval.status === "pending") {
		children.push(
			Actions([
				Button({
					id: APPROVAL_SEND_ACTION,
					label: words.confirmation.send,
					style: "primary",
					value: payload("send", approval),
				}),
				Button({
					id: APPROVAL_DISCARD_ACTION,
					label: words.confirmation.discard,
					value: payload("discard", approval),
				}),
			]),
			CardText(words.confirmation.hint),
		);
	} else {
		children.push(CardText(confirmationEnding(approval, words)));
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: words.confirmation.title, children }) as CardElement;
}

/**
 * Builds the approver's card, posted in the same thread once 送る is pressed: the approver's mention, who asked, the
 * subject, details, terms and deadline, and the materials as on {@link confirmationCard}. Nothing on it recommends a
 * decision.
 *
 * While `requested`, it offers 承認 ({@link APPROVAL_APPROVE_ACTION}) and 差し戻し ({@link APPROVAL_REJECT_ACTION});
 * once decided it shows the decision, when it was made and the reason, and once withdrawn says so, with no buttons.
 */
export function requestCard(input: ApprovalCardInput): CardElement {
	const { approval } = input;
	const words = approvalWords(approval.locale);
	const children: CardPart[] = [
		CardText(words.request.mention(mention(approval.approver.userId))),
		...summary(input, words, true),
		Divider(),
		...materials(approval, words),
		Divider(),
	];
	switch (approval.status) {
		case "requested":
			children.push(
				Actions([
					Button({
						id: APPROVAL_APPROVE_ACTION,
						label: words.request.approve,
						style: "primary",
						value: payload("approve", approval),
					}),
					Button({
						id: APPROVAL_REJECT_ACTION,
						label: words.request.reject,
						value: payload("reject", approval),
					}),
				]),
				CardText(words.request.hint),
			);
			break;
		case "approved":
		case "rejected": {
			const time = formatSurveyTime(
				approval.decidedAt ?? approval.updatedAt,
				approval.locale,
				approval.timeZone,
			);
			children.push(
				CardText(
					[
						words.request.ended[approval.status](time),
						...(approval.reason === null
							? []
							: [
									words.request.reason(
										truncated(inertText(approval.reason), MAX_REASON_SHOWN),
									),
								]),
					].join("\n"),
				),
			);
			break;
		}
		default:
			children.push(CardText(words.request.ended.withdrawn));
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: words.request.title, children }) as CardElement;
}

/**
 * Writes a reminder to the approver: mentions them alone, and names the subject and how many reminders of
 * {@link MAX_APPROVAL_REMINDERS} this is.
 *
 * @returns The post's Markdown.
 */
export function reminderMessage(approval: Approval): string {
	return approvalWords(approval.locale).reminder(
		mention(approval.approver.userId),
		inertText(approval.subject),
		approval.remindersSent,
		MAX_APPROVAL_REMINDERS,
	);
}

/**
 * Writes the notice to the requester once the approver was reminded {@link MAX_APPROVAL_REMINDERS} times and has not
 * decided: mentions the requester alone and names the approver without mentioning them.
 *
 * @returns The post's Markdown.
 */
export function escalationMessage(input: ApprovalCardInput): string {
	const { approval } = input;
	return approvalWords(approval.locale).escalation(
		mention(approval.requester.userId),
		nameOf(approval.approver.userId, input.names),
		inertText(approval.subject),
		MAX_APPROVAL_REMINDERS,
	);
}

/**
 * Writes the decision returned to the thread: mentions the requester alone, names the approver and the subject, and
 * gives the reason when there is one.
 *
 * @returns The post's Markdown.
 * @throws If the approval is not decided.
 */
export function resultMessage(input: ApprovalCardInput): string {
	const { approval } = input;
	if (approval.status !== "approved" && approval.status !== "rejected") {
		throw new Error(`the approval ${approval.id} is not decided`);
	}
	const words = approvalWords(approval.locale).result;
	return [
		words[approval.status](
			mention(approval.requester.userId),
			nameOf(approval.approver.userId, input.names),
			inertText(approval.subject),
		),
		...(approval.reason === null
			? []
			: [words.reason(inertText(approval.reason))]),
	].join("\n");
}

/**
 * Reads the payload of a button of an approval's cards.
 *
 * @returns `null` if the action is not one of those buttons or its value is malformed (a forged request).
 */
export function parseApprovalAction(
	actionId: string,
	value: string | undefined,
): ApprovalActionPayload | null {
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
	const approvalId =
		typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>).approvalId
			: undefined;
	if (typeof approvalId !== "number" || !Number.isSafeInteger(approvalId)) {
		return null;
	}
	return { kind, approvalId };
}

/** The decision a press of 承認 or 差し戻し stands for. */
export function decisionOf(kind: "approve" | "reject"): ApprovalDecision {
	return kind === "approve" ? "approved" : "rejected";
}

function payload(
	kind: ApprovalActionPayload["kind"],
	approval: Approval,
): string {
	return JSON.stringify({
		kind,
		approvalId: approval.id,
	} satisfies ApprovalActionPayload);
}

/** Who asked (on the approver's card) or who is asked (on the confirmation card), and what is asked. */
function summary(
	input: ApprovalCardInput,
	words: Words,
	forApprover = false,
): CardPart[] {
	const { approval } = input;
	const fields = words.fields;
	const person = forApprover
		? `${fields.requester}: ${nameOf(approval.requester.userId, input.names)}`
		: `${fields.approver}: ${nameOf(approval.approver.userId, input.names)}`;
	const deadline =
		approval.deadlineAt === null
			? fields.noDeadline
			: formatSurveyTime(
					approval.deadlineAt,
					approval.locale,
					approval.timeZone,
				);
	return [
		CardText(
			[
				person,
				`${fields.subject}: ${truncated(inertText(approval.subject), MAX_SUBJECT_SHOWN)}`,
				`${fields.deadline}: ${deadline}`,
			].join("\n"),
		),
		CardText(
			`${fields.details}\n${inertText(truncated(approval.details, MAX_DETAILS_LENGTH))}`,
		),
		...(approval.conditions.length === 0
			? []
			: [
					CardText(
						truncated(
							[
								fields.conditions,
								...approval.conditions.map(
									(condition) =>
										`• ${inertText(condition.label)}: ${inertText(condition.value)}`,
								),
							].join("\n"),
							MAX_FINDING_LENGTH,
						),
					),
				]),
	];
}

/** One part for each kind of material, always all three, so that what was not found shows too. */
function materials(approval: Approval, words: Words): CardPart[] {
	const labels = words.materials;
	if (approval.materials === null) {
		return [CardText(`*${labels.heading}*\n${labels.gathering}`)];
	}
	const { similarCases, policies, differences } = approval.materials;
	return [
		CardText(`*${labels.heading}*`),
		CardText(
			finding(labels.similarCases, similarCases, words, (item) =>
				sourceLines(
					item.source,
					item.outcome === null ? "" : labels.outcome(inertText(item.outcome)),
				),
			),
		),
		CardText(
			finding(labels.policies, policies, words, (item) =>
				sourceLines(item.source, ""),
			),
		),
		CardText(
			finding(labels.differences, differences, words, (item) => [
				`• ${labels.aspects[item.aspect]}: ${labels.current(inertText(truncated(item.current, MAX_QUOTE_LENGTH)))} ／ ${labels.other(link(item.source.title, item.source.url), inertText(truncated(item.other, MAX_QUOTE_LENGTH)))}`,
				...quoteLines(item.source.quote).map((line) => `  ${line}`),
			]),
		),
	];
}

function finding<Item>(
	label: string,
	found: ApprovalFinding<Item>,
	words: Words,
	lines: (item: Item) => string[],
): string {
	const heading = `*${label}*`;
	switch (found.kind) {
		case "none":
			return `${heading}\n${words.materials.none(inertText(found.reason))}`;
		case "unavailable":
			return `${heading}\n${words.materials.unavailable(inertText(found.reason))}`;
		case "found": {
			const shown = found.items.slice(0, MAX_ITEMS_SHOWN);
			const rest = found.items.length - shown.length;
			// Titles, summaries and URLs have no limit of their own, so the whole part is cut to fit.
			return truncated(
				[
					heading,
					...shown.flatMap(lines),
					...(rest > 0 ? [words.materials.more(rest)] : []),
				].join("\n"),
				MAX_FINDING_LENGTH,
			);
		}
	}
}

/** A source as a link to its document, with what is quoted from it under it. */
function sourceLines(source: ApprovalSource, after: string): string[] {
	return [
		`• ${link(source.title, source.url)}${after}`,
		...quoteLines(source.quote),
	];
}

function quoteLines(quote: string): string[] {
	return inertText(truncated(quote, MAX_QUOTE_LENGTH))
		.split("\n")
		.map((line) => `> ${line}`);
}

/** A Markdown link whose label is plain text and whose URL cannot end the link early. */
function link(title: string, url: string): string {
	const label = inertText(title).replace(/[[\]\\]/g, "\\$&");
	const target = url
		.replaceAll("(", "%28")
		.replaceAll(")", "%29")
		.replace(/\s/g, "%20");
	return `[${label}](${target})`;
}

function confirmationEnding(approval: Approval, words: Words): string {
	const ended = words.confirmation.ended;
	switch (approval.status) {
		case "gathering":
			return ended.revised;
		case "withdrawn":
			return approval.requestedAt === null ? ended.discarded : ended.withdrawn;
		case "failed":
			return ended.failed;
		default:
			return ended.sent;
	}
}

export function truncated(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The name of `userId` as plain text, or their bare user ID when the name is not known. */
function nameOf(userId: string, names: ReadonlyMap<string, string>): string {
	return inertText(names.get(userId) ?? userId);
}

function mention(userId: string): string {
	return SLACK_USER_ID.test(userId) ? `<@${userId}>` : inertText(userId);
}

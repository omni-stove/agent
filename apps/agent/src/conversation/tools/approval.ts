import type { StoreApprovalDesk } from "../../approvals/desk";
import { parseApprovalConditions } from "../../approvals/materials";
import type { ApprovalStore } from "../../approvals/store";
import type {
	Approval,
	ApprovalCondition,
	ApprovalOperationOutcome,
	ApprovalRevision,
	ApprovalStatus,
	SlackNameReader,
} from "../../approvals/types";
import { platformOfThread } from "../../chat/platforms";
import {
	formatDateTime,
	parseDay,
	type TimeZone,
	timeOnDay,
} from "../../i18n/time-zone";
import type {
	SlackPeople,
	SlackPerson,
	UnreadableReason,
} from "../../people/slack";
import type { RelayChannelCheck } from "../../relays/channels";
import { parseTime } from "../../reminders/schedule";
import type { ChatUser, ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { type ApprovalField, approvalToolWords } from "./approval-messages";
import { plainText } from "./survey";

type Words = ReturnType<typeof approvalToolWords>;

/**
 * What `approval` does with the one approval request a call is about. Approving and sending back are not operations:
 * only the approver's buttons on the card decide.
 */
export type ApprovalOperation = "create" | "revise" | "status" | "withdraw";

/** The approver as the user wrote them, as the model sends it. */
export interface ApproverInput {
	/** The name as written, or a mention or ID, or a candidate's `id` a previous call returned. */
	name?: string;
	/** Other spellings of it, such as `sato` for 「佐藤」. */
	aliases?: string[];
}

/** The input of `approval`, as the model sends it. Which fields an operation reads is told in the schema. */
export interface ApprovalInput {
	operation: ApprovalOperation;
	approval_id?: number;
	approver?: ApproverInput;
	subject?: string;
	details?: string;
	conditions?: { label?: string; value?: string }[];
	/** `YYYY-MM-DD` (18:00 of that day), `YYYY-MM-DDTHH:MM` in the user's time zone, or `none` to take it off. */
	deadline?: string;
}

/** One person the approver's name may mean, written in text only. */
export interface ApproverCandidate {
	/** Slack's ID, to send back as the name once the user has chosen; not a mention. */
	id: string;
	name: string;
	/** What tells them apart: their display name, username and title. */
	note: string | null;
}

/** One approval request of the thread, to let the user say which one is meant. */
export interface ApprovalSummary {
	approval_id: number;
	subject: string;
	status: string;
}

/** Where an approval request stands, as `status` gives it to the model. */
export interface ApprovalReport {
	approval_id: number;
	subject: string;
	status: string;
	requester: string;
	approver: string;
	/** ISO 8601 with the offset of the request's time zone; `null` when none was given. */
	deadline: string | null;
	reminders_sent: number;
	/** Why the approver decided as they did; `null` before or when they gave none. */
	reason: string | null;
	decided_at: string | null;
}

/**
 * What `approval` returns to the model.
 *
 * - `ask_approver`: the approver was not given, or their name did not lead to one person; nothing was made or
 *   changed. The model asks in the thread, writing the candidates' names as text.
 * - `ask_approval`: the thread has several approval requests and which one is meant is not clear; nothing was changed.
 * - `created`, `regathering`: the materials are being gathered, after which a confirmation card is posted.
 * - `revised`: the confirmation card was rewritten in place.
 * - `withdrawn`: it was withdrawn.
 * - `report`: where it stands.
 */
export type ApprovalOutput =
	| {
			status: "ask_approver";
			name: string | null;
			reason: "missing" | "ambiguous" | "not_found";
			candidates: ApproverCandidate[];
			more: boolean;
			list_cut: boolean;
	  }
	| { status: "ask_approval"; approvals: ApprovalSummary[] }
	| {
			status: "created" | "regathering" | "revised" | "withdrawn";
			approval_id: number;
			reply: string;
	  }
	| { status: "report"; approval: ApprovalReport };

type AskApprover = Extract<ApprovalOutput, { status: "ask_approver" }>;

type AskApproval = Extract<ApprovalOutput, { status: "ask_approval" }>;

/** What `approval` reaches. */
export interface ApprovalToolDeps {
	/** Moves approvals and decides who may (`StoreApprovalDesk`). Sending and deciding are not among what it may call. */
	desk: Pick<StoreApprovalDesk, "open" | "revise" | "withdraw">;
	/** Reads the thread's approval requests. */
	approvals: Pick<ApprovalStore, "inThread">;
	/** Looks up the approver's name in Slack (`slackPeopleFor`). */
	people: Pick<SlackPeople, "findPerson">;
	/** Reads the display names of the requester and the approver. */
	names: SlackNameReader;
	/** Tells whether the thread's channel is public (`relayChannelCheckFor`). */
	check: RelayChannelCheck;
	/**
	 * Starts gathering the materials of the approval `approvalId` after the reply, e.g. `waitUntil` of the desk's
	 * `gather`; it does not wait for it and does not throw. One that stops is taken up again by the sweep.
	 */
	startGathering(approvalId: number): void;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

const OPERATIONS: readonly ApprovalOperation[] = [
	"create",
	"revise",
	"status",
	"withdraw",
];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_DEADLINE_HOUR = 18;
const MAX_DEADLINE_DAYS = 90;
const MAX_SUBJECT = 200;
const MAX_DETAILS = 2000;
const MAX_LABEL = 50;
const MAX_VALUE = 200;
const MAX_CONDITIONS = 10;
const MAX_NAME = 100;
const MAX_ALIASES = 5;
const THREAD_APPROVALS = 20;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const NO_DEADLINE = "none";

const BEFORE_SENT: readonly ApprovalStatus[] = ["gathering", "pending"];
const IN_PROGRESS: readonly ApprovalStatus[] = [
	"gathering",
	"pending",
	"requested",
];

/**
 * Words of what cannot be made public, as a request for an approval that the whole channel sees: HR (appraisals,
 * transfers, discipline, dismissals) and pay. Matched without regard to width or case.
 */
const SENSITIVE =
	/人事評価|人事考課|人事異動|査定|給与|給料|賃金|賞与|ボーナス|昇給|減給|降給|昇格|降格|懲戒|解雇|退職勧奨|年収|salary|payroll|bonus|compensation|performance review|disciplinary|dismissal|layoff/iu;

/**
 * Builds the conversation tool `approval`, through which a user asks someone in the company for an approval: it makes a
 * request (`create`), changes it before it is sent (`revise`), tells where it stands (`status`), or withdraws it
 * (`withdraw`). Sending it to the approver is the requester's 送る on the confirmation card, and approving or sending it
 * back the approver's buttons: neither is an operation.
 *
 * `create` and a `revise` of the subject, the details or the terms only record the request and start gathering its
 * materials (`deps.startGathering`), as that takes longer than a reply should; the confirmation card follows in the
 * thread once they are gathered. The agent never judges a request: nothing it returns recommends a decision.
 *
 * The approver's name is matched with `deps.people`; when it does not lead to exactly one person, nothing is made and
 * the candidates are returned for the model to ask which one is meant. A request is made only in a public Slack
 * channel (`deps.check`), and not for what cannot be made public, such as HR or pay ({@link SENSITIVE}), since its
 * materials and result are shown to the whole channel. Nothing it returns or throws mentions anyone (`plainText`).
 *
 * @throws {ToolError} From `run`, when the platform is not Slack (final), the channel is not public (final), the
 *   request is of what cannot be made public (final), the input is missing or wrong, Slack's users cannot be read
 *   (final), or the desk refuses (final).
 * @feature approval
 */
export function approvalTool(
	deps: ApprovalToolDeps,
): ConversationTool<ApprovalInput, ApprovalOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "approval",
		description: [
			"Ask someone in the company for an approval on the user's behalf, in this public Slack channel, with materials gathered from the registered shared folders and past approvals: similar past cases, applicable rules, and how the amount, counterparty or terms differ.",
			"create records the request and gathers the materials in the background; a confirmation card follows in the thread, and only the requester's Send button on it tells the approver.",
			"Approving and sending back are done only by the approver with the card's buttons; this tool cannot do them.",
			"Never make a request about HR or pay or anything else that cannot be shown to the whole channel: tell the user that it would be posted in this public channel instead.",
			"Never say whether it should be approved.",
			"Pass the approver's name as the user wrote it. When `status` is `ask_approver` or `ask_approval`, ask in the thread which one is meant, writing the candidates' names as plain text: never write a mention, an @ before a name, or an ID in mention form.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"create: ask for an approval; revise: change only what the user asks to change, before it is sent; status: where a request of this thread stands; withdraw: take one back before it is decided.",
				},
				approval_id: {
					type: "integer",
					minimum: 1,
					description:
						"For revise, status and withdraw: the request, from ask_approval's list. Omit when the thread has one.",
				},
				approver: {
					type: "object",
					properties: {
						name: {
							type: "string",
							maxLength: MAX_NAME,
							description:
								"The approver's name as written, a mention, or a candidate's id.",
						},
						aliases: {
							type: "array",
							items: { type: "string", maxLength: MAX_NAME },
							maxItems: MAX_ALIASES,
							description: "Other spellings, e.g. romaji for a Japanese name.",
						},
					},
					required: ["name"],
					additionalProperties: false,
					description:
						"For create (required) and revise: the one person to approve it; never the requester.",
				},
				subject: {
					type: "string",
					maxLength: MAX_SUBJECT,
					description:
						"For create (required) and revise: a short subject, e.g. サーバーの発注, in the user's language.",
				},
				details: {
					type: "string",
					maxLength: MAX_DETAILS,
					description:
						"For create (required) and revise: what is to be approved, as the user put it, without adding anything.",
				},
				conditions: {
					type: "array",
					maxItems: MAX_CONDITIONS,
					items: {
						type: "object",
						properties: {
							label: { type: "string", maxLength: MAX_LABEL },
							value: { type: "string", maxLength: MAX_VALUE },
						},
						required: ["label", "value"],
						additionalProperties: false,
					},
					description:
						"For create and revise: the terms the user gave, e.g. 金額, 相手先, 支払条件, each with its value as written. For revise it replaces all of them.",
				},
				deadline: {
					type: "string",
					description:
						"For create and revise: by when it should be decided, YYYY-MM-DD (18:00 that day) or YYYY-MM-DDTHH:MM in the user's time zone. For revise, none takes it off. Omit when the user gave none.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		readOnly: (input) => input.operation === "status",
		async run(input, context) {
			const words = approvalToolWords(context.locale);
			try {
				return plainOutput(await runApproval(deps, now, input, context, words));
			} catch (error) {
				if (error instanceof ToolError) {
					throw new ToolError(plainText(error.message), {
						final: error.final,
						cause: error,
					});
				}
				throw error;
			}
		},
	};
}

async function runApproval(
	deps: ApprovalToolDeps,
	now: () => number,
	input: ApprovalInput,
	context: ToolContext,
	words: Words,
): Promise<ApprovalOutput> {
	const operation = OPERATIONS.find((value) => value === input.operation);
	if (operation === undefined) {
		throw new ToolError(
			words.operationInvalid(
				OPERATIONS,
				String(JSON.stringify(input.operation)),
			),
		);
	}
	if (context.user.platform !== "slack") {
		throw new ToolError(words.slackOnly, { final: true });
	}
	switch (operation) {
		case "create":
			return create(deps, now, input, context, words);
		case "revise":
			return revise(deps, now, input, context, words);
		case "status":
			return status(deps, input, context, words);
		case "withdraw":
			return withdraw(deps, input, context, words);
	}
}

async function create(
	deps: ApprovalToolDeps,
	now: () => number,
	input: ApprovalInput,
	context: ToolContext,
	words: Words,
): Promise<ApprovalOutput> {
	await requirePublicThread(deps.check, context.threadId, words);
	const subject = requireText(input.subject, "subject", MAX_SUBJECT, words);
	const details = requireText(input.details, "details", MAX_DETAILS, words);
	const conditions = readConditions(input.conditions, words) ?? [];
	refuseSensitive([subject, details, ...conditionTexts(conditions)], words);
	const deadline = readDeadline(input.deadline, now(), words, context.timeZone);
	if (deadline === "none") {
		throw new ToolError(
			words.deadlineInvalid(String(JSON.stringify(input.deadline))),
		);
	}
	if (input.approver === undefined || input.approver === null) {
		return askApprover(null, "missing", [], false, false);
	}
	const approver = await resolveApprover(deps.people, input.approver, words);
	if ("status" in approver) {
		return approver;
	}
	if (approver.userId === context.user.userId) {
		throw new ToolError(words.selfApproval);
	}
	const opened = done(
		await deps.desk.open({
			requester: context.user,
			approver,
			subject,
			details,
			conditions,
			deadlineAt: deadline,
			threadId: context.threadId,
			locale: context.locale,
			timeZone: context.timeZone,
		}),
		words,
	);
	deps.startGathering(opened.id);
	return { status: "created", approval_id: opened.id, reply: words.created };
}

async function revise(
	deps: ApprovalToolDeps,
	now: () => number,
	input: ApprovalInput,
	context: ToolContext,
	words: Words,
): Promise<ApprovalOutput> {
	const picked = await pick(deps.approvals, input, context, BEFORE_SENT, words);
	if (!("id" in picked)) {
		return picked;
	}
	if (!BEFORE_SENT.includes(picked.status)) {
		throw new ToolError(words.conflict(words.status(picked.status)), {
			final: true,
		});
	}
	const changes: ApprovalRevision = {};
	if (input.subject !== undefined) {
		changes.subject = requireText(input.subject, "subject", MAX_SUBJECT, words);
	}
	if (input.details !== undefined) {
		changes.details = requireText(input.details, "details", MAX_DETAILS, words);
	}
	const conditions = readConditions(input.conditions, words);
	if (conditions !== null) {
		changes.conditions = conditions;
	}
	refuseSensitive(
		[
			changes.subject ?? picked.subject,
			changes.details ?? picked.details,
			...conditionTexts(changes.conditions ?? picked.conditions),
		],
		words,
	);
	const deadline = readDeadline(input.deadline, now(), words, context.timeZone);
	if (deadline !== null) {
		changes.deadlineAt = deadline === "none" ? null : deadline;
	}
	if (input.approver !== undefined && input.approver !== null) {
		const approver = await resolveApprover(deps.people, input.approver, words);
		if ("status" in approver) {
			return approver;
		}
		if (approver.userId === picked.requester.userId) {
			throw new ToolError(words.selfApproval);
		}
		changes.approver = approver;
	}
	if (Object.keys(changes).length === 0) {
		throw new ToolError(words.nothingToRevise);
	}
	const revised = done(
		await deps.desk.revise({ id: picked.id, by: context.user, changes }),
		words,
	);
	if (revised.status === "gathering") {
		deps.startGathering(revised.id);
		return {
			status: "regathering",
			approval_id: revised.id,
			reply: words.regathering,
		};
	}
	return { status: "revised", approval_id: revised.id, reply: words.revised };
}

async function status(
	deps: ApprovalToolDeps,
	input: ApprovalInput,
	context: ToolContext,
	words: Words,
): Promise<ApprovalOutput> {
	const picked = await pick(
		deps.approvals,
		input,
		context,
		IN_PROGRESS,
		words,
		true,
	);
	if (!("id" in picked)) {
		return picked;
	}
	return {
		status: "report",
		approval: await reportOf(deps.names, picked, words),
	};
}

async function withdraw(
	deps: ApprovalToolDeps,
	input: ApprovalInput,
	context: ToolContext,
	words: Words,
): Promise<ApprovalOutput> {
	const picked = await pick(deps.approvals, input, context, IN_PROGRESS, words);
	if (!("id" in picked)) {
		return picked;
	}
	const withdrawn = done(
		await deps.desk.withdraw({ id: picked.id, by: context.user }),
		words,
	);
	return {
		status: "withdrawn",
		approval_id: withdrawn.id,
		reply: words.withdrawn,
	};
}

/**
 * Finds the approval request of this thread a call is about: `approval_id` when given, else the only one at one of
 * `active`. With `anyIfOne`, the thread's only request is taken whatever its status.
 *
 * @returns The request, or the list of the thread's requests to ask the user which one is meant.
 * @throws {ToolError} When `approval_id` is not of this thread, or the thread has no request to act on (final).
 */
async function pick(
	approvals: ApprovalToolDeps["approvals"],
	input: ApprovalInput,
	context: ToolContext,
	active: readonly ApprovalStatus[],
	words: Words,
	anyIfOne = false,
): Promise<Approval | AskApproval> {
	const listed = await approvals.inThread({
		threadId: context.threadId,
		limit: THREAD_APPROVALS,
	});
	if (input.approval_id !== undefined) {
		const found = listed.find((each) => each.id === input.approval_id);
		if (found === undefined) {
			throw new ToolError(
				words.approvalIdInvalid(String(JSON.stringify(input.approval_id))),
			);
		}
		return found;
	}
	if (listed.length === 0) {
		throw new ToolError(words.noApproval, { final: true });
	}
	const candidates = listed.filter((each) => active.includes(each.status));
	if (candidates.length === 1) {
		return candidates[0];
	}
	if (candidates.length === 0) {
		if (!anyIfOne) {
			throw new ToolError(words.noActiveApproval, { final: true });
		}
		if (listed.length === 1) {
			return listed[0];
		}
	}
	return {
		status: "ask_approval",
		approvals: (candidates.length > 0 ? candidates : listed).map((each) => ({
			approval_id: each.id,
			subject: each.subject,
			status: words.status(each.status),
		})),
	};
}

async function reportOf(
	reader: SlackNameReader,
	approval: Approval,
	words: Words,
): Promise<ApprovalReport> {
	let names: ReadonlyMap<string, string>;
	try {
		names = await reader.names([
			approval.requester.userId,
			approval.approver.userId,
		]);
	} catch (error) {
		// Where it stands is still worth telling; those whose names could not be read are shown by their ID.
		console.error(
			`could not read the names of the approval ${approval.id}`,
			error,
		);
		names = new Map();
	}
	return {
		approval_id: approval.id,
		subject: approval.subject,
		status: words.status(approval.status),
		requester:
			names.get(approval.requester.userId) ?? approval.requester.userId,
		approver: names.get(approval.approver.userId) ?? approval.approver.userId,
		deadline:
			approval.deadlineAt === null
				? null
				: formatDateTime(approval.deadlineAt, approval.timeZone),
		reminders_sent: approval.remindersSent,
		reason: approval.reason,
		decided_at:
			approval.decidedAt === null
				? null
				: formatDateTime(approval.decidedAt, approval.timeZone),
	};
}

/**
 * Turns the desk's outcome into the approval it moved.
 *
 * @throws {ToolError} When the desk refused or Slack failed (final; a self-approval for the model to fix).
 */
function done(outcome: ApprovalOperationOutcome, words: Words): Approval {
	switch (outcome.kind) {
		case "done":
			return outcome.approval;
		case "forbidden":
			throw new ToolError(words.forbidden, { final: true });
		case "not_found":
			throw new ToolError(words.notFound, { final: true });
		case "conflict":
			throw new ToolError(
				words.conflict(words.status(outcome.approval.status)),
				{ final: true },
			);
		case "failed":
			throw new ToolError(words.failed(outcome.reason), { final: true });
		case "refused":
			throw new ToolError(words.refused(outcome.reason), {
				final: outcome.reason !== "self_approval",
			});
	}
}

/**
 * Looks up the approver in Slack. Exactly one person matched exactly, or named by mention or ID, is taken; anyone else
 * gives the candidates to ask about.
 *
 * @throws {ToolError} When the input is not a name (to fix), or Slack's users cannot be read (final).
 */
async function resolveApprover(
	people: ApprovalToolDeps["people"],
	value: unknown,
	words: Words,
): Promise<ChatUser | AskApprover> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new ToolError(words.approverInvalid);
	}
	const entry = value as Record<string, unknown>;
	const name = requireText(entry.name, "approver", MAX_NAME, words);
	if (entry.aliases !== undefined && !Array.isArray(entry.aliases)) {
		throw new ToolError(words.approverInvalid);
	}
	const aliases = ((entry.aliases as unknown[] | undefined) ?? [])
		.filter((alias): alias is string => typeof alias === "string")
		.map((alias) => alias.trim())
		.filter((alias) => alias !== "" && alias.length <= MAX_NAME)
		.slice(0, MAX_ALIASES);
	const lookup = await people.findPerson({ name, aliases });
	switch (lookup.status) {
		case "found":
			return { platform: "slack", userId: lookup.found.userId };
		case "candidates":
			return askApprover(
				name,
				"ambiguous",
				lookup.candidates.map(candidateOf),
				lookup.more,
				lookup.truncated,
			);
		case "not_found":
			return askApprover(
				name,
				"not_found",
				lookup.near.map(candidateOf),
				false,
				lookup.truncated,
			);
		case "unreadable":
			throw unreadableError(lookup.reason, words);
	}
}

function askApprover(
	name: string | null,
	reason: "missing" | "ambiguous" | "not_found",
	candidates: ApproverCandidate[],
	more: boolean,
	cut: boolean,
): AskApprover {
	return {
		status: "ask_approver",
		name,
		reason,
		candidates,
		more,
		list_cut: cut,
	};
}

function candidateOf(person: SlackPerson): ApproverCandidate {
	const notes = new Set<string>();
	for (const part of [person.displayName, person.username, person.title]) {
		if (part !== null && part !== "") {
			notes.add(part);
		}
	}
	return {
		id: person.userId,
		name: person.realName ?? person.displayName ?? person.username,
		note: notes.size === 0 ? null : [...notes].join(" / "),
	};
}

function unreadableError(reason: UnreadableReason, words: Words): ToolError {
	switch (reason.kind) {
		case "missing_scope":
			return new ToolError(words.scopeMissing(reason.scope), { final: true });
		case "rate_limited":
			return new ToolError(words.slackRateLimited, { final: true });
		case "not_configured":
			return new ToolError(words.slackNotConfigured, { final: true });
		case "failed":
			return new ToolError(words.slackFailed, { final: true });
	}
}

/**
 * @throws {ToolError} (final) When the thread's channel is not a public channel of the workspace.
 */
async function requirePublicThread(
	check: RelayChannelCheck,
	threadId: string,
	words: Words,
): Promise<void> {
	const channel = platformOfThread(threadId)?.parseThreadId(threadId)?.channel;
	if (channel === undefined) {
		throw new ToolError(words.channelOfThreadUnknown, { final: true });
	}
	const verdict = await check(channel);
	if (!verdict.ok) {
		throw new ToolError(words.channelRefused, { final: true });
	}
}

/**
 * @throws {ToolError} (final) When any of `texts` is of what cannot be made public ({@link SENSITIVE}).
 */
function refuseSensitive(texts: readonly string[], words: Words): void {
	if (texts.some((text) => SENSITIVE.test(text.normalize("NFKC")))) {
		throw new ToolError(words.sensitive, { final: true });
	}
}

function conditionTexts(conditions: readonly ApprovalCondition[]): string[] {
	return conditions.flatMap((condition) => [condition.label, condition.value]);
}

function requireText(
	value: unknown,
	field: ApprovalField,
	max: number,
	words: Words,
): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		throw new ToolError(words.required(field));
	}
	if (text.length > max) {
		throw new ToolError(words.tooLong(field, max));
	}
	return text;
}

/**
 * Reads the terms the model gave.
 *
 * @returns The terms, or `null` when none were given.
 * @throws {ToolError} When they are not a list of up to {@link MAX_CONDITIONS} label and value pairs with each label
 *   once, or one is blank or too long.
 */
function readConditions(
	value: unknown,
	words: Words,
): ApprovalCondition[] | null {
	if (value === undefined || value === null) {
		return null;
	}
	if (!Array.isArray(value) || value.length > MAX_CONDITIONS) {
		throw new ToolError(words.conditionsInvalid(MAX_CONDITIONS));
	}
	const read = value.map((raw: unknown) => {
		const entry: Record<string, unknown> =
			typeof raw === "object" && raw !== null && !Array.isArray(raw)
				? (raw as Record<string, unknown>)
				: {};
		return {
			label: requireText(entry.label, "label", MAX_LABEL, words),
			value: requireText(entry.value, "value", MAX_VALUE, words),
		};
	});
	const conditions = parseApprovalConditions(read);
	if (conditions === null) {
		throw new ToolError(words.conditionsInvalid(MAX_CONDITIONS));
	}
	return conditions;
}

/**
 * Reads a deadline: `YYYY-MM-DD` as 18:00 of that day in `zone`, otherwise as `parseTime` does, or `none`.
 *
 * @returns Unix epoch milliseconds, `"none"` to take it off, or `null` when none is given.
 * @throws {ToolError} When it cannot be read, has passed, or is more than {@link MAX_DEADLINE_DAYS} days after `now`.
 */
function readDeadline(
	value: unknown,
	now: number,
	words: Words,
	zone: TimeZone,
): number | "none" | null {
	if (value === undefined || value === null) {
		return null;
	}
	const text = typeof value === "string" ? value.trim() : "";
	if (text.toLowerCase() === NO_DEADLINE) {
		return "none";
	}
	const day = DATE_ONLY.test(text) ? parseDay(text, zone) : null;
	const at =
		day !== null
			? timeOnDay(day, DEFAULT_DEADLINE_HOUR * HOUR_MS, zone)
			: text === ""
				? null
				: parseTime(text, zone);
	if (at === null) {
		throw new ToolError(words.deadlineInvalid(String(JSON.stringify(value))));
	}
	if (at <= now) {
		throw new ToolError(words.deadlinePast);
	}
	if (at > now + MAX_DEADLINE_DAYS * DAY_MS) {
		throw new ToolError(words.deadlineTooFar(MAX_DEADLINE_DAYS));
	}
	return at;
}

function plainOutput<T>(value: T): T {
	if (typeof value === "string") {
		return plainText(value) as T;
	}
	if (Array.isArray(value)) {
		return value.map(plainOutput) as T;
	}
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, each]) => [key, plainOutput(each)]),
		) as T;
	}
	return value;
}

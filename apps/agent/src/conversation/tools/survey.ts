import { platformOfThread } from "../../chat/platforms";
import {
	addDays,
	formatDateTime,
	parseDay,
	type TimeZone,
	timeOnDay,
} from "../../i18n/time-zone";
import { isBusinessDay } from "../../meetings/slots";
import type {
	Lookup,
	NameQuery,
	SlackChannel,
	SlackGroup,
	SlackMembers,
	SlackPeople,
	SlackPerson,
	UnreadableReason,
} from "../../people/slack";
import type { RelayChannelCheck } from "../../relays/channels";
import { parseTime } from "../../reminders/schedule";
import type { SurveyStore } from "../../surveys/store";
import type {
	NewSurveyTarget,
	SlackNameReader,
	Survey,
	SurveyAnswerType,
	SurveyDesk,
	SurveyOperationOutcome,
	SurveyRecipient,
	SurveyRevision,
	SurveyStatus,
	SurveyStatusReport,
	SurveyVisibility,
} from "../../surveys/types";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { type SurveyField, surveyWords } from "./survey-messages";

type Words = ReturnType<typeof surveyWords>;

/** What `survey` does to the one question a call is about. Sending it is left to the requester's button. */
export type SurveyOperation =
	| "create"
	| "revise"
	| "status"
	| "close"
	| "cancel";

/** What a name stands for: a Slack user group, a person, or the members of a public channel. */
export type SurveyNameKind = "group" | "person" | "channel";

/** A name as the user wrote it, as the model sends it. */
export interface SurveyNameInput {
	/** The name as written, or a mention or ID, or a candidate's `id` a previous call returned. */
	name?: string;
	/** Other spellings of it, such as `tanaka` for 「田中」. */
	aliases?: string[];
	/** What it stands for, when the user said; looked up as a group and as a person otherwise. */
	kind?: SurveyNameKind;
}

/** The input of `survey`, as the model sends it. Which fields an operation reads is told in the schema. */
export interface SurveyInput {
	operation: SurveyOperation;
	survey_id?: number;
	to?: SurveyNameInput[];
	exclude?: SurveyNameInput[];
	question?: string;
	answer_type?: SurveyAnswerType;
	options?: string[];
	/** `YYYY-MM-DD` (18:00 of that day) or `YYYY-MM-DDTHH:MM` (in the user's time zone without an offset). */
	deadline?: string;
	/** The channel to post the question in: its name, mention or ID. */
	channel?: string;
	visibility?: SurveyVisibility;
}

/** One Slack group, person or channel a name may mean, written in text only. */
export interface SurveyCandidate {
	kind: SurveyNameKind;
	/** Slack's ID, to send back as the name once the user has chosen; not a mention. */
	id: string;
	name: string;
	/** What tells it apart: a person's username and title, a group's handle and description, a channel's purpose. */
	note: string | null;
	/** How many people a group or channel would ask. */
	members?: number;
}

/** A name that did not lead to exactly one group, person or channel. */
export interface UnresolvedName {
	/** Which input it was given in. */
	field: "to" | "exclude" | "channel";
	name: string;
	/** `ambiguous`: several match. `not_found`: none does; `candidates` are those close in spelling. */
	reason: "ambiguous" | "not_found";
	candidates: SurveyCandidate[];
	/** There were more candidates than given. */
	more: boolean;
	/** Slack's list was longer than was read, so a `not_found` is not definite. */
	list_cut: boolean;
}

/** One question of the thread, to let the user say which one is meant. */
export interface SurveySummary {
	survey_id: number;
	question: string;
	status: string;
	deadline: string;
}

/** Where a question stands, as `status` and `close` give it to the model. */
export interface SurveyReport {
	survey_id: number;
	question: string;
	status: string;
	answer_type: SurveyAnswerType;
	options: string[];
	visibility: SurveyVisibility;
	/** ISO 8601 with the offset of the requester's time zone. */
	deadline: string;
	channel_id: string;
	asked: number;
	/** Left out, as are `not_answered`, `not_answered_more` and `counts`, when only `results_posted` can tell them. */
	answered?: number;
	/** The names of those who have not answered, at most {@link MAX_LISTED}. */
	not_answered?: string[];
	/** How many more have not answered than `not_answered` lists. */
	not_answered_more?: number;
	/** How many chose each option; `null` for free text. */
	counts?: { option: string; count: number }[] | null;
	/**
	 * Given in place of the counts for a closed `aggregate` question whose answers were forgotten once its results
	 * were posted: that the counts are in those results.
	 */
	results_posted?: string;
	/** Who answered what, only with `named`, at most {@link MAX_LISTED}. */
	answers?: { name: string; answer: string }[];
}

/** What `survey` returns when a name did not lead to one group, person or channel. */
export interface AskRecipientOutput {
	status: "ask_recipient";
	/** No one to ask was given. */
	missing_recipients: boolean;
	unresolved: UnresolvedName[];
}

/** What `survey` returns when which question of the thread is meant is not clear. */
export interface AskSurveyOutput {
	status: "ask_survey";
	surveys: SurveySummary[];
}

/**
 * What `survey` returns to the model.
 *
 * - `ask_recipient`: a name did not lead to one group, person or channel, or no one to ask was given; nothing was
 *   posted. The model asks in the thread, writing the candidates' names as text.
 * - `ask_survey`: the thread has several questions and which one is meant is not clear; nothing was changed.
 * - `drafted`, `redrafted`: a confirmation card was posted (or replaced the pending one) for the requester to send.
 * - `revised`, `closed`, `discarded`, `cancelled`: the question moved so.
 * - `report`: where the question stands.
 */
export type SurveyOutput =
	| AskRecipientOutput
	| AskSurveyOutput
	| {
			status: "drafted" | "redrafted" | "revised" | "discarded" | "cancelled";
			survey_id: number;
			reply: string;
	  }
	| { status: "closed"; reply: string; survey: SurveyReport }
	| { status: "report"; survey: SurveyReport };

/** What `survey` reaches. */
export interface SurveyToolDeps {
	/** Moves questions and decides who may (`SurveyDesk`). Sending is not among what the tool may call. */
	desk: Pick<
		SurveyDesk,
		"draft" | "replace" | "discard" | "revise" | "status" | "close" | "cancel"
	>;
	/** Reads the thread's questions and whom a pending one asks. */
	surveys: Pick<SurveyStore, "inThread" | "recipients" | "targets">;
	/** Looks up names in Slack (`slackPeopleFor`). */
	people: Pick<SlackPeople, "findGroup" | "findPerson" | "findChannel">;
	/** Reads the display names of those asked. */
	names: SlackNameReader;
	/** Tells whether the channel to post in is public (`relayChannelCheckFor`). */
	check: RelayChannelCheck;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

const OPERATIONS: readonly SurveyOperation[] = [
	"create",
	"revise",
	"status",
	"close",
	"cancel",
];
const ANSWER_TYPES: readonly SurveyAnswerType[] = [
	"single",
	"multiple",
	"free_text",
];
const VISIBILITIES: readonly SurveyVisibility[] = ["named", "aggregate"];
const NAME_KINDS: readonly SurveyNameKind[] = ["group", "person", "channel"];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** The deadline when none is given: this hour of the next business day. */
const DEFAULT_DEADLINE_HOUR = 18;
const MAX_DEADLINE_DAYS = 30;
/** How long before the deadline those who have not answered are reminded. */
const REMIND_BEFORE_MS = 3 * HOUR_MS;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 20;
const MAX_QUESTION = 500;
// Slack cuts the text of a select's or a checkbox's option at 75 characters.
const MAX_OPTION = 75;
const MAX_NAME = 100;
const MAX_ALIASES = 5;
const MAX_NAMES = 20;
const MAX_LISTED = 50;
const THREAD_SURVEYS = 20;

const PENDING_OR_OPEN: readonly SurveyStatus[] = ["pending", "open"];
const IN_PROGRESS: readonly SurveyStatus[] = [
	"pending",
	"sending",
	"open",
	"closing",
];

const CHANNEL_MENTION = /^<#(C[A-Z0-9]+)(?:\|[^>]*)?>$/;
const CHANNEL_ID = /^C[A-Z0-9]{7,}$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
// Slack's `<@U…|name>`, `<!subteam^S…|@handle>`, `<!here>` and `<#C…|name>`, and Discord's `<@…>`, `<@&…>`, `<#…>`.
const MARKUP = /<[@#!](?:subteam\^|&)?([^<>|]*)(?:\|([^<>]*))?>/g;

const NAME_SCHEMA = {
	type: "object",
	properties: {
		name: {
			type: "string",
			maxLength: MAX_NAME,
			description:
				"The name as written (a group, a person, or a channel for its members), or a candidate's id.",
		},
		aliases: {
			type: "array",
			items: { type: "string", maxLength: MAX_NAME },
			maxItems: MAX_ALIASES,
			description: "Other spellings, e.g. romaji for a Japanese name.",
		},
		kind: {
			type: "string",
			enum: [...NAME_KINDS],
			description:
				"group, person, or channel (its members), when the user made it clear. Omit to look it up as a group and a person.",
		},
	},
	required: ["name"],
	additionalProperties: false,
};

/**
 * Builds the conversation tool `survey`, through which a user asks Slack user groups, people or the members of a
 * channel one question and has the answers collected: it turns the request into a question awaiting confirmation,
 * changes it, tells where it stands, closes it early or withdraws it. Sending it is not an operation: only the
 * requester's 送る button on the confirmation card sends it, through the desk.
 *
 * Names are matched with `deps.people`; when one does not lead to exactly one group, person or channel, or no one to
 * ask is given, nothing is posted and only the candidates are returned, so that the model asks in the thread (as
 * `freee` returns `ask_category`). Nothing it returns or throws mentions anyone: every text is stripped of mention
 * markup and `@` ({@link plainText}).
 *
 * Without a deadline it is 18:00 in the requester's time zone of the next business day; one in the past or more than
 * {@link MAX_DEADLINE_DAYS} days ahead is refused. Without a channel it is posted in the thread's channel, which,
 * like a given one, has to be public (`deps.check`). Those who have not answered are reminded
 * {@link REMIND_BEFORE_MS} before the deadline, when that is still ahead.
 *
 * @throws {ToolError} From `run`, when the platform is not Slack (final), the input is missing or wrong, Slack cannot
 *   be read (final; with `usergroups:read` missing, telling the user to have an admin add it), the channel is not
 *   public (final), or the desk refuses (final).
 * @feature survey
 */
export function surveyTool(
	deps: SurveyToolDeps,
): ConversationTool<SurveyInput, SurveyOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "survey",
		description: [
			"Ask Slack user groups, people or a channel's members one question and collect their answers into a summary for this thread.",
			"create posts a confirmation card that only the requester's Send button sends; nothing reaches anyone before that.",
			"Pass names as the user wrote them, without looking them up. When `status` is `ask_recipient` or `ask_survey`, ask in the thread which one is meant, writing the candidates' names as plain text: never write a mention, an @ before a name, or an ID in mention form, so that no one is notified.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"create: make a question awaiting confirmation; revise: change only what the user asks to change; status: where a question of this thread stands; close: close it now and summarize; cancel: discard one awaiting confirmation or withdraw one sent.",
				},
				survey_id: {
					type: "integer",
					minimum: 1,
					description:
						"For revise, status, close and cancel: the question, from ask_survey's list. Omit when the thread has one.",
				},
				to: {
					type: "array",
					items: NAME_SCHEMA,
					maxItems: MAX_NAMES,
					description:
						"For create (required) and revise: whom to ask. For revise before sending it replaces whom to ask; after sending, the people to add.",
				},
				exclude: {
					type: "array",
					items: NAME_SCHEMA,
					maxItems: MAX_NAMES,
					description:
						"For create and revise: people to leave out of `to`. For revise before sending it replaces those left out; after sending, the people to take off.",
				},
				question: {
					type: "string",
					maxLength: MAX_QUESTION,
					description:
						"For create (required) and revise: the question, in the user's language.",
				},
				answer_type: {
					type: "string",
					enum: [...ANSWER_TYPES],
					description:
						"For create and revise before sending: single (choose one), multiple (choose any) or free_text. Defaults to single with options, free_text without.",
				},
				options: {
					type: "array",
					items: { type: "string", maxLength: MAX_OPTION },
					minItems: MIN_OPTIONS,
					maxItems: MAX_OPTIONS,
					description:
						"For create and revise: the choices, each different, in the order to show. Omit for free_text.",
				},
				deadline: {
					type: "string",
					description:
						"For create and revise: YYYY-MM-DD (18:00 that day) or YYYY-MM-DDTHH:MM in the user's time zone, within 30 days. Omit for 18:00 in the requester's time zone of the next business day.",
				},
				channel: {
					type: "string",
					description:
						"For create and revise before sending: the public channel to post the question in, as its name, mention or ID. Omit for this thread's channel.",
				},
				visibility: {
					type: "string",
					enum: [...VISIBILITIES],
					description:
						"For create and revise before sending: named (show who answered what; the default) or aggregate (only counts, when the user asks for that).",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		readOnly: (input) => input.operation === "status",
		async run(input, context) {
			const words = surveyWords(context.locale);
			try {
				return plainOutput(await runSurvey(deps, now, input, context, words));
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

async function runSurvey(
	deps: SurveyToolDeps,
	now: () => number,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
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
		case "close":
			return close(deps, input, context, words);
		case "cancel":
			return cancel(deps, input, context, words);
	}
}

async function create(
	deps: SurveyToolDeps,
	now: () => number,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	const question = requireText(input.question, "question", MAX_QUESTION, words);
	const answerType = readAnswerType(input.answer_type, input.options, words);
	const options = readOptions(answerType, input.options, words);
	const visibility = readVisibility(input.visibility, words) ?? "named";
	const at = now();
	const deadlineAt =
		readDeadline(input.deadline, at, words, context.timeZone) ??
		defaultDeadline(at, context.timeZone);
	const to = readNames(input.to, words);
	const exclude = readNames(input.exclude, words);
	if (to.length + exclude.length > MAX_NAMES) {
		throw new ToolError(words.tooManyNames(MAX_NAMES));
	}

	const [asked, left, channel] = await Promise.all([
		resolveNames(deps.people, to, "to", words),
		resolveNames(deps.people, exclude, "exclude", words),
		resolveChannel(deps.people, input.channel, context.threadId, words),
	]);
	const unresolved = [
		...asked.unresolved,
		...left.unresolved,
		...channel.unresolved,
	];
	const channelId = channel.channelId;
	if (to.length === 0 || unresolved.length > 0 || channelId === null) {
		return {
			status: "ask_recipient",
			missing_recipients: to.length === 0,
			unresolved,
		};
	}
	await requirePublic(deps.check, channelId, words);
	const excluded = excludedIds(left.found);
	const targets = targetsOf(asked.found, excluded, words);

	const outcome = await deps.desk.draft({
		requester: context.user,
		threadId: context.threadId,
		channelId,
		question,
		answerType,
		options,
		visibility,
		deadlineAt,
		remindAt: remindAtFor(deadlineAt, at),
		locale: context.locale,
		timeZone: context.timeZone,
		recipients: asked.found.map(recipientOf),
		targets,
		excluded: [...excluded],
	});
	const survey = done(outcome, words);
	return { status: "drafted", survey_id: survey.id, reply: words.drafted };
}

async function revise(
	deps: SurveyToolDeps,
	now: () => number,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	const picked = await pick(
		deps.surveys,
		input,
		context,
		PENDING_OR_OPEN,
		words,
	);
	if (!("id" in picked)) {
		return picked;
	}
	if (picked.status === "pending") {
		return revisePending(deps, now, picked, input, context, words);
	}
	if (picked.status === "open") {
		return reviseOpen(deps, now, picked, input, context, words);
	}
	throw new ToolError(words.conflict(picked.status), { final: true });
}

/**
 * Replaces the pending `survey` with one that differs only where `input` says. Whom it asks is looked up again only
 * when `to` or `exclude` is given; those left out before stay left out unless `exclude` is given or `to` names them as
 * people.
 */
async function revisePending(
	deps: SurveyToolDeps,
	now: () => number,
	survey: Survey,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	if (!hasChange(input)) {
		throw new ToolError(words.nothingToRevise);
	}
	const question =
		input.question === undefined
			? survey.question
			: requireText(input.question, "question", MAX_QUESTION, words);
	const answerType =
		input.answer_type !== undefined
			? readAnswerType(input.answer_type, input.options, words)
			: survey.answerType === "free_text" &&
					Array.isArray(input.options) &&
					input.options.length > 0
				? "single"
				: survey.answerType;
	const options =
		input.options !== undefined || answerType !== survey.answerType
			? readOptions(
					answerType,
					input.options ?? keptOptions(survey, answerType),
					words,
				)
			: survey.options;
	const visibility =
		readVisibility(input.visibility, words) ?? survey.visibility;
	const at = now();
	const given = readDeadline(input.deadline, at, words, context.timeZone);
	const deadlineAt = given ?? survey.deadlineAt;
	if (given === null) {
		checkDeadline(deadlineAt, at, words);
	}
	const remindAt =
		given === null && survey.remindAt !== null && survey.remindAt > at
			? survey.remindAt
			: remindAtFor(deadlineAt, at);

	const [recipients, storedTargets] = await Promise.all([
		deps.surveys.recipients(survey.id),
		deps.surveys.targets(survey.id),
	]);
	let newRecipients: SurveyRecipient[] = recipients;
	let targets: NewSurveyTarget[] = storedTargets
		.filter((target) => target.removedAt === null)
		.map((target) => ({ userId: target.userId, via: target.via }));
	let newExcluded: string[] = storedTargets
		.filter((target) => target.removedAt !== null)
		.map((target) => target.userId);
	const unresolved: UnresolvedName[] = [];
	if (input.to !== undefined || input.exclude !== undefined) {
		const storedAsNames = recipients.map(nameOfRecipient);
		const to =
			input.to === undefined ? storedAsNames : readNames(input.to, words);
		const exclude = readNames(input.exclude, words);
		if (to.length + exclude.length > MAX_NAMES) {
			throw new ToolError(words.tooManyNames(MAX_NAMES));
		}
		const [asked, left] = await Promise.all([
			resolveNames(deps.people, to, "to", words),
			resolveNames(deps.people, exclude, "exclude", words),
		]);
		unresolved.push(...asked.unresolved, ...left.unresolved);
		if (to.length === 0) {
			return { status: "ask_recipient", missing_recipients: true, unresolved };
		}
		if (unresolved.length === 0) {
			const excluded = excludedIds(left.found);
			if (input.exclude === undefined) {
				const named = new Set(
					input.to === undefined
						? []
						: asked.found.flatMap((each) =>
								each.kind === "person" ? [each.person.userId] : [],
							),
				);
				for (const userId of newExcluded) {
					if (!named.has(userId)) {
						excluded.add(userId);
					}
				}
			}
			newRecipients = asked.found.map(recipientOf);
			targets = targetsOf(asked.found, excluded, words);
			newExcluded = [...excluded];
		}
	}
	let channelId = survey.channelId;
	if (input.channel !== undefined) {
		const channel = await resolveChannel(
			deps.people,
			input.channel,
			context.threadId,
			words,
		);
		unresolved.push(...channel.unresolved);
		channelId = channel.channelId ?? channelId;
	}
	if (unresolved.length > 0) {
		return { status: "ask_recipient", missing_recipients: false, unresolved };
	}
	if (channelId !== survey.channelId) {
		await requirePublic(deps.check, channelId, words);
	}

	const outcome = await deps.desk.replace({
		id: survey.id,
		by: context.user,
		survey: {
			requester: survey.requester,
			threadId: survey.threadId,
			channelId,
			question,
			answerType,
			options,
			visibility,
			deadlineAt,
			remindAt,
			locale: survey.locale,
			timeZone: survey.timeZone,
			recipients: newRecipients,
			targets,
			excluded: newExcluded,
		},
	});
	const replaced = done(outcome, words);
	return {
		status: "redrafted",
		survey_id: replaced.id,
		reply: words.redrafted,
	};
}

/**
 * Hands what `input` changes of the sent `survey` to the desk: `to` adds people and `exclude` takes them off. How it
 * is answered, shown and where it is posted cannot change once sent.
 */
async function reviseOpen(
	deps: SurveyToolDeps,
	now: () => number,
	survey: Survey,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	const fixed: string[] = [];
	if (
		input.answer_type !== undefined &&
		input.answer_type !== survey.answerType
	) {
		fixed.push("answer_type");
	}
	if (
		input.visibility !== undefined &&
		input.visibility !== survey.visibility
	) {
		fixed.push("visibility");
	}
	if (input.channel !== undefined) {
		fixed.push("channel");
	}
	if (fixed.length > 0) {
		throw new ToolError(words.notChangeableAfterSent(fixed));
	}
	const revision: SurveyRevision = {};
	if (input.question !== undefined) {
		revision.question = requireText(
			input.question,
			"question",
			MAX_QUESTION,
			words,
		);
	}
	if (input.options !== undefined) {
		revision.options = readOptions(survey.answerType, input.options, words);
	}
	const at = now();
	const deadlineAt = readDeadline(input.deadline, at, words, context.timeZone);
	if (deadlineAt !== null) {
		// No `remindAt`: only the desk knows whether it was reminded already and keeps the reminder in business hours,
		// so one set here would remind twice or at night.
		revision.deadlineAt = deadlineAt;
	}
	const add = readNames(input.to, words);
	const remove = readNames(input.exclude, words);
	if (add.length + remove.length > MAX_NAMES) {
		throw new ToolError(words.tooManyNames(MAX_NAMES));
	}
	if (add.length > 0 || remove.length > 0) {
		const [added, removed] = await Promise.all([
			resolveNames(deps.people, add, "to", words),
			resolveNames(deps.people, remove, "exclude", words),
		]);
		const unresolved = [...added.unresolved, ...removed.unresolved];
		if (unresolved.length > 0) {
			return {
				status: "ask_recipient",
				missing_recipients: false,
				unresolved,
			};
		}
		if (add.length > 0) {
			revision.addTargets = membersOfAll(added.found, words);
		}
		if (remove.length > 0) {
			revision.removeTargets = membersOfAll(removed.found, words);
		}
	}
	if (Object.keys(revision).length === 0) {
		throw new ToolError(words.nothingToRevise);
	}
	const outcome = await deps.desk.revise({
		id: survey.id,
		by: context.user,
		revision,
	});
	const revised = done(outcome, words);
	return { status: "revised", survey_id: revised.id, reply: words.revised };
}

async function status(
	deps: SurveyToolDeps,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	const picked = await pick(
		deps.surveys,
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
		survey: await reportOf(deps, picked.id, context, words),
	};
}

async function close(
	deps: SurveyToolDeps,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	const picked = await pick(deps.surveys, input, context, ["open"], words);
	if (!("id" in picked)) {
		return picked;
	}
	if (picked.status !== "open") {
		throw new ToolError(words.conflict(picked.status), { final: true });
	}
	done(await deps.desk.close({ id: picked.id, by: context.user }), words);
	return {
		status: "closed",
		reply: words.closed,
		survey: await reportOf(deps, picked.id, context, words),
	};
}

async function cancel(
	deps: SurveyToolDeps,
	input: SurveyInput,
	context: ToolContext,
	words: Words,
): Promise<SurveyOutput> {
	const picked = await pick(
		deps.surveys,
		input,
		context,
		PENDING_OR_OPEN,
		words,
	);
	if (!("id" in picked)) {
		return picked;
	}
	const by = context.user;
	if (picked.status === "pending") {
		done(await deps.desk.discard({ id: picked.id, by }), words);
		return {
			status: "discarded",
			survey_id: picked.id,
			reply: words.discarded,
		};
	}
	if (picked.status === "open") {
		done(await deps.desk.cancel({ id: picked.id, by }), words);
		return {
			status: "cancelled",
			survey_id: picked.id,
			reply: words.cancelled,
		};
	}
	throw new ToolError(words.conflict(picked.status), { final: true });
}

/**
 * Finds the question of this thread a call is about: `survey_id` when given, else the only one at one of `active`.
 * With `anyIfOne`, the thread's only question is taken whatever its status.
 *
 * @returns The question, or the list of the thread's questions to ask the user which one is meant.
 * @throws {ToolError} When `survey_id` is not of this thread, or the thread has no question to act on (final).
 */
async function pick(
	surveys: SurveyToolDeps["surveys"],
	input: SurveyInput,
	context: ToolContext,
	active: readonly SurveyStatus[],
	words: Words,
	anyIfOne = false,
): Promise<Survey | AskSurveyOutput> {
	const listed = await surveys.inThread({
		threadId: context.threadId,
		limit: THREAD_SURVEYS,
	});
	if (input.survey_id !== undefined) {
		const found = listed.find((survey) => survey.id === input.survey_id);
		if (found === undefined) {
			throw new ToolError(
				words.surveyIdInvalid(String(JSON.stringify(input.survey_id))),
			);
		}
		return found;
	}
	if (listed.length === 0) {
		throw new ToolError(words.noSurvey, { final: true });
	}
	const candidates = listed.filter((survey) => active.includes(survey.status));
	if (candidates.length === 1) {
		return candidates[0];
	}
	if (candidates.length === 0) {
		if (!anyIfOne) {
			throw new ToolError(words.noActiveSurvey, { final: true });
		}
		if (listed.length === 1) {
			return listed[0];
		}
	}
	return {
		status: "ask_survey",
		surveys: (candidates.length > 0 ? candidates : listed).map((survey) => ({
			survey_id: survey.id,
			question: survey.question,
			status: words.status(survey.status),
			deadline: formatDateTime(survey.deadlineAt, survey.timeZone),
		})),
	};
}

/** Reads where the question `id` stands for the caller, with names read from Slack. */
async function reportOf(
	deps: SurveyToolDeps,
	id: number,
	context: ToolContext,
	words: Words,
): Promise<SurveyReport> {
	const report = await deps.desk.status({ id, by: context.user });
	if (report === null) {
		throw new ToolError(words.notFound, { final: true });
	}
	return summarize(report, await namesOf(deps.names, report), words);
}

/**
 * Builds the {@link SurveyReport} the model is given of `report`. With `aggregate`, who answered what is left out
 * whatever `report` holds, so that the model cannot tell it either; only the counts and who has not answered are.
 * A closed `aggregate` question with no answers left had them forgotten once its results were posted, so instead of
 * counting nothing it gives no counts and tells that they are in the posted results.
 *
 * @param names Display names by user ID; one missing is shown by its ID.
 */
export function summarize(
	report: SurveyStatusReport,
	names: ReadonlyMap<string, string>,
	words: Words,
): SurveyReport {
	const { survey } = report;
	const aggregate = survey.visibility === "aggregate";
	const asked = report.targets.filter((target) => target.removedAt === null);
	const base = {
		survey_id: survey.id,
		question: survey.question,
		status: words.status(survey.status),
		answer_type: survey.answerType,
		options: survey.options,
		visibility: survey.visibility,
		deadline: formatDateTime(survey.deadlineAt, survey.timeZone),
		channel_id: survey.channelId,
		asked: asked.length,
	};
	if (aggregate && survey.status === "closed" && report.answers.length === 0) {
		return { ...base, results_posted: words.countsInResults };
	}
	const askedIds = new Set(asked.map((target) => target.userId));
	// An `aggregate` question's answers come with no user ID, and only those of the people still asked.
	const answers = aggregate
		? report.answers
		: report.answers.filter((answer) => askedIds.has(answer.userId));
	const answeredIds = new Set(
		aggregate
			? (report.answeredUserIds ?? [])
			: answers.map((answer) => answer.userId),
	);
	const notAnswered = asked
		.filter((target) => !answeredIds.has(target.userId))
		.map((target) => names.get(target.userId) ?? target.userId);
	const counts =
		survey.answerType === "free_text"
			? null
			: survey.options.map((option) => ({
					option,
					count: answers.filter(
						(answer) => answer.choices?.includes(option) === true,
					).length,
				}));
	const summary: SurveyReport = {
		...base,
		answered: answers.length,
		not_answered: notAnswered.slice(0, MAX_LISTED),
		not_answered_more: Math.max(0, notAnswered.length - MAX_LISTED),
		counts,
	};
	if (!aggregate) {
		summary.answers = answers.slice(0, MAX_LISTED).map((answer) => ({
			name: names.get(answer.userId) ?? answer.userId,
			answer: answer.text ?? (answer.choices ?? []).join(", "),
		}));
	}
	return summary;
}

async function namesOf(
	reader: SlackNameReader,
	report: SurveyStatusReport,
): Promise<ReadonlyMap<string, string>> {
	const ids = report.targets
		.filter((target) => target.removedAt === null)
		.map((target) => target.userId);
	try {
		return await reader.names(ids);
	} catch (error) {
		// The counts are still worth giving; those whose names could not be read are shown by their ID.
		console.error(
			`could not read the names of survey ${report.survey.id}`,
			error,
		);
		return new Map();
	}
}

/**
 * Turns the desk's outcome into the question it moved.
 *
 * @throws {ToolError} (final) When the desk refused or Slack failed.
 */
function done(outcome: SurveyOperationOutcome, words: Words): Survey {
	switch (outcome.kind) {
		case "done":
			return outcome.survey;
		case "forbidden":
			throw new ToolError(words.forbidden, { final: true });
		case "not_found":
			throw new ToolError(words.notFound, { final: true });
		case "conflict":
			throw new ToolError(words.conflict(outcome.survey.status), {
				final: true,
			});
		case "failed":
			throw new ToolError(words.failed(outcome.reason), { final: true });
		case "refused":
			throw new ToolError(words.refused(outcome.reason), { final: true });
	}
}

/** One name, checked. */
interface NameItem extends NameQuery {
	kind: SurveyNameKind | null;
}

/** What a name was found to be. */
type Found =
	| { kind: "group"; group: SlackGroup }
	| { kind: "person"; person: SlackPerson }
	| { kind: "channel"; channel: SlackChannel & SlackMembers };

interface Resolved {
	found: Found[];
	unresolved: UnresolvedName[];
}

/** Looks up each of `items` in Slack ({@link resolveName}). */
async function resolveNames(
	people: SurveyToolDeps["people"],
	items: readonly NameItem[],
	field: "to" | "exclude",
	words: Words,
): Promise<Resolved> {
	const results = await Promise.all(
		items.map((item) => resolveName(people, item, field, words)),
	);
	const found: Found[] = [];
	const unresolved: UnresolvedName[] = [];
	for (const result of results) {
		if ("reason" in result) {
			unresolved.push(result);
		} else {
			found.push(result);
		}
	}
	return { found, unresolved };
}

/**
 * Looks up one name in Slack: as the kind given, else as a group and as a person (or a channel, for a name written as
 * one). A name found exactly as one kind is taken; one found exactly as two kinds, or only partly, gives candidates.
 *
 * @throws {ToolError} (final) When a list Slack has to be read from cannot be, and nothing was found otherwise.
 */
async function resolveName(
	people: SurveyToolDeps["people"],
	item: NameItem,
	field: "to" | "exclude",
	words: Words,
): Promise<Found | UnresolvedName> {
	const kinds = item.kind === null ? kindsOf(item) : [item.kind];
	const lookups = await Promise.all(
		kinds.map(async (kind) => ({
			kind,
			lookup: await lookUp(people, kind, item),
		})),
	);
	const found: Found[] = [];
	const candidates: SurveyCandidate[] = [];
	const near: SurveyCandidate[] = [];
	let more = false;
	let cut = false;
	let unreadable: { kind: SurveyNameKind; reason: UnreadableReason } | null =
		null;
	for (const { kind, lookup } of lookups) {
		switch (lookup.status) {
			case "found":
				found.push(foundOf(kind, lookup.found));
				break;
			case "candidates":
				candidates.push(
					...lookup.candidates.map((each) => candidateOf(kind, each)),
				);
				more ||= lookup.more;
				cut ||= lookup.truncated;
				break;
			case "not_found":
				near.push(...lookup.near.map((each) => candidateOf(kind, each)));
				cut ||= lookup.truncated;
				break;
			case "unreadable":
				unreadable ??= { kind, reason: lookup.reason };
				break;
		}
	}
	if (found.length === 1) {
		return found[0];
	}
	if (found.length === 0 && candidates.length === 0 && unreadable !== null) {
		throw unreadableError(unreadable.kind, unreadable.reason, words);
	}
	if (found.length > 0 || candidates.length > 0) {
		return {
			field,
			name: item.name,
			reason: "ambiguous",
			candidates: [...found.map(candidateOfFound), ...candidates],
			more,
			list_cut: cut,
		};
	}
	return {
		field,
		name: item.name,
		reason: "not_found",
		candidates: near,
		more: false,
		list_cut: cut,
	};
}

function lookUp(
	people: SurveyToolDeps["people"],
	kind: SurveyNameKind,
	item: NameItem,
): Promise<Lookup<unknown>> {
	switch (kind) {
		case "group":
			return people.findGroup({ name: item.name, aliases: item.aliases });
		case "person":
			return people.findPerson({ name: item.name, aliases: item.aliases });
		case "channel":
			return people.findChannel({
				name: withoutHash(item.name),
				aliases: item.aliases?.map(withoutHash),
			});
	}
}

/** The kinds to look a name up as when none was given, by how it is written. */
function kindsOf(item: NameItem): SurveyNameKind[] {
	const written = [item.name, ...(item.aliases ?? [])].map((text) =>
		text.trim(),
	);
	if (written.some((text) => text.startsWith("#") || text.startsWith("<#"))) {
		return ["channel"];
	}
	if (written.some((text) => text.startsWith("<!subteam^"))) {
		return ["group"];
	}
	if (written.some((text) => text.startsWith("<@"))) {
		return ["person"];
	}
	return ["group", "person"];
}

function unreadableError(
	kind: SurveyNameKind,
	reason: UnreadableReason,
	words: Words,
): ToolError {
	switch (reason.kind) {
		case "missing_scope":
			return new ToolError(
				kind === "group" || reason.scope === "usergroups:read"
					? words.groupScopeMissing
					: words.scopeMissing(reason.scope),
				{ final: true },
			);
		case "rate_limited":
			return new ToolError(words.slackRateLimited, { final: true });
		case "not_configured":
			return new ToolError(words.slackNotConfigured, { final: true });
		case "failed":
			return new ToolError(words.slackFailed, { final: true });
	}
}

function foundOf(kind: SurveyNameKind, value: unknown): Found {
	switch (kind) {
		case "group":
			return { kind, group: value as SlackGroup };
		case "person":
			return { kind, person: value as SlackPerson };
		case "channel":
			return { kind, channel: value as SlackChannel & SlackMembers };
	}
}

function candidateOfFound(found: Found): SurveyCandidate {
	switch (found.kind) {
		case "group":
			return candidateOf("group", found.group);
		case "person":
			return candidateOf("person", found.person);
		case "channel":
			return candidateOf("channel", found.channel);
	}
}

function candidateOf(kind: SurveyNameKind, value: unknown): SurveyCandidate {
	switch (kind) {
		case "group": {
			const group = value as SlackGroup;
			return {
				kind,
				id: group.groupId,
				name: group.name,
				note: joined([group.handle, group.description]),
				members: group.members.length,
			};
		}
		case "person": {
			const person = value as SlackPerson;
			return {
				kind,
				id: person.userId,
				name: person.realName ?? person.displayName ?? person.username,
				note: joined([person.displayName, person.username, person.title]),
			};
		}
		case "channel": {
			const channel = value as SlackChannel & Partial<SlackMembers>;
			const candidate: SurveyCandidate = {
				kind,
				id: channel.channelId,
				name: channel.name,
				note: channel.purpose,
			};
			if (channel.members !== undefined) {
				candidate.members = channel.members.length;
			}
			return candidate;
		}
	}
}

function joined(parts: readonly (string | null)[]): string | null {
	const kept = [
		...new Set(
			parts.filter((part): part is string => part !== null && part !== ""),
		),
	];
	return kept.length === 0 ? null : kept.join(" / ");
}

function recipientOf(found: Found): SurveyRecipient {
	switch (found.kind) {
		case "group":
			return { kind: "usergroup", id: found.group.groupId };
		case "person":
			return { kind: "user", id: found.person.userId };
		case "channel":
			return { kind: "channel", id: found.channel.channelId };
	}
}

function nameOfRecipient(recipient: SurveyRecipient): NameItem {
	switch (recipient.kind) {
		case "usergroup":
			return { name: recipient.id, kind: "group" };
		case "user":
			return { name: recipient.id, kind: "person" };
		case "channel":
			return { name: recipient.id, kind: "channel" };
	}
}

/**
 * The user IDs `found` stands for.
 *
 * @throws {ToolError} When a group's or a channel's members could not all be read, as some would be missed.
 */
function membersOf(found: Found, words: Words): string[] {
	if (found.kind === "person") {
		return [found.person.userId];
	}
	const members = found.kind === "group" ? found.group : found.channel;
	if (members.membersIncomplete) {
		throw new ToolError(words.incomplete);
	}
	return members.members;
}

function membersOfAll(found: readonly Found[], words: Words): string[] {
	return [...new Set(found.flatMap((each) => membersOf(each, words)))];
}

/** The user IDs of those to leave out; a group's or channel's members that could be read are left out even if not all. */
function excludedIds(found: readonly Found[]): Set<string> {
	const ids = new Set<string>();
	for (const each of found) {
		const members =
			each.kind === "person"
				? [each.person.userId]
				: each.kind === "group"
					? each.group.members
					: each.channel.members;
		for (const userId of members) {
			ids.add(userId);
		}
	}
	return ids;
}

/**
 * Whom to ask: each member of `found` once, with the recipient they first came from, but those in `excluded`.
 *
 * @throws {ToolError} When no one is left.
 */
function targetsOf(
	found: readonly Found[],
	excluded: ReadonlySet<string>,
	words: Words,
): NewSurveyTarget[] {
	const seen = new Set<string>();
	const targets: NewSurveyTarget[] = [];
	for (const each of found) {
		const via = recipientOf(each);
		for (const userId of membersOf(each, words)) {
			if (!seen.has(userId) && !excluded.has(userId)) {
				seen.add(userId);
				targets.push({ userId, via });
			}
		}
	}
	if (targets.length === 0) {
		throw new ToolError(words.noOneLeft);
	}
	return targets;
}

/**
 * Reads the channel to post in: the thread's when none is given, an ID or mention as it is, and a name looked up
 * among the public channels.
 *
 * @returns The channel's ID, or `null` with the name that did not lead to one channel.
 * @throws {ToolError} When it cannot be read, or the public channels cannot be read from Slack (final).
 */
async function resolveChannel(
	people: SurveyToolDeps["people"],
	value: unknown,
	threadId: string,
	words: Words,
): Promise<{ channelId: string | null; unresolved: UnresolvedName[] }> {
	if (value === undefined || value === null) {
		const channelId =
			platformOfThread(threadId)?.parseThreadId(threadId)?.channel.channelId ??
			null;
		if (channelId === null) {
			throw new ToolError(words.channelOfThreadUnknown, { final: true });
		}
		return { channelId, unresolved: [] };
	}
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		throw new ToolError(words.channelInvalid(String(JSON.stringify(value))));
	}
	const id =
		CHANNEL_MENTION.exec(text)?.[1] ?? (CHANNEL_ID.test(text) ? text : null);
	if (id !== null) {
		return { channelId: id, unresolved: [] };
	}
	const name = withoutHash(text);
	const lookup = await people.findChannel({ name });
	switch (lookup.status) {
		case "found":
			return { channelId: lookup.found.channelId, unresolved: [] };
		case "candidates":
			return {
				channelId: null,
				unresolved: [
					{
						field: "channel",
						name,
						reason: "ambiguous",
						candidates: lookup.candidates.map((each) =>
							candidateOf("channel", each),
						),
						more: lookup.more,
						list_cut: lookup.truncated,
					},
				],
			};
		case "not_found":
			return {
				channelId: null,
				unresolved: [
					{
						field: "channel",
						name,
						reason: "not_found",
						candidates: lookup.near.map((each) => candidateOf("channel", each)),
						more: false,
						list_cut: lookup.truncated,
					},
				],
			};
		case "unreadable":
			throw unreadableError("channel", lookup.reason, words);
	}
}

/**
 * @throws {ToolError} (final) When `channelId` is not a public channel of the workspace.
 */
async function requirePublic(
	check: RelayChannelCheck,
	channelId: string,
	words: Words,
): Promise<void> {
	const verdict = await check({ platform: "slack", channelId });
	if (!verdict.ok) {
		throw new ToolError(words.channelRefused(verdict.reason), {
			final: true,
		});
	}
}

function withoutHash(text: string): string {
	return text.trim().replace(/^#/, "");
}

function hasChange(input: SurveyInput): boolean {
	return (
		input.question !== undefined ||
		input.answer_type !== undefined ||
		input.options !== undefined ||
		input.deadline !== undefined ||
		input.channel !== undefined ||
		input.visibility !== undefined ||
		input.to !== undefined ||
		input.exclude !== undefined
	);
}

function keptOptions(survey: Survey, answerType: SurveyAnswerType): string[] {
	return answerType === "free_text" ? [] : survey.options;
}

/**
 * Reads the names the model gave.
 *
 * @throws {ToolError} When they are not a list of names, or one is blank or too long.
 */
function readNames(value: unknown, words: Words): NameItem[] {
	if (value === undefined || value === null) {
		return [];
	}
	if (!Array.isArray(value)) {
		throw new ToolError(words.namesInvalid);
	}
	return value.map((raw: unknown) => {
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
			throw new ToolError(words.namesInvalid);
		}
		const entry = raw as Record<string, unknown>;
		const name = requireText(entry.name, "name", MAX_NAME, words);
		if (entry.aliases !== undefined && !Array.isArray(entry.aliases)) {
			throw new ToolError(words.namesInvalid);
		}
		const aliases = ((entry.aliases as unknown[] | undefined) ?? [])
			.filter((alias): alias is string => typeof alias === "string")
			.map((alias) => alias.trim())
			.filter((alias) => alias !== "" && alias.length <= MAX_NAME)
			.slice(0, MAX_ALIASES);
		const kind = NAME_KINDS.find((each) => each === entry.kind) ?? null;
		if (entry.kind !== undefined && kind === null) {
			throw new ToolError(words.namesInvalid);
		}
		return { name, aliases, kind };
	});
}

function requireText(
	value: unknown,
	field: SurveyField,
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

function readAnswerType(
	value: unknown,
	options: unknown,
	words: Words,
): SurveyAnswerType {
	if (value === undefined || value === null) {
		return Array.isArray(options) && options.length > 0
			? "single"
			: "free_text";
	}
	const found = ANSWER_TYPES.find((each) => each === value);
	if (found === undefined) {
		throw new ToolError(words.answerTypeInvalid(String(JSON.stringify(value))));
	}
	return found;
}

function readVisibility(value: unknown, words: Words): SurveyVisibility | null {
	if (value === undefined || value === null) {
		return null;
	}
	const found = VISIBILITIES.find((each) => each === value);
	if (found === undefined) {
		throw new ToolError(words.visibilityInvalid(String(JSON.stringify(value))));
	}
	return found;
}

/**
 * Reads the options of a question answered as `answerType`: none for free text, else {@link MIN_OPTIONS} to
 * {@link MAX_OPTIONS} different ones (told apart without regard to width or case).
 *
 * @throws {ToolError} When they do not fit.
 */
export function readOptions(
	answerType: SurveyAnswerType,
	value: unknown,
	words: Words,
): string[] {
	const given = value === undefined || value === null ? [] : value;
	if (!Array.isArray(given)) {
		throw new ToolError(words.optionsCount(MIN_OPTIONS, MAX_OPTIONS));
	}
	if (answerType === "free_text") {
		if (given.length > 0) {
			throw new ToolError(words.optionsForFreeText);
		}
		return [];
	}
	if (given.length < MIN_OPTIONS || given.length > MAX_OPTIONS) {
		throw new ToolError(words.optionsCount(MIN_OPTIONS, MAX_OPTIONS));
	}
	const seen = new Set<string>();
	return given.map((raw: unknown) => {
		const option = requireText(raw, "option", MAX_OPTION, words);
		const key = option.normalize("NFKC").toLowerCase();
		if (seen.has(key)) {
			throw new ToolError(words.optionsDuplicate(option));
		}
		seen.add(key);
		return option;
	});
}

/**
 * Reads a deadline: `YYYY-MM-DD` as 18:00 of that day in `zone`, otherwise as `parseTime` does.
 *
 * @returns Unix epoch milliseconds, or `null` when none is given.
 * @throws {ToolError} When it cannot be read, has passed, or is more than {@link MAX_DEADLINE_DAYS} days after `now`.
 */
export function readDeadline(
	value: unknown,
	now: number,
	words: Words,
	zone: TimeZone,
): number | null {
	if (value === undefined || value === null) {
		return null;
	}
	const text = typeof value === "string" ? value.trim() : "";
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
	checkDeadline(at, now, words);
	return at;
}

function checkDeadline(at: number, now: number, words: Words): void {
	if (at <= now) {
		throw new ToolError(words.deadlinePast);
	}
	if (at > now + MAX_DEADLINE_DAYS * DAY_MS) {
		throw new ToolError(words.deadlineTooFar(MAX_DEADLINE_DAYS));
	}
}

/** Returns 18:00 of the first business day after the day of `now`, in `zone`. */
export function defaultDeadline(now: number, zone: TimeZone): number {
	let day = addDays(now, 1, zone);
	while (!isBusinessDay(day, zone)) {
		day = addDays(day, 1, zone);
	}
	return timeOnDay(day, DEFAULT_DEADLINE_HOUR * HOUR_MS, zone);
}

function remindAtFor(deadlineAt: number, now: number): number | null {
	const at = deadlineAt - REMIND_BEFORE_MS;
	return at > now ? at : null;
}

/**
 * Rewrites `text` so that posting it notifies no one: mention markup becomes its label (or the bare ID or word it
 * holds), and `@` the full-width `＠`, which no platform reads as a mention.
 *
 * @example
 *   plainText("<!subteam^S1|@design> と <@U1>"); // "＠design と U1"
 */
export function plainText(text: string): string {
	let current = text;
	// A replacement can join the text around it into new markup, so go on until nothing changes.
	for (;;) {
		const next = current.replace(
			MARKUP,
			(_, id: string, label: string | undefined) =>
				label === undefined || label === "" ? id : label,
		);
		if (next === current) {
			break;
		}
		current = next;
	}
	return current.replaceAll("@", "＠");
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

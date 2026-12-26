import { platformOfThread } from "../../chat/platforms";
import { conditionText, triggerText } from "../../checklists/card";
import { cancelRun, deleteTemplate, reassignItem } from "../../checklists/desk";
import type {
	ChecklistDraft,
	ChecklistDraftStore,
	ChecklistTemplateContent,
} from "../../checklists/drafts";
import { ChecklistTemplateError } from "../../checklists/errors";
import {
	checkTemplate,
	MAX_CHECKLIST_ITEMS,
	MAX_DUE_BUSINESS_DAYS,
} from "../../checklists/items";
import type { ChecklistPoster } from "../../checklists/ports";
import {
	type ChecklistChat,
	type ChecklistNameReader,
	draftPeople,
	namesOrNone,
	postDraftCard,
} from "../../checklists/slack";
import type { ChecklistStore } from "../../checklists/store";
import type {
	ChecklistAssignee,
	ChecklistCondition,
	ChecklistItemTemplate,
	ChecklistRun,
	ChecklistRunItem,
	ChecklistTemplate,
	ChecklistTrigger,
} from "../../checklists/types";
import type { Locale } from "../../i18n/locale";
import { formatDay } from "../../i18n/time-zone";
import type {
	SlackChannel,
	SlackPeople,
	SlackPerson,
	UnreadableReason,
} from "../../people/slack";
import type { ConversationTool, ToolContext } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";
import { checklistToolWords } from "./checklist-messages";
import { plainText } from "./survey";

type Words = ReturnType<typeof checklistToolWords>;

/**
 * What `checklist` does: registers, changes, lists or deletes a template, or tells where the running checklists stand,
 * gives a step to someone else or calls one off. Starting one by hand is not an operation: only what a template names
 * starts it.
 */
export type ChecklistOperation =
	| "register"
	| "revise"
	| "list"
	| "delete"
	| "status"
	| "reassign"
	| "cancel";

const OPERATIONS: readonly ChecklistOperation[] = [
	"register",
	"revise",
	"list",
	"delete",
	"status",
	"reassign",
	"cancel",
];

const TRIGGER_KINDS = [
	"team_join",
	"member_joined_channel",
	"schedule",
] as const;
const CONDITION_KINDS = ["github", "google", "channel"] as const;

/** A person as the user wrote them, as the model sends it. */
export interface ChecklistPersonInput {
	/** The name as written, or a mention or ID, or a candidate's `id` a previous call returned. */
	name?: string;
	/** Other spellings of it, such as `tanaka` for 「田中」. */
	aliases?: string[];
}

/** One step, as the model sends it. */
export interface ChecklistStepInput {
	text?: string;
	/** `joiner` for the person who joined; `person` for someone named. */
	assignee?: ChecklistPersonInput & { kind?: "joiner" | "person" };
	due_business_days?: number;
	condition?: { kind?: ChecklistCondition["kind"]; channel?: string };
}

/** The input of `checklist`, as the model sends it. Which fields an operation reads is told in the schema. */
export interface ChecklistInput {
	operation: ChecklistOperation;
	/** The template a call is about, by its ID. */
	template_id?: number;
	/** The template a call is about, by its name. */
	template?: string;
	name?: string;
	trigger?: {
		kind?: ChecklistTrigger["kind"];
		channel?: string;
		cron?: string;
	};
	/** The public channel the checklist is posted in: its name, mention or ID. */
	channel?: string;
	steps?: ChecklistStepInput[];
	run_id?: number;
	/** A step of a running checklist, from 1. */
	step?: number;
	assignee?: ChecklistPersonInput;
}

/** One person or channel a name may mean, written in text only. */
export interface ChecklistCandidate {
	kind: "person" | "channel";
	/** Slack's ID, to send back as the name once the user has chosen; not a mention. */
	id: string;
	name: string;
	/** What tells it apart: a person's username and title, a channel's purpose. */
	note: string | null;
}

/** A name that did not lead to exactly one person or channel. */
export interface UnresolvedChecklistName {
	/** Where it was given, e.g. `steps[2].assignee` or `channel`. */
	field: string;
	name: string;
	/** `ambiguous`: several match. `not_found`: none does; `candidates` are those close in spelling. */
	reason: "ambiguous" | "not_found";
	candidates: ChecklistCandidate[];
	/** Slack's list was longer than was read, so a `not_found` is not definite. */
	list_cut: boolean;
}

/** One step of a template, as the model is told it. */
export interface ShownTemplateStep {
	step: number;
	text: string;
	assignee: string;
	due_business_days: number;
	condition: string | null;
}

/** One template, as the model is told it. */
export interface ShownTemplate {
	template_id: number;
	name: string;
	trigger: string;
	channel: string;
	time_zone: string;
	steps: ShownTemplateStep[];
}

/** One running checklist, as `status` lists it. */
export interface ShownRun {
	run_id: number;
	name: string;
	/** Whom it is about; `null` for a scheduled one. */
	about: string | null;
	status: string;
	/** `YYYY-MM-DD` in the checklist's time zone. */
	started_on: string;
	done: number;
	total: number;
}

/** One step of a running checklist, as `status` tells it. */
export interface ShownRunStep {
	step: number;
	text: string;
	assignee: string;
	/** `YYYY-MM-DD` in the checklist's time zone. */
	due_on: string;
	done: boolean;
	/** What completes it without its button; `null` for one completed by hand. */
	condition: string | null;
}

/**
 * What `checklist` returns to the model.
 *
 * - `ask_name`: a name did not lead to one person or channel; nothing was drafted or changed. The model asks in the
 *   thread, writing the candidates' names as text.
 * - `drafted`: a confirmation card was posted; nothing takes effect until an admin presses its button.
 * - `templates`, `runs`, `run`: what was asked about.
 * - `deleted`, `reassigned`, `cancelled`: it was done.
 */
export type ChecklistOutput =
	| { status: "ask_name"; unresolved: UnresolvedChecklistName[] }
	| { status: "drafted"; draft_id: number; reply: string }
	| { status: "templates"; templates: ShownTemplate[]; reply?: string }
	| { status: "runs"; runs: ShownRun[]; reply?: string }
	| { status: "run"; run: ShownRun & { steps: ShownRunStep[] } }
	| { status: "deleted"; template_id: number; reply: string }
	| { status: "reassigned" | "cancelled"; run_id: number; reply: string };

/** What `checklist` reaches. */
export interface ChecklistToolDeps {
	store: ChecklistStore;
	drafts: Pick<ChecklistDraftStore, "create" | "settle">;
	/** Rewrites a checklist's announcement when a step is given to someone else or it is called off. */
	poster: ChecklistPoster;
	/** Posts the confirmation card in the thread. */
	chat: Pick<ChecklistChat, "postInThread">;
	/** Looks up names in Slack (`slackPeopleFor`). */
	people: Pick<
		SlackPeople,
		"findPerson" | "findChannelOnly" | "channelNamesById"
	>;
	/** Reads the display names the cards and the answers show. */
	names: ChecklistNameReader;
	admins: AdminCheck;
}

const MAX_TEXT = 300;
const MAX_NAME = 80;
const MAX_PERSON = 100;
const MAX_ALIASES = 5;
const MAX_LISTED_RUNS = 20;

const PERSON_SCHEMA = {
	type: "object",
	properties: {
		name: {
			type: "string",
			maxLength: MAX_PERSON,
			description: "The person's name as written, or a candidate's id.",
		},
		aliases: {
			type: "array",
			items: { type: "string", maxLength: MAX_PERSON },
			maxItems: MAX_ALIASES,
			description: "Other spellings, e.g. romaji for a Japanese name.",
		},
	},
	additionalProperties: false,
};

/**
 * Builds the conversation tool `checklist`, through which the steps the agent walks people through when something
 * happens are kept and followed: someone joining the workspace or a channel, or a schedule such as a monthly close.
 *
 * - `register` and `revise` turn the request into a template awaiting confirmation and post its confirmation card in
 *   the thread; only an admin's press of the card's button makes it take effect (src/checklists/actions.ts). `revise`
 *   replaces only what is given; `steps` replaces all of them.
 * - `list` gives the templates with their steps; `delete` deletes one, and those it already started go on to their
 *   end.
 * - `status` lists the running checklists, or tells one's steps; `reassign` gives a step to someone else; `cancel`
 *   calls one off.
 *
 * Registering, changing, deleting and calling off are for admins of the agent only (`deps.admins`); giving a step to
 * someone else is for its assignee and the admins. Names are matched with `deps.people`; when one does not lead to
 * exactly one person or public channel, nothing is drafted or changed and the candidates are returned, so that the
 * model asks in the thread. Nothing it returns or throws mentions anyone (`plainText`).
 *
 * A template's language and time zone are the thread's and the requester's when it is registered.
 *
 * @throws {ToolError} From `run`, when the platform is not Slack (final), the caller may not (final), the input is
 *   missing or does not fit, Slack cannot be read (final), or the confirmation card cannot be posted (final).
 * @feature checklist
 */
export function checklistTool(
	deps: ChecklistToolDeps,
): ConversationTool<ChecklistInput, ChecklistOutput> {
	return {
		name: "checklist",
		description: [
			"Keep the checklists the agent walks people through when something happens: someone joining the workspace or a channel, or a schedule such as a monthly close.",
			"register and revise post a confirmation card that only an admin's button makes take effect; nothing starts before that. No operation starts a checklist by hand.",
			"Pass names as the user wrote them, without looking them up. When `status` is `ask_name`, ask in the thread which one is meant, writing the candidates' names as plain text: never write a mention, an @ before a name, or an ID in mention form, so that no one is notified.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"register: a new template awaiting confirmation; revise: change only what the user asks to change; list: the templates; delete: delete a template; status: the running checklists, or one's steps with run_id; reassign: give a step to someone else; cancel: call a running one off.",
				},
				template_id: {
					type: "integer",
					minimum: 1,
					description:
						"For revise and delete: the template, from list. Or give template.",
				},
				template: {
					type: "string",
					maxLength: MAX_NAME,
					description:
						"For revise and delete: the template's name as the user calls it, when template_id is not known.",
				},
				name: {
					type: "string",
					maxLength: MAX_NAME,
					description:
						"For register (required) and revise: the template's name, in the user's language.",
				},
				trigger: {
					type: "object",
					description:
						"For register (required) and revise: what starts it. team_join: someone joins the workspace; member_joined_channel: someone joins `channel`; schedule: the five-field cron rule `cron`, at most hourly, in the user's time zone.",
					properties: {
						kind: { type: "string", enum: [...TRIGGER_KINDS] },
						channel: {
							type: "string",
							description:
								"For member_joined_channel: the public channel, as its name, mention or ID.",
						},
						cron: {
							type: "string",
							description: "For schedule: e.g. `0 9 1 * *`.",
						},
					},
					required: ["kind"],
					additionalProperties: false,
				},
				channel: {
					type: "string",
					description:
						"For register and revise: the public channel the checklist is posted in, as its name, mention or ID. Omit for this thread's channel.",
				},
				steps: {
					type: "array",
					minItems: 1,
					maxItems: MAX_CHECKLIST_ITEMS,
					description:
						"For register (required) and revise (replaces every step): the steps in order.",
					items: {
						type: "object",
						properties: {
							text: { type: "string", maxLength: MAX_TEXT },
							assignee: {
								type: "object",
								description:
									"Who does it: kind joiner for the person who joined (not for schedule), or kind person with their name.",
								properties: {
									kind: { type: "string", enum: ["joiner", "person"] },
									...PERSON_SCHEMA.properties,
								},
								required: ["kind"],
								additionalProperties: false,
							},
							due_business_days: {
								type: "integer",
								minimum: 0,
								maximum: MAX_DUE_BUSINESS_DAYS,
								description:
									"Business days after it starts that the step is due; 0 for the day it starts. Defaults to 0.",
							},
							condition: {
								type: "object",
								description:
									"Only when the step completes on its own: github or google once the assignee links that account, channel once they are in `channel`. Omit for a step completed with its button.",
								properties: {
									kind: { type: "string", enum: [...CONDITION_KINDS] },
									channel: { type: "string" },
								},
								required: ["kind"],
								additionalProperties: false,
							},
						},
						required: ["text", "assignee"],
						additionalProperties: false,
					},
				},
				run_id: {
					type: "integer",
					minimum: 1,
					description:
						"For status (one checklist's steps), reassign and cancel: the running checklist, from status.",
				},
				step: {
					type: "integer",
					minimum: 1,
					description: "For reassign: the step's number, from 1.",
				},
				assignee: {
					...PERSON_SCHEMA,
					description: "For reassign: who does the step from now on.",
					required: ["name"],
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		readOnly: (input) =>
			input.operation === "list" || input.operation === "status",
		async run(input, context) {
			const words = checklistToolWords(context.locale);
			try {
				return plainOutput(await runChecklist(deps, input, context, words));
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

async function runChecklist(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	const operation = OPERATIONS.find((value) => value === input.operation);
	if (operation === undefined) {
		throw new ToolError(
			words.unknownOperation(
				String(JSON.stringify(input.operation)),
				OPERATIONS,
			),
		);
	}
	if (context.user.platform !== "slack") {
		throw new ToolError(words.slackOnly, { final: true });
	}
	switch (operation) {
		case "register":
			return register(deps, input, context, words);
		case "revise":
			return revise(deps, input, context, words);
		case "list":
			return list(deps, context.locale, words);
		case "delete":
			return remove(deps, input, context, words);
		case "status":
			return status(deps, input, context, words);
		case "reassign":
			return reassign(deps, input, context, words);
		case "cancel":
			return cancel(deps, input, context, words);
	}
}

async function register(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	await requireAdmin(deps, context, words);
	const name = requireText(input.name, "name", MAX_NAME, words);
	if (input.trigger === undefined) {
		throw new ToolError(words.required("trigger"));
	}
	if (input.steps === undefined) {
		throw new ToolError(words.required("steps"));
	}
	const unresolved: UnresolvedChecklistName[] = [];
	const channel = input.channel ?? threadChannel(context, words);
	const [trigger, channelId, items] = await Promise.all([
		readTrigger(deps, input.trigger, unresolved, words),
		readChannel(deps, channel, "channel", unresolved, words),
		readSteps(deps, input.steps, unresolved, words),
	]);
	if (channelId === null && input.channel === undefined) {
		throw new ToolError(words.channelNotPublic);
	}
	if (trigger === null || channelId === null || items === null) {
		return { status: "ask_name", unresolved };
	}
	const content: ChecklistTemplateContent = {
		name,
		trigger,
		channelId,
		items,
		locale: context.locale,
		timeZone: context.timeZone,
	};
	await checkContent(deps, content, null, context, words);
	return draftAndPost(deps, null, content, context, words);
}

async function revise(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	await requireAdmin(deps, context, words);
	const template = await pickTemplate(deps, input, context, words);
	if (
		input.name === undefined &&
		input.trigger === undefined &&
		input.channel === undefined &&
		input.steps === undefined
	) {
		throw new ToolError(words.nothingToRevise);
	}
	const unresolved: UnresolvedChecklistName[] = [];
	const [trigger, channelId, items] = await Promise.all([
		input.trigger === undefined
			? template.trigger
			: readTrigger(deps, input.trigger, unresolved, words),
		input.channel === undefined
			? template.channelId
			: readChannel(deps, input.channel, "channel", unresolved, words),
		input.steps === undefined
			? template.items
			: readSteps(deps, input.steps, unresolved, words),
	]);
	if (trigger === null || channelId === null || items === null) {
		return { status: "ask_name", unresolved };
	}
	const content: ChecklistTemplateContent = {
		name:
			input.name === undefined
				? template.name
				: requireText(input.name, "name", MAX_NAME, words),
		trigger,
		channelId,
		items,
		locale: template.locale,
		timeZone: template.timeZone,
	};
	await checkContent(deps, content, template.id, context, words);
	return draftAndPost(
		deps,
		{ templateId: template.id, updatedAt: template.updatedAt },
		content,
		context,
		words,
	);
}

async function list(
	deps: ChecklistToolDeps,
	locale: Locale,
	words: Words,
): Promise<ChecklistOutput> {
	const templates = await deps.store.listTemplates("slack");
	if (templates.length === 0) {
		return { status: "templates", templates: [], reply: words.noTemplates };
	}
	const ids = templates.flatMap((template) =>
		template.items.flatMap((item) =>
			item.assignee.kind === "user" ? [item.assignee.userId] : [],
		),
	);
	const names = await namesOrNone(deps.names, [...new Set(ids)]);
	const channels = await channelNames(
		deps,
		templates.flatMap((template) => [
			template.channelId,
			...template.items.flatMap(conditionChannel),
		]),
	);
	return {
		status: "templates",
		templates: templates.map((template) =>
			shownTemplate(template, names, channels, locale, words),
		),
	};
}

async function remove(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	await requireAdmin(deps, context, words);
	const template = await pickTemplate(deps, input, context, words);
	const outcome = await deleteTemplate(deps, {
		user: context.user,
		id: template.id,
	});
	switch (outcome.kind) {
		case "done":
			return {
				status: "deleted",
				template_id: outcome.template.id,
				reply: words.deleted(outcome.template.name),
			};
		case "not_admin":
			throw new ToolError(words.notAdmin, { final: true });
		case "not_found":
			throw await templateNotFound(deps, String(template.id), words);
	}
}

async function status(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	if (input.run_id === undefined) {
		const runs = await deps.store.activeRuns({
			platform: "slack",
			limit: MAX_LISTED_RUNS,
		});
		if (runs.length === 0) {
			return { status: "runs", runs: [], reply: words.noActiveRuns };
		}
		const withItems = await Promise.all(
			runs.map(async (run) => ({ run, items: await deps.store.items(run.id) })),
		);
		const subjects = runs
			.map((run) => run.subjectId)
			.filter((id): id is string => id !== null);
		const names = await namesOrNone(deps.names, [...new Set(subjects)]);
		return {
			status: "runs",
			runs: withItems.map(({ run, items }) =>
				shownRun(run, items, names, words),
			),
		};
	}
	const run = await requireRun(deps, input.run_id, context, words);
	const items = await deps.store.items(run.id);
	const people = items.map((item) => item.assigneeId);
	if (run.subjectId !== null) {
		people.push(run.subjectId);
	}
	const names = await namesOrNone(deps.names, [...new Set(people)]);
	const channels = await channelNames(deps, items.flatMap(conditionChannel));
	return {
		status: "run",
		run: {
			...shownRun(run, items, names, words),
			steps: items.map((item) => ({
				step: item.position + 1,
				text: item.text,
				assignee: nameOf(names, item.assigneeId),
				due_on: item.dueOn,
				done: item.completedAt !== null,
				condition: shownCondition(item.condition, channels, run.locale),
			})),
		},
	};
}

async function reassign(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	const run = await requireRun(deps, input.run_id, context, words);
	const position = readStep(input.step, words);
	const unresolved: UnresolvedChecklistName[] = [];
	const assigneeId = await readPerson(
		deps,
		input.assignee,
		"assignee",
		unresolved,
		words,
	);
	if (assigneeId === null) {
		return { status: "ask_name", unresolved };
	}
	const outcome = await reassignItem(deps, {
		runId: run.id,
		position,
		assigneeId,
		user: context.user,
	});
	switch (outcome.kind) {
		case "done": {
			const names = await namesOrNone(deps.names, [assigneeId]);
			return {
				status: "reassigned",
				run_id: run.id,
				reply: words.reassigned(outcome.item.text, nameOf(names, assigneeId)),
			};
		}
		case "not_found":
			throw new ToolError(words.stepNotFound(position + 1));
		case "forbidden":
			throw new ToolError(words.reassignForbidden, { final: true });
		case "already_done":
			throw new ToolError(words.alreadyDone, { final: true });
		case "not_active":
			throw new ToolError(words.notActive, { final: true });
	}
}

async function cancel(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	const run = await requireRun(deps, input.run_id, context, words);
	const outcome = await cancelRun(deps, { runId: run.id, user: context.user });
	switch (outcome.kind) {
		case "done":
			return {
				status: "cancelled",
				run_id: run.id,
				reply: words.cancelled(run.name),
			};
		case "not_found":
			throw new ToolError(words.runNotFound(run.id));
		case "not_admin":
			throw new ToolError(words.cancelForbidden, { final: true });
		case "not_active":
			throw new ToolError(words.notActive, { final: true });
	}
}

/**
 * @throws {ToolError} (final) When the caller is not an admin of the agent.
 */
async function requireAdmin(
	deps: Pick<ChecklistToolDeps, "admins">,
	context: ToolContext,
	words: Words,
): Promise<void> {
	if (!(await deps.admins(context.user))) {
		throw new ToolError(words.notAdmin, { final: true });
	}
}

/**
 * Checks that `content` can be registered as it is, and that its name is not another template's, before anything is
 * posted; applying it checks both again, as they may change before the button is pressed.
 *
 * @param exceptId The template being changed, whose own name is not taken.
 * @throws {ToolError} When it does not fit or the name is taken.
 */
async function checkContent(
	deps: ChecklistToolDeps,
	content: ChecklistTemplateContent,
	exceptId: number | null,
	context: ToolContext,
	words: Words,
): Promise<void> {
	try {
		checkTemplate({
			...content,
			platform: "slack",
			createdBy: context.user.userId,
		});
	} catch (error) {
		if (error instanceof ChecklistTemplateError) {
			throw new ToolError(words.invalidTemplate(error.message));
		}
		throw error;
	}
	const key = nameKey(content.name);
	const taken = (await deps.store.listTemplates("slack")).some(
		(template) => template.id !== exceptId && nameKey(template.name) === key,
	);
	if (taken) {
		throw new ToolError(words.nameTaken(content.name));
	}
}

/**
 * Records `content` as a draft awaiting confirmation and posts its confirmation card in the thread.
 *
 * @throws {ToolError} (final) When the card cannot be posted; the draft is then ended as failed.
 */
async function draftAndPost(
	deps: ChecklistToolDeps,
	base: ChecklistDraft["base"],
	content: ChecklistTemplateContent,
	context: ToolContext,
	words: Words,
): Promise<ChecklistOutput> {
	const draft = await deps.drafts.create({
		base,
		content,
		requestedBy: context.user.userId,
		threadId: context.threadId,
	});
	const names = await namesOrNone(deps.names, draftPeople(draft));
	try {
		await postDraftCard(deps.chat, draft, names);
	} catch (error) {
		console.error(
			`could not post the confirmation card of the checklist draft ${draft.id}`,
			error,
		);
		try {
			await deps.drafts.settle({
				id: draft.id,
				by: context.user.userId,
				status: "failed",
				failure: "the confirmation card could not be posted",
			});
		} catch (settleError) {
			console.error(
				`could not end the checklist draft ${draft.id}`,
				settleError,
			);
		}
		throw new ToolError(words.postFailed, { final: true });
	}
	return { status: "drafted", draft_id: draft.id, reply: words.drafted };
}

/**
 * Finds the template a call is about: `template_id`, else the one named `template` (in any case and width).
 *
 * @throws {ToolError} When there is none, with the names there are.
 */
async function pickTemplate(
	deps: ChecklistToolDeps,
	input: ChecklistInput,
	context: ToolContext,
	words: Words,
): Promise<ChecklistTemplate> {
	if (input.template_id !== undefined) {
		const found = await deps.store.findTemplate(input.template_id);
		if (found !== null && found.platform === context.user.platform) {
			return found;
		}
		throw await templateNotFound(deps, String(input.template_id), words);
	}
	const given = requireText(input.template, "template", MAX_NAME, words);
	const key = nameKey(given);
	const templates = await deps.store.listTemplates("slack");
	const found = templates.find((template) => nameKey(template.name) === key);
	if (found === undefined) {
		throw await templateNotFound(deps, given, words);
	}
	return found;
}

async function templateNotFound(
	deps: ChecklistToolDeps,
	given: string,
	words: Words,
): Promise<ToolError> {
	const names = (await deps.store.listTemplates("slack")).map(
		(template) => template.name,
	);
	return new ToolError(words.templateNotFound(given, names));
}

/**
 * @throws {ToolError} When `runId` is not given or is not a checklist of the caller's platform.
 */
async function requireRun(
	deps: ChecklistToolDeps,
	runId: unknown,
	context: ToolContext,
	words: Words,
): Promise<ChecklistRun> {
	if (runId === undefined || runId === null) {
		throw new ToolError(words.runIdRequired);
	}
	if (typeof runId !== "number" || !Number.isSafeInteger(runId)) {
		throw new ToolError(words.runIdRequired);
	}
	const run = await deps.store.findRun(runId);
	if (run === null || run.platform !== context.user.platform) {
		throw new ToolError(words.runNotFound(runId));
	}
	return run;
}

/**
 * Reads the step number the model gave.
 *
 * @returns The step's position, from 0.
 * @throws {ToolError} When it is not a number from 1.
 */
function readStep(value: unknown, words: Words): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
		throw new ToolError(words.stepRequired);
	}
	return value - 1;
}

/**
 * Reads what starts a template; a channel is looked up in Slack.
 *
 * @returns The trigger, or `null` when its channel did not lead to one, which is added to `unresolved`.
 * @throws {ToolError} When it is not one.
 */
async function readTrigger(
	deps: ChecklistToolDeps,
	value: unknown,
	unresolved: UnresolvedChecklistName[],
	words: Words,
): Promise<ChecklistTrigger | null> {
	const object = objectOf(value);
	switch (object?.kind) {
		case "team_join":
			return { kind: "team_join" };
		case "member_joined_channel": {
			const channelId = await readChannel(
				deps,
				object.channel,
				"trigger.channel",
				unresolved,
				words,
			);
			return channelId === null
				? null
				: { kind: "member_joined_channel", channelId };
		}
		case "schedule":
			return {
				kind: "schedule",
				cron: requireText(object.cron, "trigger.cron", MAX_NAME, words),
			};
		default:
			throw new ToolError(words.triggerInvalid);
	}
}

/**
 * Reads the steps the model gave, looking up their people and channels in Slack.
 *
 * @returns The steps, or `null` when a name did not lead to one person or channel, which is added to `unresolved`.
 * @throws {ToolError} When they are not 1 to {@link MAX_CHECKLIST_ITEMS} steps of the shape the schema tells.
 */
async function readSteps(
	deps: ChecklistToolDeps,
	value: unknown,
	unresolved: UnresolvedChecklistName[],
	words: Words,
): Promise<ChecklistItemTemplate[] | null> {
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		value.length > MAX_CHECKLIST_ITEMS
	) {
		throw new ToolError(words.stepsCount(MAX_CHECKLIST_ITEMS));
	}
	const steps = await Promise.all(
		value.map((raw: unknown, index) =>
			readOneStep(deps, raw, index, unresolved, words),
		),
	);
	return steps.some((step) => step === null)
		? null
		: (steps as ChecklistItemTemplate[]);
}

async function readOneStep(
	deps: ChecklistToolDeps,
	raw: unknown,
	index: number,
	unresolved: UnresolvedChecklistName[],
	words: Words,
): Promise<ChecklistItemTemplate | null> {
	const number = index + 1;
	const step = objectOf(raw);
	const assignee = objectOf(step?.assignee);
	if (step === null || assignee === null || typeof step.text !== "string") {
		throw new ToolError(words.stepInvalid(number));
	}
	const text = requireText(step.text, `steps[${index}].text`, MAX_TEXT, words);
	const due = step.due_business_days ?? 0;
	if (
		typeof due !== "number" ||
		!Number.isSafeInteger(due) ||
		due < 0 ||
		due > MAX_DUE_BUSINESS_DAYS
	) {
		throw new ToolError(words.dueInvalid(number, MAX_DUE_BUSINESS_DAYS));
	}
	let who: ChecklistAssignee | null;
	if (assignee.kind === "joiner") {
		who = { kind: "subject" };
	} else if (assignee.kind === "person" || assignee.kind === undefined) {
		const userId = await readPerson(
			deps,
			assignee,
			`steps[${index}].assignee`,
			unresolved,
			words,
		);
		who = userId === null ? null : { kind: "user", userId };
	} else {
		throw new ToolError(words.stepInvalid(number));
	}
	const condition = await readCondition(
		deps,
		step.condition,
		index,
		unresolved,
		words,
	);
	if (who === null || condition === undefined) {
		return null;
	}
	return { text, assignee: who, dueBusinessDays: due, condition };
}

/**
 * @returns The condition, `null` for none, or `undefined` when its channel did not lead to one.
 */
async function readCondition(
	deps: ChecklistToolDeps,
	value: unknown,
	index: number,
	unresolved: UnresolvedChecklistName[],
	words: Words,
): Promise<ChecklistCondition | null | undefined> {
	if (value === undefined || value === null) {
		return null;
	}
	const object = objectOf(value);
	switch (object?.kind) {
		case "github":
			return { kind: "github" };
		case "google":
			return { kind: "google" };
		case "channel": {
			const channelId = await readChannel(
				deps,
				object.channel,
				`steps[${index}].condition.channel`,
				unresolved,
				words,
			);
			return channelId === null ? undefined : { kind: "channel", channelId };
		}
		default:
			throw new ToolError(words.conditionInvalid(index + 1));
	}
}

/**
 * Looks up a person in Slack.
 *
 * @param field Where the name was given, for the model.
 * @returns Their user ID, or `null` when the name did not lead to one, which is added to `unresolved`.
 * @throws {ToolError} When no name is given, or Slack's list cannot be read (final).
 */
async function readPerson(
	deps: Pick<ChecklistToolDeps, "people">,
	value: unknown,
	field: string,
	unresolved: UnresolvedChecklistName[],
	words: Words,
): Promise<string | null> {
	const object = objectOf(value);
	const name = requireText(object?.name, field, MAX_PERSON, words);
	const given =
		object !== null && Array.isArray(object.aliases) ? object.aliases : [];
	const aliases = given
		.filter((alias): alias is string => typeof alias === "string")
		.map((alias) => alias.trim())
		.filter((alias) => alias !== "" && alias.length <= MAX_PERSON)
		.slice(0, MAX_ALIASES);
	const lookup = await deps.people.findPerson({ name, aliases });
	switch (lookup.status) {
		case "found":
			return lookup.found.userId;
		case "candidates":
			unresolved.push({
				field,
				name,
				reason: "ambiguous",
				candidates: lookup.candidates.map(personCandidate),
				list_cut: lookup.truncated,
			});
			return null;
		case "not_found":
			unresolved.push({
				field,
				name,
				reason: "not_found",
				candidates: lookup.near.map(personCandidate),
				list_cut: lookup.truncated,
			});
			return null;
		case "unreadable":
			throw unreadable(lookup.reason, words);
	}
}

/**
 * Looks up a public channel in Slack by its name, mention or ID.
 *
 * @param field Where the channel was given, for the model.
 * @returns Its ID, or `null` when the name did not lead to one, which is added to `unresolved`.
 * @throws {ToolError} When no channel is given, or Slack's list cannot be read (final).
 */
async function readChannel(
	deps: Pick<ChecklistToolDeps, "people">,
	value: unknown,
	field: string,
	unresolved: UnresolvedChecklistName[],
	words: Words,
): Promise<string | null> {
	const name = requireText(value, field, MAX_PERSON, words).replace(/^#/, "");
	const lookup = await deps.people.findChannelOnly({ name });
	switch (lookup.status) {
		case "found":
			return lookup.found.channelId;
		case "candidates":
			unresolved.push({
				field,
				name,
				reason: "ambiguous",
				candidates: lookup.candidates.map(channelCandidate),
				list_cut: lookup.truncated,
			});
			return null;
		case "not_found":
			unresolved.push({
				field,
				name,
				reason: "not_found",
				candidates: lookup.near.map(channelCandidate),
				list_cut: lookup.truncated,
			});
			return null;
		case "unreadable":
			throw unreadable(lookup.reason, words);
	}
}

/**
 * @throws {ToolError} (final) When the thread's channel is not known.
 */
function threadChannel(context: ToolContext, words: Words): string {
	const { threadId } = context;
	const parsed = platformOfThread(threadId)?.parseThreadId(threadId);
	const channelId = parsed?.channel.channelId;
	if (channelId === undefined) {
		throw new ToolError(words.channelOfThreadUnknown, { final: true });
	}
	return channelId;
}

/** The channel a step's condition waits on, if any. */
function conditionChannel(item: {
	condition: ChecklistCondition | null;
}): string[] {
	return item.condition?.kind === "channel" ? [item.condition.channelId] : [];
}

/** Reads the names of `channelIds` from Slack's public channels; one that cannot be read is shown by its ID. */
async function channelNames(
	deps: Pick<ChecklistToolDeps, "people">,
	channelIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
	const names = new Map<string, string>();
	if (channelIds.length === 0) {
		return names;
	}
	try {
		for (const [id, name] of await deps.people.channelNamesById(channelIds)) {
			names.set(id, `#${name}`);
		}
	} catch (error) {
		console.error("could not read the channel names", error);
	}
	return names;
}

function shownTemplate(
	template: ChecklistTemplate,
	names: ReadonlyMap<string, string>,
	channels: ReadonlyMap<string, string>,
	locale: Locale,
	words: Words,
): ShownTemplate {
	return {
		template_id: template.id,
		name: template.name,
		trigger: triggerText(template.trigger, locale),
		channel: channels.get(template.channelId) ?? template.channelId,
		time_zone: template.timeZone,
		steps: template.items.map((item, index) => ({
			step: index + 1,
			text: item.text,
			assignee:
				item.assignee.kind === "subject"
					? words.subject
					: nameOf(names, item.assignee.userId),
			due_business_days: item.dueBusinessDays,
			condition: shownCondition(item.condition, channels, locale),
		})),
	};
}

function shownRun(
	run: ChecklistRun,
	items: readonly ChecklistRunItem[],
	names: ReadonlyMap<string, string>,
	words: Words,
): ShownRun {
	return {
		run_id: run.id,
		name: run.name,
		about: run.subjectId === null ? null : nameOf(names, run.subjectId),
		status: words.statuses[run.status],
		started_on: formatDay(run.startedAt, run.timeZone),
		done: items.filter((item) => item.completedAt !== null).length,
		total: items.length,
	};
}

function shownCondition(
	condition: ChecklistCondition | null,
	channels: ReadonlyMap<string, string>,
	locale: Locale,
): string | null {
	if (condition === null) {
		return null;
	}
	if (condition.kind !== "channel") {
		return conditionText(condition, locale)[0] ?? null;
	}
	const channelId = nameOf(channels, condition.channelId);
	return conditionText({ kind: "channel", channelId }, locale)[0] ?? null;
}

function nameOf(names: ReadonlyMap<string, string>, id: string): string {
	return names.get(id) ?? id;
}

function personCandidate(person: SlackPerson): ChecklistCandidate {
	const parts = [person.displayName, person.username, person.title].filter(
		(part): part is string => part !== null && part !== "",
	);
	return {
		kind: "person",
		id: person.userId,
		name: person.realName ?? person.displayName ?? person.username,
		note: parts.length === 0 ? null : [...new Set(parts)].join(" / "),
	};
}

function channelCandidate(channel: SlackChannel): ChecklistCandidate {
	return {
		kind: "channel",
		id: channel.channelId,
		name: channel.name,
		note: channel.purpose,
	};
}

function unreadable(reason: UnreadableReason, words: Words): ToolError {
	const why =
		reason.kind === "missing_scope" ? `missing ${reason.scope}` : reason.kind;
	return new ToolError(words.slackUnreadable(why), { final: true });
}

function requireText(
	value: unknown,
	field: string,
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

/** How template names are told apart: without regard to case or width, as D1 keeps them unique by case. */
function nameKey(name: string): string {
	return name.normalize("NFKC").trim().toLowerCase();
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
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

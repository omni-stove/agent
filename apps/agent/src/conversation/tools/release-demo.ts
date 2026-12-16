import type { Locale } from "../../i18n/locale";
import { isDraftId } from "../../release-demos/card";
import {
	createReleaseDemo,
	discardReleaseDemo,
	publishReleaseDemo,
	type ReleaseDemoAnswerOutcome,
	type ReleaseDemoDeskDeps,
	remakeReleaseDemo,
} from "../../release-demos/desk";
import { releaseDemoWords } from "../../release-demos/messages";
import type {
	ReleaseDemoRecord,
	ReleaseDemoStatus,
	ReleaseDemoStore,
} from "../../release-demos/store";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { releaseDemoToolWords } from "./release-demo-messages";

/** What `release_demo` does to the channel's repo's demo videos. */
export type ReleaseDemoOperation =
	| "list"
	| "create"
	| "publish"
	| "remake"
	| "discard";

const OPERATIONS: readonly ReleaseDemoOperation[] = [
	"list",
	"create",
	"publish",
	"remake",
	"discard",
];

/** How many drafts `list` returns, newest first. */
export const LISTED_RELEASE_DEMOS = 10;

/** The most characters of `remake`'s instructions, which go to release-demo.yml as a `workflow_dispatch` input. */
export const MAX_REMAKE_INSTRUCTIONS_LENGTH = 2000;

/**
 * The input of `release_demo`, as the model sends it. Which fields are read depends on `operation`: `create` reads
 * `base` and `head`; `publish` and `discard` read `draft_id`; `remake` reads `draft_id` and `instructions`; `list`
 * reads nothing. An omitted `draft_id` means the draft whose card's thread the turn is in.
 */
export interface ReleaseDemoInput {
	operation: ReleaseDemoOperation;
	draft_id?: string;
	instructions?: string;
	/** The commit SHA or tag the range starts after; empty or omitted for the release before `head`. */
	base?: string;
	/** The commit SHA or tag the range ends at; empty or omitted for the latest release. */
	head?: string;
}

/** One draft as `list` shows it to the model. */
export interface ListedReleaseDemo {
	draft_id: string;
	product: string;
	version: string;
	status: ReleaseDemoStatus;
	headline: string;
	scenes: string[];
	/** The draft's video, or the public one once published. */
	video_url: string;
	/** The draft this one remade. */
	previous_draft_id: string | null;
	decided_by: string | null;
	/** When it was posted, as an ISO 8601 date-time (UTC). */
	drafted_at: string;
}

/** What `release_demo` returns to the model: the drafts for `list`, else the line to post. */
export type ReleaseDemoOutput =
	| { repo: RepoName; demos: ListedReleaseDemo[] }
	| { reply: string };

/** What {@link releaseDemoTool} needs. */
export interface ReleaseDemoToolDeps {
	store: ReleaseDemoStore;
	github: Pick<GitHubOperations, "dispatchWorkflow">;
	users: UserRegistry;
	/** The repo the channel is bound to; only its demos are reached. */
	repo: RepoName;
}

// A tag or a SHA: workflow_dispatch passes it to git as is, so anything that reads as an option or a range is kept out.
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/**
 * Builds the conversation tool `release_demo`, with which a registered user handles the demo videos release-demo.yml
 * makes of the channel's repo's releases:
 *
 * - `list` returns its drafts, newest first, with their status and scenes.
 * - `create` dispatches release-demo.yml for a range (by default the latest release), whose draft comes back as a
 *   card to the channel ({@link createReleaseDemo}).
 * - `publish` and `discard` do what 「公開する」 and 「出さない」 on the card do ({@link publishReleaseDemo},
 *   {@link discardReleaseDemo}).
 * - `remake` dispatches release-demo.yml again with what to change ({@link remakeReleaseDemo}); the new draft comes
 *   back in the card's thread and the old one is deleted.
 *
 * Every operation reads or writes the repo, so a caller without a GitHub link is refused. Register it in the turn's
 * `ToolRegistry` for a channel bound to a repo.
 *
 * @throws {ToolError} From `run`, when the input cannot be read for its operation (the model can fix it), or the
 *   caller is not registered, the draft is already answered, or the dispatch failed (final).
 * @feature release_demo
 */
export function releaseDemoTool(
	deps: ReleaseDemoToolDeps,
): ConversationTool<ReleaseDemoInput, ReleaseDemoOutput> {
	return {
		name: "release_demo",
		description: [
			"Handle the demo videos made of the channel's repository's releases.",
			"list returns the drafts with their draft_id, version, status and scenes.",
			"create makes a new one for a range: leave base and head out for the latest release, or pass commit SHAs or tags.",
			"publish puts a drafted one at its public URL; discard deletes it.",
			"remake makes it again with instructions: what to change, as the user said it.",
			"Leave draft_id out for the draft whose card's thread this is (<thread_state> release_demo).",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"list: the drafts; create: make one; publish: publish a draft; remake: make a draft again with instructions; discard: delete a draft.",
				},
				draft_id: {
					type: "string",
					description:
						"For publish, remake and discard: the draft_id from list. Omit it for the draft of this card's thread.",
				},
				instructions: {
					type: "string",
					description: `For remake: what to change, at most ${MAX_REMAKE_INSTRUCTIONS_LENGTH} characters.`,
				},
				base: {
					type: "string",
					description:
						"For create: the commit SHA or tag the range starts after. Omit for the release before head.",
				},
				head: {
					type: "string",
					description:
						"For create: the commit SHA or tag the range ends at. Omit for the latest release.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const operation = OPERATIONS.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					releaseDemoToolWords(locale).operationInvalid(
						String(JSON.stringify(input.operation)),
					),
				);
			}
			const actor = await checkRegistered(deps.users, context.user, locale);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			switch (operation) {
				case "list":
					return listDemos(deps);
				case "create":
					return create(deps, input, locale);
				case "publish":
				case "discard":
				case "remake":
					return answer(deps, operation, input, context);
			}
		},
	};
}

async function listDemos(
	deps: ReleaseDemoToolDeps,
): Promise<ReleaseDemoOutput> {
	const demos = await deps.store.listForRepo(deps.repo, LISTED_RELEASE_DEMOS);
	return {
		repo: deps.repo,
		demos: demos.map(
			(demo): ListedReleaseDemo => ({
				draft_id: demo.draftId,
				product: demo.product,
				version: demo.version,
				status: demo.status,
				headline: demo.script.headline,
				scenes: demo.script.scenes.map((scene) => scene.title),
				video_url: demo.publishedUrls?.video ?? demo.urls.video,
				previous_draft_id: demo.previousDraftId,
				decided_by: demo.decidedBy,
				drafted_at: new Date(demo.createdAt).toISOString(),
			}),
		),
	};
}

async function create(
	deps: ReleaseDemoToolDeps,
	input: ReleaseDemoInput,
	locale: Locale,
): Promise<ReleaseDemoOutput> {
	const words = releaseDemoToolWords(locale);
	const base = ref("base", input.base, locale);
	const head = ref("head", input.head, locale);
	const outcome = await createReleaseDemo(
		deps.github,
		{ repo: deps.repo, base, head },
		locale,
	);
	if (outcome.kind === "failed") {
		throw new ToolError(outcome.reason, { final: true });
	}
	return { reply: words.created(deps.repo) };
}

async function answer(
	deps: ReleaseDemoToolDeps,
	operation: "publish" | "discard" | "remake",
	input: ReleaseDemoInput,
	context: ToolContext,
): Promise<ReleaseDemoOutput> {
	const { locale } = context;
	const words = releaseDemoToolWords(locale);
	const instructions =
		operation === "remake"
			? requireInstructions(input.instructions, locale)
			: "";
	const demo = await draftOf(deps, input.draft_id, context);
	const desk: ReleaseDemoDeskDeps = {
		store: deps.store,
		github: deps.github,
		users: deps.users,
	};
	const who = { draftId: demo.draftId, user: context.user };
	const outcome: ReleaseDemoAnswerOutcome =
		operation === "publish"
			? await publishReleaseDemo(desk, who, locale)
			: operation === "discard"
				? await discardReleaseDemo(desk, who, locale)
				: await remakeReleaseDemo(desk, { ...who, instructions }, locale);
	switch (outcome.kind) {
		case "answered": {
			const version = outcome.demo.version;
			return {
				reply:
					operation === "publish"
						? words.publishing(version)
						: operation === "discard"
							? words.discarding(version)
							: words.remaking(version),
			};
		}
		case "refused":
		case "failed":
			throw new ToolError(outcome.reason, { final: true });
		case "closed":
			if (outcome.demo.status === "drafted") {
				throw new ToolError(words.changedMeanwhile);
			}
			throw new ToolError(
				releaseDemoWords(locale).closed[outcome.demo.status],
				{ final: true },
			);
	}
}

/**
 * Returns the draft `draftId` names, or the one whose card's thread the turn is in when it is omitted, if it is of
 * the channel's repo.
 *
 * @throws {ToolError} If no such draft is the repo's (the model can fix the id).
 */
async function draftOf(
	deps: ReleaseDemoToolDeps,
	draftId: unknown,
	context: ToolContext,
): Promise<ReleaseDemoRecord> {
	const words = releaseDemoToolWords(context.locale);
	if (draftId !== undefined && draftId !== "") {
		if (typeof draftId !== "string" || !isDraftId(draftId)) {
			throw new ToolError(words.draftInvalid(String(JSON.stringify(draftId))));
		}
	}
	const demo =
		typeof draftId === "string" && draftId !== ""
			? await deps.store.find(draftId)
			: await deps.store.findByThread(context.threadId);
	if (demo === null || demo.repo.toLowerCase() !== deps.repo.toLowerCase()) {
		throw new ToolError(
			typeof draftId === "string" && draftId !== ""
				? words.notFound(deps.repo, draftId)
				: words.draftMissing,
		);
	}
	return demo;
}

function requireInstructions(value: unknown, locale: Locale): string {
	const words = releaseDemoToolWords(locale);
	const instructions = typeof value === "string" ? value.trim() : "";
	if (instructions === "") {
		throw new ToolError(words.instructionsMissing);
	}
	if (instructions.length > MAX_REMAKE_INSTRUCTIONS_LENGTH) {
		throw new ToolError(
			words.instructionsTooLong(MAX_REMAKE_INSTRUCTIONS_LENGTH),
		);
	}
	return instructions;
}

function ref(field: "base" | "head", value: unknown, locale: Locale): string {
	if (value === undefined || value === "") {
		return "";
	}
	if (typeof value !== "string" || !REF.test(value) || value.includes("..")) {
		throw new ToolError(
			releaseDemoToolWords(locale).refInvalid(
				field,
				String(JSON.stringify(value)),
			),
		);
	}
	return value;
}

import { prepareLogin, removeLogin } from "../../preview/login-desk";
import { previewLoginWords } from "../../preview/login-messages";
import type { PreviewLoginStore } from "../../preview/logins";
import type {
	ConversationTool,
	PreviewLoginPost,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import type { AdminCheck } from "../../users/admins";
import { refusalError, ToolError } from "../errors";

/** What `preview_login` does with a repo's preview sign-in. */
export type PreviewLoginOperation = "set" | "remove";

const OPERATIONS: readonly PreviewLoginOperation[] = ["set", "remove"];

/**
 * The input of `preview_login`, as the model sends it. `login_path`, `fields`, `submit` and `host` are read by `set`
 * alone; one it lacks is taken as empty, which `prepareLogin` refuses.
 */
export interface PreviewLoginInput {
	operation: PreviewLoginOperation;
	repo?: string;
	login_path?: string;
	fields?: string[];
	submit?: string;
	host?: string;
}

/** What `preview_login` returns for `set`: the model sees all but `posts`, which go to the thread as the card. */
export interface SetPreviewLoginOutput {
	/** The line to post to the thread. */
	reply: string;
	posts: [PreviewLoginPost];
}

/** What `preview_login` returns for `remove`. */
export interface RemovePreviewLoginOutput {
	/** The line to post to the thread. */
	reply: string;
}

/** What `preview_login` reaches; `repo` is the channel's bound repo, used when the input names none. */
export interface PreviewLoginToolDeps {
	users: UserRegistry;
	admins: AdminCheck;
	store: PreviewLoginStore;
	repo: RepoName | null;
}

/**
 * Builds the conversation tool `preview_login`, which changes how a repo's previews are signed in to before the
 * screenshots:
 *
 * - `set` says the host it may be typed into, the sign-in page's path and the selectors of its fields and submit
 *   button (see `prepareLogin`). It posts a card whose button opens a modal for the values, so that no password is
 *   written in the thread.
 * - `remove` removes the repo's sign-in, so that its previews are shot signed out again (see `removeLogin`).
 *
 * Only a registered admin of the agent may do either. Without `repo` it acts on the repo the channel is bound to. A
 * refused call fails with a reason to post to the thread.
 *
 * @throws {ToolError} From `run`, when `operation` is neither `set` nor `remove`, with a reason that lists both, so
 *   that the model calls again (not final).
 * @feature preview_login
 */
export function previewLoginTool(
	deps: PreviewLoginToolDeps,
): ConversationTool<
	PreviewLoginInput,
	SetPreviewLoginOutput | RemovePreviewLoginOutput
> {
	return {
		name: "preview_login",
		description: [
			"Set how a repo's preview deployments are signed in to before their screenshots (set): the host the",
			"sign-in may be typed into, the sign-in page's path and the CSS selectors of its fields and submit button;",
			"previews on another host are shot signed out. Never ask for or accept the values (e.g.",
			"passwords) in the thread: the card this posts has a button that opens a form for them. Or remove a repo's",
			"preview sign-in, so that its previews are shot signed out (remove).",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
				},
				repo: {
					type: "string",
					description:
						"The repository as owner/name; leave it out for the one this channel is bound to.",
				},
				login_path: {
					type: "string",
					description:
						"Required for set: the sign-in page's path on the preview, e.g. /login.",
				},
				fields: {
					type: "array",
					items: { type: "string" },
					description:
						"Required for set: the CSS selectors of the fields to fill in, e.g. #email and #password.",
				},
				submit: {
					type: "string",
					description:
						"Required for set: the CSS selector of the submit button.",
				},
				host: {
					type: "string",
					description: [
						"Required for set: the previews' host the values may be typed into, without https:// or a path.",
						"Either the host itself (pr-1.example.com) or *. and a suffix for every host under it",
						"(*.example.pages.dev). Ask the user for it if they did not say it.",
					].join(" "),
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "set":
					return prepare(deps, input, context);
				case "remove":
					return remove(deps, input, context);
				default:
					throw new ToolError(
						previewLoginWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

async function prepare(
	deps: PreviewLoginToolDeps,
	input: PreviewLoginInput,
	context: ToolContext,
): Promise<SetPreviewLoginOutput> {
	const outcome = await prepareLogin(
		deps,
		{
			actor: context.user,
			repo: input.repo ?? null,
			fallbackRepo: deps.repo,
			loginPath: typeof input.login_path === "string" ? input.login_path : "",
			selectors: Array.isArray(input.fields)
				? input.fields.filter((each) => typeof each === "string")
				: [],
			submit: typeof input.submit === "string" ? input.submit : "",
			host: typeof input.host === "string" ? input.host : "",
		},
		context.locale,
	);
	if (!outcome.ok) {
		throw refusalError(outcome);
	}
	return {
		reply: previewLoginWords(context.locale).prepared(outcome.draft.repo),
		posts: [{ kind: "preview_login", draft: outcome.draft }],
	};
}

async function remove(
	deps: PreviewLoginToolDeps,
	input: PreviewLoginInput,
	context: ToolContext,
): Promise<RemovePreviewLoginOutput> {
	const outcome = await removeLogin(
		deps,
		{
			actor: context.user,
			repo: input.repo ?? null,
			fallbackRepo: deps.repo,
		},
		context.locale,
	);
	if (!outcome.ok) {
		throw refusalError(outcome);
	}
	return { reply: previewLoginWords(context.locale).removed(outcome.repo) };
}

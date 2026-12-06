import { prepareLogin, removeLogin } from "../../preview/login-desk";
import { previewLoginWords } from "../../preview/login-messages";
import type { PreviewLoginStore } from "../../preview/logins";
import type {
	ConversationTool,
	PreviewLoginPost,
	RepoName,
	UserRegistry,
} from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";

/** The input of `set_preview_login`, as the model sends it. */
export interface SetPreviewLoginInput {
	repo?: string;
	login_path: string;
	fields: string[];
	submit: string;
}

/** What `set_preview_login` returns: the model sees all but `posts`, which go to the thread as the card. */
export interface SetPreviewLoginOutput {
	/** The line to post to the thread. */
	reply: string;
	posts: [PreviewLoginPost];
}

/** The input of `remove_preview_login`, as the model sends it. */
export interface RemovePreviewLoginInput {
	repo?: string;
}

/** What the sign-in tools reach; `repo` is the channel's bound repo, used when the input names none. */
export interface PreviewLoginToolDeps {
	users: UserRegistry;
	admins: AdminCheck;
	store: PreviewLoginStore;
	repo: RepoName | null;
}

/**
 * Builds the conversation tool `set_preview_login`, with which an admin says how a repo's previews are signed in
 * to before the screenshots (see `prepareLogin`). It posts a card whose button opens a modal for the values, so
 * that no password is written in the thread. A refused call fails with a reason to post to the thread.
 */
export function setPreviewLoginTool(
	deps: PreviewLoginToolDeps,
): ConversationTool<SetPreviewLoginInput, SetPreviewLoginOutput> {
	return {
		name: "set_preview_login",
		description: [
			"Set how a repo's preview deployments are signed in to before their screenshots: the sign-in page's path and",
			"the CSS selectors of its fields and submit button. Never ask for or accept the values (e.g. passwords) in",
			"the thread: the card this posts has a button that opens a form for them.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: "string",
					description:
						"The repository as owner/name; leave it out for the one this channel is bound to.",
				},
				login_path: {
					type: "string",
					description: "The sign-in page's path on the preview, e.g. /login.",
				},
				fields: {
					type: "array",
					items: { type: "string" },
					description:
						"The CSS selectors of the fields to fill in, e.g. #email and #password.",
				},
				submit: {
					type: "string",
					description: "The CSS selector of the submit button.",
				},
			},
			required: ["login_path", "fields", "submit"],
			additionalProperties: false,
		},
		async run(input, context) {
			const outcome = await prepareLogin(
				deps,
				{
					actor: context.user,
					repo: input.repo ?? null,
					fallbackRepo: deps.repo,
					loginPath:
						typeof input.login_path === "string" ? input.login_path : "",
					selectors: Array.isArray(input.fields)
						? input.fields.filter((each) => typeof each === "string")
						: [],
					submit: typeof input.submit === "string" ? input.submit : "",
				},
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				reply: previewLoginWords(context.locale).prepared(outcome.draft.repo),
				posts: [{ kind: "preview_login", draft: outcome.draft }],
			};
		},
	};
}

/**
 * Builds the conversation tool `remove_preview_login`, with which an admin removes a repo's sign-in, so that its
 * previews are shot signed out again (see `removeLogin`). A refused call fails with a reason to post to the thread.
 */
export function removePreviewLoginTool(
	deps: PreviewLoginToolDeps,
): ConversationTool<RemovePreviewLoginInput, { reply: string }> {
	return {
		name: "remove_preview_login",
		description:
			"Remove a repo's preview sign-in, so that its previews are shot signed out.",
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: "string",
					description:
						"The repository as owner/name; leave it out for the one this channel is bound to.",
				},
			},
			additionalProperties: false,
		},
		async run(input, context) {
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
				throw new ToolError(outcome.reason);
			}
			return { reply: previewLoginWords(context.locale).removed(outcome.repo) };
		},
	};
}

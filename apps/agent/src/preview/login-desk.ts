import { parseRepoName } from "../channels/resolver";
import type { Locale } from "../i18n/locale";
import type { ChatUser, RepoName, UserRegistry } from "../types";
import { checkAdmin, invalidInput, type Outcome } from "../users/access";
import type { AdminCheck } from "../users/admins";
import { previewLoginWords } from "./login-messages";
import {
	isLoginPath,
	type PreviewLoginDraft,
	type PreviewLoginStore,
	parseLoginHost,
} from "./logins";

/** The most fields a sign-in fills in: a Discord modal takes five components, one per field. */
export const MAX_LOGIN_FIELDS = 5;

/** What the sign-in operations reach. */
export interface PreviewLoginDeps {
	users: UserRegistry;
	admins: AdminCheck;
	store: PreviewLoginStore;
}

/**
 * Keeps a draft of `repo`'s sign-in, whose values are then typed into a modal (`preview_login`'s `set`), for
 * `input.actor`, who must be a registered admin of the agent (`checkAdmin`), as the sign-in is used for every
 * preview of the repo.
 *
 * @param input `repo` as typed (`owner/name` or its github.com URL), or `null` for none; `fallbackRepo` is the
 *   channel's repo, used when `repo` is `null`; `host` is the preview's host the sign-in may be typed into
 *   (`parseLoginHost`).
 * @param locale The language of the reason.
 * @returns The draft, or a reason: the actor is not a registered admin, `PREVIEW_LOGIN_KEY` is unset, the repo
 *   cannot be told or read, the path is not on the preview, the selectors are not one to
 *   {@link MAX_LOGIN_FIELDS} distinct non-empty ones, `submit` is empty, or `host` is not a host.
 * @feature preview_login
 */
export async function prepareLogin(
	deps: PreviewLoginDeps,
	input: {
		actor: ChatUser;
		repo: string | null;
		fallbackRepo: RepoName | null;
		loginPath: string;
		selectors: readonly string[];
		submit: string;
		host: string;
	},
	locale: Locale,
): Promise<Outcome<{ draft: PreviewLoginDraft }>> {
	const words = previewLoginWords(locale);
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	if (!deps.store.ready) {
		return { ok: false, reason: words.noKey };
	}
	const repo =
		input.repo === null ? input.fallbackRepo : parseRepoName(input.repo);
	if (repo === null) {
		return invalidInput(
			input.repo === null ? words.noRepo : words.invalidRepo(input.repo),
		);
	}
	const loginPath = input.loginPath.trim();
	if (!isLoginPath(loginPath)) {
		return invalidInput(words.invalidLoginPath(input.loginPath));
	}
	const selectors = input.selectors.map((selector) => selector.trim());
	if (selectors.length === 0 || selectors.length > MAX_LOGIN_FIELDS) {
		return invalidInput(words.noFields(MAX_LOGIN_FIELDS));
	}
	if (selectors.includes("")) {
		return invalidInput(words.blankSelector);
	}
	if (new Set(selectors).size !== selectors.length) {
		return invalidInput(words.duplicateSelectors);
	}
	const submit = input.submit.trim();
	if (submit === "") {
		return invalidInput(words.noSubmit);
	}
	const host = parseLoginHost(input.host);
	if (host === null) {
		return invalidInput(words.invalidHost(input.host));
	}
	const draft = { repo, loginPath, submit, selectors, host };
	const id = await deps.store.createDraft(draft);
	return { ok: true, draft: { id, ...draft } };
}

/**
 * Reads the draft whose modal `input.actor` asks to open, who must be a registered admin of the agent.
 *
 * @returns The draft, or a reason: the actor is not a registered admin, or the draft is gone (saved or expired).
 */
export async function openLogin(
	deps: PreviewLoginDeps,
	input: { actor: ChatUser; draftId: string },
	locale: Locale,
): Promise<Outcome<{ draft: PreviewLoginDraft }>> {
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const draft = await deps.store.draft(input.draftId);
	return draft === null
		? { ok: false, reason: previewLoginWords(locale).draftGone }
		: { ok: true, draft };
}

/**
 * Saves the draft's sign-in with the values typed into its modal, in place of the repo's, and drops the draft, for
 * `input.actor`, who must be a registered admin of the agent.
 *
 * @param input `values` are those of the draft's selectors, in their order.
 * @returns The repo, or a reason: the actor is not a registered admin, the draft is gone, or a value is missing.
 * @feature preview_login
 */
export async function submitLogin(
	deps: PreviewLoginDeps,
	input: { actor: ChatUser; draftId: string; values: readonly string[] },
	locale: Locale,
): Promise<Outcome<{ repo: RepoName }>> {
	const words = previewLoginWords(locale);
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const draft = await deps.store.draft(input.draftId);
	if (draft === null) {
		return { ok: false, reason: words.draftGone };
	}
	if (
		input.values.length !== draft.selectors.length ||
		input.values.some((value) => value === "")
	) {
		return { ok: false, reason: words.missingValues };
	}
	await deps.store.save(
		draft.repo,
		{
			loginPath: draft.loginPath,
			submit: draft.submit,
			host: draft.host,
			fields: Object.fromEntries(
				draft.selectors.map((selector, index) => [
					selector,
					input.values[index] as string,
				]),
			),
		},
		actor.user.githubLogin,
	);
	await deps.store.dropDraft(draft.id);
	return { ok: true, repo: draft.repo };
}

/**
 * Removes `repo`'s sign-in, so that its previews are shot signed out again, for `input.actor`, who must be a
 * registered admin of the agent. `preview_login` calls it for `remove`.
 *
 * @returns The repo, or a reason: the actor is not a registered admin, the repo cannot be told or read, or it has
 *   no sign-in.
 */
export async function removeLogin(
	deps: PreviewLoginDeps,
	input: {
		actor: ChatUser;
		repo: string | null;
		fallbackRepo: RepoName | null;
	},
	locale: Locale,
): Promise<Outcome<{ repo: RepoName }>> {
	const words = previewLoginWords(locale);
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const repo =
		input.repo === null ? input.fallbackRepo : parseRepoName(input.repo);
	if (repo === null) {
		return invalidInput(
			input.repo === null ? words.noRepo : words.invalidRepo(input.repo),
		);
	}
	return (await deps.store.remove(repo))
		? { ok: true, repo }
		: { ok: false, reason: words.nothingToRemove(repo) };
}

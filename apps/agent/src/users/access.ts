import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ChatUser, RegisteredUser, UserRegistry } from "../types";
import type { AdminCheck, AdminRoster } from "./admins";
import { userWords } from "./messages";
import { isPlatformId, parseGitHubLogin } from "./registry";

/**
 * The result of an operation that may be refused for a reason the user can act on. `reason` is a sentence, in the
 * language the operation was given, to post to the thread as is.
 */
export type Outcome<T> = ({ ok: true } & T) | Refusal;

/**
 * A refused {@link Outcome}. `input` is `true` when the reason is how the input is written (a value that cannot
 * be read, nothing named), so that the same operation with the input written again may go through; without it,
 * any input is refused the same way (no permission, no registration, nothing to act on).
 */
export interface Refusal {
	ok: false;
	reason: string;
	input?: true;
}

/**
 * Builds the {@link Refusal} of an input that is not written as it should be.
 *
 * @example
 *   if (githubLogin === null) return invalidInput(words.invalidLogin(input.githubLogin));
 */
export function invalidInput(reason: string): Refusal {
	return { ok: false, reason, input: true };
}

/**
 * The reason, in Japanese, given to a user who has not registered a GitHub login, for an operation that needs one;
 * it tells them that the operation needs the GitHub link and how to make it.
 */
export const NOT_REGISTERED_REASON = userWords(DEFAULT_LOCALE).notRegistered;

/**
 * Checks that `user` has registered a GitHub login (their GitHub link), before a tool or card action that acts on
 * the repository, its requests or the registrations does anything for them. Whether they may use the agent at all
 * is decided by their membership, checked on receipt.
 *
 * @param locale The language of the reason.
 * @returns Their registration, or the reason of {@link NOT_REGISTERED_REASON} in `locale`.
 */
export async function checkRegistered(
	users: UserRegistry,
	user: ChatUser,
	locale: Locale,
): Promise<Outcome<{ user: RegisteredUser }>> {
	const registered = await users.find(user);
	return registered === null
		? { ok: false, reason: userWords(locale).notRegistered }
		: { ok: true, user: registered };
}

/**
 * Checks that `user` is registered and an admin of the agent, before an operation that changes what everyone
 * shares: the channels' bindings and other people's registrations. `registerUser`, `unregisterUser` and the
 * channel binding requests call it.
 *
 * @param deps `users` holds the registrations and `admins` tells who is an admin.
 * @param user The user asking.
 * @param locale The language of the reason.
 * @returns Their registration, or the reason: they are not registered, or not an admin.
 */
export async function checkAdmin(
	deps: { users: UserRegistry; admins: AdminCheck },
	user: ChatUser,
	locale: Locale,
): Promise<Outcome<{ user: RegisteredUser }>> {
	const registered = await checkRegistered(deps.users, user, locale);
	if (!registered.ok) {
		return registered;
	}
	return (await deps.admins(user))
		? registered
		: { ok: false, reason: userWords(locale).notAdmin };
}

/**
 * Registers `user` with the GitHub login `githubLogin` on behalf of `actor`. Anyone may register themselves, or
 * change their own login; registering someone else needs `actor` to be registered and an admin
 * ({@link checkAdmin}).
 *
 * @param input `githubLogin` as the actor typed it; a leading `@` is allowed.
 * @param locale The language of the reason.
 * @returns The stored registration and the login it had before (`null` if it is new), or a reason: the actor is
 *   registering someone else without being a registered admin, or the login or user ID is not valid.
 * @feature user_registration
 */
export async function registerUser(
	deps: { users: UserRegistry; admins: AdminCheck },
	input: { actor: ChatUser; user: ChatUser; githubLogin: string },
	locale: Locale,
): Promise<Outcome<{ user: RegisteredUser; previousLogin: string | null }>> {
	const { users } = deps;
	const words = userWords(locale);
	const self =
		input.user.platform === input.actor.platform &&
		input.user.userId === input.actor.userId;
	if (!self) {
		const actor = await checkAdmin(deps, input.actor, locale);
		if (!actor.ok) {
			return actor;
		}
	}
	const githubLogin = parseGitHubLogin(input.githubLogin);
	if (githubLogin === null) {
		return invalidInput(words.invalidLogin(input.githubLogin));
	}
	if (!isPlatformId(input.user.userId)) {
		return invalidInput(words.unknownUserToRegister);
	}
	const previous = await users.find(input.user);
	const user = await users.register({
		user: input.user,
		githubLogin,
		registeredBy: input.actor,
	});
	return { ok: true, user, previousLogin: previous?.githubLogin ?? null };
}

/** The reason, in Japanese, given when the user to unregister is not registered. */
export const NOT_FOUND_REASON = userWords(DEFAULT_LOCALE).notFound;

/**
 * Unregisters `user` on behalf of `actor`, who must be a registered admin ({@link checkAdmin}) and must still be
 * registered when the registration is removed. Users cannot unregister themselves.
 *
 * @param locale The language of the reason.
 * @returns The registration that was removed, or a reason: the actor is not registered (or was unregistered
 *   meanwhile) or not an admin, is the user, the user ID is not valid, or the user is not registered.
 * @feature user_registration
 */
export async function unregisterUser(
	deps: { users: UserRegistry; admins: AdminCheck },
	input: { actor: ChatUser; user: ChatUser },
	locale: Locale,
): Promise<Outcome<{ user: RegisteredUser }>> {
	const { users } = deps;
	const words = userWords(locale);
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	if (
		input.user.platform === input.actor.platform &&
		input.user.userId === input.actor.userId
	) {
		return { ok: false, reason: words.cannotUnregisterSelf };
	}
	if (!isPlatformId(input.user.userId)) {
		return invalidInput(words.unknownUserToUnregister);
	}
	const user = await users.find(input.user);
	if (user === null) {
		return { ok: false, reason: words.notFound };
	}
	const removed = await users.unregister({
		user: input.user,
		unregisteredBy: input.actor,
	});
	if (removed) {
		return { ok: true, user };
	}
	if ((await users.find(input.actor)) === null) {
		return { ok: false, reason: words.actorUnregisteredMeanwhile };
	}
	return { ok: false, reason: words.notFound };
}

/**
 * Appoints `user` an admin of the agent on behalf of `actor`, who must be registered and a root admin (a
 * platform's own admin; see `rootAdminCheckFor`). An appointed admin may change the shared settings but not
 * appoint or dismiss admins. `admin` calls it for `set`.
 *
 * @param deps `root` tells the root admins and `roster` keeps the appointed ones.
 * @param input `user` is of the actor's platform.
 * @param locale The language of the reason.
 * @returns `ok`, or a reason: the actor is not a registered root admin, is the user, the user ID is not valid,
 *   or the user is an admin already.
 * @feature admin
 */
export async function grantAdmin(
	deps: { users: UserRegistry; root: AdminCheck; roster: AdminRoster },
	input: { actor: ChatUser; user: ChatUser },
	locale: Locale,
): Promise<Outcome<object>> {
	const words = userWords(locale);
	const checked = await checkRootAdmin(deps, input, locale);
	if (!checked.ok) {
		return checked;
	}
	if (await deps.root(input.user)) {
		return { ok: false, reason: words.alreadyRootAdmin };
	}
	const granted = await deps.roster.grant({
		user: input.user,
		grantedBy: input.actor,
	});
	return granted ? { ok: true } : { ok: false, reason: words.alreadyAdmin };
}

/**
 * Dismisses `user`, an admin appointed with {@link grantAdmin}, on behalf of `actor`, who must be registered and a
 * root admin. A root admin is not dismissed this way: they stay one as long as the platform says so.
 * `admin` calls it for `remove`.
 *
 * @param deps `root` tells the root admins and `roster` keeps the appointed ones.
 * @param locale The language of the reason.
 * @returns `ok`, or a reason: the actor is not a registered root admin, is the user, the user ID is not valid, or
 *   the user was not appointed.
 * @feature admin
 */
export async function revokeAdmin(
	deps: { users: UserRegistry; root: AdminCheck; roster: AdminRoster },
	input: { actor: ChatUser; user: ChatUser },
	locale: Locale,
): Promise<Outcome<object>> {
	const checked = await checkRootAdmin(deps, input, locale);
	if (!checked.ok) {
		return checked;
	}
	return (await deps.roster.revoke(input.user))
		? { ok: true }
		: { ok: false, reason: userWords(locale).notAppointed };
}

async function checkRootAdmin(
	deps: { users: UserRegistry; root: AdminCheck },
	input: { actor: ChatUser; user: ChatUser },
	locale: Locale,
): Promise<Outcome<object>> {
	const words = userWords(locale);
	const actor = await checkAdmin(
		{ users: deps.users, admins: deps.root },
		input.actor,
		locale,
	);
	if (!actor.ok) {
		return actor.reason === words.notAdmin
			? { ok: false, reason: words.notRootAdmin }
			: actor;
	}
	if (
		input.user.platform === input.actor.platform &&
		input.user.userId === input.actor.userId
	) {
		return { ok: false, reason: words.cannotChangeOwnAdmin };
	}
	if (!isPlatformId(input.user.userId)) {
		return invalidInput(words.unknownAdmin);
	}
	return { ok: true };
}

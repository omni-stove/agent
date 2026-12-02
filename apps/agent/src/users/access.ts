import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ChatUser, RegisteredUser, UserRegistry } from "../types";
import { userWords } from "./messages";
import { isPlatformId, parseGitHubLogin } from "./registry";

/**
 * The result of an operation that may be refused for a reason the user can act on. `reason` is a sentence, in the
 * language the operation was given, to post to the thread as is.
 */
export type Outcome<T> = ({ ok: true } & T) | { ok: false; reason: string };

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
	// Still defaulted: the tests of the many tools outside users/ that call it pass a context without a language,
	// which would otherwise leave the reason undefined.
	locale: Locale = DEFAULT_LOCALE,
): Promise<Outcome<{ user: RegisteredUser }>> {
	const registered = await users.find(user);
	return registered === null
		? { ok: false, reason: userWords(locale).notRegistered }
		: { ok: true, user: registered };
}

/**
 * Registers `user` with the GitHub login `githubLogin` on behalf of `actor`. Anyone may register themselves;
 * registering someone else needs `actor` to be registered. Registering an already registered user changes their
 * login.
 *
 * @param input `githubLogin` as the actor typed it; a leading `@` is allowed.
 * @param locale The language of the reason.
 * @returns The stored registration and the login it had before (`null` if it is new), or a reason: the actor is
 *   registering someone else without being registered, or the login or user ID is not valid.
 */
export async function registerUser(
	users: UserRegistry,
	input: { actor: ChatUser; user: ChatUser; githubLogin: string },
	locale: Locale,
): Promise<Outcome<{ user: RegisteredUser; previousLogin: string | null }>> {
	const words = userWords(locale);
	const self =
		input.user.platform === input.actor.platform &&
		input.user.userId === input.actor.userId;
	if (!self) {
		const actor = await checkRegistered(users, input.actor, locale);
		if (!actor.ok) {
			return actor;
		}
	}
	const githubLogin = parseGitHubLogin(input.githubLogin);
	if (githubLogin === null) {
		return { ok: false, reason: words.invalidLogin(input.githubLogin) };
	}
	if (!isPlatformId(input.user.userId)) {
		return { ok: false, reason: words.unknownUserToRegister };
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
 * Unregisters `user` on behalf of `actor`, who must be registered and must still be when the registration is
 * removed. Users cannot unregister themselves.
 *
 * @param locale The language of the reason.
 * @returns The registration that was removed, or a reason: the actor is not registered (or was unregistered
 *   meanwhile), is the user, the user ID is not valid, or the user is not registered.
 */
export async function unregisterUser(
	users: UserRegistry,
	input: { actor: ChatUser; user: ChatUser },
	locale: Locale,
): Promise<Outcome<{ user: RegisteredUser }>> {
	const words = userWords(locale);
	const actor = await checkRegistered(users, input.actor, locale);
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
		return { ok: false, reason: words.unknownUserToUnregister };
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

import {
	type GmailLinks,
	grantsMailCompose,
	grantsMailRead,
} from "../google/gmail-drafts";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import { MailboxError, type MailboxFailure } from "./errors";
import {
	MAIL_PROVIDERS,
	type Mailbox,
	type Mailboxes,
	type MailProvider,
} from "./types";

/**
 * The providers whose link is kept by the agent alone, so that a person can remove it from the chat: the ones `mail`
 * links and unlinks.
 */
export type RemovableMailProvider = Exclude<MailProvider, "gmail">;

/** Every {@link RemovableMailProvider}. */
export const REMOVABLE_MAIL_PROVIDERS = [
	"outlook",
	"imap",
] as const satisfies readonly RemovableMailProvider[];

/** Whether `provider` is a {@link RemovableMailProvider}. */
export function isRemovableMailProvider(
	provider: MailProvider,
): provider is RemovableMailProvider {
	return (REMOVABLE_MAIL_PROVIDERS as readonly MailProvider[]).includes(
		provider,
	);
}

/**
 * The Outlook and IMAP links of the people, as kept in D1 (`microsoft_links` and `imap_accounts`,
 * migrations/0036_mailboxes_without_registration.sql).
 */
export interface MailAccounts {
	/** Returns the scopes Microsoft granted `user`'s link, space-separated, or `null` when they linked none. */
	microsoftScopes(user: ChatUser): Promise<string | null>;
	/** Whether `user` registered an IMAP mailbox. */
	hasImapAccount(user: ChatUser): Promise<boolean>;
	/**
	 * Removes `user`'s link of `provider`, with the tokens or the password kept for it.
	 *
	 * @returns Whether there was one.
	 */
	remove(user: ChatUser, provider: RemovableMailProvider): Promise<boolean>;
}

/** {@link MailAccounts} over D1's `microsoft_links` and `imap_accounts`. */
export class D1MailAccounts implements MailAccounts {
	readonly #db: D1Database;

	constructor(db: D1Database) {
		this.#db = db;
	}

	async microsoftScopes(user: ChatUser): Promise<string | null> {
		const row = await this.#db
			.prepare(
				"SELECT scopes FROM microsoft_links WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.first<{ scopes: string }>();
		return row === null ? null : row.scopes;
	}

	async hasImapAccount(user: ChatUser): Promise<boolean> {
		const row = await this.#db
			.prepare(
				"SELECT 1 AS found FROM imap_accounts WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.first<{ found: number }>();
		return row !== null;
	}

	async remove(
		user: ChatUser,
		provider: RemovableMailProvider,
	): Promise<boolean> {
		const table = provider === "outlook" ? "microsoft_links" : "imap_accounts";
		const { meta } = await this.#db
			.prepare(`DELETE FROM ${table} WHERE platform = ?1 AND user_id = ?2`)
			.bind(user.platform, user.userId)
			.run();
		return meta.changes > 0;
	}
}

/** Returns the {@link MailAccounts} over the Worker's D1. */
export function mailAccountsFor(env: Pick<Env, "DB">): MailAccounts {
	return new D1MailAccounts(env.DB);
}

/**
 * Where a person's mailboxes are linked: their Google link, which Gmail is read over, and their Outlook and IMAP links.
 * Without `accounts`, no one has an Outlook or IMAP mailbox, as on a deployment where neither is connected.
 */
export interface MailboxLinks {
	google: Pick<GmailLinks, "find">;
	accounts?: Pick<MailAccounts, "microsoftScopes" | "hasImapAccount">;
}

/** Why a person's link of a provider cannot be used to answer mail: as {@link MailboxError}'s `kind`. */
export type MailboxLinkProblem = Extract<
	MailboxFailure,
	"notLinked" | "readScopeMissing" | "composeScopeMissing"
>;

// Graph's token response names its scopes either bare or under the resource, and in any case.
const GRAPH_RESOURCE = "https://graph.microsoft.com/";

const OUTLOOK_READ_SCOPES = new Set(["mail.read", "mail.readwrite"]);

const OUTLOOK_COMPOSE_SCOPES = new Set(["mail.readwrite"]);

function outlookScopes(scopes: string): string[] {
	return scopes
		.split(/\s+/)
		.map((scope) => scope.toLowerCase())
		.map((scope) =>
			scope.startsWith(GRAPH_RESOURCE)
				? scope.slice(GRAPH_RESOURCE.length)
				: scope,
		);
}

/** Whether the space-separated `scopes` of a Microsoft link include one that reads mail. */
export function grantsOutlookRead(scopes: string): boolean {
	return outlookScopes(scopes).some((scope) => OUTLOOK_READ_SCOPES.has(scope));
}

/** Whether the space-separated `scopes` of a Microsoft link include one that saves drafts. */
export function grantsOutlookCompose(scopes: string): boolean {
	return outlookScopes(scopes).some((scope) =>
		OUTLOOK_COMPOSE_SCOPES.has(scope),
	);
}

/**
 * Returns the mailboxes `user` can use, in the order of `MAIL_PROVIDERS`: Gmail when their Google link has a scope that
 * reads mail, Outlook when they linked a Microsoft account, IMAP when they registered an IMAP mailbox.
 *
 * A Google link that cannot be read for the deployment (its Google secrets unset or broken) counts as no Gmail, so that
 * the other mailboxes can still be used; the reason is logged.
 */
export async function availableMailboxes(
	links: MailboxLinks,
	user: ChatUser,
): Promise<MailProvider[]> {
	const accounts = links.accounts;
	const [gmail, microsoftScopes, imap] = await Promise.all([
		hasGmail(links.google, user),
		accounts === undefined ? null : accounts.microsoftScopes(user),
		accounts === undefined ? false : accounts.hasImapAccount(user),
	]);
	const outlook = microsoftScopes !== null;
	const has: Record<MailProvider, boolean> = { gmail, outlook, imap };
	return MAIL_PROVIDERS.filter((provider) => has[provider]);
}

async function hasGmail(
	google: Pick<GmailLinks, "find">,
	user: ChatUser,
): Promise<boolean> {
	try {
		const link = await google.find(user);
		return link !== null && grantsMailRead(link.scopes);
	} catch (error) {
		if (!(error instanceof ReferenceReadError)) {
			throw error;
		}
		console.error("the Google links cannot be read for Gmail", error);
		return false;
	}
}

/**
 * Tells whether `user`'s link of `provider` can read mail and save drafts, before the provider is called: Gmail by the
 * Google link's scopes, Outlook by the Microsoft link's, IMAP by the mailbox being registered, as an IMAP sign-in can
 * do both.
 *
 * @returns `null` when it can, else why not.
 * @throws {ReferenceReadError} When the Google links cannot be read for the deployment.
 */
export async function mailboxLinkProblem(
	links: MailboxLinks,
	user: ChatUser,
	provider: MailProvider,
): Promise<MailboxLinkProblem | null> {
	switch (provider) {
		case "gmail": {
			const link = await links.google.find(user);
			if (link === null) {
				return "notLinked";
			}
			if (!grantsMailRead(link.scopes)) {
				return "readScopeMissing";
			}
			return grantsMailCompose(link.scopes) ? null : "composeScopeMissing";
		}
		case "outlook": {
			const scopes =
				links.accounts === undefined
					? null
					: await links.accounts.microsoftScopes(user);
			if (scopes === null) {
				return "notLinked";
			}
			if (!grantsOutlookRead(scopes)) {
				return "readScopeMissing";
			}
			return grantsOutlookCompose(scopes) ? null : "composeScopeMissing";
		}
		case "imap": {
			const registered =
				links.accounts !== undefined &&
				(await links.accounts.hasImapAccount(user));
			return registered ? null : "notLinked";
		}
	}
}

/**
 * Which mailbox an operation uses, by {@link chooseMailbox}:
 *
 * - `chosen`: the one asked for, or the only one there is.
 * - `ask`: several are there and none was asked for; the person is to say which.
 * - `none`: none is there; the person is to link one.
 * - `notLinked`: the one asked for is not there; `available` are the ones that are.
 */
export type MailboxChoice =
	| { kind: "chosen"; provider: MailProvider }
	| { kind: "ask"; available: MailProvider[] }
	| { kind: "none" }
	| { kind: "notLinked"; provider: MailProvider; available: MailProvider[] };

/**
 * Chooses the mailbox of `user` an operation uses: `asked` when they can use it, else the only one they can use (see
 * {@link availableMailboxes}).
 *
 * @param asked The provider the person named, or `null` when they named none.
 */
export async function chooseMailbox(
	links: MailboxLinks,
	user: ChatUser,
	asked: MailProvider | null,
): Promise<MailboxChoice> {
	const available = await availableMailboxes(links, user);
	if (asked !== null) {
		return available.includes(asked)
			? { kind: "chosen", provider: asked }
			: { kind: "notLinked", provider: asked, available };
	}
	const [only, ...rest] = available;
	if (only === undefined) {
		return { kind: "none" };
	}
	return rest.length === 0
		? { kind: "chosen", provider: only }
		: { kind: "ask", available };
}

/**
 * Returns the {@link Mailboxes} of the mailboxes given; a provider without one has a mailbox that refuses every call
 * with `MailboxError` `notLinked`, as no one can have linked a mailbox of it.
 */
export function mailboxesOver(
	given: Partial<Record<MailProvider, Mailbox>>,
): Mailboxes {
	return (provider) => given[provider] ?? unlinkableMailbox(provider);
}

function unlinkableMailbox(provider: MailProvider): Mailbox {
	const refuse = async (): Promise<never> => {
		throw new MailboxError(
			"notLinked",
			`no ${provider} mailbox can be linked on this deployment`,
		);
	};
	return {
		readThread: refuse,
		newMessages: refuse,
		find: refuse,
		saveReplyDraft: refuse,
		findReplyDraft: refuse,
		messageUrl: refuse,
	};
}

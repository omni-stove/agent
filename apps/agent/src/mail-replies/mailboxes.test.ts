import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { GMAIL_READONLY_SCOPE } from "../google/gmail";
import { GMAIL_COMPOSE_SCOPE } from "../google/gmail-drafts";
import { ReferenceReadError } from "../references/types";
import type { ChatUser } from "../types";
import {
	availableMailboxes,
	chooseMailbox,
	D1MailAccounts,
	grantsOutlookCompose,
	grantsOutlookRead,
	type MailboxLinks,
	mailboxLinkProblem,
} from "./mailboxes";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const GMAIL = `openid email ${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`;

let sqlite: DatabaseSync;
let accounts: D1MailAccounts;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	accounts = new D1MailAccounts(d1.db);
	for (const user of [alice, bob]) {
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', ?, ?, 0)",
			)
			.run(user.userId, user.userId.toLowerCase());
	}
});

function linkOutlook(user: ChatUser, scopes: string) {
	sqlite
		.prepare(
			`INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token,
				access_expires_at, scopes, created_at, updated_at)
			VALUES ('slack', ?, 'someone@example.onmicrosoft.com', 'tenant', 'refresh', 'access', 0, ?, 0, 0)`,
		)
		.run(user.userId, scopes);
}

function registerImap(user: ChatUser) {
	sqlite
		.prepare(
			`INSERT INTO imap_accounts (platform, user_id, host, port, username, password, created_at, updated_at)
			VALUES ('slack', ?, 'imap.example.com', 993, 'someone', 'sealed', 0, 0)`,
		)
		.run(user.userId);
}

/** The links over D1's accounts, with Alice's Google link holding `scopes` (none when `null`). */
function links(scopes: string | null = GMAIL): MailboxLinks {
	return {
		google: {
			find: vi.fn(async (user: ChatUser) => {
				if (user.userId !== alice.userId || scopes === null) {
					return null;
				}
				return { googleEmail: "alice@example.com", scopes };
			}),
		},
		accounts,
	};
}

describe("availableMailboxes", () => {
	it("Gmail を読める Google の連携、Microsoft の連携、IMAP の登録を、その人の分だけ数える", async () => {
		linkOutlook(alice, "Mail.ReadWrite");
		registerImap(alice);
		registerImap(bob);

		expect(await availableMailboxes(links(), alice)).toEqual([
			"gmail",
			"outlook",
			"imap",
		]);
		expect(await availableMailboxes(links(), bob)).toEqual(["imap"]);
		expect(await availableMailboxes(links("openid"), alice)).toEqual([
			"outlook",
			"imap",
		]);
	});

	it("accounts が無ければ Gmail だけを数える", async () => {
		linkOutlook(alice, "Mail.ReadWrite");

		const gmailOnly = { google: links().google };

		expect(await availableMailboxes(gmailOnly, alice)).toEqual(["gmail"]);
	});

	it("Google の連携を読めない設定でも、ほかのメールボックスは使える", async () => {
		registerImap(alice);
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const broken: MailboxLinks = {
			google: {
				find: vi.fn(async () => {
					throw new ReferenceReadError("not configured");
				}),
			},
			accounts,
		};

		expect(await availableMailboxes(broken, alice)).toEqual(["imap"]);
		expect(error).toHaveBeenCalled();
		error.mockRestore();
	});
});

describe("chooseMailbox", () => {
	it("1 つならそれを選び、複数なら聞き、無ければ none、連携していないものの指定には notLinked を返す", async () => {
		expect(await chooseMailbox(links(), alice, null)).toEqual({
			kind: "chosen",
			provider: "gmail",
		});
		expect(await chooseMailbox(links(), alice, "outlook")).toEqual({
			kind: "notLinked",
			provider: "outlook",
			available: ["gmail"],
		});
		expect(await chooseMailbox(links(null), alice, null)).toEqual({
			kind: "none",
		});

		linkOutlook(alice, "Mail.ReadWrite");

		expect(await chooseMailbox(links(), alice, null)).toEqual({
			kind: "ask",
			available: ["gmail", "outlook"],
		});
		expect(await chooseMailbox(links(), alice, "outlook")).toEqual({
			kind: "chosen",
			provider: "outlook",
		});
	});
});

describe("mailboxLinkProblem", () => {
	it("接続先ごとに、読み取りと下書きの権限を確かめる", async () => {
		const readOnly = links(`openid ${GMAIL_READONLY_SCOPE}`);

		expect(await mailboxLinkProblem(links(), alice, "gmail")).toBeNull();
		expect(await mailboxLinkProblem(readOnly, alice, "gmail")).toBe(
			"composeScopeMissing",
		);
		expect(await mailboxLinkProblem(links(null), alice, "gmail")).toBe(
			"notLinked",
		);

		expect(await mailboxLinkProblem(links(), alice, "outlook")).toBe(
			"notLinked",
		);
		linkOutlook(alice, "User.Read Mail.Read");
		expect(await mailboxLinkProblem(links(), alice, "outlook")).toBe(
			"composeScopeMissing",
		);
		linkOutlook(bob, "User.Read offline_access");
		expect(await mailboxLinkProblem(links(), bob, "outlook")).toBe(
			"readScopeMissing",
		);

		expect(await mailboxLinkProblem(links(), alice, "imap")).toBe("notLinked");
		registerImap(alice);
		expect(await mailboxLinkProblem(links(), alice, "imap")).toBeNull();
		expect(
			await mailboxLinkProblem({ google: links().google }, alice, "imap"),
		).toBe("notLinked");
	});
});

describe("Outlook の権限", () => {
	it("Graph の名前でも素の名前でも、大文字小文字を問わず読む", () => {
		const full =
			"https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read";

		expect(grantsOutlookRead(full)).toBe(true);
		expect(grantsOutlookCompose(full)).toBe(true);
		expect(grantsOutlookRead("mail.read offline_access")).toBe(true);
		expect(grantsOutlookCompose("Mail.Read offline_access")).toBe(false);
		expect(grantsOutlookRead("Mail.ReadBasic User.Read")).toBe(false);
	});
});

describe("D1MailAccounts", () => {
	it("Outlook と IMAP の連携を、その人の分だけ消す", async () => {
		linkOutlook(alice, "Mail.ReadWrite");
		linkOutlook(bob, "Mail.ReadWrite");
		registerImap(alice);

		expect(await accounts.remove(alice, "outlook")).toBe(true);
		expect(await accounts.microsoftScopes(alice)).toBeNull();
		expect(await accounts.microsoftScopes(bob)).toBe("Mail.ReadWrite");
		expect(await accounts.hasImapAccount(alice)).toBe(true);

		expect(await accounts.remove(alice, "imap")).toBe(true);
		expect(await accounts.hasImapAccount(alice)).toBe(false);
		expect(await accounts.remove(alice, "imap")).toBe(false);
	});
});

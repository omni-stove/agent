import { describe, expect, it } from "vitest";
import {
	decodeFolderName,
	encodeFolderName,
	ImapError,
	type ImapLogin,
	internalDate,
	uidSet,
	withImapSession,
} from "./client";
import { type FakeFolder, fakeImapServer } from "./fake-server.test-helper";

const login: ImapLogin = {
	host: "imap.example.com",
	port: 993,
	username: "alice@example.com",
	password: "secret",
};

function inbox(messages: FakeFolder["messages"] = []): FakeFolder {
	return { path: "INBOX", flags: [], uidValidity: 7, messages };
}

function folder(path: string, flags: string[] = []): FakeFolder {
	return { path, flags, uidValidity: 9, messages: [] };
}

describe("withImapSession", () => {
	it("literal を含む FETCH の応答を、行やバイトの途中で切れて届いてもそのまま読む", async () => {
		const raw = [
			"Subject: (not a list) {3}",
			"Message-ID: <a@example.com>",
			"",
			"body with ) and {5}",
			"next line",
			"",
		].join("\r\n");
		const server = fakeImapServer({
			folders: [
				inbox([
					{
						uid: 42,
						raw,
						flags: ["\\Seen"],
						internalDate: "17-Jul-1996 02:44:25 -0700",
					},
				]),
			],
			chunkSize: 7,
		});
		const fetched = await withImapSession(
			server.connect,
			login,
			async (session) => {
				await session.examine("INBOX");
				return session.fetch([42]);
			},
		);
		expect(fetched).toEqual([
			{
				uid: 42,
				flags: ["\\Seen"],
				receivedAt: Date.UTC(1996, 6, 17, 9, 44, 25),
				raw: new TextEncoder().encode(raw),
			},
		]);
		expect(server.commands).toContain(
			"A5 UID FETCH 42 (UID FLAGS INTERNALDATE BODY.PEEK[])",
		);
	});

	it("AUTH=PLAIN があれば AUTHENTICATE PLAIN で、無ければ LOGIN で入る", async () => {
		const plain = fakeImapServer({
			capabilities: ["IMAP4rev1", "AUTH=PLAIN"],
			folders: [inbox()],
		});
		await withImapSession(plain.connect, login, async () => {});
		expect(plain.commands[1]).toBe("A2 AUTHENTICATE PLAIN");
		expect(atob(plain.commands[2])).toBe("\0alice@example.com\0secret");

		const sasl = fakeImapServer({
			capabilities: ["IMAP4rev1", "AUTH=PLAIN", "SASL-IR"],
			folders: [inbox()],
		});
		await withImapSession(sasl.connect, login, async () => {});
		expect(sasl.commands[1]).toMatch(/^A2 AUTHENTICATE PLAIN \S+$/);

		const plainLogin = fakeImapServer({
			folders: [inbox()],
			password: "pässword",
		});
		await withImapSession(
			plainLogin.connect,
			{ ...login, password: "pässword" },
			async () => {},
		);
		expect(plainLogin.commands[1]).toBe('A2 LOGIN "alice@example.com" {9}');
	});

	it("サインイン後の CAPABILITY を読み直す", async () => {
		const server = fakeImapServer({
			capabilities: ["IMAP4rev1"],
			capabilitiesAfterLogin: ["IMAP4rev1", "SPECIAL-USE", "UIDPLUS"],
			folders: [inbox()],
		});
		const capabilities = await withImapSession(
			server.connect,
			login,
			async (session) => [...session.capabilities],
		);
		expect(capabilities).toEqual(["IMAP4REV1", "SPECIAL-USE", "UIDPLUS"]);
	});

	it("認証の失敗は unauthorized、応答が無いのは timedOut の unreachable にする", async () => {
		const refused = fakeImapServer({ folders: [inbox()], password: "other" });
		const unauthorized = await withImapSession(
			refused.connect,
			login,
			async () => {},
		).catch((error: unknown) => error);
		expect(unauthorized).toBeInstanceOf(ImapError);
		expect(unauthorized).toMatchObject({
			kind: "unauthorized",
			timedOut: false,
		});

		const silent = fakeImapServer({ folders: [inbox()], silent: true });
		const timedOut = await withImapSession(
			silent.connect,
			login,
			async () => {},
			{ timeoutMs: 30 },
		).catch((error: unknown) => error);
		expect(timedOut).toMatchObject({ kind: "unreachable", timedOut: true });
	});

	it("つながらないのは unreachable にする", async () => {
		const unreachable = await withImapSession(
			() => {
				throw new Error("connection refused");
			},
			login,
			async () => {},
		).catch((error: unknown) => error);
		expect(unreachable).toMatchObject({
			kind: "unreachable",
			timedOut: false,
		});
	});

	it("NO と BAD の応答は failed にする", async () => {
		const server = fakeImapServer({ folders: [inbox()] });
		const error = await withImapSession(server.connect, login, (session) =>
			session.examine("Nowhere"),
		).catch((caught: unknown) => caught);
		expect(error).toMatchObject({
			kind: "failed",
			message: "EXAMINE answered NO [NONEXISTENT]",
		});
	});

	it("SPECIAL-USE のフラグでフォルダを探し、修正 UTF-7 の名前を読む", async () => {
		const server = fakeImapServer({
			folders: [
				inbox(),
				folder("Entw&APw-rfe", ["\\Drafts"]),
				folder("&kAFP4W4IMH8w4TD8MOs-", ["\\Sent"]),
				folder("Spam", ["\\Junk"]),
			],
		});
		const found = await withImapSession(
			server.connect,
			login,
			async (session) => ({
				drafts: await session.folderOf("drafts"),
				sent: await session.folderOf("sent"),
				junk: await session.folderOf("junk"),
				trash: await session.folderOf("trash"),
			}),
		);
		expect(found.drafts).toMatchObject({
			path: "Entw&APw-rfe",
			name: "Entwürfe",
		});
		expect(found.sent).toMatchObject({ name: "送信済みメール" });
		expect(found.junk).toMatchObject({ path: "Spam" });
		expect(found.trash).toBeNull();
	});

	it("SPECIAL-USE が無いサーバーでは、よくある名前でフォルダを探す", async () => {
		const server = fakeImapServer({
			delimiter: ".",
			folders: [
				inbox(),
				folder("INBOX.Drafts"),
				folder("INBOX.Sent Items"),
				folder("INBOX.Junk", ["\\Noselect"]),
				folder("INBOX.Deleted Messages"),
			],
		});
		const found = await withImapSession(
			server.connect,
			login,
			async (session) => ({
				drafts: (await session.folderOf("drafts"))?.path,
				sent: (await session.folderOf("sent"))?.path,
				junk: (await session.folderOf("junk"))?.path ?? null,
				trash: (await session.folderOf("trash"))?.path,
			}),
		);
		expect(found).toEqual({
			drafts: "INBOX.Drafts",
			sent: "INBOX.Sent Items",
			junk: null,
			trash: "INBOX.Deleted Messages",
		});
	});

	it("ASCII でない語は CHARSET UTF-8 の literal で SEARCH し、OR を入れ子にする", async () => {
		const at = "17-Dec-2026 10:00:00 +0900";
		const server = fakeImapServer({
			folders: [
				inbox([
					{
						uid: 3,
						raw: "Subject: 見積もり\r\nFrom: a@customer.example\r\n\r\nhi\r\n",
						flags: [],
						internalDate: at,
					},
					{
						uid: 4,
						raw: "Subject: hello\r\nFrom: b@other.example\r\n\r\nhi\r\n",
						flags: [],
						internalDate: at,
					},
				]),
			],
		});
		const uids = await withImapSession(
			server.connect,
			login,
			async (session) => {
				await session.examine("INBOX");
				return session.search([
					{ kind: "deleted", set: false },
					{
						kind: "or",
						keys: [
							{ kind: "from", value: "x@nowhere.example" },
							{ kind: "from", value: "customer.example" },
							{ kind: "from", value: "y@nowhere.example" },
						],
					},
					{ kind: "subject", value: "見積" },
				]);
			},
		);
		expect(uids).toEqual([3]);
		expect(server.commands).toContain(
			[
				"A5 UID SEARCH CHARSET UTF-8 UNDELETED",
				'OR (FROM "x@nowhere.example")',
				'(OR (FROM "customer.example") (FROM "y@nowhere.example"))',
				"SUBJECT {6}",
			].join(" "),
		);
	});

	it("APPEND は literal で送り、APPENDUID を返す", async () => {
		const server = fakeImapServer({
			capabilities: ["IMAP4rev1", "UIDPLUS"],
			folders: [inbox(), folder("Drafts", ["\\Drafts"])],
		});
		const message = "Subject: hi\r\n\r\nbody\r\n";
		const appended = await withImapSession(server.connect, login, (session) =>
			session.append("Drafts", new TextEncoder().encode(message), [
				"\\Seen",
				"\\Draft",
			]),
		);
		expect(appended).toEqual({ uidValidity: 9, uid: 1 });
		expect(server.folders[1].messages[0]).toMatchObject({
			raw: message,
			flags: ["\\Seen", "\\Draft"],
		});
	});
});

describe("folder names", () => {
	it("修正 UTF-7 を読み書きする", () => {
		expect(decodeFolderName("~peter/mail/&U,BTFw-/&ZeVnLIqe-")).toBe(
			"~peter/mail/台北/日本語",
		);
		expect(encodeFolderName("~peter/mail/台北/日本語")).toBe(
			"~peter/mail/&U,BTFw-/&ZeVnLIqe-",
		);
		expect(encodeFolderName("A&B")).toBe("A&-B");
		expect(decodeFolderName("A&-B")).toBe("A&B");
		expect(decodeFolderName(encodeFolderName("下書き 😀"))).toBe("下書き 😀");
	});
});

describe("internalDate and uidSet", () => {
	it("INTERNALDATE を時刻にし、UID を範囲にまとめる", () => {
		expect(internalDate(" 1-Feb-2026 09:00:00 +0900")).toBe(
			Date.UTC(2026, 1, 1, 0, 0, 0),
		);
		expect(internalDate("not a date")).toBeNull();
		expect(uidSet([7, 1, 2, 3, 9, 10])).toBe("1:3,7,9:10");
	});
});

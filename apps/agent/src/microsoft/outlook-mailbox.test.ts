import { describe, expect, it, vi } from "vitest";
import { MailboxError } from "../mail-replies/errors";
import type { ChatUser } from "../types";
import {
	MAX_NEW_OUTLOOK_MESSAGES,
	OUTLOOK_AGENT_REPLY_PROPERTY,
	OUTLOOK_GRAPH_ME,
	OutlookMailbox,
	outlookSearchOf,
	retryAfterMs,
} from "./outlook-mailbox";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const NOW = Date.parse("2026-12-17T12:00:00Z");
const ME_PATH = new URL(OUTLOOK_GRAPH_ME).pathname;

const WELL_KNOWN: Record<string, string> = {
	sentitems: "folder-sent",
	deleteditems: "folder-deleted",
	drafts: "folder-drafts",
	junkemail: "folder-junk",
	outbox: "folder-outbox",
	inbox: "folder-inbox",
};

interface Call {
	url: URL;
	/** The path under `/v1.0/me`. */
	path: string;
	method: string;
	headers: Headers;
	body: unknown;
}

/** What the fake answers a call with; `undefined` for a call it does not expect. */
type Route = (call: Call) => Response | object | undefined;

/**
 * A Graph that answers the well-known folders with {@link WELL_KNOWN} and everything else with `route`, recording the
 * requests. Alice has linked alice@example.com; Bob has not.
 */
function fakeGraph(route: Route) {
	const calls: Call[] = [];
	const fetcher = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const call: Call = {
				url,
				path: url.pathname.slice(ME_PATH.length),
				method: init?.method ?? "GET",
				headers: new Headers(init?.headers),
				body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
			};
			calls.push(call);
			const wellKnown = /^\/mailFolders\/([a-z]+)$/.exec(call.path)?.[1];
			if (
				call.method === "GET" &&
				wellKnown !== undefined &&
				Object.hasOwn(WELL_KNOWN, wellKnown)
			) {
				return Response.json({ id: WELL_KNOWN[wellKnown] });
			}
			const answer = route(call);
			if (answer === undefined) {
				throw new Error(`unexpected request: ${call.method} ${call.url}`);
			}
			return answer instanceof Response ? answer : Response.json(answer);
		},
	) as unknown as typeof fetch;
	const account = vi.fn(async (user: ChatUser) =>
		user.userId === alice.userId
			? { address: "Alice@Example.com", accessToken: "token-alice" }
			: null,
	);
	return {
		calls,
		account,
		mailbox: new OutlookMailbox({ account, fetch: fetcher, now: () => NOW }),
	};
}

function graphError(status: number, code: string, headers?: HeadersInit) {
	return Response.json(
		{
			error: {
				code,
				message: "Item 'Secret subject: the merger' cannot be read.",
			},
		},
		{ status, headers },
	);
}

const who = (address: string, name = "") => ({
	emailAddress: { address, name },
});

function message(
	id: string,
	options: {
		at: string;
		from: string;
		fromName?: string;
		to?: string[];
		cc?: string[];
		subject?: string;
		folder?: string;
		draft?: boolean;
		body?: string;
		html?: boolean;
		conversation?: string;
		created?: string;
		webLink?: string;
	},
) {
	return {
		id,
		conversationId: options.conversation ?? "conv-1",
		subject: options.subject ?? "Question",
		receivedDateTime: options.at,
		createdDateTime: options.created ?? options.at,
		from: who(options.from, options.fromName),
		toRecipients: (options.to ?? ["alice@example.com"]).map((to) => who(to)),
		ccRecipients: (options.cc ?? []).map((cc) => who(cc)),
		isDraft: options.draft ?? false,
		parentFolderId: options.folder ?? "folder-inbox",
		body: {
			contentType: options.html === true ? "html" : "text",
			content: options.body ?? `body of ${id}`,
		},
		bodyPreview: `preview of ${id}`,
		webLink: options.webLink,
	};
}

async function failure(promise: Promise<unknown>): Promise<MailboxError> {
	const error = await promise.then(
		() => null,
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(MailboxError);
	return error as MailboxError;
}

describe("OutlookMailbox.readThread", () => {
	it("reads the conversation in every folder, oldest first, without drafts and deleted items", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/messages"
				? {
						value: [
							message("msg-2", {
								at: "2026-12-02T09:00:00Z",
								from: "alice@example.com",
								fromName: "Alice",
								to: ["bob@example.org"],
								folder: "folder-sent",
								body: [
									"Thanks, we will check.",
									"",
									"From: Bob <bob@example.org>",
									"Sent: Tuesday, December 1, 2026 9:00 AM",
									"Subject: Question",
									"",
									"Hello, a question.",
								].join("\r\n"),
							}),
							message("msg-1", {
								at: "2026-12-01T09:00:00Z",
								from: "bob@example.org",
								fromName: "Bob, Sales",
								cc: ["carol@example.com"],
								body: "Hello, a question.\n\n> quoted forward kept",
							}),
							message("msg-draft", {
								at: "2026-12-04T09:00:00Z",
								from: "alice@example.com",
								folder: "folder-drafts",
								draft: true,
							}),
							message("msg-deleted", {
								at: "2026-12-05T09:00:00Z",
								from: "bob@example.org",
								folder: "folder-deleted",
							}),
							message("msg-3", {
								at: "2026-12-03T09:00:00Z",
								from: "bob@example.org",
								html: true,
								body: '<html><body><div>One more thing.</div><div id="divRplyFwdMsg"><b>From:</b> Alice</div><div>Thanks, we will check.</div></body></html>',
							}),
						],
					}
				: undefined,
		);

		const thread = await graph.mailbox.readThread(alice, "conv-1");

		expect(thread.id).toBe("conv-1");
		expect(thread.messages.map((each) => each.id)).toEqual([
			"msg-1",
			"msg-2",
			"msg-3",
		]);
		const [first, second, third] = thread.messages;
		expect(first).toMatchObject({
			from: '"Bob, Sales" <bob@example.org>',
			to: "alice@example.com",
			cc: "carol@example.com",
			subject: "Question",
			receivedAt: Date.parse("2026-12-01T09:00:00Z"),
			fromMe: false,
			// The first message quotes nothing of the thread, so what it quotes is kept.
			body: "Hello, a question.\n\n> quoted forward kept",
			bodyTruncated: false,
		});
		expect(second).toMatchObject({
			from: "Alice <alice@example.com>",
			fromMe: true,
			body: "Thanks, we will check.",
		});
		expect(third.fromMe).toBe(false);
		expect(third.body).toBe("One more thing.");

		const list = graph.calls.find((call) => call.path === "/messages");
		expect(list?.url.searchParams.get("$filter")).toBe(
			"conversationId eq 'conv-1'",
		);
		expect(list?.headers.get("Authorization")).toBe("Bearer token-alice");
		expect(list?.headers.get("Prefer")).toContain('IdType="ImmutableId"');
		expect(list?.headers.get("Prefer")).toContain(
			'outlook.body-content-type="text"',
		);
	});

	it("follows the pages Graph links to", async () => {
		const graph = fakeGraph((call) => {
			if (call.path !== "/messages") {
				return undefined;
			}
			const second = call.url.searchParams.get("$skiptoken") === "2";
			const page = message(second ? "msg-2" : "msg-1", {
				at: second ? "2026-12-02T09:00:00Z" : "2026-12-01T09:00:00Z",
				from: "bob@example.org",
			});
			return second
				? { value: [page] }
				: {
						value: [page],
						"@odata.nextLink": `${OUTLOOK_GRAPH_ME}/messages?$skiptoken=2`,
					};
		});

		const thread = await graph.mailbox.readThread(alice, "conv-1");

		expect(thread.messages.map((each) => each.id)).toEqual(["msg-1", "msg-2"]);
	});

	it("says the thread is not found when only drafts and deleted items are left, or the id is malformed", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/messages"
				? {
						value: [
							message("msg-draft", {
								at: "2026-12-04T09:00:00Z",
								from: "alice@example.com",
								draft: true,
							}),
						],
					}
				: undefined,
		);

		expect(
			(await failure(graph.mailbox.readThread(alice, "conv-1"))).kind,
		).toBe("messageNotFound");
		const calls = graph.calls.length;
		expect(
			(await failure(graph.mailbox.readThread(alice, "conv' or 1 eq 1"))).kind,
		).toBe("messageNotFound");
		expect(graph.calls).toHaveLength(calls);
	});
});

describe("OutlookMailbox.newMessages", () => {
	const after = Date.parse("2026-12-01T00:00:00Z");

	it("matches the criteria in code and leaves out what the person sent, drafts, junk and deleted items", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/messages"
				? {
						value: [
							message("msg-a", {
								at: "2026-12-10T09:00:00Z",
								from: "bob@example.org",
								subject: "お見積もりのお願い",
								conversation: "conv-a",
							}),
							message("msg-subdomain", {
								at: "2026-12-09T09:00:00Z",
								from: "carol@sub.example.org",
								subject: "見積",
							}),
							message("msg-own", {
								at: "2026-12-08T09:00:00Z",
								from: "alice@example.com",
								subject: "Re: 見積",
								folder: "folder-inbox",
							}),
							message("msg-draft", {
								at: "2026-12-07T09:00:00Z",
								from: "bob@example.org",
								subject: "見積",
								draft: true,
							}),
							message("msg-junk", {
								at: "2026-12-06T09:00:00Z",
								from: "bob@example.org",
								subject: "見積",
								folder: "folder-junk",
							}),
							message("msg-deleted", {
								at: "2026-12-05T09:00:00Z",
								from: "bob@example.org",
								subject: "見積",
								folder: "folder-deleted",
							}),
							message("msg-other-subject", {
								at: "2026-12-04T09:00:00Z",
								from: "bob@example.org",
								subject: "日程",
							}),
							message("msg-g", {
								at: "2026-12-02T09:00:00Z",
								from: "BOB@example.org",
								subject: "見積　再送",
								conversation: "conv-g",
							}),
						],
					}
				: undefined,
		);

		const found = await graph.mailbox.newMessages(alice, {
			criteria: { from: ["example.org"], subject: "見積" },
			after,
		});

		expect(found).toEqual({
			messages: [
				{
					id: "msg-g",
					threadId: "conv-g",
					receivedAt: Date.parse("2026-12-02T09:00:00Z"),
				},
				{
					id: "msg-a",
					threadId: "conv-a",
					receivedAt: Date.parse("2026-12-10T09:00:00Z"),
				},
			],
			more: false,
		});
		const list = graph.calls.find((call) => call.path === "/messages");
		expect(list?.url.searchParams.get("$filter")).toBe(
			"receivedDateTime ge 2026-12-01T00:00:00Z",
		);
		expect(list?.url.searchParams.get("$orderby")).toBe(
			"receivedDateTime desc",
		);
		expect(list?.url.searchParams.has("$search")).toBe(false);
	});

	it("matches the recipients in To and Cc", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/messages"
				? {
						value: [
							message("msg-cc", {
								at: "2026-12-03T09:00:00Z",
								from: "bob@example.org",
								to: ["alice@example.com"],
								cc: ["Support@Example.com"],
							}),
							message("msg-to-other", {
								at: "2026-12-02T09:00:00Z",
								from: "bob@example.org",
								to: ["sales@example.com"],
							}),
						],
					}
				: undefined,
		);

		const found = await graph.mailbox.newMessages(alice, {
			criteria: { to: ["support@example.com"] },
			after,
		});

		expect(found.messages.map((each) => each.id)).toEqual(["msg-cc"]);
	});

	it("lists the folder the person made, found by its name", async () => {
		const graph = fakeGraph((call) => {
			const filter = call.url.searchParams.get("$filter");
			switch (call.path) {
				case "/mailFolders":
					return filter === "displayName eq 'Projects'"
						? { value: [{ id: "folder-projects" }] }
						: { value: [] };
				case "/mailFolders/inbox/childFolders":
					return { value: [] };
				case "/mailFolders/folder-projects/childFolders":
					return filter === "displayName eq 'Acme''s'"
						? { value: [{ id: "folder-acme" }] }
						: { value: [] };
				case "/mailFolders/folder-acme/messages":
					return {
						value: [
							message("msg-1", {
								at: "2026-12-03T09:00:00Z",
								from: "bob@example.org",
							}),
						],
					};
				default:
					return undefined;
			}
		});

		const found = await graph.mailbox.newMessages(alice, {
			criteria: { folder: "Projects/Acme's" },
			after,
		});

		expect(found.messages.map((each) => each.id)).toEqual(["msg-1"]);
		expect(graph.calls.some((call) => call.path === "/messages")).toBe(false);
	});

	it("finds nothing in a folder the person does not have, or one of mail not received", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/mailFolders" ||
			call.path === "/mailFolders/inbox/childFolders"
				? { value: [] }
				: undefined,
		);

		await expect(
			graph.mailbox.newMessages(alice, {
				criteria: { folder: "No such folder" },
				after,
			}),
		).resolves.toEqual({ messages: [], more: false });
		await expect(
			graph.mailbox.newMessages(alice, {
				criteria: { folder: "迷惑メール" },
				after,
			}),
		).resolves.toEqual({ messages: [], more: false });
	});

	it("returns the newest when more match than it returns, and says there are more", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/mailFolders/inbox/messages"
				? {
						value: Array.from(
							{ length: MAX_NEW_OUTLOOK_MESSAGES + 1 },
							(_, index) =>
								message(`msg-${index}`, {
									at: new Date(
										Date.parse("2026-12-16T00:00:00Z") - index * 60_000,
									).toISOString(),
									from: "bob@example.org",
								}),
						),
					}
				: undefined,
		);

		const found = await graph.mailbox.newMessages(alice, {
			criteria: { folder: "Inbox", from: ["bob@example.org"] },
			after,
		});

		expect(found.more).toBe(true);
		expect(found.messages).toHaveLength(MAX_NEW_OUTLOOK_MESSAGES);
		expect(found.messages[0].id).toBe(`msg-${MAX_NEW_OUTLOOK_MESSAGES - 1}`);
		expect(found.messages.at(-1)?.id).toBe("msg-0");
	});

	it("refuses empty criteria and a time that is not one", async () => {
		const graph = fakeGraph(() => undefined);

		await expect(
			graph.mailbox.newMessages(alice, { criteria: {}, after }),
		).rejects.toThrow(RangeError);
		await expect(
			graph.mailbox.newMessages(alice, {
				criteria: { from: ["example.org"] },
				after: Number.NaN,
			}),
		).rejects.toThrow(RangeError);
		expect(graph.calls).toEqual([]);
	});
});

describe("OutlookMailbox.find", () => {
	it("searches with KQL and returns the newest, without drafts", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/messages"
				? {
						value: [
							message("msg-old", {
								at: "2026-12-12T09:00:00Z",
								from: "bob@example.org",
								to: ["billing@example.com"],
								conversation: "conv-old",
							}),
							message("msg-new", {
								at: "2026-12-15T09:00:00Z",
								from: "bob@example.org",
								to: ["billing@example.com"],
								subject: "請求書",
								conversation: "conv-new",
								html: true,
								body: "<p>請求書を<br>お送りします</p>",
							}),
							message("msg-draft", {
								at: "2026-12-16T09:00:00Z",
								from: "bob@example.org",
								to: ["billing@example.com"],
								draft: true,
							}),
							message("msg-too-old", {
								at: "2026-12-01T09:00:00Z",
								from: "bob@example.org",
								to: ["billing@example.com"],
							}),
						],
					}
				: undefined,
		);

		const found = await graph.mailbox.find(alice, {
			criteria: { from: ["bob@example.org"], to: ["example.com"] },
			words: "請求書",
			days: 7,
		});

		expect(found.map((each) => each.id)).toEqual(["msg-new", "msg-old"]);
		expect(found[0]).toEqual({
			id: "msg-new",
			threadId: "conv-new",
			subject: "請求書",
			from: "bob@example.org",
			receivedAt: Date.parse("2026-12-15T09:00:00Z"),
			body: "請求書を\nお送りします",
			bodyTruncated: false,
		});
		const search = graph.calls[0];
		expect(search.url.searchParams.get("$search")).toBe(
			'"from:bob@example.org AND recipients:example.com AND 請求書 AND received>=2026-12-10"',
		);
		expect(search.url.searchParams.has("$filter")).toBe(false);
	});

	it("refuses a search that would match the whole mailbox", async () => {
		const graph = fakeGraph(() => undefined);

		await expect(
			graph.mailbox.find(alice, { criteria: {}, words: " ", days: null }),
		).rejects.toThrow(RangeError);
		await expect(
			graph.mailbox.find(alice, { criteria: {}, words: "x", days: 0 }),
		).rejects.toThrow(RangeError);
	});
});

describe("outlookSearchOf", () => {
	it("joins the criteria and words with AND, and keeps KQL's syntax out of the words", () => {
		expect(
			outlookSearchOf(
				{ from: ["a@example.com", "example.jp"], subject: '見積 "依頼"' },
				"invoice OR (status:paid)",
				null,
			),
		).toBe(
			"(from:a@example.com OR from:example.jp) AND subject:見積 AND subject:依頼 AND invoice AND or AND status AND paid",
		);
		expect(outlookSearchOf({ folder: "Inbox" }, "", null)).toBe("");
	});
});

describe("OutlookMailbox.saveReplyDraft", () => {
	const quoted =
		'<html><head></head><body><div id="divRplyFwdMsg"><b>From:</b> Bob</div><div>Hello, a question.</div></body></html>';

	it("makes the reply with createReply, writes the body above the quote and marks it", async () => {
		const graph = fakeGraph((call) => {
			if (
				call.method === "POST" &&
				call.path === "/messages/msg-1/createReply"
			) {
				return {
					id: "draft-1",
					webLink: "https://outlook.office365.com/owa/?ItemID=draft-1&made",
					body: { contentType: "html", content: quoted },
				};
			}
			if (call.method === "PATCH" && call.path === "/messages/draft-1") {
				return {
					id: "draft-1",
					webLink: "https://outlook.office365.com/owa/?ItemID=draft-1",
				};
			}
			return undefined;
		});

		const draft = await graph.mailbox.saveReplyDraft(alice, {
			messageId: "msg-1",
			body: "Thanks <Bob> & all,\nAlice",
		});

		expect(draft).toEqual({
			id: "draft-1",
			url: "https://outlook.office365.com/owa/?ItemID=draft-1",
		});
		const patch = graph.calls.find((call) => call.method === "PATCH");
		expect(patch?.body).toEqual({
			body: {
				contentType: "html",
				content:
					'<html><head></head><body><div>Thanks &lt;Bob&gt; &amp; all,<br>Alice</div><br><div id="divRplyFwdMsg"><b>From:</b> Bob</div><div>Hello, a question.</div></body></html>',
			},
			singleValueExtendedProperties: [
				{ id: OUTLOOK_AGENT_REPLY_PROPERTY, value: "msg-1" },
			],
		});
		expect(graph.calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
	});

	it("deletes the draft when its body cannot be written, and says the scope is missing", async () => {
		const graph = fakeGraph((call) => {
			if (call.method === "POST") {
				return {
					id: "draft-1",
					webLink: "https://outlook.office365.com/owa/?ItemID=draft-1",
					body: { contentType: "html", content: quoted },
				};
			}
			if (call.method === "PATCH") {
				return graphError(403, "ErrorAccessDenied");
			}
			if (call.method === "DELETE" && call.path === "/messages/draft-1") {
				return new Response(null, { status: 204 });
			}
			return undefined;
		});

		const error = await failure(
			graph.mailbox.saveReplyDraft(alice, { messageId: "msg-1", body: "Hi" }),
		);

		expect(error.kind).toBe("composeScopeMissing");
		expect(graph.calls.map((call) => call.method)).toEqual([
			"POST",
			"PATCH",
			"DELETE",
		]);
	});

	it("says the message is not found when Graph does not know it", async () => {
		const graph = fakeGraph(() => graphError(404, "ErrorItemNotFound"));

		const error = await failure(
			graph.mailbox.saveReplyDraft(alice, { messageId: "msg-1", body: "Hi" }),
		);

		expect(error.kind).toBe("messageNotFound");
	});
});

describe("OutlookMailbox.findReplyDraft", () => {
	it("finds the newest draft marked for the message in the drafts folder", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/mailFolders/drafts/messages"
				? {
						value: [
							{
								id: "draft-old",
								isDraft: true,
								createdDateTime: "2026-12-10T09:00:00Z",
								webLink: "https://outlook.office365.com/owa/?ItemID=draft-old",
							},
							{
								id: "draft-new",
								isDraft: true,
								createdDateTime: "2026-12-11T09:00:00Z",
								webLink: "https://outlook.office365.com/owa/?ItemID=draft-new",
							},
						],
					}
				: undefined,
		);

		const draft = await graph.mailbox.findReplyDraft(alice, {
			messageId: "msg-1",
		});

		expect(draft).toEqual({
			id: "draft-new",
			url: "https://outlook.office365.com/owa/?ItemID=draft-new",
		});
		expect(graph.calls[0].url.searchParams.get("$filter")).toBe(
			`singleValueExtendedProperties/Any(ep: ep/id eq '${OUTLOOK_AGENT_REPLY_PROPERTY}' and ep/value eq 'msg-1')`,
		);
	});

	it("returns null when no draft is marked for the message", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/mailFolders/drafts/messages" ? { value: [] } : undefined,
		);

		await expect(
			graph.mailbox.findReplyDraft(alice, { messageId: "msg-1" }),
		).resolves.toBeNull();
		await expect(
			graph.mailbox.findReplyDraft(alice, { messageId: "msg' or 1 eq 1" }),
		).resolves.toBeNull();
		expect(graph.calls).toHaveLength(1);
	});
});

describe("OutlookMailbox.messageUrl", () => {
	it("returns the message's webLink", async () => {
		const graph = fakeGraph((call) =>
			call.path === "/messages/msg-1"
				? { webLink: "https://outlook.office365.com/owa/?ItemID=msg-1" }
				: undefined,
		);

		await expect(graph.mailbox.messageUrl(alice, "msg-1")).resolves.toBe(
			"https://outlook.office365.com/owa/?ItemID=msg-1",
		);
		expect(graph.calls[0].url.searchParams.get("$select")).toBe("webLink");
	});
});

describe("OutlookMailbox's failures", () => {
	it.each([
		[401, "InvalidAuthenticationToken", "unauthorized"],
		[403, "ErrorAccessDenied", "readScopeMissing"],
		[404, "ErrorItemNotFound", "messageNotFound"],
		[400, "ErrorInvalidIdMalformed", "messageNotFound"],
		[429, "ApplicationThrottled", "rateLimited"],
		[500, "InternalServerError", "failed"],
		[503, "ServiceUnavailable", "failed"],
	] as const)("tells %i %s as %s, naming no mail", async (...answer) => {
		const [status, code, kind] = answer;
		const graph = fakeGraph(() => graphError(status, code));

		const error = await failure(graph.mailbox.messageUrl(alice, "msg-1"));

		expect(error.kind).toBe(kind);
		expect(error.message).not.toContain("Secret");
	});

	it("keeps how long Graph asked to wait when it throttles", async () => {
		const graph = fakeGraph(() =>
			graphError(429, "ApplicationThrottled", { "Retry-After": "30" }),
		);

		const error = await failure(graph.mailbox.readThread(alice, "conv-1"));

		expect(error.kind).toBe("rateLimited");
		expect(error.retryAfterMs).toBe(30_000);
	});

	it("says Graph could not be reached when the request fails", async () => {
		const account = async () => ({
			address: "alice@example.com",
			accessToken: "token-alice",
		});
		const mailbox = new OutlookMailbox({
			account,
			fetch: (async () => {
				throw new TypeError("network down");
			}) as unknown as typeof fetch,
		});

		expect((await failure(mailbox.messageUrl(alice, "msg-1"))).kind).toBe(
			"unreachable",
		);
	});

	it("says the mailbox is not linked for a person without a link, before Graph is called", async () => {
		const graph = fakeGraph(() => undefined);

		expect((await failure(graph.mailbox.readThread(bob, "conv-1"))).kind).toBe(
			"notLinked",
		);
		expect(
			(
				await failure(
					graph.mailbox.saveReplyDraft(bob, { messageId: "msg-1", body: "x" }),
				)
			).kind,
		).toBe("notLinked");
		expect(graph.calls).toEqual([]);
	});
});

describe("retryAfterMs", () => {
	it("reads seconds and HTTP dates", () => {
		expect(retryAfterMs("12", NOW)).toBe(12_000);
		expect(retryAfterMs(new Date(NOW + 5000).toUTCString(), NOW)).toBe(5000);
		expect(retryAfterMs(null, NOW)).toBeNull();
		expect(retryAfterMs("soon", NOW)).toBeNull();
	});
});

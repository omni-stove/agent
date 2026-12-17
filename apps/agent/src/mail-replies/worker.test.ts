import { describe, expect, it, vi } from "vitest";
import { GMAIL_MESSAGES_URL, GMAIL_READONLY_SCOPE } from "../google/gmail";
import {
	AGENT_REPLY_HEADER,
	GMAIL_COMPOSE_SCOPE,
	GMAIL_DRAFTS_URL,
	GmailDraftsError,
} from "../google/gmail-drafts";
import { GMAIL_THREADS_URL } from "../google/gmail-threads";
import type { ChatUser } from "../types";
import { mailReplyGmailOver } from "./worker";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const MESSAGES_PATH = new URL(GMAIL_MESSAGES_URL).pathname;
const THREADS_PATH = new URL(GMAIL_THREADS_URL).pathname;
const DRAFTS_PATH = new URL(GMAIL_DRAFTS_URL).pathname;

const at = (iso: string) => String(Date.parse(iso));

function message(
	id: string,
	options: {
		receivedAt: string;
		from: string;
		labels: string[];
		text?: string;
		headers?: { name: string; value: string }[];
	},
) {
	return {
		id,
		threadId: "t1",
		labelIds: options.labels,
		snippet: "抜粋",
		internalDate: at(options.receivedAt),
		payload: {
			mimeType: "text/plain",
			body: {
				data: Buffer.from(options.text ?? "本文", "utf8").toString("base64url"),
			},
			headers: [
				{ name: "From", value: options.from },
				{ name: "To", value: "alice@example.com" },
				{ name: "Subject", value: "CSV の出力について" },
				...(options.headers ?? []),
			],
		},
	};
}

/**
 * The adapter over a Gmail API whose thread `t1` holds a customer's question `m1`, alice's reply `m2`, the agent's
 * draft `d-msg` replying to `m1` and `extra` messages; alice has linked alice@example.com, Bob has not.
 */
function adapter(extra: object[] = []) {
	const paths: string[] = [];
	const thread = {
		id: "t1",
		messages: [
			message("m1", {
				receivedAt: "2026-12-01T10:00:00+09:00",
				from: "鈴木 <suzuki@customer.example>",
				labels: ["INBOX"],
				text: "CSV で書き出せますか？",
			}),
			message("m2", {
				receivedAt: "2026-12-01T11:00:00+09:00",
				from: "alice@example.com",
				labels: ["SENT"],
				text: "確認します。",
			}),
			message("d-msg", {
				receivedAt: "2026-12-01T12:00:00+09:00",
				from: "alice@example.com",
				labels: ["DRAFT"],
				headers: [{ name: AGENT_REPLY_HEADER, value: "m1" }],
			}),
			...extra,
		],
	};
	const fetcher = vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		paths.push(url.pathname);
		if (url.pathname.startsWith(`${THREADS_PATH}/`)) {
			return Response.json(thread);
		}
		if (url.pathname.startsWith(`${MESSAGES_PATH}/`)) {
			const id = url.pathname.split("/").at(-1);
			return Response.json({ id, threadId: "t1" });
		}
		if (url.pathname === DRAFTS_PATH) {
			return Response.json({
				drafts: [{ id: "draft-1", message: { id: "d-msg" } }],
			});
		}
		throw new Error(`unexpected request: ${url}`);
	}) as unknown as typeof fetch;
	const links = {
		find: async (user: ChatUser) =>
			user.userId === alice.userId
				? {
						googleEmail: "alice@example.com",
						scopes: `${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`,
					}
				: null,
		accessToken: async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
	};
	return { gmail: mailReplyGmailOver({ links, fetch: fetcher }), paths };
}

describe("mailReplyGmailOver", () => {
	it("スレッドを下書き抜きで古い順に返し、本人が送ったものに印を付ける", async () => {
		const { gmail } = adapter();
		const thread = await gmail.readThread(alice, "t1");
		expect(thread.id).toBe("t1");
		expect(
			thread.messages.map((each) => [each.id, each.fromMe, each.body]),
		).toEqual([
			["m1", false, "CSV で書き出せますか？"],
			["m2", true, "確認します。"],
		]);
		expect(thread.messages[0]).toMatchObject({
			from: "鈴木 <suzuki@customer.example>",
			subject: "CSV の出力について",
			bodyTruncated: false,
		});
	});

	it("agent が保存した下書きは、そのメールへの返信のときだけ見つけたとする", async () => {
		const { gmail } = adapter();
		await expect(
			gmail.findReplyDraft(alice, { messageId: "m1" }),
		).resolves.toEqual({
			id: "draft-1",
			url: "https://mail.google.com/mail/?authuser=alice%40example.com#drafts?compose=d-msg",
		});
		await expect(
			gmail.findReplyDraft(alice, { messageId: "m2" }),
		).resolves.toBeNull();
	});

	it("メールのリンクは連携したアカウントで開き、連携の無い人には notLinked で断る", async () => {
		const { gmail, paths } = adapter();
		await expect(gmail.messageUrl(alice, "m1")).resolves.toBe(
			"https://mail.google.com/mail/?authuser=alice%40example.com#all/m1",
		);
		const refused = gmail.messageUrl(bob, "m1");
		await expect(refused).rejects.toBeInstanceOf(GmailDraftsError);
		await expect(refused).rejects.toMatchObject({ kind: "notLinked" });
		expect(paths).toEqual([]);
	});
});

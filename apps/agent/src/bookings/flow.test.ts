import type {
	Booking,
	BookingDetails,
	CancelBookingResult,
	CompleteBookingResult,
	ErrandService,
	PrepareBookingResult,
	SearchSlotsResult,
	SlotQuery,
} from "@agent/errand-contract";
import type Anthropic from "@anthropic-ai/sdk";
import type { CardElement } from "chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import { ConfigChannelResolver } from "../channels/resolver";
import {
	BOT_USER_ID,
	fakeSlackChat,
	isCard,
	type SlackOutbound,
} from "../chat/fake-slack.test-helper";
import { ChatIngress } from "../chat/ingress";
import type { MessagesClient } from "../conversation/conversation";
import { fakeD1 } from "../d1.test-helper";
import { grantsMailSearch } from "../google/gmail";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import {
	fakeGitHubOperations,
	fakeUsers,
	threadDatabase,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import { D1UserSettingsStore } from "../settings/user-settings";
import type { ChatUser, Env } from "../types";
import type { BookingMailConfirmation } from "./mailbox";
import { bookingWords } from "./messages";
import { R2BookingScreenshots } from "./screenshots";
import { BookingStore } from "./store";

const CHANNEL = "C0DEV";
const THREAD_TS = "1700000000.000100";
const THREAD_ID = `slack:${CHANNEL}:${THREAD_TS}`;
const ORIGIN = "https://agent.example.com";
const ALICE = "U1";
const BOB = "U2";
const STORE_URL = "https://www.tablecheck.com/ja/shops/sushi-sato/reserve";
const OTHER_SITE_URL = "https://reserve.example.jp/shops/tempura-kato";
const CALENDAR_URL = "https://calendar.google.com/calendar/event?eid=evt1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const LINKED_SCOPES = [
	"openid",
	"email",
	"https://www.googleapis.com/auth/drive.readonly",
	"https://www.googleapis.com/auth/spreadsheets.readonly",
	"https://www.googleapis.com/auth/gmail.readonly",
	"https://www.googleapis.com/auth/calendar.events",
].join(" ");

const prepareInput = {
	venue: "鮨 さとう",
	store_url: STORE_URL,
	starts_at: "2026-12-24T19:30:00+09:00",
	party_size: 2,
	name: "山田 花子",
	phone: "090-1234-5678",
};

type Scripted = Pick<Anthropic.Messages.Message, "content" | "stop_reason">;

function toolUse(name: string, input: unknown): Scripted {
	return {
		content: [{ type: "tool_use", id: "toolu_1", name, input }],
		stop_reason: "tool_use",
	} as unknown as Scripted;
}

function text(value: string): Scripted {
	return {
		content: [{ type: "text", text: value, citations: null }],
		stop_reason: "end_turn",
	} as unknown as Scripted;
}

/** A Messages API that answers with what tests push onto `script`, in order, and keeps every request. */
function scriptedMessages() {
	const script: Scripted[] = [];
	const requests: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(structuredClone(params));
			const next = script.shift();
			if (next === undefined) {
				throw new Error("no scripted response left");
			}
			return {
				id: `msg_${requests.length}`,
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
				...next,
			} as unknown as Anthropic.Messages.Message;
		},
	};
	return { client, requests, script };
}

function booking(
	id: string,
	details: BookingDetails,
	overrides: Partial<Booking> = {},
): Booking {
	return {
		id,
		status: "prepared",
		details,
		confirmationNumber: null,
		reason: null,
		...overrides,
	};
}

/**
 * A fake errand: `prepareBooking` prepares `bk-1`, `bk-2`, … in turn, `confirmBooking` and `submitCode` book as
 * R-123456, and `cancelBooking` cancels; every method is a mock that a test can override.
 */
function fakeErrand() {
	let prepared = 0;
	const known = new Map<string, BookingDetails>();
	const details = (id: string): BookingDetails => {
		const found = known.get(id);
		if (found === undefined) {
			throw new Error(`the fake errand has no booking ${id}`);
		}
		return found;
	};
	const booked = async (id: string): Promise<CompleteBookingResult> => ({
		kind: "ok",
		booking: booking(id, details(id), {
			status: "booked",
			confirmationNumber: "R-123456",
		}),
		screenshot: PNG,
	});
	return {
		searchSlots: vi.fn(
			async (query: SlotQuery): Promise<SearchSlotsResult> => ({
				kind: "ok",
				slots: [
					{
						startsAt: `${query.date}T19:30:00+09:00`,
						seatType: "カウンター",
						bookingUrl: query.storeUrl,
					},
				],
			}),
		),
		prepareBooking: vi.fn(
			async (input: BookingDetails): Promise<PrepareBookingResult> => {
				prepared += 1;
				const id = `bk-${prepared}`;
				known.set(id, input);
				return { kind: "ok", booking: booking(id, input), screenshot: PNG };
			},
		),
		confirmBooking: vi.fn(booked),
		submitCode: vi.fn(
			async (id: string, _code: string): Promise<CompleteBookingResult> =>
				booked(id),
		),
		cancelBooking: vi.fn(
			async (id: string): Promise<CancelBookingResult> => ({
				kind: "ok",
				booking: booking(id, details(id), { status: "cancelled" }),
				screenshot: null,
			}),
		),
		getBooking: vi.fn(async (_id: string): Promise<Booking | null> => null),
		details,
	} satisfies ErrandService & { details: unknown };
}

/** An R2 bucket in memory with the `put` the booking screenshots are stored with. */
interface AddedEvent {
	id: string;
	htmlLink?: string;
}

interface StoredObject {
	value: Uint8Array;
	contentType: string;
}

function fakeBucket() {
	const objects = new Map<string, StoredObject>();
	return {
		objects,
		async put(
			key: string,
			value: Uint8Array,
			options: { httpMetadata: { contentType: string } },
		) {
			objects.set(key, {
				value,
				contentType: options.httpMetadata.contentType,
			});
			return null;
		},
	};
}

/**
 * The chat ingress over one thread's real {@link ThreadSession} and the fake Slack, with errand, the mailboxes, Google
 * (Calendar and the users' links) and the Messages API swapped out. `scopes` are the scopes of alice's Google link;
 * she has a mailbox to search when they let Gmail be searched.
 */
function setup(options: { scopes?: string } = {}) {
	const slack = fakeSlackChat();
	const api = scriptedMessages();
	const errand = fakeErrand();
	const bucket = fakeBucket();
	const metrics = fakeMetrics();
	const run = threadDatabase();
	let shots = 0;
	const scopes = options.scopes ?? LINKED_SCOPES;
	const mailbox = {
		findBookingConfirmation: vi.fn(
			async (_user: ChatUser, _query: unknown) =>
				({
					messageId: "18c0ffee",
					subject: "ご予約の確認",
					excerpt: "鮨 さとう R-123456",
					receivedAt: Date.parse("2026-12-01T00:00:00Z"),
					provider: "gmail",
				}) as BookingMailConfirmation | null,
		),
		canSearch: vi.fn(
			async (user: ChatUser) =>
				user.userId === ALICE && grantsMailSearch(scopes),
		),
	};
	const calendarEvents = {
		addEvent: vi.fn(
			async (_user: ChatUser, _event: unknown) =>
				({ id: "evt1", htmlLink: CALENDAR_URL }) as AddedEvent | null,
		),
		deleteEvent: vi.fn(
			async (_user: ChatUser, _eventId: string) => true as boolean | null,
		),
	};
	const session = new ThreadSession({
		env: {} as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		github: fakeGitHubOperations().github,
		messages: api.client,
		users: fakeUsers(),
		settings: new D1SettingsStore(fakeD1().db),
		userSettings: new D1UserSettingsStore(fakeD1().db),
		channels: new ConfigChannelResolver({
			channels: [{ platform: "slack", channelId: CHANNEL, repo: "acme/app" }],
		}),
		channelLocale: () => null,
		events: metrics.eventLog,
		usageLedger: metrics.usageLedger,
		errand,
		bookingScreenshots: (origin) =>
			new R2BookingScreenshots({
				bucket,
				origin,
				newId: () => {
					shots += 1;
					return `00000000-0000-4000-8000-${String(shots).padStart(12, "0")}`;
				},
			}),
		mailbox,
		calendarEvents,
		freeBusy: { busyIntervals: async () => [] },
		googleLinks: {
			async find(user) {
				return user.userId === ALICE
					? {
							googleEmail: "alice@example.com",
							scopes,
						}
					: null;
			},
		},
	});
	const ingress = new ChatIngress({
		threads: async () => session,
		poster: () => slack.poster,
		origin: () => ORIGIN,
	});
	slack.connect(ingress);

	const event = (body: unknown) =>
		slack.fetch(
			new Request(`${ORIGIN}/webhooks/slack`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
	const mention = async (user: string, said: string) => {
		await event({
			type: "event_callback",
			event: {
				type: "app_mention",
				user,
				text: `<@${BOT_USER_ID}> ${said}`,
				channel: CHANNEL,
				ts: THREAD_TS,
			},
		});
		await slack.settled();
	};
	const say = async (user: string, said: string) => {
		await event({
			type: "event_callback",
			event: {
				type: "message",
				user,
				text: said,
				channel: CHANNEL,
				ts: "1700000200.000001",
				thread_ts: THREAD_TS,
			},
		});
		await slack.settled();
	};
	/** Presses the button `label` on the card `messageId` as it now stands, or as `drawn` when given (a stale card). */
	const press = async (
		user: string,
		messageId: string,
		label: string,
		drawn?: CardElement,
	) => {
		const card = drawn ?? shown(slack.outbound, messageId).card;
		const button = buttonLabelled(card, label);
		await slack.fetch(
			new Request(`${ORIGIN}/webhooks/slack`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					payload: JSON.stringify({
						type: "block_actions",
						user: { id: user },
						channel: { id: CHANNEL },
						message: { ts: messageId, thread_ts: THREAD_TS },
						actions: [{ action_id: button.id, value: button.value }],
					}),
				}).toString(),
			}),
		);
		await slack.settled();
	};
	return {
		slack,
		api,
		errand,
		bucket,
		mailbox,
		calendarEvents,
		store: new BookingStore(run),
		mention,
		say,
		press,
	};
}

interface CardButton {
	id: string;
	label: string;
	value?: string;
}

function walk(node: unknown, visit: (node: Record<string, unknown>) => void) {
	if (typeof node !== "object" || node === null) {
		return;
	}
	const record = node as Record<string, unknown>;
	visit(record);
	if (Array.isArray(record.children)) {
		for (const child of record.children) {
			walk(child, visit);
		}
	}
}

function buttons(card: CardElement): CardButton[] {
	const found: CardButton[] = [];
	walk(card, (node) => {
		if (node.type === "button") {
			found.push(node as unknown as CardButton);
		}
	});
	return found;
}

function buttonLabelled(card: CardElement, label: string): CardButton {
	const button = buttons(card).find((each) => each.label === label);
	if (button === undefined) {
		throw new Error(`no button ${label} on the card`);
	}
	return button;
}

function cardText(card: CardElement): string {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "text" && typeof node.content === "string") {
			found.push(node.content);
		}
	});
	return found.join("\n");
}

function images(card: CardElement): string[] {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "image" && typeof node.url === "string") {
			found.push(node.url);
		}
	});
	return found;
}

/** The cards posted to the thread, oldest first, with their message IDs. */
function postedCards(outbound: readonly SlackOutbound[]) {
	return outbound.flatMap((entry) =>
		entry.kind === "post" &&
		entry.threadId === THREAD_ID &&
		isCard(entry.message)
			? [{ messageId: entry.messageId, card: entry.message }]
			: [],
	);
}

/** The card `messageId` as it now stands: its last edit, or the post. */
function shown(
	outbound: readonly SlackOutbound[],
	messageId: string,
): { messageId: string; card: CardElement } {
	const versions = outbound.filter(
		(entry) =>
			(entry.kind === "post" || entry.kind === "edit") &&
			entry.messageId === messageId &&
			isCard(entry.message),
	);
	const last = versions.at(-1);
	if (last === undefined) {
		throw new Error(`no card ${messageId} in the thread`);
	}
	return { messageId, card: last.message as CardElement };
}

/** The thread's text posts in order (replies, and what a button press reported). */
function texts(outbound: readonly SlackOutbound[]): string[] {
	return outbound.flatMap((entry) => {
		if (entry.kind !== "post" || entry.threadId !== THREAD_ID) {
			return [];
		}
		const { message } = entry;
		if (typeof message === "string") {
			return [message];
		}
		return isCard(message) ? [] : [message.markdown];
	});
}

/** What the turn's first Messages API call showed the model as <thread_state>. */
function threadState(
	request: Anthropic.Messages.MessageCreateParamsNonStreaming | undefined,
): Record<string, unknown> {
	const content = request?.messages[0]?.content;
	const match = /<thread_state>\n([\s\S]*?)\n<\/thread_state>/.exec(
		typeof content === "string" ? content : "",
	);
	return JSON.parse(match?.[1] ?? "{}") as Record<string, unknown>;
}

/** Alice asks for the booking and the model prepares it; returns the approval card's message ID. */
async function requested(t: ReturnType<typeof setup>): Promise<string> {
	t.api.script.push(
		toolUse("booking", { operation: "prepare", ...prepareInput }),
		text(
			"予約ページに入力しました。カードの内容でよければ「予約する」を押してください",
		),
	);
	await t.mention(
		ALICE,
		`${STORE_URL} の鮨 さとうを 12/24 19:30 から2名で予約して。山田 花子、090-1234-5678`,
	);
	const [posted] = postedCards(t.slack.outbound);
	if (posted === undefined) {
		throw new Error("no approval card was posted");
	}
	return posted.messageId;
}

// The booked times are fixed dates, which `prepare` refuses once they are past; only `Date` is faked so timers run.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(Date.parse("2026-12-20T00:00:00Z"));
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("予約: 依頼から確定・報告まで", () => {
	it("依頼 → 承認カード → 本人の「予約する」 → 確定 → 確認メールの照合・予定・スレッドへの報告", async () => {
		const t = setup();
		const cardId = await requested(t);

		const [first] = t.api.requests;
		const offered = first?.tools?.map((tool) =>
			"name" in tool ? tool.name : null,
		);
		expect(offered).toContain("booking");
		expect(
			offered?.filter((name) => name?.includes("booking") === true),
		).toEqual(["booking"]);
		expect(t.errand.prepareBooking).toHaveBeenCalledExactlyOnceWith(
			{
				storeUrl: STORE_URL,
				startsAt: "2026-12-24T19:30:00+09:00",
				partySize: 2,
				name: "山田 花子",
				phone: "090-1234-5678",
				email: "alice@example.com",
				requests: null,
			},
			"ja",
		);
		expect(t.errand.confirmBooking).not.toHaveBeenCalled();
		expect(texts(t.slack.outbound)).toEqual([
			"予約ページに入力し、送信の手前で止めました。カードの内容でよければ「予約する」を押してください（押せるのは依頼した人だけです）。まだ予約は確定していません",
		]);
		const approval = shown(t.slack.outbound, cardId).card;
		expect(cardText(approval)).toContain("日時: 2026-12-24（木）19:30");
		expect(buttons(approval).map((button) => button.label)).toEqual([
			"予約する",
			"やめる",
		]);
		const [image] = images(approval);
		expect(image).toBe(
			`${ORIGIN}/bookings/screenshots/bk-1/00000000-0000-4000-8000-000000000001.png`,
		);
		expect(
			t.bucket.objects.get(
				"bookings/bk-1/00000000-0000-4000-8000-000000000001.png",
			),
		).toEqual({ value: PNG, contentType: "image/png" });
		expect(t.store.find("bk-1")).toMatchObject({
			status: "awaiting_approval",
			cardMessageId: cardId,
		});

		await t.press(BOB, cardId, "予約する");
		expect(t.slack.outbound.at(-1)).toMatchObject({
			kind: "ephemeral",
			user: BOB,
		});
		expect(t.errand.confirmBooking).not.toHaveBeenCalled();

		await t.press(ALICE, cardId, "予約する");
		expect(t.errand.confirmBooking).toHaveBeenCalledExactlyOnceWith(
			"bk-1",
			"ja",
		);
		expect(t.mailbox.findBookingConfirmation).toHaveBeenCalledOnce();
		const [, mailQuery] = t.mailbox.findBookingConfirmation.mock.calls[0] ?? [];
		expect(mailQuery).toMatchObject({
			from: "tablecheck.com",
			keywords: ["R-123456"],
		});
		expect(t.calendarEvents.addEvent).toHaveBeenCalledOnce();
		const booked = cardText(shown(t.slack.outbound, cardId).card);
		expect(booked).toContain("予約番号: R-123456");
		expect(booked).toContain(CALENDAR_URL);
		const report = texts(t.slack.outbound).at(-1) ?? "";
		expect(report).toContain(
			`<@${ALICE}> 鮨 さとう 2026-12-24（木）19:30 2名の予約が確定しました`,
		);
		expect(report).toContain("予約番号: R-123456");
		expect(report).toContain(CALENDAR_URL);
		expect(report).toContain("確認メールが届いていることを確かめました");
		expect(report).not.toContain(bookingWords("ja").relinkGoogle);
		expect(report).not.toContain(bookingWords("ja").linkMail);
		expect(t.store.find("bk-1")).toMatchObject({
			status: "booked",
			mail: "matched",
			calendar: { state: "added", eventId: "evt1", url: CALENDAR_URL },
		});

		const reported = texts(t.slack.outbound).length;
		await t.press(ALICE, cardId, "予約する", approval);
		expect(t.errand.confirmBooking).toHaveBeenCalledOnce();
		expect(texts(t.slack.outbound)).toHaveLength(reported);
		expect(t.slack.outbound.at(-1)).toMatchObject({
			kind: "ephemeral",
			user: ALICE,
		});
	});

	it("「確定して」と書いただけでは確定せず、ボタンを押すよう伝える", async () => {
		const t = setup();
		await requested(t);
		t.api.script.push(text("確定はカードの「予約する」ボタンを押してください"));
		await t.say(ALICE, "この内容で確定して");

		expect(t.errand.confirmBooking).not.toHaveBeenCalled();
		expect(threadState(t.api.requests.at(-1))).toMatchObject({
			bookings: [
				{
					booking_id: "bk-1",
					status: "awaiting_approval",
					requested_by_you: true,
				},
			],
		});
		expect(t.store.find("bk-1")?.status).toBe("awaiting_approval");
	});

	it("探せるメールボックスも Calendar の権限も無ければ、照合と予定を飛ばし、メールの連携と Google の連携のやり直しを伝える", async () => {
		const t = setup({
			scopes:
				"openid email https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets.readonly",
		});
		const cardId = await requested(t);
		await t.press(ALICE, cardId, "予約する");

		expect(t.mailbox.findBookingConfirmation).not.toHaveBeenCalled();
		expect(t.calendarEvents.addEvent).not.toHaveBeenCalled();
		expect(t.store.find("bk-1")).toMatchObject({
			status: "booked",
			mail: "unavailable",
			calendar: { state: "unavailable" },
		});
		const report = texts(t.slack.outbound).at(-1) ?? "";
		expect(report).toContain("予約番号: R-123456");
		expect(report).toContain(bookingWords("ja").linkMail);
		expect(report).toContain(bookingWords("ja").relinkGoogle);
		const card = cardText(shown(t.slack.outbound, cardId).card);
		expect(card).toContain(bookingWords("ja").linkMail);
		expect(card).toContain(bookingWords("ja").relinkGoogle);
	});

	it("確認コードを求められたら、スレッドに返信したコードで確定し、同じカードを書き換えて報告する", async () => {
		const t = setup();
		t.errand.confirmBooking.mockImplementationOnce(async (id: string) => ({
			kind: "needs_code",
			booking: booking(id, t.errand.details(id), { status: "awaiting_code" }),
			channel: "sms",
			destination: "090-****-5678",
			screenshot: PNG,
		}));
		const cardId = await requested(t);
		await t.press(ALICE, cardId, "予約する");
		const asking = cardText(shown(t.slack.outbound, cardId).card);
		expect(asking).toContain("SMS（090-****-5678）");
		expect(asking).toContain("スレッドに返信");
		expect(t.calendarEvents.addEvent).not.toHaveBeenCalled();

		t.api.script.push(
			toolUse("booking", { operation: "submit_code", code: "１２３ ４５６" }),
			text("予約が確定しました。予約番号: R-123456"),
		);
		await t.say(ALICE, "１２３ ４５６");

		expect(threadState(t.api.requests.at(-2))).toMatchObject({
			bookings: [{ booking_id: "bk-1", status: "awaiting_code" }],
		});
		expect(t.errand.submitCode).toHaveBeenCalledExactlyOnceWith(
			"bk-1",
			"123456",
			"ja",
		);
		expect(postedCards(t.slack.outbound)).toHaveLength(1);
		const booked = cardText(shown(t.slack.outbound, cardId).card);
		expect(booked).toContain("予約番号: R-123456");
		expect(booked).toContain(CALENDAR_URL);
		expect(t.calendarEvents.addEvent).toHaveBeenCalledOnce();
		const toolResult = t.api.requests.at(-1)?.messages.at(-1)?.content;
		expect(JSON.stringify(toolResult)).toContain(CALENDAR_URL);
		expect(texts(t.slack.outbound).at(-1)).toContain("予約番号: R-123456");
	});

	it("押すまでに空きが変わったら、近い枠で入力し直した同じカードで承認を求め、押せばその枠で確定する", async () => {
		const t = setup();
		t.errand.confirmBooking.mockImplementationOnce(async (id: string) => ({
			kind: "slot_changed",
			booking: booking(id, t.errand.details(id)),
			change: "19:30 の枠が埋まりました",
			alternatives: [
				{
					startsAt: "2026-12-24T21:00:00+09:00",
					seatType: null,
					bookingUrl: STORE_URL,
				},
				{
					startsAt: "2026-12-24T20:00:00+09:00",
					seatType: "個室",
					bookingUrl: STORE_URL,
				},
			],
			screenshot: PNG,
		}));
		const cardId = await requested(t);
		await t.press(ALICE, cardId, "予約する");

		expect(t.errand.cancelBooking).toHaveBeenCalledWith("bk-1", "ja");
		expect(t.errand.prepareBooking).toHaveBeenLastCalledWith(
			expect.objectContaining({ startsAt: "2026-12-24T20:00:00+09:00" }),
			"ja",
		);
		const redrawn = shown(t.slack.outbound, cardId).card;
		expect(cardText(redrawn)).toContain("19:30 の枠が埋まりました");
		expect(cardText(redrawn)).toContain("日時: 2026-12-24（木）20:00");
		expect(
			JSON.parse(buttonLabelled(redrawn, "予約する").value ?? "{}"),
		).toEqual({ kind: "confirm", bookingId: "bk-2" });
		expect(t.store.find("bk-1")).toMatchObject({
			status: "replaced",
			replacedBy: "bk-2",
		});
		expect(t.store.find("bk-2")).toMatchObject({
			status: "awaiting_approval",
			cardMessageId: cardId,
		});
		expect(texts(t.slack.outbound)).toHaveLength(1);

		await t.press(ALICE, cardId, "予約する");
		expect(t.errand.confirmBooking).toHaveBeenLastCalledWith("bk-2", "ja");
		expect(cardText(shown(t.slack.outbound, cardId).card)).toContain(
			"予約番号: R-123456",
		);
		expect(texts(t.slack.outbound).at(-1)).toContain(
			"2026-12-24（木）20:00 2名の予約が確定しました",
		);
	});

	it("errand が引き継いだら、理由と予約ページのリンクつきの引き継ぎカードを出す", async () => {
		const t = setup();
		t.errand.prepareBooking.mockImplementationOnce(async (details) => ({
			kind: "handoff",
			reason: "unsupported_site",
			url: details.storeUrl,
			booking: null,
			screenshot: null,
		}));
		t.api.script.push(
			toolUse("booking", {
				operation: "prepare",
				...prepareInput,
				venue: "天ぷら かとう",
				store_url: OTHER_SITE_URL,
			}),
			text(
				`この予約サイトにはまだ対応していません。カードのリンクから予約ページで続きを操作してください: ${OTHER_SITE_URL}`,
			),
		);
		await t.mention(
			ALICE,
			`${OTHER_SITE_URL} の天ぷら かとうを 12/24 19:30 から2名で予約して。山田 花子、090-1234-5678`,
		);

		const [handoff] = postedCards(t.slack.outbound);
		expect(handoff).toBeDefined();
		const shownText = cardText(handoff?.card as CardElement);
		expect(shownText).toContain("この予約サイトにはまだ対応していません");
		expect(shownText).toContain(OTHER_SITE_URL);
		expect(shownText).toContain("天ぷら かとう");
		expect(buttons(handoff?.card as CardElement)).toEqual([]);
		const [recorded] = t.store.inStatus(["handed_off"]);
		expect(recorded).toMatchObject({
			cardMessageId: handoff?.messageId,
			handoff: { reason: "unsupported_site", url: OTHER_SITE_URL },
		});
		expect(t.errand.confirmBooking).not.toHaveBeenCalled();
	});

	it("確定した予約の取り消しを頼まれたら、サイトで取り消して予定を消し、同じカードを書き換える", async () => {
		const t = setup();
		const cardId = await requested(t);
		await t.press(ALICE, cardId, "予約する");
		t.api.script.push(
			toolUse("booking", { operation: "cancel" }),
			text("予約を取り消しました"),
		);
		await t.say(ALICE, "やっぱりキャンセルして");

		expect(t.errand.cancelBooking).toHaveBeenCalledExactlyOnceWith(
			"bk-1",
			"ja",
		);
		expect(t.calendarEvents.deleteEvent).toHaveBeenCalledWith(
			{ platform: "slack", userId: ALICE },
			"evt1",
		);
		expect(postedCards(t.slack.outbound)).toHaveLength(1);
		expect(cardText(shown(t.slack.outbound, cardId).card)).toContain(
			"予約を取り消しました",
		);
		expect(t.store.find("bk-1")?.status).toBe("cancelled");
	});
});

import type {
	BookingDetails,
	CompleteBookingResult,
	ErrandService,
	PrepareBookingResult,
} from "@agent/errand-contract";
import type Anthropic from "@anthropic-ai/sdk";
import type { CardElement } from "chat";
import { describe, expect, it, vi } from "vitest";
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
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import { D1IssueThreadLookup } from "../notify/issue-links";
import type { PlannerResult, PlannerWebhook } from "../planner/types";
import {
	fakeGitHubOperations,
	fakeUsers,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { Env, IssueThreadLink, ThreadGitHubEvent } from "../types";
import { ThreadSession } from "./thread-session";

const CHANNEL = "C0DEV";
const THREAD_TS = "1700000000.000100";
const THREAD_ID = `slack:${CHANNEL}:${THREAD_TS}`;
const ORIGIN = "https://agent.example.com";
const REPO = "acme/app";
const ALICE = "U1";
const MALLORY = "U9";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const STORE_URL = "https://www.tablecheck.com/en/shops/sushi-sato/reserve";

/** Kana, kanji, and the punctuation and full-width forms that only Japanese text uses. */
const JAPANESE = /[　-ヿ㐀-鿿＀-￯]/u;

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

/** An errand that prepares any booking as `bk-1` and confirms it as R-123456; the other methods throw. */
function fakeErrand(): ErrandService {
	let details: BookingDetails | null = null;
	const unused = async () => {
		throw new Error("not used in these tests");
	};
	const booking = (status: "prepared" | "booked") => {
		if (details === null) {
			throw new Error("nothing is prepared");
		}
		return {
			id: "bk-1",
			status,
			details,
			confirmationNumber: status === "booked" ? "R-123456" : null,
			reason: null,
		};
	};
	return {
		async prepareBooking(input): Promise<PrepareBookingResult> {
			details = input;
			return { kind: "ok", booking: booking("prepared"), screenshot: PNG };
		},
		async confirmBooking(): Promise<CompleteBookingResult> {
			return { kind: "ok", booking: booking("booked"), screenshot: PNG };
		},
		searchSlots: unused,
		submitCode: unused,
		cancelBooking: unused,
		getBooking: unused,
	};
}

/**
 * A chat ingress over one thread's real {@link ThreadSession} and the fake Slack, in a channel whose language is
 * `ja`, with GitHub, errand, Google, the image model and the Messages API swapped out. Issue #1 is the parent the
 * fake GitHub files, #13 its child and #14 its manual issue.
 *
 * `mention` starts the thread and `say` goes on with it, answering the turn's model calls with `script`. `press`
 * presses the button labelled `label` on the card posted last, and returns the modal it opened, if any. `shown` is
 * that card as it now stands. Responses a model call outside a turn needs are pushed onto `script`.
 */
async function setup() {
	const { db } = fakeD1();
	const slack = fakeSlackChat();
	const github = fakeGitHubOperations();
	for (const number of [1, 13, 14]) {
		github.issues.set(`${REPO}#${number}`, {
			state: "open",
			closeReason: null,
			labels: [],
		});
	}
	const links = new D1IssueThreadLookup(db);
	const script: Scripted[] = [];
	const messages: MessagesClient = {
		async create(params) {
			const next = script.shift();
			if (next === undefined) {
				throw new Error("no scripted response left");
			}
			return {
				id: "msg_1",
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
				...next,
			} as unknown as Anthropic.Messages.Message;
		},
	};
	const metrics = fakeMetrics();
	const session = new ThreadSession({
		env: { DB: db } as unknown as Env,
		run: threadDatabase(),
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		github: github.github,
		messages,
		users: fakeUsers(),
		links,
		channels: new ConfigChannelResolver({
			channels: [{ platform: "slack", channelId: CHANNEL, repo: REPO }],
		}),
		channelLocale: () => "ja",
		events: metrics.eventLog,
		usageLedger: metrics.usageLedger,
		errand: fakeErrand(),
		bookingScreenshots: () => ({ put: async () => `${ORIGIN}/shot.png` }),
		mailbox: {
			findBookingConfirmation: async () => ({
				messageId: "18c0ffee",
				subject: "ご予約の確認",
				excerpt: "",
				receivedAt: Date.parse("2026-12-01T00:00:00Z"),
				provider: "gmail",
			}),
			canSearch: async () => true,
		},
		calendarEvents: {
			addEvent: async () => ({
				id: "evt1",
				htmlLink: "https://calendar.google.com/event?eid=evt1",
			}),
			deleteEvent: async () => true,
		},
		freeBusy: { busyIntervals: async () => [] },
		googleLinks: {
			find: async () => ({
				googleEmail: "alice@example.com",
				scopes:
					"https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events",
			}),
		},
		imageGenerators: {
			character: {
				generate: async () => ({ data: PNG, mimeType: "image/png" }),
			},
		},
		now: () => Date.parse("2026-12-01T00:00:00Z"),
	});
	const ingress = new ChatIngress({
		threads: async () => session,
		poster: () => slack.poster,
		origin: () => ORIGIN,
	});
	slack.connect(ingress);

	const turn = async (event: object, scripted: Scripted[]) => {
		script.splice(0, script.length, ...scripted);
		await slack.fetch(
			new Request(`${ORIGIN}/webhooks/slack`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ type: "event_callback", event }),
			}),
		);
		await slack.settled();
		// A tool that replies by itself ends the turn early; its leftovers must not answer the next model call.
		script.length = 0;
	};
	const shown = () => currentCard(slack.outbound);
	return {
		slack,
		session,
		ingress,
		github,
		links,
		script,
		shown,
		mention: (said: string, ...scripted: Scripted[]) =>
			turn(
				{
					type: "app_mention",
					user: ALICE,
					text: `<@${BOT_USER_ID}> ${said}`,
					channel: CHANNEL,
					ts: THREAD_TS,
				},
				scripted,
			),
		say: (said: string, ...scripted: Scripted[]) =>
			turn(
				{
					type: "message",
					user: ALICE,
					text: said,
					channel: CHANNEL,
					ts: "1700000200.000001",
					thread_ts: THREAD_TS,
				},
				scripted,
			),
		press: async (user: string, label: string): Promise<unknown> => {
			const { messageId, card } = shown();
			const { id, value } = buttonLabelled(card, label);
			let modal: unknown;
			await ingress.action({
				actionId: id,
				value,
				user: { userId: user },
				threadId: THREAD_ID,
				messageId,
				adapter: {
					name: "slack",
					editMessage: async (threadId, editedId, message) => {
						slack.outbound.push({
							kind: "edit",
							threadId,
							messageId: editedId,
							message,
						});
					},
				},
				thread: {
					post: async (message: string) => {
						slack.outbound.push({
							kind: "post",
							threadId: THREAD_ID,
							messageId: "",
							message,
						});
					},
					postEphemeral: async (to: string, message: string) => {
						slack.outbound.push({
							kind: "ephemeral",
							threadId: THREAD_ID,
							messageId: "",
							user: to,
							message,
						});
					},
				},
				openModal: async (opened: unknown) => {
					modal = opened;
				},
			} as Parameters<ChatIngress["action"]>[0]);
			return modal;
		},
	};
}

interface CardButton {
	id: string;
	label: string;
	value?: string;
}

function buttonLabelled(node: unknown, label: string): CardButton {
	const found: CardButton[] = [];
	const visit = (each: unknown) => {
		const record = each as Record<string, unknown>;
		if (record.type === "button" && record.label === label) {
			found.push(record as unknown as CardButton);
		}
		if (Array.isArray(record.children)) {
			record.children.forEach(visit);
		}
	};
	visit(node);
	const [button] = found;
	if (button === undefined) {
		throw new Error(`no button ${label} on ${JSON.stringify(node)}`);
	}
	return button;
}

/** The card posted to the thread last, as its latest edit shows it. */
function currentCard(outbound: readonly SlackOutbound[]): {
	messageId: string;
	card: CardElement;
} {
	const posted = outbound.findLast(
		(entry) => entry.kind === "post" && isCard(entry.message),
	);
	const last = outbound.findLast(
		(entry) =>
			entry.messageId === posted?.messageId &&
			entry.kind !== "ephemeral" &&
			isCard(entry.message),
	);
	if (last === undefined) {
		throw new Error("no card was posted to the thread");
	}
	return { messageId: last.messageId, card: last.message as CardElement };
}

type Harness = Awaited<ReturnType<typeof setup>>;

/** Expects the last thing shown to be `kind` and to contain `said`. */
function expectLast(t: Harness, kind: SlackOutbound["kind"], said: string) {
	const last = t.slack.outbound.at(-1);
	expect(last?.kind).toBe(kind);
	expect(JSON.stringify(last?.message)).toContain(said);
}

/** Expects `value`, with everything nested in it, to hold no Japanese text. */
function expectNoJapanese(value: unknown) {
	expect(JSON.stringify(value)).not.toMatch(JAPANESE);
}

/** Expects the card posted last to be titled `title` (`undefined` for an untitled card) and to contain `said`. */
function expectCard(t: Harness, title: string | undefined, said: string) {
	const { card } = t.shown();
	expect(card.title).toBe(title);
	expect(JSON.stringify(card)).toContain(said);
}

const plan: PlannerResult = {
	title: "Rebuild the notification settings",
	goal: "Put the notification settings on one page",
	done_when: "Notifications can be set on the new page",
	issues: [
		{
			key: "screen",
			label: "implementation",
			title: "Build the new settings page",
			task: "Notifications can be set on the new page",
			check: "Save a setting and open the page again",
			files: [],
			blocked_by: [],
			existing_issue: null,
		},
		{
			key: "check",
			label: "manual",
			title: "Check it in production",
			task: "Notifications arrive in production",
			check: "Change a setting and receive a notification",
			files: [],
			blocked_by: ["screen"],
			existing_issue: null,
		},
	],
	questions: [
		{
			id: "old",
			question: "What should happen to the old page?",
			options: [
				{ id: "replace", label: "Replace it", description: "Remove it" },
				{ id: "keep", label: "Keep both", description: "Hide the old one" },
			],
			recommended: "replace",
		},
		{
			id: "channel",
			question: "Where should notifications go?",
			options: [
				{ id: "email", label: "Email", description: "" },
				{ id: "slack", label: "Slack", description: "The usual channel" },
			],
			recommended: "slack",
		},
	],
	decisions: [],
	constraints: [],
	investigation: { read_files: [], changed_files: [], notes: "" },
};

const planned: PlannerWebhook = {
	repo: REPO,
	issue: 1,
	run_id: "1001",
	run_url: "https://github.com/acme/app/actions/runs/1001",
	status: "succeeded",
	result: plan,
	filed: null,
	truncated_references: [],
	error: "",
};

const child: IssueThreadLink = {
	repo: REPO,
	issueNumber: 13,
	threadId: THREAD_ID,
	parentIssueNumber: 1,
	kind: "child",
};

const start = (t: Harness) =>
	t.mention(
		"Please rebuild the notification settings",
		toolUse("request", {
			operation: "open",
			request: "通知設定の画面を作り直したい",
			title: "Rebuild the notification settings",
			delegate_all: false,
		}),
	);

const gitHub = (
	t: Harness,
	event: DistributiveOmit<
		ThreadGitHubEvent,
		"deliveryId" | "repo" | "issueNumber"
	>,
) =>
	t.ingress.deliverGitHubEvent(child, {
		deliveryId: `d-${event.kind}`,
		repo: REPO,
		issueNumber: 13,
		...event,
	} as ThreadGitHubEvent);

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;

const workerResult = {
	kind: "issue-worker",
	repo: REPO,
	issue: 13,
	run_url: "https://github.com/acme/app/actions/runs/2001",
	job_result: "success",
} as const;

describe("英語の投稿で始めたスレッド", () => {
	it("依頼から完了まで、質問・判断・完了のカードと押した後の描き直し、進捗の通知がすべて英語になる", async () => {
		const t = await setup();
		await start(t);
		expectLast(t, "post", "Planning: https://");

		t.script.push(text("A single page for the notification settings."));
		await t.ingress.deliverPlannerResult(THREAD_ID, planned);
		expectCard(t, "Open points", "Replace it (recommended)");
		await t.press(MALLORY, "Keep both");
		expectLast(t, "ephemeral", "you aren't registered");
		await t.press(ALICE, "Keep both");
		expectCard(t, "Open points", `Keep both (<@${ALICE}>)`);

		// The thread's language must hold for what is drawn after a post in another language, too.
		await t.say("残りは任せます", text("OK, press the button for that"));
		await t.press(ALICE, "Let the agent decide the rest");
		expectCard(t, "Open points", "re-planning");

		t.script.push(text("Builds the page, then checks it in production."));
		await t.links.link({
			threadId: THREAD_ID,
			repo: REPO,
			parentIssueNumber: 1,
			issues: [
				{ issueNumber: 13, kind: "child" },
				{ issueNumber: 14, kind: "manual" },
			],
		});
		await t.ingress.deliverPlannerResult(THREAD_ID, {
			...planned,
			run_id: "1002",
			result: { ...plan, questions: [] },
			filed: {
				parent: { number: 1, url: "https://github.com/acme/app/issues/1" },
				issues: [
					{
						key: "screen",
						number: 13,
						url: "https://github.com/acme/app/issues/13",
					},
					{
						key: "check",
						number: 14,
						url: "https://github.com/acme/app/issues/14",
					},
				],
			},
		});
		expectLast(t, "post", "https://github.com/acme/app/issues/13");

		await t.ingress.deliverResult(child, {
			...workerResult,
			run_id: "2001",
			result: {
				mode: "implementation",
				issue: 13,
				label: "implementation",
				needs_decision: {
					reason: "Should the old settings be migrated?",
					options: [
						{ id: "yes", label: "Migrate", description: "Keep the values" },
						{ id: "no", label: "Start over", description: "Reset them" },
					],
					recommended: "yes",
				},
			},
		});
		expectCard(t, undefined, "Migrate (recommended)");
		await t.press(ALICE, "Let the agent decide");
		expectCard(t, undefined, "Resumed the worker");

		await gitHub(t, {
			kind: "worker_no_change",
			runId: "2002",
			runUrl: "https://github.com/acme/app/actions/runs/2002",
			message: "Nothing to change",
		});
		expectCard(t, undefined, "Nothing to change");

		await gitHub(t, {
			kind: "run_finished",
			workflow: "issue-worker",
			runId: "2003",
			runAttempt: 1,
			runUrl: "https://github.com/acme/app/actions/runs/2003",
			conclusion: "failure",
		});
		expectLast(t, "post", "The implementation of");
		await t.ingress.deliverResult(child, {
			...workerResult,
			run_id: "2004",
			result: {
				mode: "implementation",
				issue: 13,
				label: "implementation",
				pr: 21,
			},
		});
		expectLast(t, "post", "https://github.com/acme/app/pull/21");
		await gitHub(t, {
			kind: "pull_request_merged",
			prNumber: 21,
			prUrl: "https://github.com/acme/app/pull/21",
		});
		expectLast(t, "post", "https://github.com/acme/app/pull/21");

		await gitHub(t, { kind: "issue_closed", closeReason: "completed" });
		expectCard(t, undefined, "/issues/14");
		await t.press(MALLORY, "Mark as done");
		expectLast(t, "ephemeral", "registered");
		await t.press(ALICE, "Mark as done");
		expectCard(t, undefined, `<@${ALICE}>`);
		expect(t.github.issues.get(`${REPO}#1`)?.state).toBe("closed");

		expectNoJapanese(t.slack.outbound);
		expect(t.session.locale()).toBe("en");
	});

	it("予約のカードと、押した後の描き直しと報告が英語になる", async () => {
		const t = await setup();
		await t.mention(
			`Please book ${STORE_URL}`,
			toolUse("booking", {
				operation: "prepare",
				venue: "Sushi Sato",
				store_url: STORE_URL,
				starts_at: "2026-12-24T19:30:00+09:00",
				party_size: 2,
				name: "Hanako Yamada",
				phone: "090-1234-5678",
			}),
			text("Prepared"),
		);
		expectCard(t, "Book with these details?", "Thu, Dec 24, 2026");
		await t.press(MALLORY, "Book");
		expectLast(t, "ephemeral", "can decide on it");
		await t.press(ALICE, "Book");
		expectCard(t, "Booked", "Booking number: R-123456");
		expect(JSON.stringify(t.slack.outbound)).toContain(
			"Your booking at Sushi Sato",
		);
		expectNoJapanese(t.slack.outbound);
	});

	it("画像のカードとモーダル、描いた後の描き直しが英語になる", async () => {
		const t = await setup();
		await t.mention(
			"Draw me a character",
			toolUse("generate_image", { use: "character" }),
			text("Please fill in the card"),
		);
		expectCard(t, undefined, "Enter image details");
		await t.press(MALLORY, "Enter image details");
		expectLast(t, "ephemeral", "Only the person who asked");
		const modal = await t.press(ALICE, "Enter image details");
		expect(modal).toMatchObject({
			title: "Character image",
			submitLabel: "Draw",
		});
		expectNoJapanese(modal);

		const submit = (description: string) =>
			t.ingress.submitImageDetails({
				privateMetadata: (modal as { privateMetadata: string }).privateMetadata,
				values: { template: "none", description, aspect: "auto" },
				user: { userId: ALICE },
			});
		expect(await submit(" ")).toEqual({
			action: "errors",
			errors: { description: "Enter what to draw" },
		});
		t.script.push(text("A silver-haired knight"));
		await submit("A silver-haired knight");
		expect(
			t.slack.outbound.flatMap(({ kind, message }) =>
				kind === "edit" && isCard(message) ? [message.title] : [],
			),
		).toEqual(["Drawing the character", "Drew the character"]);
		expectNoJapanese(t.slack.outbound);
	});

	it("ヘルプと、ターンが失敗したときの返事が英語になる", async () => {
		const t = await setup();
		await t.mention("What can you do?", toolUse("show_help", {}), text("Sure"));
		expectLast(t, "post", "Development requests");

		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await t.say("もう一度");
		errors.mockRestore();
		expectLast(t, "post", "reach the conversation model");
		expectNoJapanese(t.slack.outbound);
	});
});

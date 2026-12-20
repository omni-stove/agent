import type { ErrandService } from "@agent/errand-contract";
import type Anthropic from "@anthropic-ai/sdk";
import type { ModalElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import { SlackPeople } from "../people/slack";
import {
	fakeGitHubOperations,
	fakeUsers,
	threadDatabase,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import type { Env } from "../types";
import {
	SURVEY_ADD_ACTION,
	SURVEY_ANSWER_ACTION,
	SURVEY_SEND_ACTION,
} from "./card";
import { StoreSurveyDesk } from "./desk";
import { SURVEY_CHOICE_FIELD } from "./modal";
import { ChatSurveyPoster, type SurveyChat } from "./poster";
import { surveysTurnedOff, sweepSurveys } from "./service";
import { SlackSurveyDirectory } from "./slack";
import { D1SurveyStore } from "./store";
import type { Survey } from "./types";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(year: number, month: number, day: number, hour = 0, minute = 0) {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

const TEAM = "T0ACME";
const CHANNEL = "C0GENERAL";
const THREAD_TS = "1700000000.000100";
const THREAD_ID = `slack:${CHANNEL}:${THREAD_TS}`;
const ORIGIN = "https://agent.example.com";
const ALICE = "UALICE001";
const BOB = "UBOB00001";
const CAROL = "UCAROL001";
const DAVE = "UDAVE0001";
const ERIN = "UERIN0001";
const DESIGN = "SDESIGN01";
const DESIGN_MENTION = `<!subteam^${DESIGN}|@design>`;
// Wednesday, December 16, 2026, 10:00 JST.
const NOW = jst(2026, 12, 16, 10);
// Slack notifies for these; a channel link (`<#C…>`) notifies no one.
const NOTIFYING = /<@[UW][A-Z0-9]+|<!subteam\^|<!(?:here|channel|everyone)/;

type Scripted = Pick<Anthropic.Messages.Message, "content" | "stop_reason">;
type ModelRequest = Anthropic.Messages.MessageCreateParamsNonStreaming;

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

function scriptedMessages() {
	const script: Scripted[] = [];
	const requests: ModelRequest[] = [];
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

/**
 * Slack's Web API as `SlackPeople` reads it: a workspace of five people, the user group デザインチーム (bob, carol and
 * dave) and the public channel general that everyone is in.
 */
function fakeSlackApi(): typeof fetch {
	const user = (id: string, name: string, realName: string) => ({
		id,
		name,
		team_id: TEAM,
		real_name: realName,
		profile: { display_name: realName, real_name: realName },
	});
	const users = [
		user(ALICE, "alice", "Alice Ando"),
		user(BOB, "bob", "Bob Baba"),
		user(CAROL, "carol", "Carol Chiba"),
		user(DAVE, "dave", "Dave Doi"),
		user(ERIN, "erin", "Erin Endo"),
	];
	const bodies: Record<string, unknown> = {
		"users.list": { ok: true, members: users },
		"usergroups.list": {
			ok: true,
			usergroups: [
				{
					id: DESIGN,
					name: "デザインチーム",
					handle: "design",
					description: "デザインの人たち",
					users: [BOB, CAROL, DAVE],
				},
			],
		},
		"conversations.list": {
			ok: true,
			channels: [
				{
					id: CHANNEL,
					name: "general",
					is_private: false,
					is_archived: false,
				},
			],
		},
		"conversations.members": {
			ok: true,
			members: users.map((each) => each.id),
		},
	};
	return async (input) => {
		const method = new URL(String(input)).pathname.split("/").at(-1) ?? "";
		const body = bodies[method];
		if (body === undefined) {
			throw new Error(`Slack ${method} is not faked`);
		}
		return Response.json(body);
	};
}

function unused(): never {
	throw new Error("not used when asking people");
}

/**
 * The chat ingress over one thread's real {@link ThreadSession}, whose `survey` and the questions' buttons, answer
 * modal and sweep share one desk over D1, Slack's Web API faked behind `SlackPeople`, posting to the fake Slack.
 */
function setup() {
	const { db } = fakeD1();
	let clock = NOW;
	const now = () => clock;
	const settings = new D1SettingsStore(db);
	const slack = fakeSlackChat();
	const api = scriptedMessages();
	const metrics = fakeMetrics();
	const people = new SlackPeople({
		botToken: "xoxb-test",
		slackTeam: async () => TEAM,
		allowGuests: async () => false,
		fetch: fakeSlackApi(),
		now,
		cache: new Map(),
	});
	const directory = new SlackSurveyDirectory(people);
	const store = new D1SurveyStore(db, now);
	let ingress: ChatIngress | null = null;
	const connected = () => {
		if (ingress === null) {
			throw new Error("the ingress is not built yet");
		}
		return ingress;
	};
	const chat: SurveyChat = {
		postInThread: (threadId, message) =>
			connected().postInThread(threadId, message),
		postInChannel: (channelId, card) =>
			connected().surveyChat().postInChannel(channelId, card),
		edit: (threadId, messageId, card) =>
			connected().editInThread(threadId, messageId, card),
	};
	const desk = new StoreSurveyDesk({
		store,
		poster: new ChatSurveyPoster({ chat, labels: directory }),
		names: directory,
		audience: directory,
		isAdmin: async () => false,
		now,
	});
	const errand = {
		searchSlots: unused,
		prepareBooking: unused,
		confirmBooking: unused,
		submitCode: unused,
		cancelBooking: unused,
		getBooking: unused,
	} satisfies ErrandService;
	const session = new ThreadSession({
		env: { DB: db } as unknown as Env,
		run: threadDatabase(),
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		github: fakeGitHubOperations().github,
		messages: api.client,
		users: fakeUsers(),
		settings,
		channels: new ConfigChannelResolver({ channels: [] }),
		channelLocale: () => null,
		events: metrics.eventLog,
		usageLedger: metrics.usageLedger,
		errand,
		bookingScreenshots: () => ({ put: unused }),
		mailbox: { findBookingConfirmation: unused, canSearch: unused },
		calendarEvents: { addEvent: unused, deleteEvent: unused },
		freeBusy: { busyIntervals: unused },
		googleLinks: { find: async () => null },
		surveys: {
			desk,
			surveys: store,
			people,
			names: directory,
			check: async () => ({ ok: true }),
			now,
		},
		now,
	});
	ingress = new ChatIngress({
		threads: async () => session,
		poster: () => slack.poster,
		origin: () => ORIGIN,
		surveys: () => ({
			desk,
			store,
			names: directory,
			turnedOff: (survey) => surveysTurnedOff(settings, survey),
		}),
	});
	slack.connect(ingress);
	let replies = 0;
	const say = async (type: "app_mention" | "message", said: string) => {
		replies += 1;
		await slack.fetch(
			new Request(`${ORIGIN}/webhooks/slack`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					type: "event_callback",
					event: {
						type,
						user: ALICE,
						text: type === "app_mention" ? `<@${BOT_USER_ID}> ${said}` : said,
						channel: CHANNEL,
						ts:
							type === "app_mention"
								? THREAD_TS
								: `1700000000.${String(200 + replies).padStart(6, "0")}`,
						...(type === "app_mention" ? {} : { thread_ts: THREAD_TS }),
					},
				}),
			}),
		);
		await slack.settled();
	};
	const press = async (input: {
		user: string;
		actionId: string;
		value: string;
		channel: string;
		messageId: string;
		threadTs?: string;
	}) => {
		await slack.fetch(
			new Request(`${ORIGIN}/webhooks/slack`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					payload: JSON.stringify({
						type: "block_actions",
						user: { id: input.user },
						channel: { id: input.channel },
						message: {
							ts: input.messageId,
							...(input.threadTs === undefined
								? {}
								: { thread_ts: input.threadTs }),
						},
						actions: [{ action_id: input.actionId, value: input.value }],
					}),
				}),
			}),
		);
		await slack.settled();
	};
	/**
	 * Presses 回答する as `user` and submits the modal it opened with the option at `index`.
	 *
	 * @returns What the submit was answered with, or `null` when no modal opened.
	 */
	const answer = async (survey: Survey, user: string, index: number) => {
		const post = survey.questionPost;
		if (post === null) {
			throw new Error(`the survey ${survey.id} has no question card`);
		}
		const opened: ModalElement[] = [];
		await connected().action({
			actionId: SURVEY_ANSWER_ACTION,
			value: JSON.stringify({ kind: "answer", surveyId: survey.id }),
			user: { userId: user },
			threadId: post.threadId,
			messageId: post.messageId,
			adapter: {
				name: "slack",
				editMessage: async () => {},
			},
			thread: {
				post: async () => {},
				postEphemeral: async (_, message) => {
					slack.outbound.push({
						kind: "ephemeral",
						threadId: post.threadId,
						messageId: "",
						user,
						message,
					});
				},
			},
			openModal: async (modal) => {
				opened.push(modal);
			},
		});
		const [modal] = opened;
		if (modal === undefined) {
			return null;
		}
		return connected().submitSurveyAnswer({
			privateMetadata: modal.privateMetadata,
			values: { [SURVEY_CHOICE_FIELD]: String(index) },
			user: { userId: user },
		});
	};
	return {
		slack,
		api,
		store,
		desk,
		directory,
		settings,
		say,
		press,
		answer,
		setClock: (at: number) => {
			clock = at;
		},
		sweep: () => sweepSurveys({ store, desk, directory }, settings, now),
	};
}

/** The turn a request to the model ends with, as JSON. */
function promptOf(request: ModelRequest | undefined): string {
	return JSON.stringify(request?.messages.at(-1)?.content ?? null);
}

/** What the agent sent, as text: a card's JSON or a post's Markdown. */
function written(entry: SlackOutbound): string {
	const { message } = entry;
	if (typeof message === "string") {
		return message;
	}
	return isCard(message) ? JSON.stringify(message) : message.markdown;
}

/** The cards the agent posted in `threadId`, oldest first, with their message IDs. */
function cardsIn(outbound: readonly SlackOutbound[], threadId: string) {
	return outbound.flatMap((entry) =>
		entry.kind === "post" &&
		entry.threadId === threadId &&
		isCard(entry.message)
			? [{ messageId: entry.messageId, text: written(entry) }]
			: [],
	);
}

/** The value of the button `actionId` on a card, as written in its JSON. */
function buttonValue(card: string, actionId: string): string {
	const values: string[] = [];
	const walk = (node: unknown) => {
		if (Array.isArray(node)) {
			node.forEach(walk);
			return;
		}
		if (typeof node !== "object" || node === null) {
			return;
		}
		const record = node as Record<string, unknown>;
		if (record.id === actionId && typeof record.value === "string") {
			values.push(record.value);
		}
		Object.values(record).forEach(walk);
	};
	walk(JSON.parse(card));
	const [value] = values;
	if (value === undefined) {
		throw new Error(`no ${actionId} on ${card}`);
	}
	return value;
}

/** The one question of the thread at `status`. */
async function only(
	store: D1SurveyStore,
	status: Survey["status"],
): Promise<Survey> {
	const surveys = await store.inThread({ threadId: THREAD_ID, limit: 10 });
	const survey = surveys.find((each) => each.status === status);
	if (survey === undefined) {
		throw new Error(`no survey is ${status}`);
	}
	return survey;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("質問を頼んでから集計まで", () => {
	it("頼む → 直す → 送る → 答える → 催促 → 答える → 集計が通しで動き、送るまでは誰にも通知しない", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const t = setup();

		t.api.script.push(
			toolUse("survey", {
				operation: "create",
				to: [{ name: DESIGN_MENTION }],
				question: "新しいロゴは A と B のどちらがいい？",
				options: ["A", "B"],
				deadline: "2026-12-18",
			}),
			text("確認カードを出しました"),
		);
		await t.say(
			"app_mention",
			`${DESIGN_MENTION} に金曜までに、新しいロゴは A と B のどちらがいいか聞いて`,
		);
		expect(promptOf(t.api.requests[0])).toContain(DESIGN);
		const drafted = cardsIn(t.slack.outbound, THREAD_ID);
		expect(drafted).toHaveLength(1);
		expect(drafted[0]?.text).toContain("デザインチーム（3 人）");
		expect(drafted[0]?.text).toContain("対象者は 3 人");

		t.api.script.push(
			toolUse("survey", {
				operation: "revise",
				exclude: [{ name: "carol" }],
			}),
			text("差し替えました"),
		);
		await t.say("message", "carol は外して");
		expect(promptOf(t.api.requests[2])).toContain(
			'\\"status\\": \\"pending\\"',
		);
		const cards = cardsIn(t.slack.outbound, THREAD_ID);
		expect(cards).toHaveLength(2);
		const superseded = t.slack.outbound.find(
			(entry) =>
				entry.kind === "edit" && entry.messageId === cards[0]?.messageId,
		);
		expect(superseded && written(superseded)).toContain("差し替えた");
		const confirmation = cards[1];
		if (confirmation === undefined) {
			throw new Error("no new confirmation card");
		}
		expect(confirmation.text).toContain("対象者は 2 人");
		expect(confirmation.text).toContain("外した人: Carol Chiba");

		const beforeSending = t.slack.outbound.map(written);
		expect(beforeSending.filter((each) => NOTIFYING.test(each))).toEqual([]);

		await t.press({
			user: BOB,
			actionId: SURVEY_SEND_ACTION,
			value: buttonValue(confirmation.text, SURVEY_SEND_ACTION),
			channel: CHANNEL,
			messageId: confirmation.messageId,
			threadTs: THREAD_TS,
		});
		expect(await only(t.store, "pending")).toBeDefined();
		expect(
			t.slack.outbound.filter(
				(entry) => entry.kind === "ephemeral" && entry.user === BOB,
			),
		).toHaveLength(1);

		await t.press({
			user: ALICE,
			actionId: SURVEY_SEND_ACTION,
			value: buttonValue(confirmation.text, SURVEY_SEND_ACTION),
			channel: CHANNEL,
			messageId: confirmation.messageId,
			threadTs: THREAD_TS,
		});
		const open = await only(t.store, "open");
		const questionCards = cardsIn(t.slack.outbound, `slack:${CHANNEL}:`);
		expect(questionCards).toHaveLength(1);
		const question = questionCards[0]?.text ?? "";
		expect(question).toContain(`<@${BOB}>`);
		expect(question).toContain(`<@${DAVE}>`);
		expect(question).not.toContain(CAROL);
		expect(question).not.toContain("subteam");

		await expect(t.answer(open, BOB, 0)).resolves.toBeUndefined();
		const rewritten = t.slack.outbound
			.filter(
				(entry) =>
					entry.kind === "edit" &&
					entry.messageId === questionCards[0]?.messageId,
			)
			.map(written);
		expect(rewritten).not.toEqual([]);
		for (const each of rewritten) {
			expect(each).not.toContain("subteam");
			expect(each).toContain(`<@${DAVE}>`);
		}
		await expect(t.answer(open, CAROL, 0)).resolves.toBeNull();
		expect(
			t.slack.outbound.filter(
				(entry) => entry.kind === "ephemeral" && entry.user === CAROL,
			),
		).toHaveLength(1);

		// Thursday 17:56 JST, just past the reminder at 17:55.
		t.setClock(jst(2026, 12, 17, 17, 56));
		await expect(t.sweep()).resolves.toMatchObject({ reminded: 1 });
		const questionThread = open.questionPost?.threadId ?? "";
		const reminders = t.slack.outbound.filter(
			(entry) =>
				entry.kind === "post" &&
				entry.threadId === questionThread &&
				!isCard(entry.message),
		);
		expect(reminders.map(written)).toEqual([
			expect.stringContaining(`<@${DAVE}>`),
		]);
		expect(written(reminders[0] as SlackOutbound)).not.toContain(BOB);

		await expect(t.answer(open, DAVE, 1)).resolves.toBeUndefined();
		const closed = await only(t.store, "closed");
		expect(closed.id).toBe(open.id);
		const results = t.slack.outbound
			.filter(
				(entry) =>
					entry.kind === "post" &&
					entry.threadId === THREAD_ID &&
					!isCard(entry.message),
			)
			.map(written)
			.filter((each) => each.includes("の集計"));
		expect(results).toHaveLength(1);
		expect(results[0]).toContain(`<@${ALICE}>`);
		expect(results[0]).toContain("• A: 1 人（Bob Baba）");
		expect(results[0]).toContain("• B: 1 人（Dave Doi）");
		expect(results[0]).toContain("全員が答えた");
	});

	it("送った後に足す人は、確認カードの［加える］でだけ加わり、その人にだけ知らせる", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const t = setup();
		t.api.script.push(
			toolUse("survey", {
				operation: "create",
				to: [{ name: "bob" }],
				question: "勉強会に出る？",
				options: ["出る", "出ない"],
				deadline: "2026-12-18",
			}),
			text("確認カードを出しました"),
		);
		await t.say("app_mention", "bob に勉強会に出るか聞いて");
		const [confirmation] = cardsIn(t.slack.outbound, THREAD_ID);
		await t.press({
			user: ALICE,
			actionId: SURVEY_SEND_ACTION,
			value: buttonValue(confirmation?.text ?? "", SURVEY_SEND_ACTION),
			channel: CHANNEL,
			messageId: confirmation?.messageId ?? "",
			threadTs: THREAD_TS,
		});
		const open = await only(t.store, "open");

		t.api.script.push(
			toolUse("survey", { operation: "revise", to: [{ name: "erin" }] }),
			text("加えるカードを出しました"),
		);
		await t.say("message", "erin も加えて");
		const addition = cardsIn(t.slack.outbound, THREAD_ID).at(-1);
		expect(addition?.text).toContain("Erin Endo");
		expect(addition?.text).not.toMatch(NOTIFYING);
		expect(
			(await t.store.targets(open.id)).map((target) => target.userId),
		).toEqual([BOB]);

		await t.press({
			user: ALICE,
			actionId: SURVEY_ADD_ACTION,
			value: buttonValue(addition?.text ?? "", SURVEY_ADD_ACTION),
			channel: CHANNEL,
			messageId: addition?.messageId ?? "",
			threadTs: THREAD_TS,
		});
		expect(
			(await t.store.targets(open.id)).map((target) => target.userId),
		).toEqual([BOB, ERIN]);
		const told = t.slack.outbound.filter(
			(entry) =>
				entry.kind === "post" && entry.threadId === open.questionPost?.threadId,
		);
		expect(told.map(written)).toEqual([expect.stringContaining(`<@${ERIN}>`)]);
		expect(written(told[0] as SlackOutbound)).not.toContain(BOB);
	});

	it("surveys を止めたチャンネルでは、確認カードの［送る］でも送らず、催促もしない", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const t = setup();
		t.api.script.push(
			toolUse("survey", {
				operation: "create",
				to: [{ name: "bob" }],
				question: "勉強会に出る？",
				options: ["出る", "出ない"],
				deadline: "2026-12-18",
			}),
			text("確認カードを出しました"),
		);
		await t.say("app_mention", "bob に勉強会に出るか聞いて");
		const [confirmation] = cardsIn(t.slack.outbound, THREAD_ID);
		await t.settings.setChannelDisabledTools(
			{ platform: "slack", channelId: CHANNEL },
			["surveys"],
			"admin-gh",
		);
		await t.press({
			user: ALICE,
			actionId: SURVEY_SEND_ACTION,
			value: buttonValue(confirmation?.text ?? "", SURVEY_SEND_ACTION),
			channel: CHANNEL,
			messageId: confirmation?.messageId ?? "",
			threadTs: THREAD_TS,
		});
		expect(await only(t.store, "pending")).toBeDefined();
		expect(cardsIn(t.slack.outbound, `slack:${CHANNEL}:`)).toEqual([]);
		expect(
			t.slack.outbound
				.filter((entry) => entry.kind === "ephemeral")
				.map(written),
		).toEqual([expect.stringContaining("止められている")]);
	});
});

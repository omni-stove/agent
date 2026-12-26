import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload, NoticePoster } from "../agents/thread-session";
import type { AgendaEvent } from "../google/calendar-agenda";
import { readMeetingPrep } from "../meeting-prep/actions";
import type { MeetingPrepPost } from "../meeting-prep/card";
import type { MeetingPrepOutcome, PreparedMeeting } from "../meeting-prep/prep";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import type { ChatUser, ThreadPost } from "../types";
import type { WeeklyReportOutcome } from "../weekly-report/report";
import {
	handleNotice,
	noticePayload,
	PromptRequesterNotAllowedError,
	WEEKLY_REPORT_SPAN_MS,
	type WeeklyReportRunner,
} from "./notices";
import { MeetingPrepNoteStore } from "./prep-notes";
import { NoticeStore } from "./store";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(
	year: number,
	month: number,
	day: number,
	hour = 0,
	minute = 0,
): number {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

// Friday, December 11, 2026, 17:00 JST.
const FRIDAY = jst(2026, 12, 11, 17);
// Tuesday, December 8, 2026, 8:30 JST.
const MORNING = jst(2026, 12, 8, 8, 30);

const STATUSES = {
	calendar: "read",
	tasks: "read",
	pulls: "read",
	posts: "read",
} as const;

function drafted(draft: string): WeeklyReportOutcome {
	return {
		kind: "drafted",
		draft,
		done: [],
		decided: [],
		next: [],
		statuses: STATUSES,
	};
}

function timed(
	title: string,
	start: number,
	extra: Partial<AgendaEvent> = {},
): AgendaEvent {
	return {
		id: title,
		calendarId: "primary",
		calendarName: "primary",
		calendarAccessRole: "owner",
		title,
		organizerSelf: true,
		attendeeCount: 3,
		...extra,
		allDay: false,
		start,
		end: start + 60 * 60 * 1000,
	} as AgendaEvent;
}

const SECRET_DECISION = "価格は 1 万円に据え置く";
const SECRET_TODO = "見積もりを送り直す";

function ready(): MeetingPrepOutcome {
	return {
		kind: "ready",
		previous: {
			id: "weekly-1201",
			title: "週次定例",
			start: jst(2026, 12, 1, 10),
			htmlLink: "https://calendar.google.com/event?eid=1",
		},
		decisions: [SECRET_DECISION],
		todos: [{ task: SECRET_TODO, owner: "佐藤", completion: "unconfirmed" }],
		sources: [
			{
				title: "週次定例 議事録",
				url: "https://docs.google.com/document/d/1notes/edit",
			},
		],
		unreadSources: [],
		removed: { doneInDocument: 0, doneInTasks: 0 },
		tasks: "checked",
	};
}

const NOT_RECURRING: MeetingPrepOutcome = { kind: "notRecurring" };
const NO_PAST_MEETING: MeetingPrepOutcome = { kind: "noPastMeeting" };

/** Gives every meeting of `given` the prep `outcome` returns for it. */
function prepAll(
	given: readonly AgendaEvent[],
	outcome: (event: AgendaEvent) => MeetingPrepOutcome,
): PreparedMeeting[] {
	return given.map((event) => ({ event, outcome: outcome(event) }));
}

const recurringOnly = (event: AgendaEvent) =>
	event.recurringEventId === undefined ? NOT_RECURRING : ready();

function setup(
	input: {
		now?: number;
		weeklyReport?: WeeklyReportRunner;
		events?: AgendaEvent[];
		prepare?: (events: readonly AgendaEvent[]) => Promise<PreparedMeeting[]>;
		withPrep?: boolean;
	} = {},
) {
	let now = input.now ?? FRIDAY;
	const run = threadDatabase();
	const store = new NoticeStore(run, () => now);
	const notes = new MeetingPrepNoteStore(run, () => now);
	const scheduled: { at: number; payload: NoticePayload }[] = [];
	const scheduleNotice = vi.fn(async (at: Date, payload: NoticePayload) => {
		scheduled.push({ at: at.getTime(), payload });
		return `schedule-${scheduled.length}`;
	});
	const threadPosts: string[] = [];
	const cards: ThreadPost[] = [];
	let failThread = 0;
	const post: NoticePoster = {
		thread: async (markdown) => {
			if (failThread > 0) {
				failThread -= 1;
				throw new Error("Slack is down");
			}
			threadPosts.push(markdown);
		},
		channel: async () => {
			throw new Error("nothing goes to the channel here");
		},
		posts: async (posts) => {
			cards.push(...posts);
		},
	};
	const remembered: { user: ChatUser; markdown: string }[] = [];
	const prepare = vi.fn(
		async ({ events }: { user: ChatUser; events: readonly AgendaEvent[] }) =>
			input.prepare === undefined
				? prepAll(events, ready)
				: input.prepare(events),
	);
	const handler = handleNotice({
		store,
		scheduleNotice,
		channel: async () => null,
		locale: () => "ja",
		agenda: {
			listEvents: async () => ({
				events: input.events ?? [],
				truncated: false,
				calendars: [],
				primaryOnly: false,
			}),
		},
		...(input.weeklyReport === undefined
			? {}
			: { weeklyReport: input.weeklyReport }),
		...(input.withPrep === false ? {} : { meetingPrep: { prepare, notes } }),
		remember: (user, markdown) => remembered.push({ user, markdown }),
		now: () => now,
	});
	return {
		store,
		notes,
		scheduled,
		threadPosts,
		cards,
		remembered,
		prepare,
		deliver: (id: number, attempt = 0) =>
			handler(noticePayload(id, attempt), post),
		failNextThreadPosts: (count: number) => {
			failThread = count;
		},
		setNow: (at: number) => {
			now = at;
		},
	};
}

function weeklyNotice(
	store: NoticeStore,
	at = FRIDAY,
	channels: string[] = ["C0DEV"],
) {
	const notice = store.create({
		timeZone: "Asia/Tokyo",
		createdBy: alice,
		recipients: [alice],
		text: "週報の下書き",
		content: "weekly_report",
		destination: "thread",
		onceAt: null,
		rule: "0 17 * * 5",
		nextAt: at,
		channels,
	});
	store.scheduled(notice.id, at, "schedule-0");
	return notice;
}

function agendaNotice(store: NoticeStore, meetingPrep: boolean) {
	const notice = store.create({
		timeZone: "Asia/Tokyo",
		createdBy: alice,
		recipients: [alice],
		text: "朝の予定まとめ",
		content: "agenda",
		destination: "thread",
		onceAt: null,
		rule: "30 8 * * 1-5",
		nextAt: MORNING,
		meetingPrep,
	});
	store.scheduled(notice.id, MORNING, "schedule-0");
	return notice;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("handleNotice: 週報の下書き", () => {
	it("頼んだ本人の前の 1 週間の下書きを、本人へのメンションつきでスレッドに出し、履歴に残して翌週に回す", async () => {
		const weeklyReport = vi.fn<WeeklyReportRunner>(async () =>
			drafted("**やったこと**\n- 請求書を送った"),
		);
		const { store, deliver, threadPosts, remembered, scheduled } = setup({
			weeklyReport,
		});
		const notice = weeklyNotice(store);

		await deliver(notice.id);

		expect(weeklyReport).toHaveBeenCalledWith({
			user: alice,
			from: FRIDAY - WEEKLY_REPORT_SPAN_MS,
			until: FRIDAY,
			timeZone: "Asia/Tokyo",
			locale: "ja",
			channels: ["C0DEV"],
		});
		expect(threadPosts).toHaveLength(1);
		expect(threadPosts[0]).toMatch(/^<@U1> /);
		expect(threadPosts[0]).toContain("- 請求書を送った");
		expect(threadPosts[0]).toContain("返信してください");
		expect(remembered).toEqual([{ user: alice, markdown: threadPosts[0] }]);
		expect(scheduled).toEqual([
			{ at: jst(2026, 12, 18, 17), payload: noticePayload(notice.id) },
		]);
	});

	it("祝日でも出す", async () => {
		// Thursday, December 31, 2026 is a Japanese day off.
		const holiday = jst(2026, 12, 31, 17);
		const weeklyReport = vi.fn<WeeklyReportRunner>(async () =>
			drafted("- 年末の片付け"),
		);
		const { store, deliver, threadPosts } = setup({
			now: holiday,
			weeklyReport,
		});
		const notice = store.create({
			timeZone: "Asia/Tokyo",
			createdBy: alice,
			text: "週報の下書き",
			content: "weekly_report",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 4",
			nextAt: holiday,
		});

		await deliver(notice.id);

		expect(weeklyReport).toHaveBeenCalledOnce();
		expect(threadPosts).toHaveLength(1);
	});

	it("止めた後は下書きを書かず、何も出さない", async () => {
		const weeklyReport = vi.fn<WeeklyReportRunner>(async () =>
			drafted("- 何か"),
		);
		const { store, deliver, threadPosts, scheduled } = setup({
			weeklyReport,
		});
		const notice = weeklyNotice(store);
		store.cancel(notice.id);

		await deliver(notice.id);

		expect(weeklyReport).not.toHaveBeenCalled();
		expect(threadPosts).toEqual([]);
		expect(scheduled).toEqual([]);
	});

	it("頼んだ人のもの以外は書かない: 文面のリマインダーは下書きを書かずに文を届ける", async () => {
		const weeklyReport = vi.fn<WeeklyReportRunner>(async () =>
			drafted("- 何か"),
		);
		const { store, deliver, threadPosts } = setup({ weeklyReport });
		const notice = store.create({
			timeZone: "Asia/Tokyo",
			createdBy: bob,
			recipients: [bob],
			text: "週報を書く",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: FRIDAY,
		});

		await deliver(notice.id);

		expect(weeklyReport).not.toHaveBeenCalled();
		expect(threadPosts).toEqual(["<@U2> リマインダー: 週報を書く"]);
	});

	it("材料が無い週は下書きを作らなかったことを出す", async () => {
		const { store, deliver, threadPosts } = setup({
			weeklyReport: async () => ({ kind: "noMaterial", statuses: STATUSES }),
		});
		const notice = weeklyNotice(store);

		await deliver(notice.id);

		expect(threadPosts).toHaveLength(1);
		expect(threadPosts[0]).toContain("下書きは作りませんでした");
	});

	it("書けなかったときはそう伝えて次の週に回す", async () => {
		const { store, deliver, threadPosts, scheduled } = setup({
			weeklyReport: async () => {
				throw new Error("Anthropic is down");
			},
		});
		const notice = weeklyNotice(store);

		await deliver(notice.id);

		expect(threadPosts).toHaveLength(1);
		expect(threadPosts[0]).toContain("書けませんでした");
		expect(scheduled.map((each) => each.at)).toEqual([jst(2026, 12, 18, 17)]);
	});

	it("頼んだ人が agent を使えなくなったら止め、そう伝える", async () => {
		const { store, deliver, threadPosts, scheduled } = setup({
			weeklyReport: async () => {
				throw new PromptRequesterNotAllowedError();
			},
		});
		const notice = weeklyNotice(store);

		await deliver(notice.id);

		expect(store.get(notice.id)?.cancelledAt).not.toBeNull();
		expect(threadPosts[0]).toContain("止めました");
		expect(scheduled).toEqual([]);
	});

	it("チャンネルでリマインダーを止めている回は何も出さずに次に回す", async () => {
		const { store, deliver, threadPosts, scheduled } = setup({
			weeklyReport: async () => null,
		});
		const notice = weeklyNotice(store);

		await deliver(notice.id);

		expect(threadPosts).toEqual([]);
		expect(scheduled.map((each) => each.at)).toEqual([jst(2026, 12, 18, 17)]);
	});

	it("投稿に失敗した下書きは、書き直さずに送り直す", async () => {
		const weeklyReport = vi.fn<WeeklyReportRunner>(async () =>
			drafted("- 一度だけ書く"),
		);
		const {
			store,
			deliver,
			threadPosts,
			scheduled,
			failNextThreadPosts,
			setNow,
		} = setup({ weeklyReport });
		const notice = weeklyNotice(store);
		failNextThreadPosts(1);

		await deliver(notice.id);

		expect(threadPosts).toEqual([]);
		const [retry] = scheduled;
		expect(retry?.payload).toEqual(noticePayload(notice.id, 1));
		setNow(retry?.at ?? 0);

		await deliver(notice.id, 1);

		expect(weeklyReport).toHaveBeenCalledOnce();
		expect(threadPosts).toHaveLength(1);
		expect(threadPosts[0]).toContain("- 一度だけ書く");
		expect(store.get(notice.id)?.unpostedResults).toEqual([]);
	});

	it("書き手が無ければ飛ばして次の週に回す", async () => {
		const { store, deliver, threadPosts, scheduled } = setup();
		const notice = weeklyNotice(store);

		await deliver(notice.id);

		expect(threadPosts).toEqual([]);
		expect(scheduled.map((each) => each.at)).toEqual([jst(2026, 12, 18, 17)]);
	});
});

describe("handleNotice: 朝の予定まとめの準備メモ", () => {
	const events = [
		timed("週次定例", jst(2026, 12, 8, 10), { recurringEventId: "weekly" }),
		timed("1on1", jst(2026, 12, 8, 15)),
	];

	it("準備メモを頼んでいない予定まとめは、今までと同じ文だけを出し、準備メモを書かない", async () => {
		const withPrep = setup({ now: MORNING, events });
		const without = setup({ now: MORNING, events, withPrep: false });
		const asked = agendaNotice(withPrep.store, false);
		const plain = agendaNotice(without.store, false);

		await withPrep.deliver(asked.id);
		await without.deliver(plain.id);

		expect(withPrep.threadPosts).toEqual(without.threadPosts);
		expect(withPrep.prepare).not.toHaveBeenCalled();
		expect(withPrep.cards).toEqual([]);
	});

	it("準備メモ付きでも予定まとめの文は変わらず、前回の記録がある会議にだけボタンを出す", async () => {
		const plain = setup({ now: MORNING, events, withPrep: false });
		await plain.deliver(agendaNotice(plain.store, false).id);
		const { store, deliver, threadPosts, cards, prepare } = setup({
			now: MORNING,
			events,
			prepare: async (given) => prepAll(given, recurringOnly),
		});
		const notice = agendaNotice(store, true);

		await deliver(notice.id);

		expect(threadPosts).toEqual(plain.threadPosts);
		expect(prepare).toHaveBeenCalledWith({ user: alice, events });
		expect(cards).toHaveLength(1);
		const card = cards[0] as MeetingPrepPost;
		expect(card.kind).toBe("meeting_prep");
		expect(card.owner).toEqual(alice);
		expect(card.meetings).toEqual([
			{ noteId: expect.any(Number), label: "10:00 週次定例" },
		]);
	});

	it("議事録の中身はスレッドの投稿にもカードにも出さず、押した本人にだけ見せる", async () => {
		const { store, deliver, threadPosts, cards, notes } = setup({
			now: MORNING,
			events,
		});
		const notice = agendaNotice(store, true);

		await deliver(notice.id);

		const posted = JSON.stringify({ threadPosts, cards });
		expect(posted).not.toContain(SECRET_DECISION);
		expect(posted).not.toContain(SECRET_TODO);
		expect(posted).not.toContain("1notes");
		const card = cards[0] as MeetingPrepPost;
		const [first] = card.meetings;

		const shown = readMeetingPrep(
			notes,
			{ noteId: first?.noteId ?? 0 },
			alice,
			"ja",
		);
		expect(shown.kind).toBe("show");
		const markdown = shown.kind === "show" ? shown.markdown : "";
		expect(markdown).toContain(SECRET_DECISION);
		expect(markdown).toContain(`${SECRET_TODO}（担当: 佐藤）［完了は未確認］`);

		const other = readMeetingPrep(
			notes,
			{ noteId: first?.noteId ?? 0 },
			bob,
			"ja",
		);
		expect(other.kind).toBe("rejected");
		expect(JSON.stringify(other)).not.toContain(SECRET_DECISION);
		expect(JSON.stringify(other)).not.toContain(SECRET_TODO);
	});

	it("前回の記録がある会議が無ければボタンを出さない", async () => {
		const { store, deliver, cards, threadPosts } = setup({
			now: MORNING,
			events,
			prepare: async (given) => prepAll(given, () => NO_PAST_MEETING),
		});

		await deliver(agendaNotice(store, true).id);

		expect(threadPosts).toHaveLength(1);
		expect(cards).toEqual([]);
	});

	it("準備メモが書けなくても予定まとめは出し、次の朝に回す", async () => {
		const { store, deliver, cards, threadPosts, scheduled } = setup({
			now: MORNING,
			events,
			prepare: async () => {
				throw new Error("Google is down");
			},
		});

		await deliver(agendaNotice(store, true).id);

		expect(threadPosts).toHaveLength(1);
		expect(cards).toEqual([]);
		expect(scheduled.map((each) => each.at)).toEqual([jst(2026, 12, 9, 8, 30)]);
	});
});

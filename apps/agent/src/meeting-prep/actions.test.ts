import { describe, expect, it, vi } from "vitest";
import {
	MeetingPrepNoteStore,
	PREP_NOTE_RETENTION_MS,
} from "../notices/prep-notes";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import { handleMeetingPrepAction, readMeetingPrep } from "./actions";
import {
	MEETING_PREP_ACTION_PREFIX,
	meetingPrepCard,
	parseMeetingPrepAction,
} from "./card";

const BODY = "**週次定例** の準備メモ\n- 価格は据え置く";

function notesWithOne(now = 1_000_000) {
	let at = now;
	const run = threadDatabase();
	run(
		"INSERT INTO notices (created_by_platform, created_by_user_id, text, content, destination, rule, next_at, created_at) VALUES ('slack', 'U1', '朝の予定まとめ', 'agenda', 'thread', '30 8 * * 1-5', 1, 0)",
	);
	const notes = new MeetingPrepNoteStore(run, () => at);
	const note = notes.add({
		noticeId: 1,
		owner: alice,
		title: "週次定例",
		body: BODY,
	});
	return {
		notes,
		note,
		setNow: (next: number) => {
			at = next;
		},
	};
}

function pressEvent(userId: string, noteId: number, adapter = "slack") {
	const told: { user: string; message: string; options: unknown }[] = [];
	const posted: string[] = [];
	return {
		told,
		posted,
		event: {
			actionId: `${MEETING_PREP_ACTION_PREFIX}${noteId}`,
			value: JSON.stringify({ noteId }),
			user: { userId },
			threadId: "slack:C0DEV:1.0",
			messageId: "m1",
			adapter: {
				name: adapter,
				editMessage: vi.fn(async () => undefined),
			},
			thread: {
				post: async (message: string) => {
					posted.push(message);
				},
				postEphemeral: async (
					user: string,
					message: string,
					options: { fallbackToDM: boolean },
				) => {
					told.push({ user, message, options });
				},
			},
		},
	};
}

describe("readMeetingPrep", () => {
	it("予定まとめを頼んだ本人にだけ中身を返す", () => {
		const { notes, note } = notesWithOne();

		expect(readMeetingPrep(notes, { noteId: note.id }, alice, "ja")).toEqual({
			kind: "show",
			markdown: BODY,
		});
		const other = readMeetingPrep(notes, { noteId: note.id }, bob, "ja");
		expect(other.kind).toBe("rejected");
		expect(JSON.stringify(other)).not.toContain("価格は据え置く");
	});

	it("別の platform の同じ ID の人にも見せない", () => {
		const { notes, note } = notesWithOne();

		const discord = { platform: "discord", userId: alice.userId } as const;
		const outcome = readMeetingPrep(notes, { noteId: note.id }, discord, "ja");
		expect(outcome.kind).toBe("rejected");
	});

	it("残しておく期間を過ぎた準備メモは無いものとして答える", () => {
		const { notes, note, setNow } = notesWithOne();
		setNow(1_000_000 + PREP_NOTE_RETENTION_MS + 1);

		const outcome = readMeetingPrep(notes, { noteId: note.id }, alice, "ja");

		expect(outcome).toEqual({
			kind: "rejected",
			reason: expect.stringContaining("もうありません"),
		});
	});
});

describe("handleMeetingPrepAction", () => {
	it("押した本人にだけ見える形で中身を出し、スレッドには投稿しない", async () => {
		const { notes, note } = notesWithOne();
		const { event, told, posted } = pressEvent(alice.userId, note.id);

		const handled = await handleMeetingPrepAction(
			event,
			async (payload, user) => readMeetingPrep(notes, payload, user, "ja"),
			"ja",
		);

		expect(handled).toBe(true);
		expect(told).toEqual([
			{ user: alice.userId, message: BODY, options: { fallbackToDM: false } },
		]);
		expect(posted).toEqual([]);
		expect(event.adapter.editMessage).not.toHaveBeenCalled();
	});

	it("本人以外が押しても中身は見えず、その人にだけ見られないことを伝える", async () => {
		const { notes, note } = notesWithOne();
		const { event, told, posted } = pressEvent(bob.userId, note.id);

		await handleMeetingPrepAction(
			event,
			async (payload, user) => readMeetingPrep(notes, payload, user, "ja"),
			"ja",
		);

		expect(told).toHaveLength(1);
		expect(told[0]?.user).toBe(bob.userId);
		expect(told[0]?.message).not.toContain("価格は据え置く");
		expect(told[0]?.message).toContain("本人だけ");
		expect(posted).toEqual([]);
	});

	it("Slack 以外では中身を読まずに見られないことを伝える", async () => {
		const { note } = notesWithOne();
		const { event, told } = pressEvent(alice.userId, note.id, "discord");
		const press = vi.fn();

		await handleMeetingPrepAction(event, press, "ja");

		expect(press).not.toHaveBeenCalled();
		expect(told[0]?.message).toContain("Slack でだけ");
	});

	it("準備メモのボタンでなければ扱わない", async () => {
		const { event } = pressEvent(alice.userId, 1);
		const press = vi.fn();

		const other = { ...event, actionId: "meeting:pick:0" };
		expect(await handleMeetingPrepAction(other, press, "ja")).toBe(false);
		expect(press).not.toHaveBeenCalled();
	});
});

describe("prep card", () => {
	it("ボタンの値を読み、壊れた値は読まない", () => {
		const valid = JSON.stringify({ noteId: 3 });
		const negative = JSON.stringify({ noteId: -1 });
		expect(parseMeetingPrepAction("prep:3", valid)).toEqual({ noteId: 3 });
		expect(parseMeetingPrepAction("prep:3", "{")).toBeNull();
		expect(parseMeetingPrepAction("prep:3", negative)).toBeNull();
		expect(parseMeetingPrepAction("meeting:3", valid)).toBeNull();
	});

	it("カードには会議の名前とボタンだけを載せる", () => {
		const card = meetingPrepCard(
			{
				kind: "meeting_prep",
				owner: alice,
				meetings: [{ noteId: 7, label: "10:00 週次定例" }],
			},
			"ja",
		);

		const text = JSON.stringify(card);
		expect(text).toContain("10:00 週次定例");
		expect(text).toContain("prep:7");
		expect(text).toContain("<@U1>");
	});
});

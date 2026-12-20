import { describe, expect, it } from "vitest";
import { D1ChannelNoteStore } from "../../channel-notes/store";
import { fakeD1 } from "../../d1.test-helper";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import {
	type ChannelNoteInput,
	channelNoteTool,
	MAX_NOTE_LENGTH,
	MAX_NOTES_PER_CHANNEL,
} from "./channel-note";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

function setup() {
	const { db, sqlite } = fakeD1();
	let now = 1000;
	const storeOf = (channelId: string) =>
		new D1ChannelNoteStore(db, { platform: "slack", channelId }, () => now);
	const toolOf = (channelId: string) =>
		channelNoteTool({ notes: storeOf(channelId) });
	const tool = toolOf("C0DEV");
	return {
		sqlite,
		storeOf,
		toolOf,
		tick: () => {
			now += 1000;
		},
		run: (input: ChannelNoteInput, user: ChatUser = alice) =>
			tool.run(input, {
				user,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as ToolContext),
	};
}

const MINUTES = {
	operation: "save",
	text: "議事録は Notion の「定例」ページの下に作る",
} as const;

describe("channel_note", () => {
	it("save で番号を付けて残し、本文と番号を返信に出す", async () => {
		const t = setup();
		const saved = await t.run(MINUTES);
		expect(saved.reply).toBe(
			"このチャンネルの覚え書き #1 を残しました\n> 議事録は Notion の「定例」ページの下に作る",
		);
		expect(saved.notes[0]).toEqual({
			number: 1,
			body: "議事録は Notion の「定例」ページの下に作る",
			createdBy: "U0ALICE",
			updatedBy: "U0ALICE",
			createdAt: 1000,
			updatedAt: 1000,
		});
		expect((await t.run({ operation: "list" })).reply).toBe(
			"このチャンネルの覚え書きは 1 件です\n- #1: 議事録は Notion の「定例」ページの下に作る",
		);
	});

	it("1 件も無ければ、無いと答える", async () => {
		expect((await setup().run({ operation: "list" })).reply).toBe(
			"このチャンネルの覚え書きはまだありません",
		);
	});

	it("別のチャンネルの覚え書きは見えず、変えも消しもできない", async () => {
		const t = setup();
		await t.run(MINUTES);
		const other = t.toolOf("C0OTHER");
		const context = {
			user: bob,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		} as ToolContext;
		expect((await other.run({ operation: "list" }, context)).notes).toEqual([]);
		await expect(
			other.run({ operation: "update", number: 1, text: "書き換え" }, context),
		).rejects.toThrow("#1 はありません");
		await expect(
			other.run({ operation: "delete", number: 1 }, context),
		).rejects.toThrow("#1 はありません");
		expect((await other.run(MINUTES, context)).notes[0]?.number).toBe(1);
		const kept = await t.storeOf("C0DEV").list();
		expect(kept.map((note) => note.body)).toEqual([MINUTES.text]);
	});

	it("update は本文を置き換え、最後に変えた人と日時を残す。書いた人はそのまま", async () => {
		const t = setup();
		await t.run(MINUTES);
		t.tick();
		const updated = await t.run(
			{
				operation: "update",
				number: 1,
				text: "議事録は Google ドキュメントで作る",
			},
			bob,
		);
		expect(updated.reply).toBe(
			"このチャンネルの覚え書き #1 を変更しました\n> 議事録は Google ドキュメントで作る",
		);
		expect(updated.notes[0]).toMatchObject({
			createdBy: "U0ALICE",
			updatedBy: "U0BOB",
			createdAt: 1000,
			updatedAt: 2000,
		});
	});

	it("delete は消した本文と番号を返し、無い番号ならある番号を教える", async () => {
		const t = setup();
		await t.run(MINUTES);
		await t.run({ operation: "save", text: "週報は金曜に出す" });
		await expect(t.run({ operation: "delete", number: 9 })).rejects.toThrow(
			"あるのは #1・#2 です",
		);
		expect((await t.run({ operation: "delete", number: 1 })).reply).toBe(
			"このチャンネルの覚え書き #1 を消しました\n> 議事録は Notion の「定例」ページの下に作る",
		);
		expect(
			(await t.run({ operation: "list" })).notes.map((note) => note.number),
		).toEqual([2]);
	});

	it("消した番号は、いちばん大きい番号でも使い回さない", async () => {
		const t = setup();
		await t.run(MINUTES);
		await t.run({ operation: "save", text: "週報は金曜に出す" });
		await t.run({ operation: "delete", number: 2 });
		expect(
			(await t.run({ operation: "save", text: "締めは月末" })).notes[0]?.number,
		).toBe(3);
		await t.run({ operation: "delete", number: 1 });
		await t.run({ operation: "delete", number: 3 });
		expect(
			(await t.run({ operation: "save", text: "締めは月末" })).notes[0]?.number,
		).toBe(4);
	});

	it(`${MAX_NOTES_PER_CHANNEL + 1} 件目は整理を頼んで断り、何も残さない。消せばまた残せる`, async () => {
		const t = setup();
		for (let i = 1; i <= MAX_NOTES_PER_CHANNEL; i++) {
			await t.run({ operation: "save", text: `覚え書き ${i}` });
		}
		const refused = await t
			.run({ operation: "save", text: "もう 1 件" })
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ToolError);
		expect((refused as ToolError).final).toBe(true);
		expect((refused as ToolError).message).toBe(
			`このチャンネルの覚え書きは ${MAX_NOTES_PER_CHANNEL} 件でいっぱいなので、残せませんでした。要らなくなったものを消すか、いくつかを 1 件にまとめてから、もう一度頼んでください`,
		);
		expect(
			t.sqlite.prepare("SELECT COUNT(*) AS count FROM channel_notes").get(),
		).toEqual({ count: MAX_NOTES_PER_CHANNEL });
		expect(
			t.sqlite.prepare("SELECT last_number FROM channel_note_counters").get(),
		).toEqual({ last_number: MAX_NOTES_PER_CHANNEL });

		await t.run({ operation: "delete", number: 5 });
		expect(
			(await t.run({ operation: "save", text: "もう 1 件" })).notes[0]?.number,
		).toBe(MAX_NOTES_PER_CHANNEL + 1);
	});

	it(`${MAX_NOTE_LENGTH} 字までは残し、${MAX_NOTE_LENGTH + 1} 字は断る`, async () => {
		const t = setup();
		expect(
			(await t.run({ operation: "save", text: "あ".repeat(MAX_NOTE_LENGTH) }))
				.notes[0]?.body,
		).toHaveLength(MAX_NOTE_LENGTH);
		await expect(
			t.run({ operation: "save", text: "あ".repeat(MAX_NOTE_LENGTH + 1) }),
		).rejects.toThrow(`1 件 ${MAX_NOTE_LENGTH} 文字以内`);
		await expect(
			t.run({
				operation: "update",
				number: 1,
				text: "あ".repeat(MAX_NOTE_LENGTH + 1),
			}),
		).rejects.toThrow(`1 件 ${MAX_NOTE_LENGTH} 文字以内`);
		expect((await t.storeOf("C0DEV").list())[0]?.body).toHaveLength(
			MAX_NOTE_LENGTH,
		);
	});

	it.each<[string, ChannelNoteInput, string]>([
		["本文が無い", { operation: "save", text: "  " }, "本文がありません"],
		[
			"update に番号が無い",
			{ operation: "update", text: "a" },
			"番号を 1 以上の整数で",
		],
		[
			"番号が整数でない",
			{ operation: "delete", number: 1.5 },
			"番号を 1 以上の整数で",
		],
		["知らない operation", { operation: "copy" as never }, "operation は"],
	])("%sなら断る", async (_, input, message) => {
		await expect(setup().run(input)).rejects.toThrow(message);
	});
});

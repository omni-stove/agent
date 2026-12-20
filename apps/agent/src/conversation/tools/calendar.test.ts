import { describe, expect, it, vi } from "vitest";
import type { MeetingDesk } from "../../meetings/desk";
import { alice } from "../../questions/thread.test-helper";
import type { Env, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	type CalendarInput,
	type CalendarToolDeps,
	calendarTool,
	hasCalendarOperations,
} from "./calendar";

// 2026-12-10 (Thu) 08:30 JST.
const NOW = Date.parse("2026-12-10T08:30+09:00");

// Joined at run time so that a search of the source for the replaced tools' names finds none.
const OLD_NAMES = [
	["list", "calendar", "events"],
	["change", "calendar", "event"],
	["find", "meeting", "slots"],
].map((parts) => parts.join("_"));

function context(locale: "ja" | "en" = "ja"): ToolContext {
	return {
		timeZone: "Asia/Tokyo",
		env: {} as Env,
		threadId: "slack:C1:1.0",
		user: alice,
		files: [],
		locale,
	};
}

/** Every part of the deps, each a fake that records its calls. */
function parts() {
	const agenda = {
		listEvents: vi.fn(async () => ({
			events: [],
			truncated: false,
			calendars: [
				{
					id: "primary",
					name: "alice@example.com",
					accessRole: "owner" as const,
				},
			],
			primaryOnly: false,
		})),
	};
	const changes = {
		propose: vi.fn(async () => ({
			kind: "refused" as const,
			refusal: "not_linked" as const,
		})),
	};
	const propose = vi.fn();
	const meetings = { propose } as unknown as MeetingDesk;
	return { agenda, changes, meetings, propose };
}

type Part = "agenda" | "changes" | "meetings";

/** The deps with only `given` of the parts. */
function depsWith(given: readonly Part[]): CalendarToolDeps {
	const all = parts();
	return {
		...(given.includes("agenda") ? { agenda: all.agenda } : {}),
		...(given.includes("changes") ? { changes: all.changes } : {}),
		...(given.includes("meetings") ? { meetings: all.meetings } : {}),
		now: () => NOW,
	};
}

const COMBINATIONS: Part[][] = [
	["agenda"],
	["changes"],
	["meetings"],
	["agenda", "changes"],
	["agenda", "meetings"],
	["changes", "meetings"],
	["agenda", "changes", "meetings"],
];

function schemaOf(deps: CalendarToolDeps) {
	return calendarTool(deps).inputSchema as unknown as {
		properties: Record<string, { enum?: unknown; description?: string }>;
		required?: string[];
	};
}

describe("calendarTool: deps による操作の絞り込み", () => {
	it.each<[Part[], string[], string[]]>([
		[["agenda"], ["list"], ["operation", "date_from", "date_to", "calendar"]],
		[
			["changes"],
			["create", "update", "delete", "respond"],
			[
				"operation",
				"title",
				"event_id",
				"calendar_id",
				"start",
				"end",
				"location",
				"description",
				"response",
			],
		],
		[
			["meetings"],
			["find_slots"],
			[
				"operation",
				"date_from",
				"date_to",
				"title",
				"duration_minutes",
				"attendee_user_ids",
				"minutes_doc",
			],
		],
		[
			["agenda", "changes", "meetings"],
			["list", "create", "update", "delete", "respond", "find_slots"],
			[
				"operation",
				"date_from",
				"date_to",
				"calendar",
				"title",
				"event_id",
				"calendar_id",
				"start",
				"end",
				"location",
				"description",
				"response",
				"duration_minutes",
				"attendee_user_ids",
				"minutes_doc",
			],
		],
	])("%j を渡せば、その操作と項目だけを出す", (given, operations, fields) => {
		const schema = schemaOf(depsWith(given));
		expect(schema.properties.operation?.enum).toEqual(operations);
		expect(Object.keys(schema.properties).sort()).toEqual([...fields].sort());
		expect(schema.required).toEqual(["operation"]);
	});

	it("出していない操作の説明は、tool の説明にもスキーマにも書かない", () => {
		const listOnly = calendarTool(depsWith(["agenda"]));
		expect(listOnly.description).toMatch(/^list reads/);
		expect(JSON.stringify(listOnly)).not.toMatch(
			/find_slots|\b(create|update|delete|respond)\b/,
		);
		const slotsOnly = calendarTool(depsWith(["meetings"]));
		expect(slotsOnly.description).toMatch(/^find_slots finds/);
		expect(JSON.stringify(slotsOnly)).not.toMatch(
			/For list|list reads|\b(create|respond)\b/,
		);
		const changesOnly = calendarTool(depsWith(["changes"]));
		expect(JSON.stringify(changesOnly)).not.toMatch(
			/find_slots|list returned|For list/,
		);
	});

	it("操作で意味の変わる項目は、操作ごとに説明する", () => {
		const { properties } = schemaOf(
			depsWith(["agenda", "changes", "meetings"]),
		);
		expect(properties.date_from?.description).toMatch(
			/^For list: .* For find_slots: /,
		);
		expect(properties.date_to?.description).toMatch(
			/^For list: .* For find_slots: /,
		);
		expect(properties.title?.description).toMatch(
			/^For create: .* For update: .* For find_slots: /,
		);
		expect(properties.event_id?.description).toBe(
			"For update, delete and respond: the event's id as list returned it.",
		);
	});

	it("update・delete・respond の前に list を呼ぶよう、操作名で案内する", () => {
		const tool = calendarTool(depsWith(["agenda", "changes", "meetings"]));
		expect(tool.description).toContain(
			"call list first, in an earlier response",
		);
		expect(tool.description).toContain("use find_slots");
	});

	it("どれも無ければ登録しない", () => {
		expect(hasCalendarOperations({ now: () => NOW })).toBe(false);
		for (const given of COMBINATIONS) {
			expect(hasCalendarOperations(depsWith(given))).toBe(true);
		}
	});
});

describe("calendarTool: 旧3つの tool の名前", () => {
	it.each(COMBINATIONS)(
		"%j を渡したときの説明とスキーマに旧名が無い",
		(...given) => {
			const tool = calendarTool(depsWith(given));
			const shown = JSON.stringify({
				name: tool.name,
				description: tool.description,
				inputSchema: tool.inputSchema,
			});
			for (const name of OLD_NAMES) {
				expect(shown).not.toContain(name);
			}
		},
	);
});

describe("calendarTool: 出していない操作", () => {
	it("出していない操作は、出している操作の一覧を添えて断り、何も呼ばない", async () => {
		const all = parts();
		const tool = calendarTool({ agenda: all.agenda, now: () => NOW });
		const error = await tool
			.run(
				{ operation: "create", title: "歯医者", start: "2026-12-11T10:00" },
				context(),
			)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ToolError);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message: 'operation は list のどれかで指定してください: "create"',
			expected: true,
			final: false,
		});
		expect(all.agenda.listEvents).not.toHaveBeenCalled();
	});

	it("知らない操作や operation の無い入力も、英語のスレッドでは英語で断る", async () => {
		const tool = calendarTool(depsWith(["agenda", "changes", "meetings"]));
		await expect(
			tool.run(
				{ operation: "move" } as unknown as CalendarInput,
				context("en"),
			),
		).rejects.toThrow(
			'Give the operation as one of list, create, update, delete, respond, find_slots: "move"',
		);
		await expect(tool.run({} as CalendarInput, context("en"))).rejects.toThrow(
			"Give the operation as one of list, create, update, delete, respond, find_slots: undefined",
		);
	});
});

describe("calendarTool: 振り分け", () => {
	it("list は予定を読み、変更や日程調整の desk を呼ばない", async () => {
		const all = parts();
		const tool = calendarTool({ ...all, now: () => NOW });
		await expect(
			tool.run({ operation: "list", date_from: "2026-12-11" }, context()),
		).resolves.toMatchObject({
			period: { from: "2026-12-11", to: "2026-12-11" },
			events: [],
		});
		expect(all.agenda.listEvents).toHaveBeenCalledOnce();
		expect(all.changes.propose).not.toHaveBeenCalled();
		expect(all.propose).not.toHaveBeenCalled();
	});

	it("create は予定の変更の desk に送る", async () => {
		const all = parts();
		const tool = calendarTool({ ...all, now: () => NOW });
		await expect(
			tool.run(
				{ operation: "create", title: "歯医者", start: "2026-12-11T10:00" },
				context(),
			),
		).rejects.toThrow(/Google カレンダーを読めません/);
		expect(all.changes.propose).toHaveBeenCalledOnce();
		expect(all.agenda.listEvents).not.toHaveBeenCalled();
	});

	it("find_slots は件名や長さが無ければ断り、日程調整の desk を呼ばない", async () => {
		const all = parts();
		const tool = calendarTool({ ...all, now: () => NOW });
		await expect(
			tool.run({ operation: "find_slots", title: "定例" }, context()),
		).rejects.toBeInstanceOf(ToolError);
		await expect(
			tool.run({ operation: "find_slots", duration_minutes: 30 }, context()),
		).rejects.toBeInstanceOf(ToolError);
		expect(all.propose).not.toHaveBeenCalled();
	});
});

describe("calendarTool: readOnly", () => {
	it("list だけを読むだけと見なし、同じターンの呼び直しで読み直させる", () => {
		const { readOnly } = calendarTool(
			depsWith(["agenda", "changes", "meetings"]),
		);
		if (typeof readOnly !== "function") {
			throw new Error("expected readOnly to decide per input");
		}
		expect(readOnly({ operation: "list" })).toBe(true);
		for (const operation of [
			"create",
			"update",
			"delete",
			"respond",
			"find_slots",
		] as const) {
			expect(readOnly({ operation })).toBe(false);
		}
	});
});

import { describe, expect, it } from "vitest";
import { isToolGroup, toolsOf } from "./tool-groups";

describe("isToolGroup", () => {
	it("グループの名前だけを認め、tool の名前や Object の持ち物は認めない", () => {
		expect(isToolGroup("bookings")).toBe(true);
		expect(isToolGroup("search_hotels")).toBe(false);
		expect(isToolGroup("toString")).toBe(false);
	});
});

describe("toolsOf", () => {
	it("グループの tool をまとめて返す", () => {
		expect(toolsOf(new Set(["expenses", "restaurants"]))).toEqual(
			new Set(["create_freee_expense", "connect_freee", "search_restaurants"]),
		);
	});

	it("日程調整とリマインダーも管理者が止められるグループにある", () => {
		expect(toolsOf(new Set(["meetings", "reminders"]))).toEqual(
			new Set([
				"find_meeting_slots",
				"list_calendar_events",
				"change_calendar_event",
				"set_reminder",
				"list_reminders",
				"cancel_reminder",
			]),
		);
	});

	it("Google Tasks の ToDo は tasks グループにある", () => {
		expect(isToolGroup("tasks")).toBe(true);
		expect(toolsOf(new Set(["tasks"]))).toEqual(
			new Set(["list_tasks", "change_task"]),
		);
	});

	it("提案に答える proposal は proposals グループにある", () => {
		expect(isToolGroup("proposals")).toBe(true);
		expect(toolsOf(new Set(["proposals"]))).toEqual(new Set(["proposal"]));
	});

	it("Gmail の検索と返信の下書きは mail グループにある", () => {
		expect(isToolGroup("mail")).toBe(true);
		expect(toolsOf(new Set(["mail"]))).toEqual(
			new Set(["find_gmail_messages", "draft_gmail_reply"]),
		);
	});
});

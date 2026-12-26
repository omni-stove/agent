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
			new Set(["freee", "search_restaurants"]),
		);
	});

	it("日程調整とリマインダー・別のチャンネルへの投稿も管理者が止められるグループにあり、依頼の request は入らない", () => {
		expect(toolsOf(new Set(["meetings", "reminders"]))).toEqual(
			new Set(["calendar", "reminder", "channel_post"]),
		);
	});

	it("Google Tasks の ToDo は tasks グループにある", () => {
		expect(isToolGroup("tasks")).toBe(true);
		expect(toolsOf(new Set(["tasks"]))).toEqual(new Set(["task"]));
	});

	it("提案に答える proposal は proposals グループにある", () => {
		expect(isToolGroup("proposals")).toBe(true);
		expect(toolsOf(new Set(["proposals"]))).toEqual(new Set(["proposal"]));
	});

	it("質問と回答集めの survey は surveys グループにある", () => {
		expect(isToolGroup("surveys")).toBe(true);
		expect(toolsOf(new Set(["surveys"]))).toEqual(new Set(["survey"]));
	});

	it("手順のチェックリストの checklist は checklists グループにある", () => {
		expect(isToolGroup("checklists")).toBe(true);
		expect(toolsOf(new Set(["checklists"]))).toEqual(new Set(["checklist"]));
	});

	it("社内承認の approval と材料のフォルダの document_folder は approvals グループにある", () => {
		expect(isToolGroup("approvals")).toBe(true);
		expect(toolsOf(new Set(["approvals"]))).toEqual(
			new Set(["approval", "document_folder"]),
		);
	});

	it("メールボックスの検索・返信の下書き・連携と、メールの見張りは mail グループにある", () => {
		expect(isToolGroup("mail")).toBe(true);
		expect(toolsOf(new Set(["mail"]))).toEqual(new Set(["mail", "mail_watch"]));
	});
});

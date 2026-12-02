import { describe, expect, it } from "vitest";
import { parseDisabledTools, toolsOf } from "./tool-groups";

describe("parseDisabledTools", () => {
	it("未設定や空なら何も無効にしない", () => {
		expect(parseDisabledTools(undefined)).toEqual({
			groups: new Set(),
			unknown: [],
		});
		expect(parseDisabledTools("")).toEqual({ groups: new Set(), unknown: [] });
	});

	it("カンマ区切りのグループを前後の空白と空の項目を除いて読み、グループでない名前は unknown に分ける", () => {
		expect(
			parseDisabledTools(" bookings, ,hotels,search_hotels,toString"),
		).toEqual({
			groups: new Set(["bookings", "hotels"]),
			unknown: ["search_hotels", "toString"],
		});
	});
});

describe("toolsOf", () => {
	it("グループの tool をまとめて返す", () => {
		expect(toolsOf(new Set(["expenses", "restaurants"]))).toEqual(
			new Set(["create_freee_expense", "connect_freee", "search_restaurants"]),
		);
	});
});

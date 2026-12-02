import { describe, expect, it } from "vitest";
import { parseDisabledTools, toolsOf } from "./tool-groups";

describe("parseDisabledTools", () => {
	it("未設定や空なら何も無効にしない", () => {
		expect(parseDisabledTools(undefined, "slack")).toEqual({
			groups: new Set(),
			unknown: [],
		});
		expect(parseDisabledTools("", "slack")).toEqual({
			groups: new Set(),
			unknown: [],
		});
	});

	it("カンマ区切りのグループを前後の空白と空の項目を除いて読み、グループでない名前は unknown に分ける", () => {
		expect(
			parseDisabledTools(" bookings, ,hotels,search_hotels,toString", "slack"),
		).toEqual({
			groups: new Set(["bookings", "hotels"]),
			unknown: ["search_hotels", "toString"],
		});
	});

	it("プラットフォームを付けた項目はそのプラットフォームでだけ無効にし、付けない項目はどこでも無効にする", () => {
		const value = "expenses, discord:bookings, slack : hotels";
		expect(parseDisabledTools(value, "discord")).toEqual({
			groups: new Set(["expenses", "bookings"]),
			unknown: [],
		});
		expect(parseDisabledTools(value, "slack")).toEqual({
			groups: new Set(["expenses", "hotels"]),
			unknown: [],
		});
	});

	it("プラットフォームが分からないスレッドでは、プラットフォームを付けない項目だけを読む", () => {
		expect(parseDisabledTools("expenses,discord:bookings", null)).toEqual({
			groups: new Set(["expenses"]),
			unknown: [],
		});
	});

	it("知らないグループを付けた項目は、どのプラットフォームでも無視して unknown に分ける", () => {
		expect(
			parseDisabledTools("slack:search_hotels,discrod:toString", "slack"),
		).toEqual({
			groups: new Set(),
			unknown: ["slack:search_hotels", "discrod:toString"],
		});
	});

	it("知らないプラットフォームに知っているグループを付けた項目は、全プラットフォームで無効にして unknown にも入れる", () => {
		const value = "discrod:bookings,line:hotels,:web";
		for (const platform of ["slack", "discord", null] as const) {
			expect(parseDisabledTools(value, platform)).toEqual({
				groups: new Set(["bookings", "hotels", "web"]),
				unknown: ["discrod:bookings", "line:hotels", ":web"],
			});
		}
	});
});

describe("toolsOf", () => {
	it("グループの tool をまとめて返す", () => {
		expect(toolsOf(new Set(["expenses", "restaurants"]))).toEqual(
			new Set(["create_freee_expense", "connect_freee", "search_restaurants"]),
		);
	});
});

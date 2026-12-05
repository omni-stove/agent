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
});

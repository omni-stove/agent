import type { SlotQuery } from "@agent/errand-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	FakeBrowsers,
	fakeAdapter,
	PNG,
	STORE_URL,
	slotAt,
} from "./fakes.test-helper";
import { adapterFor, SITE_ADAPTERS } from "./sites/index";
import { invalidDetails, localParts, searchSlots } from "./slots";

const QUERY: SlotQuery = {
	site: "tablecheck",
	storeUrl: STORE_URL,
	date: "2026-12-24",
	timeRange: { from: "18:00", to: "20:00" },
	partySize: 2,
};

let browsers: FakeBrowsers;
let adapter: ReturnType<typeof fakeAdapter>;

function search(query: SlotQuery = QUERY) {
	return searchSlots(query, { browsers, adapters: [adapter] });
}

beforeEach(() => {
	browsers = new FakeBrowsers();
	adapter = fakeAdapter();
	vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("adapterFor", () => {
	it("picks the adapter that matches the store URL", () => {
		expect(adapterFor(STORE_URL, [adapter])).toBe(adapter);
	});

	it("returns null for a URL no adapter matches, or that is not a URL", () => {
		expect(adapterFor("https://other.example/", [adapter])).toBeNull();
		expect(adapterFor("not a url", [adapter])).toBeNull();
	});

	it("supports TableCheck's shop pages and nothing else", () => {
		expect(SITE_ADAPTERS.map((site) => site.site)).toEqual(["tablecheck"]);
		expect(
			adapterFor("https://www.tablecheck.com/ja/shops/sushi-sato/reserve")
				?.site,
		).toBe("tablecheck");
		expect(adapterFor(STORE_URL)).toBeNull();
	});
});

describe("localParts", () => {
	it("reads the store's local date and time without converting to UTC", () => {
		expect(localParts("2026-12-24T19:30:00+09:00")).toEqual({
			date: "2026-12-24",
			time: "19:30",
		});
	});

	it("rejects a date-time without an offset", () => {
		expect(localParts("2026-12-24T19:30:00")).toBeNull();
	});
});

describe("invalidDetails", () => {
	it("rejects a party size that is not a positive integer", () => {
		expect(
			invalidDetails(
				{
					storeUrl: STORE_URL,
					startsAt: "2026-12-24T19:30:00+09:00",
					partySize: 0,
					name: "山田 太郎",
					phone: "090-0000-0000",
					email: "taro@example.com",
					requests: null,
				},
				"ja",
			),
		).toContain("人数");
	});
});

describe("searchSlots in a language", () => {
	it("writes a failure in Japanese as before when no language is passed", async () => {
		adapter.searchSlots.mockRejectedValueOnce(new Error("no calendar"));

		const result = await search();

		expect(result.kind === "failed" && result.reason).toBe(
			"空きを調べられなかった: no calendar",
		);
	});

	it("writes a failure in the caller's language", async () => {
		adapter.searchSlots.mockRejectedValueOnce(new Error("no calendar"));

		const result = await searchSlots(
			QUERY,
			{ browsers, adapters: [adapter] },
			"en",
		);

		expect(result.kind === "failed" && result.reason).toBe(
			"Could not look up open slots: no calendar",
		);
	});

	it("writes a malformed query in the caller's language", async () => {
		const result = await searchSlots(
			{ ...QUERY, timeRange: { from: "21:00", to: "18:00" } },
			{ browsers, adapters: [adapter] },
			"en",
		);

		expect(result.kind === "failed" && result.reason).toBe(
			"The time range starts at 21:00, after it ends at 18:00",
		);
	});
});

describe("searchSlots", () => {
	it("returns the open slots within the time range by start, and closes the browser", async () => {
		const open = [
			slotAt("20:00"),
			slotAt("17:30"),
			slotAt("18:00"),
			slotAt("21:00"),
		];
		adapter.searchSlots.mockResolvedValueOnce({ kind: "slots", slots: open });

		const result = await search();

		expect(result).toEqual({
			kind: "ok",
			slots: [slotAt("18:00"), slotAt("20:00")],
		});
		expect(browsers.open()).toEqual([]);
	});

	it("hands off a site no adapter supports without opening a browser", async () => {
		const storeUrl = "https://unknown.example/store";

		const result = await search({ ...QUERY, storeUrl });

		expect(result).toEqual({
			kind: "handoff",
			reason: "unsupported_site",
			url: storeUrl,
			booking: null,
			screenshot: null,
		});
		expect(browsers.launches).toEqual([]);
	});

	it("rejects a time range that ends before it starts", async () => {
		const result = await search({
			...QUERY,
			timeRange: { from: "21:00", to: "18:00" },
		});

		expect(result.kind).toBe("failed");
		expect(browsers.launches).toEqual([]);
	});

	it("fails with a screenshot when the site does not behave as the adapter expects", async () => {
		adapter.searchSlots.mockRejectedValueOnce(new Error("no calendar"));

		const result = await search();

		expect(result).toMatchObject({
			kind: "failed",
			booking: null,
			screenshot: PNG,
		});
		expect(browsers.open()).toEqual([]);
	});

	it("fails when no browser starts", async () => {
		browsers.failLaunch = true;

		const result = await search();

		expect(result).toMatchObject({ kind: "failed", screenshot: null });
	});
});

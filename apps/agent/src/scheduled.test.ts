import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isJapaneseDayOff } from "./calendar/holidays";
import { OPEN_PULL_REQUESTS_CRON, runScheduled } from "./scheduled";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("isJapaneseDayOff", () => {
	it.each([
		["a national holiday", "2026-11-23T08:00:00+09:00"],
		["a substitute holiday", "2026-05-06T08:00:00+09:00"],
		["the first day of the year-end break", "2026-12-29T08:00:00+09:00"],
		["December 31", "2026-12-31T08:00:00+09:00"],
		["January 3", "2027-01-03T08:00:00+09:00"],
	])("is true on %s", (_, at) => {
		expect(isJapaneseDayOff(new Date(at))).toBe(true);
	});

	it.each([
		["a weekday", "2026-12-01T08:00:00+09:00"],
		["December 28", "2026-12-28T08:00:00+09:00"],
		["January 4", "2027-01-04T08:00:00+09:00"],
	])("is false on %s", (_, at) => {
		expect(isJapaneseDayOff(new Date(at))).toBe(false);
	});

	it("reads the day in JST, which is the next UTC day at 23:00 UTC", () => {
		expect(isJapaneseDayOff(new Date("2026-11-22T23:00:00Z"))).toBe(true);
		expect(isJapaneseDayOff(new Date("2026-11-23T23:00:00Z"))).toBe(false);
		expect(isJapaneseDayOff(new Date("2026-12-28T23:00:00Z"))).toBe(true);
		expect(isJapaneseDayOff(new Date("2027-01-03T23:00:00Z"))).toBe(false);
	});
});

describe("runScheduled", () => {
	it("is the cron wrangler.jsonc triggers", () => {
		const text = readFileSync(
			join(import.meta.dirname, "../wrangler.jsonc"),
			"utf8",
		);
		const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) as {
			triggers: { crons: string[] };
		};
		expect(config.triggers.crons).toEqual([OPEN_PULL_REQUESTS_CRON]);
	});

	it("posts on a weekday morning", async () => {
		const post = vi.fn(async () => {});
		await runScheduled(
			{
				cron: OPEN_PULL_REQUESTS_CRON,
				scheduledTime: Date.parse("2026-11-30T23:00:00Z"),
			},
			post,
		);
		expect(post).toHaveBeenCalledOnce();
	});

	it("does not post when the JST day is a holiday", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const post = vi.fn(async () => {});
		await runScheduled(
			{
				cron: OPEN_PULL_REQUESTS_CRON,
				scheduledTime: Date.parse("2026-11-22T23:00:00Z"),
			},
			post,
		);
		expect(post).not.toHaveBeenCalled();
	});

	it("logs an unknown cron and does not post", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const post = vi.fn(async () => {});
		await runScheduled(
			{ cron: "0 0 * * *", scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			post,
		);
		expect(post).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith(expect.stringContaining("0 0 * * *"));
	});

	it("logs a failed post instead of rejecting", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("channels.json is invalid");
		await expect(
			runScheduled(
				{
					cron: OPEN_PULL_REQUESTS_CRON,
					scheduledTime: Date.parse("2026-11-30T23:00:00Z"),
				},
				() => Promise.reject(failure),
			),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(expect.any(String), failure);
	});
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isJapaneseDayOff } from "./calendar/holidays";
import type { MergeWindow } from "./pulls/digest";
import {
	OPEN_PULL_REQUESTS_CRON,
	runScheduled,
	WEEKLY_MERGED_CRON,
} from "./scheduled";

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
	function jobs(fail: { open?: Error; merged?: Error } = {}) {
		const windows: MergeWindow[] = [];
		const open = vi.fn(async () => {
			if (fail.open !== undefined) {
				throw fail.open;
			}
		});
		const merged = vi.fn(async (window: MergeWindow) => {
			windows.push(window);
			if (fail.merged !== undefined) {
				throw fail.merged;
			}
		});
		return {
			jobs: { postOpenPullRequests: open, postMergedPullRequests: merged },
			open,
			merged,
			windows,
		};
	}

	it("is the crons wrangler.jsonc triggers", () => {
		const text = readFileSync(
			join(import.meta.dirname, "../wrangler.jsonc"),
			"utf8",
		);
		const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) as {
			triggers: { crons: string[] };
		};
		expect(config.triggers.crons).toEqual([
			OPEN_PULL_REQUESTS_CRON,
			WEEKLY_MERGED_CRON,
		]);
	});

	it("posts the merges since the previous morning and the open PRs on a weekday morning", async () => {
		const { jobs: run, open, windows } = jobs();
		await runScheduled(
			{
				cron: OPEN_PULL_REQUESTS_CRON,
				scheduledTime: Date.parse("2026-11-30T23:00:00Z"),
			},
			run,
		);
		expect(open).toHaveBeenCalledOnce();
		expect(windows).toEqual([
			{
				period: "daily",
				since: Date.parse("2026-11-29T23:00:00Z"),
				until: Date.parse("2026-11-30T23:00:00Z"),
			},
		]);
	});

	it("sums up from the last workday morning across a weekend and a holiday", async () => {
		const { jobs: run, windows } = jobs();
		// Tuesday 2026-11-24 8:00 JST, after the weekend and the Monday holiday of 11/23.
		await runScheduled(
			{
				cron: OPEN_PULL_REQUESTS_CRON,
				scheduledTime: Date.parse("2026-11-23T23:00:00Z"),
			},
			run,
		);
		expect(windows[0]?.since).toBe(Date.parse("2026-11-19T23:00:00Z"));
	});

	it("does not post when the JST day is a holiday", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const { jobs: run, open, merged } = jobs();
		await runScheduled(
			{
				cron: OPEN_PULL_REQUESTS_CRON,
				scheduledTime: Date.parse("2026-11-22T23:00:00Z"),
			},
			run,
		);
		expect(open).not.toHaveBeenCalled();
		expect(merged).not.toHaveBeenCalled();
	});

	it("posts the merges of the past 7 days on Friday evening", async () => {
		const { jobs: run, open, windows } = jobs();
		await runScheduled(
			{
				cron: WEEKLY_MERGED_CRON,
				scheduledTime: Date.parse("2026-12-04T09:00:00Z"),
			},
			run,
		);
		expect(open).not.toHaveBeenCalled();
		expect(windows).toEqual([
			{
				period: "weekly",
				since: Date.parse("2026-11-27T09:00:00Z"),
				until: Date.parse("2026-12-04T09:00:00Z"),
			},
		]);
	});

	it("logs an unknown cron and does not post", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const { jobs: run, open, merged } = jobs();
		await runScheduled(
			{ cron: "0 0 * * *", scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			run,
		);
		expect(open).not.toHaveBeenCalled();
		expect(merged).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith(expect.stringContaining("0 0 * * *"));
	});

	it("logs a failed post instead of rejecting, and still makes the other", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("channels.json is invalid");
		const { jobs: run, open } = jobs({ merged: failure });
		await expect(
			runScheduled(
				{
					cron: OPEN_PULL_REQUESTS_CRON,
					scheduledTime: Date.parse("2026-11-30T23:00:00Z"),
				},
				run,
			),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(expect.any(String), failure);
		expect(open).toHaveBeenCalledOnce();
	});
});

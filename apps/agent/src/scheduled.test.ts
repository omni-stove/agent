import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isJapaneseDayOff } from "./calendar/holidays";
import type { MergeWindow } from "./pulls/digest";
import { runScheduled, SCHEDULED_CRON } from "./scheduled";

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
	function jobs(
		fail: {
			open?: Error;
			merged?: Error;
			gateway?: Error;
			expire?: Error;
			dispatch?: Error;
			timeOut?: Error;
			patrol?: Error;
			advance?: Error;
			mailDigests?: Error;
			surveys?: Error;
			checklists?: Error;
			approvals?: Error;
		} = {},
	) {
		const approvals = vi.fn(async () => {
			if (fail.approvals !== undefined) {
				throw fail.approvals;
			}
		});
		const surveys = vi.fn(async () => {
			if (fail.surveys !== undefined) {
				throw fail.surveys;
			}
		});
		const checklists = vi.fn(async () => {
			if (fail.checklists !== undefined) {
				throw fail.checklists;
			}
		});
		const timeOut = vi.fn(async () => {
			if (fail.timeOut !== undefined) {
				throw fail.timeOut;
			}
		});
		const windows: MergeWindow[] = [];
		const order: string[] = [];
		const mailOrder: string[] = [];
		const patrol = vi.fn(async () => {
			mailOrder.push("patrol");
			if (fail.patrol !== undefined) {
				throw fail.patrol;
			}
		});
		const advance = vi.fn(async () => {
			mailOrder.push("advance");
			if (fail.advance !== undefined) {
				throw fail.advance;
			}
		});
		const mailDigests = vi.fn(async () => {
			order.push("mailDigests");
			if (fail.mailDigests !== undefined) {
				throw fail.mailDigests;
			}
		});
		const expire = vi.fn(async () => {
			order.push("expire");
			if (fail.expire !== undefined) {
				throw fail.expire;
			}
		});
		const dispatch = vi.fn(async () => {
			order.push("dispatch");
			if (fail.dispatch !== undefined) {
				throw fail.dispatch;
			}
		});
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
		const gateway = vi.fn(async () => {
			if (fail.gateway !== undefined) {
				throw fail.gateway;
			}
		});
		return {
			jobs: {
				postOpenPullRequests: open,
				postMergedPullRequests: merged,
				keepDiscordGateway: gateway,
				expireProposals: expire,
				dispatchProposers: dispatch,
				timeOutInvestigations: timeOut,
				patrolMailWatches: patrol,
				advanceMailJobs: advance,
				postMailDigests: mailDigests,
				patrolSurveys: surveys,
				patrolChecklists: checklists,
				patrolApprovals: approvals,
			},
			surveys,
			checklists,
			approvals,
			timeOut,
			patrol,
			advance,
			mailDigests,
			mailOrder,
			open,
			merged,
			gateway,
			expire,
			dispatch,
			order,
			windows,
		};
	}

	it("expires the unanswered proposals and then dispatches the proposers on a weekday morning", async () => {
		const { jobs: run, order } = jobs();
		await runScheduled(
			{ scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			run,
		);
		expect(order).toEqual(["expire", "dispatch", "mailDigests"]);
	});

	it.each([
		["a weekday morning", "2026-11-30T23:00:00Z"],
		["23:05 UTC on a weekday", "2026-11-30T23:05:00Z"],
		["a holiday in Japan", "2026-11-22T23:00:00Z"],
		["Saturday afternoon", "2026-12-05T05:35:00Z"],
	])(
		"patrols the mail watches and then moves the open mail on, on %s",
		async (_, at) => {
			vi.spyOn(console, "log").mockImplementation(() => {});
			const { jobs: run, mailOrder } = jobs();
			await runScheduled({ scheduledTime: Date.parse(at) }, run);
			expect(mailOrder).toEqual(["patrol", "advance"]);
		},
	);

	it("still moves the open mail on when the patrol fails, and keeps the other jobs", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const {
			jobs: run,
			advance,
			timeOut,
			gateway,
			open,
		} = jobs({
			patrol: failure,
		});
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("mail watches"),
			failure,
		);
		expect(advance).toHaveBeenCalledOnce();
		expect(timeOut).toHaveBeenCalledOnce();
		expect(gateway).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it("keeps the other jobs when moving the mail on fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const { jobs: run, timeOut, order } = jobs({ advance: failure });
		await runScheduled(
			{ scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			run,
		);
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("mail replies"),
			failure,
		);
		expect(timeOut).toHaveBeenCalledOnce();
		expect(order).toEqual(["expire", "dispatch", "mailDigests"]);
	});

	it.each([
		["a holiday in Japan", "2026-11-22T23:00:00Z"],
		["Friday evening", "2026-12-04T09:00:00Z"],
		["23:00 UTC Friday", "2026-12-04T23:00:00Z"],
		["23:00 UTC Saturday", "2026-12-05T23:00:00Z"],
		["23:05 UTC on a weekday", "2026-11-30T23:05:00Z"],
	])("does not post the mail digests on %s", async (_, at) => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const { jobs: run, mailDigests } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(mailDigests).not.toHaveBeenCalled();
	});

	it("still posts the mail digests when the proposals fail, and logs a digest that fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const { jobs: run, mailDigests } = jobs({
			expire: failure,
			dispatch: failure,
		});
		await runScheduled(
			{ scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			run,
		);
		expect(mailDigests).toHaveBeenCalledOnce();

		const digestFailure = new Error("Gmail is down");
		const { jobs: failing } = jobs({ mailDigests: digestFailure });
		const morning = { scheduledTime: Date.parse("2026-11-30T23:00:00Z") };
		await expect(runScheduled(morning, failing)).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("mail digests"),
			digestFailure,
		);
	});

	it.each([
		["a holiday in Japan", "2026-11-22T23:00:00Z"],
		["Friday evening", "2026-12-04T09:00:00Z"],
		["23:00 UTC Friday", "2026-12-04T23:00:00Z"],
		["23:05 UTC on a weekday", "2026-11-30T23:05:00Z"],
	])("neither expires nor dispatches proposals on %s", async (_, at) => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const { jobs: run, expire, dispatch } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(expire).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("still dispatches the proposers when the expiry fails, and logs it", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const { jobs: run, dispatch } = jobs({ expire: failure });
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("proposals"),
			failure,
		);
		expect(dispatch).toHaveBeenCalledOnce();
	});

	it("still handles the proposals when the digests fail", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("the channel bindings are invalid");
		const { jobs: run, order } = jobs({ open: failure, merged: failure });
		await runScheduled(
			{ scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			run,
		);
		expect(order).toEqual(["expire", "dispatch", "mailDigests"]);
	});

	it.each([
		["a weekday morning", "2026-11-30T23:00:00Z"],
		["23:05 UTC on a weekday", "2026-11-30T23:05:00Z"],
		["a holiday in Japan", "2026-11-22T23:00:00Z"],
		["Saturday afternoon", "2026-12-05T05:35:00Z"],
	])("times out the unanswered questions to repos on %s", async (_, at) => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const { jobs: run, timeOut } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(timeOut).toHaveBeenCalledOnce();
	});

	it("logs a time-out of questions that fails, and still keeps the Gateway and posts the digests", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const { jobs: run, gateway, open } = jobs({ timeOut: failure });
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("investigations"),
			failure,
		);
		expect(gateway).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it.each([
		["a weekday morning", "2026-11-30T23:00:00Z"],
		["Saturday afternoon", "2026-12-05T05:35:00Z"],
	])("patrols the questions asked of people on %s", async (_, at) => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const { jobs: run, surveys } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(surveys).toHaveBeenCalledOnce();
	});

	it("logs a patrol of questions that fails, and still runs the other jobs", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const {
			jobs: run,
			gateway,
			timeOut,
			patrol,
			open,
		} = jobs({ surveys: failure });
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("surveys"),
			failure,
		);
		expect(gateway).toHaveBeenCalledOnce();
		expect(timeOut).toHaveBeenCalledOnce();
		expect(patrol).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it.each([
		["a weekday morning", "2026-11-30T23:00:00Z"],
		["Saturday afternoon", "2026-12-05T05:35:00Z"],
	])("patrols the checklists on %s", async (_, at) => {
		const { jobs: run, checklists } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(checklists).toHaveBeenCalledOnce();
	});

	it("logs a patrol of checklists that fails, and still runs the other jobs", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const {
			jobs: run,
			gateway,
			timeOut,
			patrol,
			surveys,
			open,
		} = jobs({ checklists: failure });
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("checklists"),
			failure,
		);
		expect(gateway).toHaveBeenCalledOnce();
		expect(timeOut).toHaveBeenCalledOnce();
		expect(patrol).toHaveBeenCalledOnce();
		expect(surveys).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it.each([
		["a weekday morning", "2026-11-30T23:00:00Z"],
		["Saturday afternoon", "2026-12-05T05:35:00Z"],
	])("patrols the approvals on %s", async (_, at) => {
		const { jobs: run, approvals } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(approvals).toHaveBeenCalledOnce();
	});

	it("logs a patrol of approvals that fails, and still runs the other jobs", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("D1 is down");
		const {
			jobs: run,
			gateway,
			surveys,
			checklists,
			open,
		} = jobs({ approvals: failure });
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("approvals"),
			failure,
		);
		expect(gateway).toHaveBeenCalledOnce();
		expect(surveys).toHaveBeenCalledOnce();
		expect(checklists).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it("is the cron wrangler.jsonc triggers", () => {
		const text = readFileSync(
			join(import.meta.dirname, "../wrangler.jsonc"),
			"utf8",
		);
		const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) as {
			triggers: { crons: string[] };
		};
		expect(config.triggers.crons).toEqual([SCHEDULED_CRON]);
	});

	it("posts the merges since the previous morning and the open PRs on a weekday morning", async () => {
		const { jobs: run, open, windows } = jobs();
		await runScheduled(
			{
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

	it.each([
		["9:00 UTC on a weekday other than Friday", "2026-12-03T09:00:00Z"],
		["23:00 UTC Friday", "2026-12-04T23:00:00Z"],
		["23:00 UTC Saturday", "2026-12-05T23:00:00Z"],
		["another hour", "2026-11-30T00:00:00Z"],
		["23:05 UTC on a weekday", "2026-11-30T23:05:00Z"],
		["9:55 UTC Friday", "2026-12-04T09:55:00Z"],
	])("does not post at %s, but keeps the Discord Gateway", async (_, at) => {
		const { jobs: run, open, merged, gateway } = jobs();
		await runScheduled({ scheduledTime: Date.parse(at) }, run);
		expect(open).not.toHaveBeenCalled();
		expect(merged).not.toHaveBeenCalled();
		expect(gateway).toHaveBeenCalledOnce();
	});

	it("keeps the Discord Gateway on a digest's run too", async () => {
		const { jobs: run, open, gateway } = jobs();
		await runScheduled(
			{ scheduledTime: Date.parse("2026-11-30T23:00:00Z") },
			run,
		);
		expect(gateway).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it("logs a Gateway that cannot be connected, and still posts the digests", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("the Worker's URL is not known yet");
		const { jobs: run, open, merged } = jobs({ gateway: failure });
		await expect(
			runScheduled({ scheduledTime: Date.parse("2026-11-30T23:00:00Z") }, run),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("Discord Gateway"),
			failure,
		);
		expect(merged).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	});

	it("logs a failed post instead of rejecting, and still makes the other", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("the channel bindings are invalid");
		const { jobs: run, open } = jobs({ merged: failure });
		await expect(
			runScheduled(
				{
					scheduledTime: Date.parse("2026-11-30T23:00:00Z"),
				},
				run,
			),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(expect.any(String), failure);
		expect(open).toHaveBeenCalledOnce();
	});
});

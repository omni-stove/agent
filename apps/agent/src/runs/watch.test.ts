import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { D1RunLedger } from "../notify/runs";
import { watchedLedger } from "./watch";

afterEach(() => {
	vi.restoreAllMocks();
});

const run = {
	repo: "acme/app",
	issueNumber: 13,
	workflow: "issue-worker",
	runId: "501",
} as const;

describe("watchedLedger", () => {
	it("expect と start で run が未完了になったときだけ照合を始め、finish では始めない", async () => {
		let watched = 0;
		const ledger = watchedLedger(new D1RunLedger(fakeD1().db), async () => {
			watched += 1;
		});

		await ledger.expect({
			repo: run.repo,
			issueNumber: run.issueNumber,
			workflow: run.workflow,
		});
		expect(watched).toBe(1);
		await ledger.start(run);
		expect(watched).toBe(2);
		await ledger.finish({ ...run, runAttempt: 1, conclusion: "success" });
		expect(watched).toBe(2);
		// A late start of the attempt that already finished leaves the run finished.
		await ledger.start({ ...run, runAttempt: 1 });
		expect(watched).toBe(2);
		expect(await ledger.activeCount()).toBe(0);
	});

	it("照合を始められなくても、記録した run を返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const ledger = watchedLedger(new D1RunLedger(fakeD1().db), async () => {
			throw new Error("the Durable Object is down");
		});
		await expect(ledger.start(run)).resolves.toMatchObject({
			runId: "501",
			status: "running",
		});
		expect(console.error).toHaveBeenCalled();
	});
});

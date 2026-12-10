import { describe, expect, it } from "vitest";
import { fakeMetrics } from "../../metrics/fake-metrics.test-helper";
import { ThreadStore } from "../../questions/store";
import {
	fakeGitHubOperations,
	insertRequest,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { RepoName } from "../../types";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import { requestWords } from "../tools/request-messages";
import { checkReplan, REPLAN_HEADING, replan } from "./replan";

const repo: RepoName = "omni-stove/agent";
const threadId = "slack:C1:1.0";
const words = requestWords("ja");

/** A thread whose request on parent #42 is filed with sub-issue #50 labelled `childLabels`. */
function filed(childLabels: string[]) {
	const run = threadDatabase();
	let now = 1000;
	const store = new ThreadStore(
		run,
		() => now++,
		() => "ja",
	);
	const fake = fakeGitHubOperations();
	fake.issues.set(`${repo}#42`, {
		state: "open",
		closeReason: null,
		labels: [],
	});
	fake.issues.set(`${repo}#50`, {
		state: "open",
		closeReason: null,
		labels: childLabels,
	});
	fake.subIssues.set(`${repo}#42`, [{ repo, number: 50 }]);
	const requestId = insertRequest(run, "filed");
	const metrics = fakeMetrics();
	const deps = {
		store,
		github: fake.github,
		links: { async unlink() {} },
		events: metrics.eventLog,
	};
	const writes = () =>
		fake.calls.filter(
			(call) => !["getIssue", "listSubIssues"].includes(call.method),
		);
	return {
		...fake,
		deps,
		writes,
		events: metrics.events,
		status: () => store.request(requestId)?.status,
	};
}

describe("checkReplan", () => {
	it("依頼がなければ断る", async () => {
		const store = new ThreadStore(
			threadDatabase(),
			() => 0,
			() => "ja",
		);
		const { github, calls } = fakeGitHubOperations();
		expect(await checkReplan({ store, github }, "ja")).toEqual({
			ok: false,
			reason: words.nothingToReplan,
		});
		expect(calls).toEqual([]);
	});

	it("起票済みで manual でない子があれば、何も書かずに断る", async () => {
		const { deps, writes, status } = filed(["implementation"]);
		expect(await checkReplan(deps, "ja")).toEqual({
			ok: false,
			reason: words.replanNonManualChildren(["#50"]),
		});
		expect(writes()).toEqual([]);
		expect(status()).toBe("filed");
	});

	it("起票済みで子がすべて manual なら、依頼を返し、何も書かない", async () => {
		const { deps, writes, status } = filed(["manual"]);
		const checked = await checkReplan(deps, "ja");
		expect(checked).toMatchObject({
			ok: true,
			request: { status: "filed", issueNumber: 42 },
		});
		expect(writes()).toEqual([]);
		expect(status()).toBe("filed");
	});
});

describe("replan()", () => {
	it("起票済みの manual を取り下げ、note を添えて planning を付け直す", async () => {
		const { deps, calls, status, events } = filed(["manual"]);
		const result = await replan(deps, {
			note: "通知先を #ops にする",
			login: "alice-gh",
			threadId,
			locale: "ja",
		});
		expect(result).toEqual({
			issueUrl: `https://github.com/${repo}/issues/42`,
			commentUrl: `https://github.com/${repo}/issues/42#issuecomment-1`,
			previousStatus: "filed",
			withdrawnIssues: ["#50"],
		});
		const comment = calls.find((call) => call.method === "commentOnIssue");
		expect((comment?.input as { body: string } | undefined)?.body).toContain(
			REPLAN_HEADING,
		);
		expect(status()).toBe("planning");
		expect(events).toEqual([
			{
				threadId,
				repo,
				issueNumber: 42,
				kind: "replanned",
				detail: { from: "filed", withdrawn: 1 },
			},
		]);
	});

	it("checkReplan が断る依頼は、同じ理由で断って起票済みに戻す", async () => {
		const { deps, writes, status, events } = filed(["implementation"]);
		const error = await replan(deps, {
			note: "やり直す",
			login: "alice-gh",
			threadId,
			locale: "ja",
		}).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(postedReason(error)).toBe(words.replanNonManualChildren(["#50"]));
		expect(writes()).toEqual([]);
		expect(status()).toBe("filed");
		expect(events).toEqual([]);
	});
});

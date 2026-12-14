import { describe, expect, it } from "vitest";
import { fakeMetrics } from "../../metrics/fake-metrics.test-helper";
import { ThreadStore } from "../../questions/store";
import {
	fakeGitHubOperations,
	forbidden,
	insertRequest,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { RepoName } from "../../types";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import { requestWords } from "../tools/request-messages";
import { checkRetry, RETRY_HEADING, retry } from "./retry";

const repo: RepoName = "omni-stove/agent";
const threadId = "slack:C1:1.0";
const words = requestWords("ja");

/** A thread whose filed request on parent #42 has sub-issue #50 in `state` with `labels`. */
function setup(
	child: { labels: string[]; state?: "open" | "closed" } = {
		labels: ["implementation"],
	},
) {
	const run = threadDatabase();
	const store = new ThreadStore(
		run,
		() => 1000,
		() => "ja",
	);
	const fake = fakeGitHubOperations();
	fake.issues.set(`${repo}#42`, {
		state: "open",
		closeReason: null,
		labels: [],
	});
	const state = child.state ?? "open";
	fake.issues.set(`${repo}#50`, {
		state,
		closeReason: state === "closed" ? "completed" : null,
		labels: child.labels,
	});
	fake.subIssues.set(`${repo}#42`, [{ repo, number: 50 }]);
	insertRequest(run, "filed");
	const metrics = fakeMetrics();
	const deps = {
		store,
		github: fake.github,
		runs: { activeOn: async () => [] },
		events: metrics.eventLog,
	};
	const writes = () =>
		fake.calls.filter((call) =>
			["commentOnIssue", "removeLabel", "addLabels"].includes(call.method),
		);
	return { ...fake, deps, writes, events: metrics.events };
}

describe("checkRetry", () => {
	it("起票した依頼がなければ断る", async () => {
		const store = new ThreadStore(
			threadDatabase(),
			() => 0,
			() => "ja",
		);
		const { github } = fakeGitHubOperations();
		const checked = await checkRetry(
			{ store, github, runs: { activeOn: async () => [] } },
			{ issueNumber: 50, locale: "ja" },
		);
		expect(checked).toEqual({ ok: false, reason: words.noFiledRequest });
	});

	it("依頼の外の Issue は断る", async () => {
		const { deps } = setup();
		expect(await checkRetry(deps, { issueNumber: 51, locale: "ja" })).toEqual({
			ok: false,
			reason: words.retryOutsideRequest(51, 42),
		});
	});

	it("閉じた子 Issue は断る", async () => {
		const { deps } = setup({ labels: ["implementation"], state: "closed" });
		expect(await checkRetry(deps, { issueNumber: 50, locale: "ja" })).toEqual({
			ok: false,
			reason: words.retryClosed("#50"),
		});
	});

	it("manual の子 Issue は断る", async () => {
		const { deps } = setup({ labels: ["manual"] });
		expect(await checkRetry(deps, { issueNumber: 50, locale: "ja" })).toEqual({
			ok: false,
			reason: words.retryManual("#50"),
		});
	});

	it("やり直せる子 Issue なら、付け直すラベルを返し、何も書かない", async () => {
		const { deps, writes } = setup();
		const checked = await checkRetry(deps, { issueNumber: 50, locale: "ja" });
		expect(checked).toMatchObject({
			ok: true,
			name: "#50",
			label: "implementation",
			target: { repo, number: 50 },
		});
		expect(writes()).toEqual([]);
	});

	it("worker のラベルは大文字小文字を区別せずに見て、付いているとおりの名前で返す", async () => {
		const { deps } = setup({ labels: ["Bug"] });
		const checked = await checkRetry(deps, { issueNumber: 50, locale: "ja" });
		expect(checked).toMatchObject({ ok: true, name: "#50", label: "Bug" });
	});
});

describe("retry", () => {
	it("指示をコメントしてから worker のラベルを付け直し、retried を記録する", async () => {
		const { deps, writes, events } = setup();
		const result = await retry(deps, {
			issueNumber: 50,
			instruction: "テストも足す",
			login: "alice-gh",
			threadId,
			locale: "ja",
		});
		expect(result).toEqual({
			name: "#50",
			issueUrl: `https://github.com/${repo}/issues/50`,
			label: "implementation",
			commentUrls: [`https://github.com/${repo}/issues/50#issuecomment-1`],
			instructed: true,
		});
		expect(writes().map((call) => call.method)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(
			(writes()[0]?.input as { body: string } | undefined)?.body,
		).toContain(RETRY_HEADING);
		expect(events).toEqual([
			{
				threadId,
				repo,
				issueNumber: 42,
				kind: "retried",
				detail: { issue: 50, label: "implementation", instructed: true },
			},
		]);
	});

	it("checkRetry が断る Issue は、同じ理由で断って何も書かない", async () => {
		const { deps, writes, events } = setup({ labels: ["manual"] });
		const error = await retry(deps, {
			issueNumber: 50,
			instruction: null,
			login: "alice-gh",
			threadId,
			locale: "ja",
		}).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(postedReason(error)).toBe(words.retryManual("#50"));
		expect(writes()).toEqual([]);
		expect(events).toEqual([]);
	});

	it("GitHub に断られたら、どこまで済んだかをそのまま投稿する", async () => {
		const { deps, failComment, writes, events } = setup();
		failComment.push(forbidden());
		const error = await retry(deps, {
			issueNumber: 50,
			instruction: "テストも足す",
			login: "alice-gh",
			threadId,
			locale: "ja",
		}).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(postedReason(error)).toContain(forbidden().reason);
		expect(writes().map((call) => call.method)).toEqual(["commentOnIssue"]);
		expect(events).toEqual([]);
	});
});

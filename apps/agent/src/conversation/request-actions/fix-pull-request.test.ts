import { describe, expect, it } from "vitest";
import { pullFixRequest } from "../../decisions/github-asks";
import { pullsWords } from "../../pulls/messages";
import {
	fakeGitHubOperations,
	forbidden,
} from "../../questions/thread.test-helper";
import type { OpenPullRequest, RepoName, RunRecord } from "../../types";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import { checkPullRequestFix, fixPullRequest } from "./fix-pull-request";

const repo: RepoName = "omni-stove/agent";
const words = pullsWords("ja");

function pull(overrides: Partial<OpenPullRequest> = {}): OpenPullRequest {
	return {
		repo,
		number: 12,
		title: "PR 12",
		url: `https://github.com/${repo}/pull/12`,
		author: "omni-stove-agent[bot]",
		assignees: [],
		reviewers: [],
		draft: false,
		crossRepository: false,
		mergeable: "mergeable",
		reviewDecision: "review_required",
		checks: "success",
		headSha: "0123abc",
		headCommittedAt: 1_000,
		stalled: null,
		fixRequested: false,
		updatedAt: 1_000,
		...overrides,
	};
}

/** PR #12 (when `pulls` holds it) closing #7, with `active` runs on #7. */
function setup(pulls: OpenPullRequest[], active: RunRecord[] = []) {
	const fake = fakeGitHubOperations();
	fake.repoPulls.set(repo, pulls);
	fake.pulls.set(`${repo}#12`, [{ repo, number: 7 }]);
	const deps = {
		github: fake.github,
		runs: { activeOn: async () => active },
		repo,
	};
	const fixes = () => fake.calls.filter((call) => call.method === "requestFix");
	return { ...fake, deps, fixes };
}

describe("checkPullRequestFix", () => {
	it("ほかの repo の PR は GitHub を読まずに断る", async () => {
		const { deps, calls } = setup([pull()]);
		expect(
			await checkPullRequestFix(deps, {
				repo: "other/repo",
				pullNumber: 12,
				locale: "ja",
			}),
		).toEqual({
			ok: false,
			reason: words.fixOtherRepo("other/repo#12", repo),
		});
		expect(calls).toEqual([]);
	});

	it("閉じた PR と fork の PR は断る", async () => {
		const closed = setup([]);
		expect(
			await checkPullRequestFix(closed.deps, {
				repo: null,
				pullNumber: 12,
				locale: "ja",
			}),
		).toEqual({ ok: false, reason: words.closed("PR #12") });
		const fork = setup([pull({ crossRepository: true })]);
		expect(
			await checkPullRequestFix(fork.deps, {
				repo: null,
				pullNumber: 12,
				locale: "ja",
			}),
		).toEqual({ ok: false, reason: words.fork("PR #12") });
	});

	it("閉じる Issue で worker が動いていれば断る", async () => {
		const run = {
			repo,
			issueNumber: 7,
			workflow: "issue-worker",
			runId: "99",
			status: "running",
		} as RunRecord;
		const { deps } = setup([pull()], [run]);
		expect(
			await checkPullRequestFix(deps, {
				repo: null,
				pullNumber: 12,
				locale: "ja",
			}),
		).toEqual({
			ok: false,
			reason: words.fixRunning(
				"PR #12",
				"issue-worker",
				`https://github.com/${repo}/actions/runs/99`,
			),
		});
	});

	it("直せる PR なら PR を返し、修正は頼まない", async () => {
		const { deps, fixes } = setup([pull()]);
		const checked = await checkPullRequestFix(deps, {
			repo,
			pullNumber: 12,
			locale: "ja",
		});
		expect(checked).toMatchObject({ ok: true, name: "PR #12" });
		expect(fixes()).toEqual([]);
	});
});

describe("fixPullRequest", () => {
	it("指示と依頼者を添えて PR の修正を頼む", async () => {
		const { deps, fixes } = setup([pull()]);
		const result = await fixPullRequest(deps, {
			repo: null,
			pullNumber: 12,
			instruction: "保存ボタンを右寄せにする",
			login: "alice-gh",
			locale: "ja",
		});
		expect(result).toEqual({
			name: "PR #12",
			pullUrl: `https://github.com/${repo}/pull/12`,
		});
		expect(fixes()).toEqual([
			{
				method: "requestFix",
				input: {
					repo,
					pull: 12,
					request: pullFixRequest("保存ボタンを右寄せにする", "alice-gh"),
				},
			},
		]);
	});

	it("checkPullRequestFix が断る PR は、同じ理由で断って修正を頼まない", async () => {
		const { deps, fixes } = setup([pull({ fixRequested: true })]);
		const error = await fixPullRequest(deps, {
			repo: null,
			pullNumber: 12,
			instruction: "直す",
			login: "alice-gh",
			locale: "ja",
		}).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(postedReason(error)).toBe(words.refixing("PR #12"));
		expect(fixes()).toEqual([]);
	});

	it("修正を頼めなければ、GitHub の理由をそのまま投稿する", async () => {
		const { deps, github } = setup([pull()]);
		const refused = forbidden();
		github.requestFix = async () => {
			throw refused;
		};
		const error = await fixPullRequest(deps, {
			repo: null,
			pullNumber: 12,
			instruction: "直す",
			login: "alice-gh",
			locale: "ja",
		}).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(postedReason(error)).toBe(refused.reason);
	});
});

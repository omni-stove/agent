import { describe, expect, it } from "vitest";
import type {
	IssueRef,
	IssueThreadLink,
	IssueThreadLookup,
	OpenPullRequest,
	RepoName,
	StalledPullRequestNotice,
	ThreadGitHubEvent,
} from "../types";
import { tellConflicts } from "./conflicts";
import type { StallNoticeKey, StallNoticeLog } from "./stall-notices";

const repo: RepoName = "omni-stove/agent";

function pull(overrides: Partial<OpenPullRequest> = {}): OpenPullRequest {
	const number = overrides.number ?? 12;
	return {
		repo,
		number,
		title: `PR ${number}`,
		url: `https://github.com/${repo}/pull/${number}`,
		author: "alice-gh",
		assignees: [],
		reviewers: [],
		draft: false,
		crossRepository: false,
		mergeable: "conflicting",
		reviewDecision: "review_required",
		checks: "success",
		headSha: `sha${number}`,
		headCommittedAt: 1_000,
		stalled: null,
		fixRequested: false,
		updatedAt: 1_000,
		...overrides,
	};
}

/** The thread of issue #4, which PR #20 closes. */
const link: IssueThreadLink = {
	repo,
	issueNumber: 4,
	threadId: "slack:C1:1.0",
	parentIssueNumber: 3,
	kind: "child",
};

function setup(pulls: OpenPullRequest[]) {
	const told = new Set<string>();
	const keyOf = (key: StallNoticeKey) =>
		`${key.repo}#${key.prNumber}@${key.runId}`;
	const notices: StallNoticeLog = {
		notified: async (key) => told.has(keyOf(key)),
		record: async (key) => {
			told.add(keyOf(key));
		},
	};
	const closing: Record<number, IssueRef[]> = {
		20: [{ repo, number: 4, url: `https://github.com/${repo}/issues/4` }],
	};
	const lookup = {
		find: async ({ issueNumber }: { issueNumber: number }) =>
			issueNumber === 4 ? link : null,
	} as unknown as IssueThreadLookup;
	const delivered: { issue: IssueThreadLink; event: ThreadGitHubEvent }[] = [];
	const notified: StalledPullRequestNotice[] = [];
	const failing = new Set<number>();
	const deps = {
		github: {
			listOpenPullRequests: async () => ({ pulls, totalCount: pulls.length }),
			listClosingIssues: async ({ pull }: { pull: number }) =>
				closing[pull] ?? [],
		},
		lookup,
		notices,
		deliver: async (issue: IssueThreadLink, event: ThreadGitHubEvent) => {
			delivered.push({ issue, event });
		},
		notify: async (notice: StalledPullRequestNotice) => {
			if (failing.has(notice.prNumber)) {
				throw new Error("channel_not_found");
			}
			notified.push(notice);
		},
	};
	return { deps, delivered, notified, failing, told };
}

describe("tellConflicts", () => {
	it("コンフリクトした PR を、Issue のスレッドがあればそこへ、無ければチャンネルへ知らせる", async () => {
		const { deps, delivered, notified } = setup([
			pull({ number: 12 }),
			pull({ number: 20 }),
			pull({ number: 30, mergeable: "mergeable" }),
		]);
		const report = await tellConflicts(deps, repo);
		expect(report).toEqual({ told: 2, pending: 0, failures: 0 });
		expect(notified).toEqual([
			{
				repo,
				prNumber: 12,
				stall: "conflict",
				runId: "conflict-sha12",
				runUrl: `https://github.com/${repo}/pull/12`,
			},
		]);
		expect(delivered).toEqual([
			{
				issue: link,
				event: {
					kind: "pull_request_stalled",
					deliveryId: `conflict:${repo}#20:sha20`,
					repo,
					issueNumber: 4,
					prNumber: 20,
					stall: "conflict",
					runId: "conflict-sha20",
					runUrl: `https://github.com/${repo}/pull/20`,
				},
			},
		]);
	});

	it("同じ head のままなら次のマージでも知らせ直さず、push されて head が変われば知らせる", async () => {
		const pulls = [pull({ number: 12 })];
		const { deps, notified } = setup(pulls);
		await tellConflicts(deps, repo);
		expect(await tellConflicts(deps, repo)).toEqual({
			told: 0,
			pending: 0,
			failures: 0,
		});
		pulls[0] = pull({ number: 12, headSha: "pushed" });
		await tellConflicts(deps, repo);
		expect(notified.map((notice) => notice.runId)).toEqual([
			"conflict-sha12",
			"conflict-pushed",
		]);
	});

	it.each<[string, Partial<OpenPullRequest>]>([
		["修正が走っている PR", { fixRequested: true }],
		[
			"CI Gate が head の後にコメント済みの PR",
			{ stalled: { stall: "conflict", at: 2_000 } },
		],
	])("%s は知らせない", async (_, overrides) => {
		const { deps, notified, delivered } = setup([pull(overrides)]);
		expect(await tellConflicts(deps, repo)).toEqual({
			told: 0,
			pending: 0,
			failures: 0,
		});
		expect([...notified, ...delivered]).toEqual([]);
	});

	it("head より前の CI Gate のコメントしかない PR は知らせる", async () => {
		const { deps, notified } = setup([
			pull({ stalled: { stall: "fix_gave_up", at: 500 } }),
		]);
		await tellConflicts(deps, repo);
		expect(notified).toHaveLength(1);
	});

	it("GitHub がまだ計算中の PR は pending に数え、知らせた記録を残さない", async () => {
		const { deps, notified, told } = setup([pull({ mergeable: "unknown" })]);
		expect(await tellConflicts(deps, repo)).toEqual({
			told: 0,
			pending: 1,
			failures: 0,
		});
		expect(notified).toEqual([]);
		expect(told.size).toBe(0);
	});

	it("知らせるのに失敗した PR は記録せず、ほかの PR は知らせる", async () => {
		const { deps, notified, failing, told } = setup([
			pull({ number: 12 }),
			pull({ number: 13 }),
		]);
		failing.add(12);
		expect(await tellConflicts(deps, repo)).toEqual({
			told: 1,
			pending: 0,
			failures: 1,
		});
		expect(notified.map((notice) => notice.prNumber)).toEqual([13]);
		expect([...told]).toEqual([`${repo}#13@conflict-sha13`]);
	});
});

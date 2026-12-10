import { describe, expect, it } from "vitest";
import { PLANNING_LABEL } from "../../github/parent-issue";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	fakeGitHubOperations,
	insertRequest,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { ReferenceLedger, ReferenceReader } from "../../references/types";
import type { IssueRef, RepoName } from "../../types";
import { ToolError } from "../errors";
import type { RequestDirectory, ThreadDirectory } from "../thread-directory";
import type { ThreadFileDownloader } from "../tools/create-freee-expense";
import { requestWords } from "../tools/request-messages";
import {
	type FileRequestDeps,
	fileRequest,
	type PlannedRequestInput,
	unplannedIssueBody,
} from "./file-request";

const repo: RepoName = "omni-stove/agent";
const threadId = "slack:C1:1.0";
const threadUrl = "https://example.slack.com/archives/C1/p1";

/** Deps over a fresh thread database; the readers of materials and other threads fail if they are used. */
function setup() {
	const run = threadDatabase();
	let now = 1000;
	const store = new ThreadStore(
		run,
		() => now++,
		() => "ja",
	);
	const fake = fakeGitHubOperations();
	const linked: unknown[] = [];
	const unused = (name: string) => () => {
		throw new Error(`${name} is not used in these tests`);
	};
	const deps: FileRequestDeps = {
		store,
		github: fake.github,
		directory: {
			async link(input: unknown) {
				linked.push(input);
			},
		} as unknown as ThreadDirectory,
		reader: { read: unused("reader") } as unknown as ReferenceReader,
		ledger: { add: unused("ledger") } as unknown as ReferenceLedger,
		files: unused("files") as unknown as ThreadFileDownloader,
		repo,
		threadId,
		threadUrl,
		requests: { recent: unused("requests") } as unknown as RequestDirectory,
		runs: { activeOn: unused("runs") },
	};
	return { run, store, deps, linked, ...fake };
}

function planned(
	overrides: Partial<PlannedRequestInput> = {},
): PlannedRequestInput {
	return {
		mode: "plan",
		title: "通知を Slack にも送る",
		request: "通知を Slack にも送りたい",
		delegateAll: false,
		referenceUrls: [],
		referenceFiles: [],
		relatedChecked: true,
		relatedIssueUrls: [],
		user: alice,
		login: "alice-gh",
		files: [],
		locale: "ja",
		...overrides,
	};
}

describe("fileRequest", () => {
	it("none はラベルなしで起票し、本文にスレッドと依頼者を足して、hold に Issue を渡す", async () => {
		const { github, calls } = fakeGitHubOperations();
		const held: IssueRef[] = [];
		const result = await fileRequest(
			{ github, repo, threadUrl },
			{
				mode: "none",
				title: "通知の設計メモ",
				request: "通知の設計をまとめた",
				login: "alice-gh",
				locale: "ja",
				hold: (issue) => {
					held.push(issue);
				},
			},
		);
		expect(calls).toEqual([
			{
				method: "createIssue",
				input: {
					repo,
					title: "通知の設計メモ",
					body: unplannedIssueBody(
						"通知の設計をまとめた",
						threadUrl,
						"alice-gh",
						"ja",
					),
					labels: [],
				},
			},
		]);
		expect(result).toEqual({
			filed: true,
			mode: "none",
			issue: { repo, number: 1, url: "https://github.com/x/y/1" },
			references: [],
			warning: null,
		});
		expect(held).toEqual([result.issue]);
	});

	it("none の本文はスレッドへのリンクと依頼者で終わる", () => {
		expect(unplannedIssueBody("メモ\n", threadUrl, "alice-gh", "ja")).toBe(
			`メモ\n\n## 起票の経緯\n\n- スレッド: ${threadUrl}\n- 依頼者: alice-gh\n`,
		);
	});

	it("plan は依頼を開いて planning 付きの親 Issue を作り、スレッドを紐付けて依頼者に割り当てる", async () => {
		const { deps, store, calls, linked } = setup();
		const result = await fileRequest(deps, planned());
		expect(result).toMatchObject({ filed: true, mode: "plan", warning: null });
		const create = calls.find((call) => call.method === "createIssue");
		expect(create?.input).toMatchObject({ repo, labels: [PLANNING_LABEL] });
		expect(store.latestRequest()).toMatchObject({
			status: "planning",
			issueNumber: 1,
		});
		expect(linked).toEqual([{ threadId, repo, issueNumber: 1 }]);
		expect(calls.at(-1)).toEqual({
			method: "addAssignees",
			input: { repo, issue: 1, assignees: ["alice-gh"] },
		});
	});

	it("follow_up は依頼を filed にし、planning を付けない", async () => {
		const { deps, store, calls, issues } = setup();
		issues.set(`${repo}#10`, {
			state: "closed",
			closeReason: "completed",
			labels: [],
		});
		const result = await fileRequest(
			{ ...deps, runs: { activeOn: async () => [] } },
			planned({
				mode: "follow_up",
				relatedIssueUrls: [`https://github.com/${repo}/issues/10`],
			}),
		);
		expect(result).toMatchObject({ filed: true, mode: "follow_up" });
		const create = calls.find((call) => call.method === "createIssue");
		expect(create?.input).not.toMatchObject({ labels: [PLANNING_LABEL] });
		expect(store.latestRequest()?.status).toBe("filed");
	});

	it("スレッドの依頼が計画中なら、GitHub に触れずに断る", async () => {
		const { deps, run, calls } = setup();
		insertRequest(run, "planning");
		const error = await fileRequest(deps, planned()).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(error.message).toBe(requestWords("ja").unfinishedRequest);
		expect(calls).toEqual([]);
	});

	it("repo の外の Issue を関連する依頼に挙げると断る", async () => {
		const { deps, calls } = setup();
		const url = "https://github.com/other/repo/issues/3";
		const error = await fileRequest(
			deps,
			planned({ relatedIssueUrls: [url] }),
		).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(error.message).toBe(
			requestWords("ja").relatedOutsideRepo(repo, url),
		);
		expect(calls).toEqual([]);
	});

	it("関連する依頼を挙げない follow_up は断る", async () => {
		const { deps, store } = setup();
		const error = await fileRequest(
			deps,
			planned({ mode: "follow_up" }),
		).catch((e) => e);
		expect(error.message).toBe(requestWords("ja").followUpWithoutRelated);
		expect(store.latestRequest()).toBeNull();
	});
});

import { describe, expect, it } from "vitest";
import { fakeGitHubOperations } from "../../questions/thread.test-helper";
import type {
	IssueKind,
	IssueThreadLink,
	RepoName,
	RunRecord,
} from "../../types";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import { requestWords } from "../tools/request-messages";
import {
	AMEND_HEADING,
	type AmendDeps,
	amendIssue,
	checkAmend,
} from "./amend-issue";

const repo: RepoName = "omni-stove/stock-signals";
const issueUrl = `https://github.com/${repo}/issues/136`;
const words = requestWords("ja");

/** #136, filed as `kind` of parent #132, open with `labels` unless `closed`, with the runs in `active` on it. */
function setup(
	input: {
		kind?: IssueKind;
		closed?: boolean;
		labels?: string[];
		active?: RunRecord[];
	} = {},
) {
	const fake = fakeGitHubOperations();
	fake.issues.set(`${repo}#136`, {
		state: input.closed ? "closed" : "open",
		closeReason: input.closed ? "completed" : null,
		labels: input.labels ?? ["manual"],
		body: "## やること\n",
	});
	const link: IssueThreadLink = {
		repo,
		issueNumber: 136,
		threadId: "slack:C1:other",
		parentIssueNumber: 132,
		kind: input.kind ?? "manual",
	};
	const deps: AmendDeps = {
		github: fake.github,
		links: {
			async find(query) {
				return query.issueNumber === 136 ? link : null;
			},
		},
		runs: { activeOn: async () => input.active ?? [] },
		repo,
	};
	const writes = () =>
		fake.calls.filter((call) => call.method === "updateIssueBody");
	return { ...fake, deps, writes };
}

describe("checkAmend", () => {
	it("チャンネルに repo がなく、名指しもなければ断る", async () => {
		const { deps } = setup();
		expect(
			await checkAmend(
				{ ...deps, repo: null },
				{ repo: null, issueNumber: 136, locale: "ja" },
			),
		).toEqual({ ok: false, reason: words.unknownRepo });
	});

	it("チャンネルに repo がなければ、名指しの Issue も GitHub を読まずに断る", async () => {
		const { deps, calls } = setup();
		expect(
			await checkAmend(
				{ ...deps, repo: null },
				{ repo, issueNumber: 136, locale: "ja" },
			),
		).toEqual({
			ok: false,
			reason: words.amendWithoutChannelRepo(`${repo}#136`),
		});
		expect(calls).toEqual([]);
	});

	it("チャンネルとは別の repo の Issue は、GitHub を読まずに断る", async () => {
		const { deps, calls } = setup();
		const channelRepo: RepoName = "omni-stove/agent";
		expect(
			await checkAmend(
				{ ...deps, repo: channelRepo },
				{ repo, issueNumber: 136, locale: "ja" },
			),
		).toEqual({
			ok: false,
			reason: words.amendOtherRepo(`${repo}#136`, channelRepo),
		});
		expect(calls).toEqual([]);
	});

	it("チャンネルの repo の、ほかのスレッドの依頼の Issue は訂正できる（repo 名の大文字小文字は問わない）", async () => {
		const { deps } = setup();
		const checked = await checkAmend(deps, {
			repo: repo.toUpperCase(),
			issueNumber: 136,
			locale: "ja",
		});
		expect(checked).toMatchObject({
			ok: true,
			link: { threadId: "slack:C1:other" },
		});
	});

	it("agent が起票していない Issue は断る", async () => {
		const { deps } = setup();
		expect(
			await checkAmend(deps, { repo: null, issueNumber: 7, locale: "ja" }),
		).toEqual({ ok: false, reason: words.notFiledByAgent(`${repo}#7`) });
	});

	it("親 Issue は断る", async () => {
		const { deps } = setup({ kind: "parent" });
		expect(
			await checkAmend(deps, { repo, issueNumber: 136, locale: "ja" }),
		).toEqual({ ok: false, reason: words.amendParent(`${repo}#136`) });
	});

	it("閉じた Issue は断る", async () => {
		const { deps } = setup({ closed: true });
		expect(
			await checkAmend(deps, { repo, issueNumber: 136, locale: "ja" }),
		).toEqual({ ok: false, reason: words.amendClosed(`${repo}#136`) });
	});

	it("訂正できる Issue なら、Issue を返し、本文は書き換えない", async () => {
		const { deps, writes } = setup();
		const checked = await checkAmend(deps, {
			repo: null,
			issueNumber: 136,
			locale: "ja",
		});
		expect(checked).toMatchObject({ ok: true, name: `${repo}#136` });
		expect(writes()).toEqual([]);
	});

	it("run が動いている Issue は断る", async () => {
		const { deps } = setup({
			kind: "child",
			labels: ["implementation"],
			active: [
				{
					repo,
					issueNumber: 136,
					workflow: "issue-worker",
					status: "running",
					runId: "7",
				} as RunRecord,
			],
		});
		const checked = await checkAmend(deps, {
			repo,
			issueNumber: 136,
			locale: "ja",
		});
		expect(checked.ok).toBe(false);
		expect(checked.ok ? "" : checked.reason).toContain("issue-worker");
	});

	it("worker の PR が開いている Issue は、やり直しへ回す", async () => {
		const { deps, openPulls } = setup({
			kind: "child",
			labels: ["implementation"],
		});
		openPulls.set(`${repo}#136`, [{ repo, number: 140 }]);
		const checked = await checkAmend(deps, {
			repo,
			issueNumber: 136,
			locale: "ja",
		});
		expect(checked.ok ? "" : checked.reason).toContain("#140");
		expect(
			await checkAmend(deps, { repo, issueNumber: 136, locale: "en" }),
		).toEqual({
			ok: false,
			reason: `The worker has already opened a PR (#140) for ${repo}#136. To change it, ask for a retry with an instruction in that request's thread`,
		});
	});

	it("英語のスレッドでは断る理由を英語で書く", async () => {
		const { deps } = setup();
		expect(
			await checkAmend(deps, { repo, issueNumber: 999, locale: "en" }),
		).toEqual({
			ok: false,
			reason: `${repo}#999 was not filed by the agent, so it cannot be corrected`,
		});
	});
});

describe("amendIssue", () => {
	it("本文の末尾に訂正の節を足し、worker が動いたことがあるかを返す", async () => {
		const { deps, issues } = setup({
			kind: "child",
			labels: ["implementation"],
		});
		const result = await amendIssue(deps, {
			repo: null,
			issueNumber: 136,
			correction: "スレッドに投稿する",
			login: "alice-gh",
			locale: "ja",
		});
		expect(result).toEqual({
			name: `${repo}#136`,
			issueUrl: `https://github.com/${repo}/issues/136`,
			ranBefore: true,
		});
		const body = issues.get(`${repo}#136`)?.body ?? "";
		expect(body.startsWith("## やること")).toBe(true);
		expect(body).toContain(`\n\n${AMEND_HEADING}\n`);
		expect(body).toContain("- 依頼者: alice-gh");
		expect(words.amended(result.name, result.issueUrl, false)).toBe(
			`${repo}#136 の本文に訂正を追記しました: ${issueUrl}`,
		);
		expect(words.amended(result.name, result.issueUrl, true)).toContain(
			"やり直しを頼んでください",
		);
	});

	it("英語のスレッドでも本文に足す節は日本語のまま", async () => {
		const { deps, issues } = setup({
			kind: "child",
			labels: ["implementation"],
		});
		const result = await amendIssue(deps, {
			repo,
			issueNumber: 136,
			correction: "Post to each stock's thread",
			login: "alice-gh",
			locale: "en",
		});
		expect(issues.get(`${repo}#136`)?.body).toContain("- 依頼者: alice-gh");
		expect(
			requestWords("en").amended(
				result.name,
				result.issueUrl,
				result.ranBefore,
			),
		).toBe(
			`Added the correction to the body of ${repo}#136: ${issueUrl}\nTo run the worker again, ask for a retry in that request's thread`,
		);
	});

	it("checkAmend が断る Issue は、同じ理由で断って書き換えない", async () => {
		const { deps, writes } = setup({ closed: true });
		const error = await amendIssue(deps, {
			repo,
			issueNumber: 136,
			correction: "スレッドに投稿する",
			login: "alice-gh",
			locale: "ja",
		}).catch((e) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect(postedReason(error)).toBe(words.amendClosed(`${repo}#136`));
		expect(writes()).toEqual([]);
	});
});

import { describe, expect, it } from "vitest";
import { fakeGitHubOperations } from "../../questions/thread.test-helper";
import type { IssueKind, IssueThreadLink, RepoName } from "../../types";
import { ToolError } from "../errors";
import { requestWords } from "../tools/request-messages";
import {
	AMEND_HEADING,
	type AmendDeps,
	amendIssue,
	checkAmend,
} from "./amend-issue";

const repo: RepoName = "omni-stove/stock-signals";
const words = requestWords("ja");

/** #136, filed as `kind` of parent #132, open with `labels` unless `closed`. */
function setup(
	input: { kind?: IssueKind; closed?: boolean; labels?: string[] } = {},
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
		runs: { activeOn: async () => [] },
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
		expect(body).toContain(`\n\n${AMEND_HEADING}\n`);
		expect(body).toContain("- 依頼者: alice-gh");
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
		expect(error.message).toBe(words.amendClosed(`${repo}#136`));
		expect(writes()).toEqual([]);
	});
});

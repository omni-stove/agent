import { describe, expect, it } from "vitest";
import { GitHubClient } from "../github/client";
import {
	API_URL,
	fakeGitHub,
	fakeRepo,
	generateAppKey,
} from "../github/fake-github.test-helper";
import type { Locale } from "../i18n/locale";
import {
	DESIGN_DECISIONS_PATH,
	DesignDecisions,
	withNonGoal,
} from "./design-decisions";
import { NonGoalError } from "./errors";

const { privateKey } = generateAppKey();

const EXISTING = [
	"# 設計で採らなかった案",
	"",
	"## チャット",
	"",
	"- **Slack の API を直接叩かない。** Chat SDK で書く",
	"",
	"## セキュリティ",
	"",
	"- **secrets を LLM の実行環境に置かない。** step の中だけで使う",
	"",
].join("\n");

function setup(files: Record<string, string> = {}, locale: Locale = "ja") {
	const github = fakeGitHub({});
	const repo = fakeRepo({ defaultBranch: "trunk", files });
	github.repos.set("acme/app", repo);
	const client = new GitHubClient({
		appId: "12345",
		privateKey,
		fetch: github.fetch,
		apiUrl: API_URL,
		locale: () => locale,
	});
	const decisions = new DesignDecisions({
		github: client,
		locale: () => locale,
	});
	// The App's own authentication requests are covered by auth.test.ts.
	const sent = () =>
		github.requests.filter(
			(r) =>
				!r.path.endsWith("/installation") &&
				!r.path.startsWith("/app/installations/"),
		);
	return { repo, decisions, sent };
}

describe("DesignDecisions.read", () => {
	it("既定ブランチの docs/design-decisions.md を返す", async () => {
		const { decisions, sent } = setup({
			[DESIGN_DECISIONS_PATH]: EXISTING,
			"docs/other.md": "他",
		});
		await expect(decisions.read("acme/app")).resolves.toBe(EXISTING);
		expect(sent().map((r) => r.path)).toEqual([
			"/repos/acme/app/contents/docs/design-decisions.md",
		]);
	});

	it("ファイルが無ければ null を返す", async () => {
		const { decisions } = setup({ "docs/other.md": "他" });
		await expect(decisions.read("acme/app")).resolves.toBeNull();
	});
});

describe("DesignDecisions.addNonGoal", () => {
	it("既にある見出しの末尾に 1 行足し、Issue を閉じる PR を出す", async () => {
		const { repo, decisions } = setup({ [DESIGN_DECISIONS_PATH]: EXISTING });

		await expect(
			decisions.addNonGoal({
				repo: "acme/app",
				heading: "チャット",
				line: "**通知をまとめない。** 1件ずつ見たいという声が多い",
				issueNumber: 12,
			}),
		).resolves.toBe("https://github.com/acme/app/pull/101");

		expect(
			repo.branches.get("non-goal/12")?.files.get(DESIGN_DECISIONS_PATH)
				?.content,
		).toBe(
			[
				"# 設計で採らなかった案",
				"",
				"## チャット",
				"",
				"- **Slack の API を直接叩かない。** Chat SDK で書く",
				"- **通知をまとめない。** 1件ずつ見たいという声が多い",
				"",
				"## セキュリティ",
				"",
				"- **secrets を LLM の実行環境に置かない。** step の中だけで使う",
				"",
			].join("\n"),
		);
		expect(
			repo.branches.get("trunk")?.files.get(DESIGN_DECISIONS_PATH)?.content,
		).toBe(EXISTING);
		expect(repo.openedPulls).toEqual([
			{
				number: 101,
				title: "設計で採らなかった案に「通知をまとめない。」を足す",
				body: [
					"`docs/design-decisions.md` の「チャット」に、提案 #12 を採らなかった理由を 1 行足す。",
					"",
					"- **通知をまとめない。** 1件ずつ見たいという声が多い",
					"",
					"Closes #12",
					"",
				].join("\n"),
				head: "non-goal/12",
				base: "trunk",
			},
		]);
	});

	it("最後の見出しにも、ファイルの末尾の改行を保って足す", async () => {
		const { repo, decisions } = setup({ [DESIGN_DECISIONS_PATH]: EXISTING });
		await decisions.addNonGoal({
			repo: "acme/app",
			heading: "セキュリティ",
			line: "- **監査ログを残さない。** 理由",
			issueNumber: 3,
		});
		expect(
			repo.branches.get("non-goal/3")?.files.get(DESIGN_DECISIONS_PATH)
				?.content,
		).toBe(`${EXISTING.trimEnd()}\n- **監査ログを残さない。** 理由\n`);
	});

	it("無い見出しはファイルの末尾に作って足す", async () => {
		const { repo, decisions } = setup({ [DESIGN_DECISIONS_PATH]: EXISTING });
		await decisions.addNonGoal({
			repo: "acme/app",
			heading: "errand（予約）",
			line: "**駅すぱあとをつながない。** 有料の契約が要る",
			issueNumber: 40,
		});
		expect(
			repo.branches.get("non-goal/40")?.files.get(DESIGN_DECISIONS_PATH)
				?.content,
		).toBe(
			`${EXISTING}\n## errand（予約）\n\n- **駅すぱあとをつながない。** 有料の契約が要る\n`,
		);
		expect(repo.openedPulls[0]?.body).toContain("Closes #40");
	});

	it("ファイルが無い repo では「# 設計で採らなかった案」で始まるファイルを作る", async () => {
		const { repo, decisions } = setup();
		await expect(
			decisions.addNonGoal({
				repo: "acme/app",
				heading: "通知",
				line: "**通知をまとめない。** 理由",
				issueNumber: 7,
			}),
		).resolves.toBe("https://github.com/acme/app/pull/101");
		expect(
			repo.branches.get("non-goal/7")?.files.get(DESIGN_DECISIONS_PATH)
				?.content,
		).toBe(
			"# 設計で採らなかった案\n\n## 通知\n\n- **通知をまとめない。** 理由\n",
		);
		expect(repo.openedPulls).toEqual([
			expect.objectContaining({
				head: "non-goal/7",
				base: "trunk",
				body: expect.stringMatching(/\n\nCloses #7\n$/),
			}),
		]);
	});

	it("形の違う入力は GitHub に何も送らずに断る", async () => {
		const { decisions, sent, repo } = setup({
			[DESIGN_DECISIONS_PATH]: EXISTING,
		});
		const cases = [
			{ heading: " ", line: "**a。** b", issueNumber: 1 },
			{ heading: "## チャット", line: "**a。** b", issueNumber: 1 },
			{ heading: "a\nb", line: "**a。** b", issueNumber: 1 },
			{ heading: "チャット", line: "a しない。 b", issueNumber: 1 },
			{ heading: "チャット", line: "**a しない。**", issueNumber: 1 },
			{ heading: "チャット", line: "**a。** b\n- **c。** d", issueNumber: 1 },
			{ heading: "チャット", line: "**a。** b", issueNumber: 0 },
			{ heading: "チャット", line: "**a。** b", issueNumber: 1.5 },
		];
		for (const input of cases) {
			await expect(
				decisions.addNonGoal({ repo: "acme/app", ...input }),
			).rejects.toBeInstanceOf(NonGoalError);
		}
		expect(sent()).toEqual([]);
		expect([...repo.branches.keys()]).toEqual(["trunk"]);
	});

	it("断る理由をスレッドの言語で書く", async () => {
		const { decisions } = setup({}, "en");
		await expect(
			decisions.addNonGoal({
				repo: "acme/app",
				heading: "Chat",
				line: "no bold",
				issueNumber: 1,
			}),
		).rejects.toThrow(/bold sentence/);
	});

	const RETRIED = {
		repo: "acme/app" as const,
		heading: "チャット",
		line: "**通知をまとめない。** 理由",
		issueNumber: 12,
	};
	const RETRIED_CONTENT = withNonGoal(
		EXISTING,
		RETRIED.heading,
		RETRIED.line,
	);

	it("commit の前に失敗して残ったブランチを使って、やり直しで PR を出す", async () => {
		const { decisions, repo } = setup({ [DESIGN_DECISIONS_PATH]: EXISTING });
		const trunk = repo.branches.get("trunk");
		repo.branches.set("non-goal/12", {
			sha: "c0",
			files: new Map(trunk?.files),
		});

		await expect(decisions.addNonGoal(RETRIED)).resolves.toBe(
			"https://github.com/acme/app/pull/101",
		);

		expect(
			repo.branches.get("non-goal/12")?.files.get(DESIGN_DECISIONS_PATH)
				?.content,
		).toBe(RETRIED_CONTENT);
		expect(repo.openedPulls).toEqual([
			expect.objectContaining({ head: "non-goal/12", base: "trunk" }),
		]);
	});

	it("commit のあと PR で失敗して残ったブランチは、commit し直さずに PR を出す", async () => {
		const { decisions, repo, sent } = setup({
			[DESIGN_DECISIONS_PATH]: EXISTING,
		});
		repo.branches.set("non-goal/12", {
			sha: "c9",
			files: new Map([
				[
					DESIGN_DECISIONS_PATH,
					{ content: RETRIED_CONTENT, sha: "b9-design-decisions" },
				],
			]),
		});

		await expect(decisions.addNonGoal(RETRIED)).resolves.toBe(
			"https://github.com/acme/app/pull/101",
		);

		expect(sent().filter((r) => r.method === "PUT")).toEqual([]);
		expect(repo.branches.get("non-goal/12")?.sha).toBe("c9");
		expect(repo.openedPulls).toHaveLength(1);
	});

	it("残ったブランチに前の理由が commit されていれば、今の理由で書き直す", async () => {
		const { decisions, repo } = setup({ [DESIGN_DECISIONS_PATH]: EXISTING });
		repo.branches.set("non-goal/12", {
			sha: "c9",
			files: new Map([
				[
					DESIGN_DECISIONS_PATH,
					{
						content: withNonGoal(EXISTING, "チャット", "**古い。** 前の理由"),
						sha: "b9-design-decisions",
					},
				],
			]),
		});

		await decisions.addNonGoal(RETRIED);

		expect(
			repo.branches.get("non-goal/12")?.files.get(DESIGN_DECISIONS_PATH)
				?.content,
		).toBe(RETRIED_CONTENT);
		expect(repo.openedPulls).toHaveLength(1);
	});});

describe("withNonGoal", () => {
	it("中身の無い見出しには空行を挟んで足す", () => {
		expect(
			withNonGoal("# T\n\n## A\n## B\n\n- **x。** y\n", "A", "**n。** r"),
		).toBe("# T\n\n## A\n\n- **n。** r\n\n## B\n\n- **x。** y\n");
	});

	it("コードブロックの中の ## は見出しとみなさない", () => {
		const content = "# T\n\n## A\n\n- **a。** b\n\n```\n## B\n```\n";
		expect(withNonGoal(content, "B", "**n。** r")).toBe(
			`${content}\n## B\n\n- **n。** r\n`,
		);
	});

	it("CRLF のファイルは CRLF のまま足す", () => {
		expect(
			withNonGoal("# T\r\n\r\n## A\r\n\r\n- **a。** b\r\n", "A", "**n。** r"),
		).toBe("# T\r\n\r\n## A\r\n\r\n- **a。** b\r\n- **n。** r\r\n");
	});

	it("空のファイルは新しいファイルと同じに書く", () => {
		expect(withNonGoal(" \n", "A", "**n。** r")).toBe(
			"# 設計で採らなかった案\n\n## A\n\n- **n。** r\n",
		);
	});
});

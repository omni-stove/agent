import { describe, expect, it } from "vitest";
import { GitHubClient } from "./client";
import { GitHubError } from "./errors";
import {
	API_URL,
	type FakeResponse,
	fakeGitHub,
	fakeRepo,
	generateAppKey,
} from "./fake-github.test-helper";
import {
	ENGLISH_THREAD_INSTRUCTION,
	openParentIssue,
	PLANNER_PLAN_MARKER,
	PLANNING_LABEL,
	parentIssueBody,
	replan,
	withoutPlannerPlan,
} from "./parent-issue";

const { privateKey } = generateAppKey();

function setup(routes: Record<string, FakeResponse | FakeResponse[]>) {
	const github = fakeGitHub(routes);
	const client = new GitHubClient({
		appId: "12345",
		privateKey,
		fetch: github.fetch,
		apiUrl: API_URL,
		locale: () => "ja",
	});
	// The App's own authentication requests are covered by auth.test.ts.
	const operations = () =>
		github.requests.filter(
			(r) =>
				!r.path.endsWith("/installation") &&
				!r.path.startsWith("/app/installations/"),
		);
	const apiRequests = () =>
		operations().map((r) => ({
			method: r.method,
			path: r.path,
			...(r.body === undefined ? {} : { body: r.body }),
		}));
	const authorizations = () => operations().map((r) => r.headers.Authorization);
	return { github, client, apiRequests, authorizations };
}

async function caught(promise: Promise<unknown>): Promise<GitHubError> {
	const error = await promise.catch((e: unknown) => e);
	expect(error).toBeInstanceOf(GitHubError);
	return error as GitHubError;
}

describe("GitHubClient", () => {
	it("API の版と User-Agent を付け、インストールトークンで呼ぶ", async () => {
		const { github, client } = setup({
			"POST /repos/acme/app/issues/3/comments": {
				status: 201,
				body: {
					html_url: "https://github.com/acme/app/issues/3#issuecomment-1",
				},
			},
		});
		await client.commentOnIssue({ repo: "acme/app", issue: 3, body: "x" });
		expect(github.requests.at(-1)?.headers).toMatchObject({
			Accept: "application/vnd.github+json",
			Authorization: "token ghs_1",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "omni-stove-agent",
			"Content-Type": "application/json",
		});
	});

	it("トークンは操作をまたいで使い回す", async () => {
		const { github, client, authorizations } = setup({
			"POST /repos/acme/app/issues/3/labels": { status: 200, body: [] },
		});
		await client.addLabels({ repo: "acme/app", issue: 3, labels: ["a"] });
		await client.addLabels({ repo: "acme/app", issue: 3, labels: ["b"] });
		expect(
			github.requests.filter((r) => r.path.endsWith("/access_tokens")),
		).toHaveLength(1);
		expect(authorizations()).toEqual(["token ghs_1", "token ghs_1"]);
	});

	it("401 が返ったらトークンを捨て、次の操作では取り直す", async () => {
		const { client, authorizations } = setup({
			"POST /repos/acme/app/issues/3/labels": [
				{ status: 401, body: { message: "Bad credentials" } },
				{ status: 200, body: [] },
			],
		});
		const error = await caught(
			client.addLabels({ repo: "acme/app", issue: 3, labels: ["a"] }),
		);
		expect(error.status).toBe(401);
		expect(error.reason).toBe(
			"#3 へのラベル a の付与に失敗しました: agent の GitHub App の認証が通りませんでした。App ID と秘密鍵の設定を確かめてください（GitHub: Bad credentials）",
		);
		await client.addLabels({ repo: "acme/app", issue: 3, labels: ["a"] });
		expect(authorizations()).toEqual(["token ghs_1", "token ghs_2"]);
	});

	it("createIssue はラベルつきで Issue を作り、番号と URL を返す", async () => {
		const { client, apiRequests } = setup({
			"POST /repos/acme/app/issues": {
				status: 201,
				body: { number: 12, html_url: "https://github.com/acme/app/issues/12" },
			},
		});
		await expect(
			client.createIssue({
				repo: "acme/app",
				title: "通知を減らす",
				body: "本文",
				labels: ["planning"],
			}),
		).resolves.toEqual({
			repo: "acme/app",
			number: 12,
			url: "https://github.com/acme/app/issues/12",
		});
		expect(apiRequests()).toEqual([
			{
				method: "POST",
				path: "/repos/acme/app/issues",
				body: { title: "通知を減らす", body: "本文", labels: ["planning"] },
			},
		]);
	});

	it("removeLabel はラベル名を URL に埋め込めるようにし、付いていないラベルなら何もしない", async () => {
		const { client, apiRequests } = setup({
			"DELETE /repos/acme/app/issues/3/labels/needs%20review": {
				status: 404,
				body: { message: "Label does not exist" },
			},
		});
		await client.removeLabel({
			repo: "acme/app",
			issue: 3,
			label: "needs review",
		});
		expect(apiRequests()).toEqual([
			{
				method: "DELETE",
				path: "/repos/acme/app/issues/3/labels/needs%20review",
			},
		]);
	});

	it("removeLabel でも Issue が無いときの 404 はエラーにする", async () => {
		const { client } = setup({
			"DELETE /repos/acme/app/issues/99/labels/planning": {
				status: 404,
				body: { message: "Not Found" },
			},
		});
		const error = await caught(
			client.removeLabel({ repo: "acme/app", issue: 99, label: "planning" }),
		);
		expect(error.status).toBe(404);
		expect(error.reason).toMatch(
			/^#99 からのラベル planning の削除に失敗しました: /,
		);
	});

	it("利用上限と GitHub 側の障害と接続の失敗は、それと分かる理由にする", async () => {
		const { client } = setup({
			"POST /repos/acme/app/issues": [
				{
					status: 403,
					body: { message: "API rate limit exceeded" },
					headers: {
						"x-ratelimit-remaining": "0",
						"x-ratelimit-reset": String(
							Date.parse("2026-11-30T01:00:00Z") / 1000,
						),
					},
				},
				{ status: 502, body: null },
			],
		});
		const input = {
			repo: "acme/app",
			title: "t",
			body: "b",
			labels: [],
		} as const;
		expect((await caught(client.createIssue(input))).reason).toBe(
			"Issue の作成に失敗しました: GitHub の API の利用上限に達しました。2026-11-30T01:00:00.000Z 以降にやり直してください（GitHub: API rate limit exceeded）",
		);
		const outage = await caught(client.createIssue(input));
		expect(outage.status).toBe(502);
		expect(outage.reason).toBe(
			"Issue の作成に失敗しました: GitHub 側でエラーが起きました（502）。しばらくしてからやり直してください",
		);

		const offline = new GitHubClient({
			appId: "12345",
			privateKey,
			apiUrl: API_URL,
			fetch: async () => {
				throw new TypeError("fetch failed");
			},
			locale: () => "ja",
		});
		const network = await caught(offline.createIssue(input));
		expect(network.status).toBeNull();
		expect(network.reason).toMatch(/GitHub に接続できませんでした/);
	});

	describe("英語のスレッドの client", () => {
		const input = {
			repo: "acme/app",
			title: "t",
			body: "b",
			labels: [],
		} as const;

		it("操作の名前も含めて理由を英語で書く", async () => {
			const { client } = setup({
				"POST /repos/acme/app/issues": [
					{
						status: 403,
						body: { message: "API rate limit exceeded" },
						headers: { "retry-after": "90" },
					},
					{ status: 502, body: null },
				],
				"POST /repos/acme/app/issues/3/labels": {
					status: 401,
					body: { message: "Bad credentials" },
				},
			});
			const english = client.withLocale(() => "en");
			expect((await caught(english.createIssue(input))).reason).toBe(
				"Failed to create the issue: GitHub's API rate limit was reached. Try again in about 2 minutes (GitHub: API rate limit exceeded)",
			);
			const outage = await caught(english.createIssue(input));
			expect(outage.operation).toBe("create the issue");
			expect(outage.reason).toBe(
				"Failed to create the issue: GitHub had an error on its side (502). Try again later",
			);
			expect(
				(
					await caught(
						english.addLabels({ repo: "acme/app", issue: 3, labels: ["a"] }),
					)
				).reason,
			).toBe(
				"Failed to add the label a to #3: GitHub did not accept the agent's GitHub App. Check the App ID and private key settings (GitHub: Bad credentials)",
			);
		});

		it("理由の時刻は ISO 8601 のまま書き、接続できなければそう書く", async () => {
			const { client } = setup({
				"POST /repos/acme/app/issues": {
					status: 429,
					body: {},
					headers: {
						"x-ratelimit-reset": String(
							Date.parse("2026-11-30T01:00:00Z") / 1000,
						),
					},
				},
			});
			expect(
				(await caught(client.withLocale(() => "en").createIssue(input))).reason,
			).toBe(
				"Failed to create the issue: GitHub's API rate limit was reached. Try again after 2026-11-30T01:00:00.000Z",
			);
			const offline = new GitHubClient({
				appId: "12345",
				privateKey,
				apiUrl: API_URL,
				fetch: async () => {
					throw new TypeError("fetch failed");
				},
				locale: () => "en",
			});
			expect((await caught(offline.createIssue(input))).reason).toBe(
				"Failed to check the GitHub App's installation on acme/app: Could not reach GitHub. Try again later",
			);
		});

		it("client が見つけた失敗とやめた理由も英語で書く", async () => {
			const { client } = setup({
				"GET /repos/acme/agent/pulls/7": {
					status: 200,
					body: {
						state: "closed",
						head: { repo: { full_name: "acme/agent" } },
						base: { repo: { default_branch: "trunk" } },
					},
				},
			});
			const english = client.withLocale(() => "en");
			expect(
				(
					await caught(
						english.requestFix({ repo: "acme/agent", pull: 7, request: "x" }),
					)
				).reason,
			).toBe("Did not request a fix of PR #7: The PR is closed");
			expect(
				(
					await caught(
						english.getWorkflowRun({ repo: "acme/agent", runId: "../x" }),
					)
				).reason,
			).toBe(
				"Failed to read the state of run ../x: The run ID is not a number",
			);
		});

		it("同じ失敗を、別の言語でも作り直せる", async () => {
			const { client } = setup({
				"POST /repos/acme/app/issues": { status: 502, body: null },
			});
			const error = await caught(client.createIssue(input));
			expect(error.inLocale("ja")).toBe(error);
			const english = error.inLocale("en");
			expect(english).toBeInstanceOf(GitHubError);
			expect(english).toMatchObject({
				operation: "create the issue",
				reason:
					"Failed to create the issue: GitHub had an error on its side (502). Try again later",
				status: 502,
				message: error.message,
			});
		});
	});

	describe("requestFix", () => {
		const pull = (
			overrides: { state?: string; headRepo?: string | null } = {},
		): FakeResponse => ({
			status: 200,
			body: {
				state: overrides.state ?? "open",
				head: {
					repo:
						overrides.headRepo === null
							? null
							: { full_name: overrides.headRepo ?? "acme/agent" },
				},
				base: { repo: { default_branch: "trunk" } },
			},
		});
		const dispatch =
			"POST /repos/acme/agent/actions/workflows/fix-request.yml/dispatches";
		const routes = {
			"GET /repos/acme/agent/pulls/7": pull(),
			[dispatch]: { status: 204 },
		} satisfies Record<string, FakeResponse>;
		const input = { repo: "acme/agent", pull: 7, request: "直す" } as const;

		it("既定ブランチの fix-request.yml を、PR 番号と依頼文で dispatch する", async () => {
			const { client, apiRequests } = setup(routes);
			await expect(client.requestFix(input)).resolves.toBeUndefined();
			expect(apiRequests()).toEqual([
				{ method: "GET", path: "/repos/acme/agent/pulls/7" },
				{
					method: "POST",
					path: "/repos/acme/agent/actions/workflows/fix-request.yml/dispatches",
					body: {
						ref: "trunk",
						inputs: { "pr-number": "7", request: "直す" },
					},
				},
			]);
		});

		it("fix-request.yml の無い repo では、入れ方を理由にして失敗する", async () => {
			const { client } = setup({
				...routes,
				[dispatch]: { status: 404, body: { message: "Not Found" } },
			});
			const error = await caught(client.requestFix(input));
			expect(error.status).toBe(404);
			expect(error.reason).toContain("install.sh --fix");
		});

		it.each([
			["閉じた PR", { state: "closed" }, "PR が閉じています"],
			[
				"fork の PR",
				{ headRepo: "someone/agent" },
				"PR のブランチが別の repo にあります",
			],
			[
				"fork が消えた PR",
				{ headRepo: null },
				"PR のブランチが別の repo にあります",
			],
		] as const)("%s には頼まない", async (_, overrides, reason) => {
			const { client, apiRequests } = setup({
				...routes,
				"GET /repos/acme/agent/pulls/7": pull(overrides),
			});
			const error = await caught(client.requestFix(input));
			expect(error.reason).toContain(reason);
			expect(apiRequests()).toHaveLength(1);
		});
	});

	describe("listRunArtifacts", () => {
		it("名前で絞った run の artifact を作成時刻つきで返す", async () => {
			const { client, apiRequests } = setup({
				"GET /repos/acme/app/actions/runs/123/artifacts?name=agent-usage&per_page=100":
					{
						status: 200,
						body: {
							total_count: 1,
							artifacts: [
								{
									id: 9,
									name: "agent-usage",
									created_at: "2026-12-01T00:10:00Z",
									expired: false,
								},
							],
						},
					},
			});
			await expect(
				client.listRunArtifacts({
					repo: "acme/app",
					runId: "123",
					name: "agent-usage",
				}),
			).resolves.toEqual([
				{
					id: 9,
					name: "agent-usage",
					createdAt: Date.parse("2026-12-01T00:10:00Z"),
					expired: false,
				},
			]);
			expect(apiRequests()).toHaveLength(1);
		});

		it("数字でない run ID は GitHub に送らずに失敗する", async () => {
			const { client, apiRequests } = setup({});
			const error = await caught(
				client.listRunArtifacts({
					repo: "acme/app",
					runId: "1/../../x",
					name: "agent-usage",
				}),
			);
			expect(error.reason).toMatch(/run ID が数字ではありません/);
			expect(apiRequests()).toEqual([]);
		});
	});

	describe("downloadArtifact", () => {
		const STORAGE = "https://storage.test/artifact.zip?sig=abc";

		function setupDownload(storage: Response) {
			const {
				github,
				client: _,
				...rest
			} = setup({
				"GET /repos/acme/app/actions/artifacts/9/zip": {
					status: 302,
					headers: { Location: STORAGE },
				},
			});
			const storageRequests: RequestInit[] = [];
			const client = new GitHubClient({
				appId: "12345",
				privateKey,
				apiUrl: API_URL,
				fetch: async (input, init) => {
					if (input === STORAGE) {
						storageRequests.push(init);
						return storage;
					}
					return github.fetch(input, init);
				},
				locale: () => "ja",
			});
			return { github, client, storageRequests, ...rest };
		}

		it("リダイレクト先から、トークンを付けずに zip を取る", async () => {
			const { github, client, storageRequests } = setupDownload(
				new Response(new Uint8Array([1, 2, 3])),
			);
			await expect(
				client.downloadArtifact({ repo: "acme/app", artifactId: 9 }),
			).resolves.toEqual(new Uint8Array([1, 2, 3]));
			const download = github.requests.find((r) => r.path.endsWith("/zip"));
			expect(download?.headers.Authorization).toBe("token ghs_1");
			expect(storageRequests).toEqual([{ method: "GET" }]);
		});

		it("リダイレクト先が失敗すれば理由つきで失敗する", async () => {
			const { client } = setupDownload(new Response("gone", { status: 410 }));
			const error = await caught(
				client.downloadArtifact({ repo: "acme/app", artifactId: 9 }),
			);
			expect(error.status).toBe(410);
			expect(error.reason).toMatch(/^artifact 9 のダウンロードに失敗しました/);
		});
	});

	describe("getWorkflowRun", () => {
		it("run の状態と結果と URL を返す", async () => {
			const { github, client, apiRequests } = setup({});
			github.runs.set("acme/app/123", {
				status: "completed",
				conclusion: "failure",
				run_attempt: 2,
			});
			await expect(
				client.getWorkflowRun({ repo: "acme/app", runId: "123" }),
			).resolves.toEqual({
				repo: "acme/app",
				runId: "123",
				status: "completed",
				conclusion: "failure",
				runAttempt: 2,
				url: "https://github.com/acme/app/actions/runs/123",
			});
			expect(apiRequests()).toEqual([
				{ method: "GET", path: "/repos/acme/app/actions/runs/123" },
			]);
		});

		it("終わっていない run の結果は、前の試行のものが返っても null にする", async () => {
			const { github, client } = setup({});
			github.runs.set("acme/app/123", {
				status: "in_progress",
				conclusion: "success",
			});
			await expect(
				client.getWorkflowRun({ repo: "acme/app", runId: "123" }),
			).resolves.toMatchObject({ status: "in_progress", conclusion: null });
		});

		it("run が無ければ理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.getWorkflowRun({ repo: "acme/app", runId: "9" }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toMatch(/^run 9 の状態の取得に失敗しました: /);
		});

		it("数字でない run ID は GitHub に送らずに失敗する", async () => {
			const { client, apiRequests } = setup({});
			const error = await caught(
				client.getWorkflowRun({ repo: "acme/app", runId: "../../issues/1" }),
			);
			expect(error.status).toBeNull();
			expect(error.reason).toMatch(/run ID が数字ではありません/);
			expect(apiRequests()).toEqual([]);
		});
	});

	describe("getIssue", () => {
		it("開いている Issue のタイトル・状態・ラベルを返す", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: "reopened",
				labels: ["implementation", "needs review"],
				body: "通知を減らしたい",
				title: "通知を減らす",
			});
			await expect(
				client.getIssue({ repo: "acme/app", issue: 3 }),
			).resolves.toEqual({
				repo: "acme/app",
				number: 3,
				title: "通知を減らす",
				state: "open",
				closeReason: null,
				labels: ["implementation", "needs review"],
				body: "通知を減らしたい",
				url: "https://github.com/acme/app/issues/3",
			});
			expect(apiRequests()).toEqual([
				{ method: "GET", path: "/repos/acme/app/issues/3" },
			]);
		});

		it("本文の無い Issue は、GitHub が null を返しても空の本文にする", async () => {
			const { github, client } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			await expect(
				client.getIssue({ repo: "acme/app", issue: 3 }),
			).resolves.toMatchObject({ body: "" });
		});

		it("閉じた Issue は閉じた理由を返し、GitHub が理由を持たなければ null にする", async () => {
			const { github, client } = setup({});
			github.issues.set("acme/app#3", {
				state: "closed",
				state_reason: "not_planned",
				labels: [],
			});
			github.issues.set("acme/app#4", {
				state: "closed",
				state_reason: null,
				labels: [],
			});
			await expect(
				client.getIssue({ repo: "acme/app", issue: 3 }),
			).resolves.toMatchObject({ state: "closed", closeReason: "not_planned" });
			await expect(
				client.getIssue({ repo: "acme/app", issue: 4 }),
			).resolves.toMatchObject({ state: "closed", closeReason: null });
		});

		it("Issue が無ければ理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.getIssue({ repo: "acme/app", issue: 99 }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toMatch(/^#99 の状態の取得に失敗しました: /);
		});
	});

	describe("issueOrPullRequest", () => {
		it("issues の答えに pull_request があれば PR、なければ Issue とする", async () => {
			const { github, client, apiRequests } = setup({
				"GET /repos/acme/app/issues/5": {
					status: 200,
					body: {
						number: 5,
						state: "open",
						pull_request: {
							url: `${API_URL}/repos/acme/app/pulls/5`,
						},
					},
				},
			});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			await expect(
				client.issueOrPullRequest({ repo: "acme/app", number: 5 }),
			).resolves.toBe("pull_request");
			await expect(
				client.issueOrPullRequest({ repo: "acme/app", number: 3 }),
			).resolves.toBe("issue");
			expect(apiRequests()).toEqual([
				{ method: "GET", path: "/repos/acme/app/issues/5" },
				{ method: "GET", path: "/repos/acme/app/issues/3" },
			]);
		});

		it("どちらも無ければ理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.issueOrPullRequest({ repo: "acme/app", number: 99 }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toMatch(/^#99 の状態の取得に失敗しました: /);
		});
	});

	describe("closeIssue", () => {
		it("既定では完了として閉じる", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			await client.closeIssue({ repo: "acme/app", issue: 3 });
			expect(apiRequests()).toEqual([
				{
					method: "PATCH",
					path: "/repos/acme/app/issues/3",
					body: { state: "closed", state_reason: "completed" },
				},
			]);
			await expect(
				client.getIssue({ repo: "acme/app", issue: 3 }),
			).resolves.toMatchObject({ state: "closed", closeReason: "completed" });
		});

		it("理由を指定して閉じる", async () => {
			const { github, client } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			await client.closeIssue({
				repo: "acme/app",
				issue: 3,
				reason: "not_planned",
			});
			expect(github.issues.get("acme/app#3")).toMatchObject({
				state: "closed",
				state_reason: "not_planned",
			});
		});

		it("閉じられなければ GitHub の理由を付けて失敗する", async () => {
			const { client } = setup({
				"PATCH /repos/acme/app/issues/3": {
					status: 403,
					body: { message: "Resource not accessible by integration" },
				},
			});
			const error = await caught(
				client.closeIssue({ repo: "acme/app", issue: 3 }),
			);
			expect(error.status).toBe(403);
			expect(error.reason).toBe(
				"#3 のクローズに失敗しました: agent の GitHub App にこの操作の権限がありません（GitHub: Resource not accessible by integration）",
			);
		});
	});

	describe("updateIssueBody", () => {
		it("本文だけを書き換える", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: ["planning"],
				body: "古い本文",
			});
			await client.updateIssueBody({
				repo: "acme/app",
				issue: 3,
				body: "新しい本文",
			});
			expect(apiRequests()).toEqual([
				{
					method: "PATCH",
					path: "/repos/acme/app/issues/3",
					body: { body: "新しい本文" },
				},
			]);
			expect(github.issues.get("acme/app#3")).toEqual({
				state: "open",
				state_reason: null,
				labels: ["planning"],
				body: "新しい本文",
			});
		});

		it("書き換えられなければ GitHub の理由を付けて失敗する", async () => {
			const { client } = setup({
				"PATCH /repos/acme/app/issues/3": {
					status: 403,
					body: { message: "Resource not accessible by integration" },
				},
			});
			const error = await caught(
				client.updateIssueBody({ repo: "acme/app", issue: 3, body: "b" }),
			);
			expect(error.status).toBe(403);
			expect(error.reason).toBe(
				"#3 の本文の更新に失敗しました: agent の GitHub App にこの操作の権限がありません（GitHub: Resource not accessible by integration）",
			);
		});
	});

	describe("listSubIssues", () => {
		it("sub-issue の ID・番号・状態・ラベルを、別の repo のものも含めて並び順に返す", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			github.issues.set("acme/app#4", {
				state: "closed",
				state_reason: "completed",
				labels: ["implementation"],
				id: 9004,
				title: "通知の設定を足す",
			});
			github.issues.set("acme/lib#8", {
				state: "open",
				state_reason: "reopened",
				labels: ["manual", "needs review"],
				id: 9008,
				title: "本番で確かめる",
			});
			github.subIssues.set("acme/app#3", ["acme/app#4", "acme/lib#8"]);
			await expect(
				client.listSubIssues({ repo: "acme/app", issue: 3 }),
			).resolves.toEqual([
				{
					id: 9004,
					repo: "acme/app",
					number: 4,
					title: "通知の設定を足す",
					state: "closed",
					closeReason: "completed",
					labels: ["implementation"],
					url: "https://github.com/acme/app/issues/4",
				},
				{
					id: 9008,
					repo: "acme/lib",
					number: 8,
					title: "本番で確かめる",
					state: "open",
					closeReason: null,
					labels: ["manual", "needs review"],
					url: "https://github.com/acme/lib/issues/8",
				},
			]);
			expect(apiRequests()).toEqual([
				{
					method: "GET",
					path: "/repos/acme/app/issues/3/sub_issues?per_page=100&page=1",
				},
			]);
		});

		it("sub-issue が無ければ空の一覧を返す", async () => {
			const { github, client } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			await expect(
				client.listSubIssues({ repo: "acme/app", issue: 3 }),
			).resolves.toEqual([]);
		});

		it("1ページに収まらなければ続きのページも読む", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#1", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			const children = Array.from({ length: 101 }, (_, i) => i + 2);
			for (const number of children) {
				github.issues.set(`acme/app#${number}`, {
					state: "open",
					state_reason: null,
					labels: [],
				});
			}
			github.subIssues.set(
				"acme/app#1",
				children.map((number) => `acme/app#${number}`),
			);
			const subIssues = await client.listSubIssues({
				repo: "acme/app",
				issue: 1,
			});
			expect(subIssues.map((issue) => issue.number)).toEqual(children);
			expect(apiRequests().map((r) => r.path)).toEqual([
				"/repos/acme/app/issues/1/sub_issues?per_page=100&page=1",
				"/repos/acme/app/issues/1/sub_issues?per_page=100&page=2",
			]);
		});

		it("Issue が無ければ理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.listSubIssues({ repo: "acme/app", issue: 99 }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toBe(
				"#99 の sub-issue の取得に失敗しました: repo・Issue・ブランチのいずれかが見つからないか、agent の GitHub App がその repo にインストールされていません（GitHub: Not Found）",
			);
		});
	});

	describe("removeSubIssue", () => {
		function withSubIssues() {
			const ctx = setup({});
			for (const [ref, id] of [
				["acme/app#3", 9003],
				["acme/app#4", 9004],
				["acme/lib#8", 9008],
			] as const) {
				ctx.github.issues.set(ref, {
					state: "open",
					state_reason: null,
					labels: [],
					id,
				});
			}
			ctx.github.subIssues.set("acme/app#3", ["acme/app#4", "acme/lib#8"]);
			return ctx;
		}

		it("sub-issue をその ID で親から取り外し、sub-issue 自体は残す", async () => {
			const { github, client, apiRequests } = withSubIssues();
			await client.removeSubIssue({
				repo: "acme/app",
				issue: 3,
				subIssue: { id: 9008, repo: "acme/lib", number: 8 },
			});
			expect(apiRequests()).toEqual([
				{
					method: "DELETE",
					path: "/repos/acme/app/issues/3/sub_issue",
					body: { sub_issue_id: 9008 },
				},
			]);
			expect(github.subIssues.get("acme/app#3")).toEqual(["acme/app#4"]);
			expect(github.issues.get("acme/lib#8")?.state).toBe("open");
		});

		it("取り外せなければ、どの sub-issue かを付けて理由つきで失敗する", async () => {
			const { client } = withSubIssues();
			const sameRepo = await caught(
				client.removeSubIssue({
					repo: "acme/app",
					issue: 3,
					subIssue: { id: 9005, repo: "acme/app", number: 5 },
				}),
			);
			expect(sameRepo.status).toBe(404);
			expect(sameRepo.reason).toBe(
				"#3 からの sub-issue #5 の取り外しに失敗しました: repo・Issue・ブランチのいずれかが見つからないか、agent の GitHub App がその repo にインストールされていません（GitHub: Not Found）",
			);
			const otherRepo = await caught(
				client.removeSubIssue({
					repo: "acme/app",
					issue: 3,
					subIssue: { id: 9009, repo: "acme/lib", number: 9 },
				}),
			);
			expect(otherRepo.reason).toMatch(
				/^#3 からの sub-issue acme\/lib#9 の取り外しに失敗しました: /,
			);
		});
	});

	describe("listBlockedBy", () => {
		it("待っている Issue を、閉じたものや別の repo のものも含めて並び順に返す", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#5", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			github.issues.set("acme/app#4", {
				state: "closed",
				state_reason: "completed",
				labels: [],
			});
			github.issues.set("acme/lib#8", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			github.blockedBy.set("acme/app#5", ["acme/app#4", "acme/lib#8"]);
			await expect(
				client.listBlockedBy({ repo: "acme/app", issue: 5 }),
			).resolves.toEqual([
				{
					repo: "acme/app",
					number: 4,
					state: "closed",
					url: "https://github.com/acme/app/issues/4",
				},
				{
					repo: "acme/lib",
					number: 8,
					state: "open",
					url: "https://github.com/acme/lib/issues/8",
				},
			]);
			expect(apiRequests()).toEqual([
				{
					method: "GET",
					path: "/repos/acme/app/issues/5/dependencies/blocked_by?per_page=100&page=1",
				},
			]);
		});

		it("1ページに収まらなければ続きのページも読む", async () => {
			const { github, client, apiRequests } = setup({});
			const blockers = Array.from({ length: 101 }, (_, i) => i + 2);
			for (const number of [1, ...blockers]) {
				github.issues.set(`acme/app#${number}`, {
					state: "open",
					state_reason: null,
					labels: [],
				});
			}
			github.blockedBy.set(
				"acme/app#1",
				blockers.map((number) => `acme/app#${number}`),
			);
			const issues = await client.listBlockedBy({ repo: "acme/app", issue: 1 });
			expect(issues.map((issue) => issue.number)).toEqual(blockers);
			expect(apiRequests()).toHaveLength(2);
		});

		it("Issue が無ければ理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.listBlockedBy({ repo: "acme/app", issue: 99 }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toMatch(
				/^#99 が待っている Issue の取得に失敗しました: /,
			);
		});
	});

	describe("listOpenPullRequestsClosing", () => {
		it("Issue を閉じる PR のうち開いているものだけを GraphQL で読む", async () => {
			const { github, client, apiRequests } = setup({});
			github.issues.set("acme/app#3", {
				state: "open",
				state_reason: null,
				labels: [],
			});
			github.pulls.set("acme/app#12", { closingIssues: ["acme/app#3"] });
			github.pulls.set("acme/app#13", {
				closingIssues: ["acme/app#3"],
				state: "MERGED",
			});
			github.pulls.set("acme/lib#20", { closingIssues: ["acme/app#3"] });
			github.pulls.set("acme/app#14", { closingIssues: ["acme/app#4"] });
			await expect(
				client.listOpenPullRequestsClosing({ repo: "acme/app", issue: 3 }),
			).resolves.toEqual([
				{
					repo: "acme/app",
					number: 12,
					url: "https://github.com/acme/app/pull/12",
				},
				{
					repo: "acme/lib",
					number: 20,
					url: "https://github.com/acme/lib/pull/20",
				},
			]);
			expect(apiRequests()).toEqual([
				{
					method: "POST",
					path: "/graphql",
					body: {
						query: expect.stringContaining("closedByPullRequestsReferences"),
						variables: {
							owner: "acme",
							name: "app",
							number: 3,
							first: 100,
							after: null,
						},
					},
				},
			]);
		});

		it("Issue が無ければ、GitHub が 200 で返しても 404 の理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.listOpenPullRequestsClosing({ repo: "acme/app", issue: 99 }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toMatch(/^#99 を閉じる PR の取得に失敗しました: /);
		});
	});

	describe("pullRequestsOfCommit", () => {
		const sha = "a".repeat(40);

		it("そのコミットを head に持つ開いた PR だけを返し、履歴に含むだけの PR や閉じた PR は除く", async () => {
			const { github, client, apiRequests } = setup({});
			github.pulls.set("acme/app#12", { closingIssues: [], headSha: sha });
			github.pulls.set("acme/app#13", {
				closingIssues: [],
				headSha: "b".repeat(40),
				commits: [sha],
			});
			github.pulls.set("acme/app#14", {
				closingIssues: [],
				headSha: sha,
				state: "MERGED",
			});
			github.pulls.set("acme/app#15", {
				closingIssues: [],
				headSha: sha,
				state: "CLOSED",
			});
			github.pulls.set("acme/lib#20", { closingIssues: [], headSha: sha });
			await expect(
				client.pullRequestsOfCommit("acme/app", sha),
			).resolves.toEqual([
				{
					repo: "acme/app",
					number: 12,
					url: "https://github.com/acme/app/pull/12",
				},
			]);
			expect(apiRequests()).toEqual([
				{
					method: "GET",
					path: `/repos/acme/app/commits/${sha}/pulls?per_page=100&page=1`,
				},
			]);
		});

		it("PR が無いコミットなら空を返す", async () => {
			const { client } = setup({});
			await expect(
				client.pullRequestsOfCommit("acme/app", sha),
			).resolves.toEqual([]);
		});

		it("1ページに収まらなければ続きのページも読む", async () => {
			const { github, client, apiRequests } = setup({});
			const numbers = Array.from({ length: 101 }, (_, i) => 1000 + i);
			for (const number of numbers) {
				github.pulls.set(`acme/app#${number}`, {
					closingIssues: [],
					headSha: sha,
				});
			}
			const pulls = await client.pullRequestsOfCommit("acme/app", sha);
			expect(pulls.map((pull) => pull.number)).toEqual(numbers);
			expect(apiRequests()).toHaveLength(2);
		});

		it.each(["../../issues/1", "main", "abc"])(
			"16進数の SHA でない %s は GitHub に送らずに失敗する",
			async (value) => {
				const { client, apiRequests } = setup({});
				const error = await caught(
					client.pullRequestsOfCommit("acme/app", value),
				);
				expect(error.reason).toMatch(/SHA が16進数ではありません$/);
				expect(apiRequests()).toEqual([]);
			},
		);

		it("GitHub が拒めば理由つきで失敗する", async () => {
			const { client } = setup({
				[`GET /repos/acme/app/commits/${sha}/pulls?per_page=100&page=1`]: {
					status: 422,
					body: { message: `No commit found for SHA: ${sha}` },
				},
			});
			const error = await caught(client.pullRequestsOfCommit("acme/app", sha));
			expect(error.status).toBe(422);
			expect(error.reason).toMatch(
				/^コミット aaaaaaa を head に持つ PR の取得に失敗しました: /,
			);
		});
	});

	describe("listClosingIssues", () => {
		it("PR が閉じる Issue を、別の repo のものも含めて GraphQL で読む", async () => {
			const { github, client, apiRequests, authorizations } = setup({});
			github.pulls.set("acme/app#12", {
				closingIssues: ["acme/app#3", "acme/lib#8"],
			});
			await expect(
				client.listClosingIssues({ repo: "acme/app", pull: 12 }),
			).resolves.toEqual([
				{
					repo: "acme/app",
					number: 3,
					url: "https://github.com/acme/app/issues/3",
				},
				{
					repo: "acme/lib",
					number: 8,
					url: "https://github.com/acme/lib/issues/8",
				},
			]);
			expect(apiRequests()).toEqual([
				{
					method: "POST",
					path: "/graphql",
					body: {
						query: expect.stringContaining("closingIssuesReferences"),
						variables: {
							owner: "acme",
							name: "app",
							number: 12,
							first: 100,
							after: null,
						},
					},
				},
			]);
			expect(authorizations()).toEqual(["token ghs_1"]);
		});

		it("閉じる Issue が無ければ空の一覧を返す", async () => {
			const { github, client } = setup({});
			github.pulls.set("acme/app#12", { closingIssues: [] });
			await expect(
				client.listClosingIssues({ repo: "acme/app", pull: 12 }),
			).resolves.toEqual([]);
		});

		it("1ページに収まらなければ続きのページも読む", async () => {
			const { github, client, apiRequests } = setup({});
			const closing = Array.from(
				{ length: 101 },
				(_, i) => `acme/app#${i + 1}`,
			);
			github.pulls.set("acme/app#12", { closingIssues: closing });
			const issues = await client.listClosingIssues({
				repo: "acme/app",
				pull: 12,
			});
			expect(issues.map((issue) => issue.number)).toEqual(
				closing.map((_, i) => i + 1),
			);
			expect(
				apiRequests().map(
					(r) =>
						(r.body as { variables: { after: string | null } }).variables.after,
				),
			).toEqual([null, "100"]);
		});

		it("PR が無ければ、GitHub が 200 で返しても 404 の理由つきで失敗する", async () => {
			const { client } = setup({});
			const error = await caught(
				client.listClosingIssues({ repo: "acme/app", pull: 99 }),
			);
			expect(error.status).toBe(404);
			expect(error.reason).toBe(
				"PR #99 が閉じる Issue の取得に失敗しました: repo・Issue・ブランチのいずれかが見つからないか、agent の GitHub App がその repo にインストールされていません（GitHub: Could not resolve to a PullRequest with the number of 99.）",
			);
		});

		it("一部でもエラーが返れば、読めた分を返さずに失敗する", async () => {
			const { client } = setup({
				"POST /graphql": {
					status: 200,
					body: {
						data: {
							repository: {
								pullRequest: {
									closingIssuesReferences: {
										nodes: [
											{
												number: 3,
												url: "https://github.com/acme/app/issues/3",
												repository: { nameWithOwner: "acme/app" },
											},
											null,
										],
										pageInfo: { hasNextPage: false, endCursor: "2" },
									},
								},
							},
						},
						errors: [
							{
								type: "FORBIDDEN",
								path: [
									"repository",
									"pullRequest",
									"closingIssuesReferences",
									"nodes",
									1,
								],
								message: "Resource not accessible by integration",
							},
						],
					},
				},
			});
			const error = await caught(
				client.listClosingIssues({ repo: "acme/app", pull: 12 }),
			);
			expect(error.status).toBe(403);
			expect(error.reason).toBe(
				"PR #12 が閉じる Issue の取得に失敗しました: agent の GitHub App にこの操作の権限がありません（GitHub: Resource not accessible by integration）",
			);
		});

		it("GraphQL の利用上限は、それと分かる理由にする", async () => {
			const { client } = setup({
				"POST /graphql": {
					status: 200,
					body: {
						data: null,
						errors: [
							{
								type: "RATE_LIMITED",
								message: "API rate limit exceeded for installation ID 7.",
							},
						],
					},
					headers: {
						"x-ratelimit-remaining": "0",
						"x-ratelimit-reset": String(
							Date.parse("2026-11-30T01:00:00Z") / 1000,
						),
					},
				},
			});
			const error = await caught(
				client.listClosingIssues({ repo: "acme/app", pull: 12 }),
			);
			expect(error.status).toBe(429);
			expect(error.reason).toBe(
				"PR #12 が閉じる Issue の取得に失敗しました: GitHub の API の利用上限に達しました。2026-11-30T01:00:00.000Z 以降にやり直してください（GitHub: API rate limit exceeded for installation ID 7.）",
			);
		});

		it("HTTP のエラーはほかの操作と同じく理由つきで失敗し、再試行しない", async () => {
			const { client, apiRequests } = setup({
				"POST /graphql": { status: 502, body: null },
			});
			const error = await caught(
				client.listClosingIssues({ repo: "acme/app", pull: 12 }),
			);
			expect(error.status).toBe(502);
			expect(error.reason).toMatch(
				/^PR #12 が閉じる Issue の取得に失敗しました: GitHub 側でエラーが起きました（502）/,
			);
			expect(apiRequests()).toHaveLength(1);
		});
	});
});

describe("openParentIssue / replan", () => {
	it("依頼の文とスレッドへのリンクを本文にした親 Issue を planning つきで作る", async () => {
		const { client, apiRequests } = setup({
			"POST /repos/acme/app/issues": {
				status: 201,
				body: { number: 12, html_url: "https://github.com/acme/app/issues/12" },
			},
		});
		await expect(
			openParentIssue(client, {
				repo: "acme/app",
				title: "通知を減らす",
				request: "  通知が多すぎるので減らしたい\n",
				threadUrl: "https://example.slack.com/archives/C1/p1",
				locale: "ja",
			}),
		).resolves.toMatchObject({ number: 12 });
		expect(apiRequests()[0].body).toEqual({
			title: "通知を減らす",
			body: "通知が多すぎるので減らしたい\n\n---\n\n依頼のスレッド: https://example.slack.com/archives/C1/p1\n",
			labels: [PLANNING_LABEL],
		});
	});

	it("英語のスレッドの依頼では、英語で書くよう求める一文をスレッドへのリンクの後に足す", async () => {
		const { client, apiRequests } = setup({
			"POST /repos/acme/app/issues": {
				status: 201,
				body: { number: 12, html_url: "https://github.com/acme/app/issues/12" },
			},
		});
		await openParentIssue(client, {
			repo: "acme/app",
			title: "Fewer notices",
			request: "There are too many notices",
			threadUrl: "https://example.slack.com/archives/C1/p1",
			locale: "en",
		});
		const { body } = apiRequests()[0].body as { body: string };
		expect(body).toBe(
			`There are too many notices\n\n---\n\n依頼のスレッド: https://example.slack.com/archives/C1/p1\n\n${ENGLISH_THREAD_INSTRUCTION}\n`,
		);
		expect(
			withoutPlannerPlan(`${body}\n${PLANNER_PLAN_MARKER}\n## 計画\n`),
		).toBe(body);
	});

	it("回答をコメントしてから planning を外して付け直す", async () => {
		const { client, apiRequests } = setup({
			"POST /repos/acme/app/issues/12/comments": {
				status: 201,
				body: {
					html_url: "https://github.com/acme/app/issues/12#issuecomment-9",
				},
			},
			"DELETE /repos/acme/app/issues/12/labels/planning": {
				status: 200,
				body: [],
			},
			"POST /repos/acme/app/issues/12/labels": {
				status: 200,
				body: [{ name: "planning" }],
			},
		});
		await expect(
			replan(client, { repo: "acme/app", issue: 12, comment: "## 決めたこと" }),
		).resolves.toEqual({
			url: "https://github.com/acme/app/issues/12#issuecomment-9",
		});
		expect(apiRequests()).toEqual([
			{
				method: "POST",
				path: "/repos/acme/app/issues/12/comments",
				body: { body: "## 決めたこと" },
			},
			{ method: "DELETE", path: "/repos/acme/app/issues/12/labels/planning" },
			{
				method: "POST",
				path: "/repos/acme/app/issues/12/labels",
				body: { labels: ["planning"] },
			},
		]);
	});

	it("planning が既に外れていても付け直す", async () => {
		const { client, apiRequests } = setup({
			"POST /repos/acme/app/issues/12/comments": {
				status: 201,
				body: { html_url: "u" },
			},
			"DELETE /repos/acme/app/issues/12/labels/planning": {
				status: 404,
				body: { message: "Label does not exist" },
			},
			"POST /repos/acme/app/issues/12/labels": { status: 200, body: [] },
		});
		await replan(client, { repo: "acme/app", issue: 12, comment: "c" });
		expect(apiRequests().at(-1)).toMatchObject({
			method: "POST",
			path: "/repos/acme/app/issues/12/labels",
		});
	});
});

describe("withoutPlannerPlan", () => {
	const request = parentIssueBody(
		"通知が多すぎるので減らしたい",
		"https://example.slack.com/archives/C1/p1",
	);

	it("目印から下の計画を消し、依頼の部分を親 Issue を作ったときの形で返す", () => {
		const body = `${request}\n${PLANNER_PLAN_MARKER}\n\n## 計画\n\n- #13 通知設定の画面\n`;
		expect(withoutPlannerPlan(body)).toBe(request);
	});

	it("目印が無ければ本文をそのまま返す", () => {
		expect(withoutPlannerPlan(request)).toBe(request);
		expect(withoutPlannerPlan("")).toBe("");
	});

	it("目印が2つあれば、最初の目印から下をすべて消す", () => {
		const body = `${request}\n${PLANNER_PLAN_MARKER}\n## 計画 1\n\n${PLANNER_PLAN_MARKER}\n## 計画 2\n`;
		expect(withoutPlannerPlan(body)).toBe(request);
	});

	it("目印より上に何も無ければ空の本文を返す", () => {
		expect(withoutPlannerPlan(`\n${PLANNER_PLAN_MARKER}\n## 計画\n`)).toBe("");
	});
});

describe("GitHubClient.appBotLogin", () => {
	it("App の JWT で GET /app を読み、slug の bot login を返して使い回す", async () => {
		const { github, client } = setup({
			"GET /app": { status: 200, body: { slug: "omni-stove-agent" } },
		});
		expect(await client.appBotLogin()).toBe("omni-stove-agent[bot]");
		expect(await client.appBotLogin()).toBe("omni-stove-agent[bot]");
		const reads = github.requests.filter((r) => r.path === "/app");
		expect(reads).toHaveLength(1);
		expect(reads[0].headers.Authorization).toMatch(/^Bearer /);
	});

	it("失敗は覚えず、次の呼び出しで読み直す", async () => {
		const { github, client } = setup({
			"GET /app": [
				{ status: 500, body: { message: "boom" } },
				{ status: 200, body: { slug: "omni-stove-agent" } },
			],
		});
		await caught(client.appBotLogin());
		expect(await client.appBotLogin()).toBe("omni-stove-agent[bot]");
		expect(github.requests.filter((r) => r.path === "/app")).toHaveLength(2);
	});

	it("slug の無い応答は GitHubError にする", async () => {
		const { client } = setup({ "GET /app": { status: 200, body: {} } });
		const error = await caught(client.appBotLogin());
		expect(error.reason).toContain("slug");
	});
});

describe("listOpenPullRequests / getOpenPullRequest", () => {
	const node = (overrides: Record<string, unknown> = {}) => ({
		number: 7,
		title: "通知設定をまとめる",
		url: "https://github.com/acme/app/pull/7",
		state: "OPEN",
		isDraft: false,
		isCrossRepository: false,
		mergeable: "CONFLICTING",
		reviewDecision: null,
		updatedAt: "2026-11-30T03:00:00Z",
		headRefOid: "c0ffee",
		author: { login: "omni-stove-agent" },
		assignees: { nodes: [{ login: "octocat" }, null] },
		reviewRequests: {
			nodes: [
				{ requestedReviewer: { __typename: "User", login: "hubot" } },
				{ requestedReviewer: { __typename: "Team" } },
				{ requestedReviewer: null },
			],
		},
		latestReviews: {
			nodes: [
				{ author: { __typename: "User", login: "Hubot" } },
				{ author: { __typename: "User", login: "carol" } },
				{ author: { __typename: "Bot", login: "copilot" } },
				null,
			],
		},
		commits: {
			nodes: [
				{
					commit: {
						committedDate: "2026-11-30T01:00:00Z",
						statusCheckRollup: { state: "ERROR" },
					},
				},
			],
		},
		comments: {
			nodes: [
				{
					body: "<!-- agent-fix-conflict -->\r\n解消できませんでした",
					updatedAt: "2026-11-30T00:00:00Z",
					author: { __typename: "Bot" },
				},
				{
					body: "<!-- agent-fix-giveup -->\n引用",
					updatedAt: "2026-11-30T05:00:00Z",
					author: { __typename: "User" },
				},
				{
					body: "<!-- agent-fix-giveup -->\n諦めました",
					updatedAt: "2026-11-30T02:00:00Z",
					author: { __typename: "Bot" },
				},
			],
		},
		...overrides,
	});

	const runs =
		"GET /repos/acme/app/actions/workflows/fix-request.yml/runs?per_page=30";

	it("GitHub の値を読み替え、bot の最新の停止コメントと実行中の修正の依頼を拾う", async () => {
		const { client, apiRequests } = setup({
			"POST /graphql": {
				status: 200,
				body: {
					data: {
						repository: {
							pullRequests: {
								totalCount: 31,
								nodes: [node(), node({ number: 8 }), null],
							},
						},
					},
				},
			},
			[runs]: {
				status: 200,
				body: {
					workflow_runs: [
						{ status: "queued", display_title: "fix-request #7" },
						{ status: "completed", display_title: "fix-request #8" },
						{ status: "in_progress", display_title: "Fix Request" },
					],
				},
			},
		});
		await expect(
			client.listOpenPullRequests({ repo: "acme/app", limit: 200 }),
		).resolves.toEqual({
			totalCount: 31,
			pulls: [
				{
					repo: "acme/app",
					number: 7,
					title: "通知設定をまとめる",
					url: "https://github.com/acme/app/pull/7",
					author: "omni-stove-agent",
					assignees: ["octocat"],
					reviewers: ["hubot", "carol"],
					draft: false,
					crossRepository: false,
					mergeable: "conflicting",
					reviewDecision: null,
					checks: "failure",
					headSha: "c0ffee",
					headCommittedAt: Date.parse("2026-11-30T01:00:00Z"),
					stalled: {
						stall: "fix_gave_up",
						at: Date.parse("2026-11-30T02:00:00Z"),
					},
					fixRequested: true,
					updatedAt: Date.parse("2026-11-30T03:00:00Z"),
				},
				expect.objectContaining({ number: 8, fixRequested: false }),
			],
		});
		const graphql = apiRequests().find((r) => r.path === "/graphql");
		const body = graphql?.body as { variables: { first: number } };
		expect(body.variables.first).toBe(50);
	});

	it("merge 済みの PR は null、見つからない PR は 404 の理由つきで失敗する", async () => {
		const answer = (pullRequest: unknown) => ({
			status: 200,
			body: { data: { repository: { pullRequest } } },
		});
		const { client } = setup({
			"POST /graphql": [answer(node({ state: "MERGED" })), answer(null)],
			[runs]: { status: 404, body: { message: "Not Found" } },
		});
		await expect(
			client.getOpenPullRequest({ repo: "acme/app", pull: 7 }),
		).resolves.toBeNull();
		const error = await caught(
			client.getOpenPullRequest({ repo: "acme/app", pull: 99 }),
		);
		expect(error.status).toBe(404);
	});
});

describe("listMergedPullRequests", () => {
	it("期間で search し、merge 順に並べ、終わりちょうどに merge されたものは次の期間に回す", async () => {
		const since = Date.parse("2026-11-30T23:00:00Z");
		const until = Date.parse("2026-12-01T23:00:00Z");
		const node = (number: number, mergedAt: string) => ({
			number,
			title: `PR ${number}`,
			url: `https://github.com/acme/app/pull/${number}`,
			mergedAt,
			author: { login: "octocat" },
		});
		const { client, apiRequests } = setup({
			"POST /graphql": {
				status: 200,
				body: {
					data: {
						search: {
							issueCount: 4,
							nodes: [
								node(3, "2026-12-01T05:00:00Z"),
								node(2, "2026-12-01T23:00:00Z"),
								{ ...node(1, "2026-12-01T01:00:00Z"), author: null },
								null,
							],
						},
					},
				},
			},
		});
		await expect(
			client.listMergedPullRequests({
				repo: "acme/app",
				since,
				until,
				limit: 500,
			}),
		).resolves.toEqual({
			totalCount: 3,
			pulls: [
				{
					repo: "acme/app",
					number: 1,
					title: "PR 1",
					url: "https://github.com/acme/app/pull/1",
					author: null,
					mergedAt: Date.parse("2026-12-01T01:00:00Z"),
				},
				expect.objectContaining({ number: 3, author: "octocat" }),
			],
		});
		const graphql = apiRequests().find((r) => r.path === "/graphql");
		expect(graphql?.body).toMatchObject({
			variables: {
				query:
					"repo:acme/app is:pr is:merged merged:2026-11-30T23:00:00Z..2026-12-01T23:00:00Z",
				first: 100,
			},
		});
	});
});

describe("readFile", () => {
	it("既定ブランチのファイルを UTF-8 の文字列として、blob の SHA と返す", async () => {
		const { github, client, apiRequests } = setup({});
		const text = `# 設計で採らなかった案\n\n${"- **通知をまとめない。** 理由\n".repeat(10)}`;
		github.repos.set(
			"acme/app",
			fakeRepo({
				defaultBranch: "trunk",
				files: { "docs/design-decisions.md": text },
			}),
		);
		await expect(
			client.readFile({ repo: "acme/app", path: "docs/design-decisions.md" }),
		).resolves.toEqual({
			path: "docs/design-decisions.md",
			content: text,
			sha: "b0-docs/design-decisions.md",
		});
		expect(apiRequests()).toEqual([
			{
				method: "GET",
				path: "/repos/acme/app/contents/docs/design-decisions.md",
			},
		]);
	});

	it("ファイルが無ければ null を返す", async () => {
		const { github, client } = setup({});
		github.repos.set("acme/app", fakeRepo());
		await expect(
			client.readFile({ repo: "acme/app", path: "docs/design-decisions.md" }),
		).resolves.toBeNull();
	});

	it("パスの各部分を URL に埋め込めるようにする", async () => {
		const { github, client, apiRequests } = setup({});
		github.repos.set(
			"acme/app",
			fakeRepo({ files: { "docs/設計 メモ#1.md": "x" } }),
		);
		await expect(
			client.readFile({ repo: "acme/app", path: "docs/設計 メモ#1.md" }),
		).resolves.toMatchObject({ content: "x" });
		expect(apiRequests()[0].path).toBe(
			`/repos/acme/app/contents/docs/${encodeURIComponent("設計 メモ#1.md")}`,
		);
	});

	it("1 MB を超えて中身が省かれたファイルは blob から読む", async () => {
		const { github, client, apiRequests } = setup({});
		const repo = fakeRepo({ files: { "big.md": "大きい" } });
		const file = repo.branches.get("main")?.files.get("big.md");
		if (file !== undefined) {
			file.large = true;
		}
		github.repos.set("acme/app", repo);
		await expect(
			client.readFile({ repo: "acme/app", path: "big.md" }),
		).resolves.toEqual({
			path: "big.md",
			content: "大きい",
			sha: "b0-big.md",
		});
		expect(apiRequests().map((r) => r.path)).toEqual([
			"/repos/acme/app/contents/big.md",
			"/repos/acme/app/git/blobs/b0-big.md",
		]);
	});

	it("ディレクトリは読まずに失敗する", async () => {
		const { github, client } = setup({});
		github.repos.set("acme/app", fakeRepo({ files: { "docs/a.md": "x" } }));
		const error = await caught(
			client.readFile({ repo: "acme/app", path: "docs" }),
		);
		expect(error.reason).toBe(
			"ファイル docs の読み取りに失敗しました: そのパスはファイルではありません（ディレクトリ・シンボリックリンク・サブモジュールなど）",
		);
	});

	it.each(["../secrets", "docs//a.md", "/docs/a.md", "docs/./a.md", ""])(
		"別の endpoint に届きうるパス %j は送らない",
		async (path) => {
			const { client, apiRequests } = setup({});
			const error = await caught(client.readFile({ repo: "acme/app", path }));
			expect(error.status).toBeNull();
			expect(error.reason).toContain("ファイルのパスに空の部分");
			expect(apiRequests()).toEqual([]);
		},
	);
});

describe("createBranch / commitFile / createPullRequest", () => {
	const path = "docs/design-decisions.md";

	it("既定ブランチから作ったブランチでファイルを書き換え、既定ブランチへの PR を作る", async () => {
		const { github, client, apiRequests } = setup({});
		const repo = fakeRepo({
			defaultBranch: "trunk",
			files: { [path]: "前\n" },
		});
		github.repos.set("acme/app", repo);

		const read = await client.readFile({ repo: "acme/app", path });
		await expect(
			client.createBranch({ repo: "acme/app", branch: "non-goal/12" }),
		).resolves.toEqual({ base: "trunk", sha: "c0" });
		await expect(
			client.commitFile({
				repo: "acme/app",
				branch: "non-goal/12",
				path,
				content: "前\n- **通知をまとめない。** 理由\n",
				message: "non-goal を足す",
				sha: read?.sha ?? null,
			}),
		).resolves.toEqual({ commitSha: "c1", blobSha: `b1-${path}` });
		await expect(
			client.createPullRequest({
				repo: "acme/app",
				head: "non-goal/12",
				title: "non-goal を足す",
				body: "Closes #12",
			}),
		).resolves.toEqual({
			repo: "acme/app",
			number: 101,
			url: "https://github.com/acme/app/pull/101",
		});

		expect(repo.branches.get("non-goal/12")?.files.get(path)?.content).toBe(
			"前\n- **通知をまとめない。** 理由\n",
		);
		expect(repo.branches.get("trunk")?.files.get(path)?.content).toBe("前\n");
		expect(repo.openedPulls).toEqual([
			{
				number: 101,
				title: "non-goal を足す",
				body: "Closes #12",
				head: "non-goal/12",
				base: "trunk",
			},
		]);
		expect(apiRequests().slice(1)).toEqual([
			{ method: "GET", path: "/repos/acme/app" },
			{ method: "GET", path: "/repos/acme/app/git/ref/heads/trunk" },
			{
				method: "POST",
				path: "/repos/acme/app/git/refs",
				body: { ref: "refs/heads/non-goal/12", sha: "c0" },
			},
			{
				method: "PUT",
				path: `/repos/acme/app/contents/${path}`,
				body: {
					message: "non-goal を足す",
					content: Buffer.from(
						"前\n- **通知をまとめない。** 理由\n",
						"utf8",
					).toString("base64"),
					branch: "non-goal/12",
					sha: `b0-${path}`,
				},
			},
			{ method: "GET", path: "/repos/acme/app" },
			{
				method: "POST",
				path: "/repos/acme/app/pulls",
				body: {
					title: "non-goal を足す",
					body: "Closes #12",
					head: "non-goal/12",
					base: "trunk",
				},
			},
		]);
	});

	it("sha を null にすると無いファイルを足す", async () => {
		const { github, client, apiRequests } = setup({});
		const repo = fakeRepo();
		github.repos.set("acme/app", repo);
		await client.createBranch({ repo: "acme/app", branch: "b" });
		await client.commitFile({
			repo: "acme/app",
			branch: "b",
			path,
			content: "新しい\n",
			message: "m",
			sha: null,
		});
		expect(repo.branches.get("b")?.files.get(path)?.content).toBe("新しい\n");
		expect(apiRequests().at(-1)?.body).not.toHaveProperty("sha");
	});

	it("既にあるブランチは作らずに失敗する", async () => {
		const { github, client } = setup({});
		github.repos.set("acme/app", fakeRepo());
		await client.createBranch({ repo: "acme/app", branch: "b" });
		const error = await caught(
			client.createBranch({ repo: "acme/app", branch: "b" }),
		);
		expect(error.status).toBe(422);
		expect(error.reason).toContain("ブランチ b の作成に失敗しました");
	});

	it("読んだ後にファイルが変わっていれば commit せずに失敗する", async () => {
		const { github, client } = setup({});
		const repo = fakeRepo({ files: { [path]: "前\n" } });
		github.repos.set("acme/app", repo);
		await client.createBranch({ repo: "acme/app", branch: "b" });
		const error = await caught(
			client.commitFile({
				repo: "acme/app",
				branch: "b",
				path,
				content: "後\n",
				message: "m",
				sha: "stale",
			}),
		);
		expect(error.status).toBe(409);
		expect(error.reason).toContain(
			`ブランチ b への ${path} の commit に失敗しました`,
		);
		expect(repo.branches.get("b")?.files.get(path)?.content).toBe("前\n");
	});

	it("commit の無いブランチの PR は GitHub の理由を付けて失敗する", async () => {
		const { github, client } = setup({});
		github.repos.set("acme/app", fakeRepo());
		await client.createBranch({ repo: "acme/app", branch: "b" });
		const error = await caught(
			client.createPullRequest({
				repo: "acme/app",
				head: "b",
				title: "t",
				body: "",
			}),
		);
		expect(error.status).toBe(422);
		expect(error.reason).toContain("ブランチ b の PR の作成に失敗しました");
	});
});

describe("dispatchWorkflow", () => {
	it("既定ブランチで workflow を inputs つきで起動する", async () => {
		const { github, client, apiRequests } = setup({});
		const repo = fakeRepo({
			defaultBranch: "trunk",
			workflows: ["proposer.yml"],
		});
		github.repos.set("acme/app", repo);
		await expect(
			client.dispatchWorkflow({
				repo: "acme/app",
				workflow: "proposer.yml",
				inputs: { count: "3" },
			}),
		).resolves.toBe("dispatched");
		expect(repo.dispatches).toEqual([
			{ workflow: "proposer.yml", ref: "trunk", inputs: { count: "3" } },
		]);
		expect(apiRequests().at(-1)).toEqual({
			method: "POST",
			path: "/repos/acme/app/actions/workflows/proposer.yml/dispatches",
			body: { ref: "trunk", inputs: { count: "3" } },
		});
	});

	it("caller の無い repo は no_workflow を返す", async () => {
		const { github, client } = setup({});
		github.repos.set("acme/app", fakeRepo());
		await expect(
			client.dispatchWorkflow({
				repo: "acme/app",
				workflow: "proposer.yml",
				inputs: {},
			}),
		).resolves.toBe("no_workflow");
	});

	it("404 以外の失敗は GitHub の理由を付けて投げる", async () => {
		const { github, client } = setup({
			"POST /repos/acme/app/actions/workflows/proposer.yml/dispatches": {
				status: 422,
				body: { message: "Unexpected inputs provided" },
			},
		});
		github.repos.set("acme/app", fakeRepo({ workflows: ["proposer.yml"] }));
		const error = await caught(
			client.dispatchWorkflow({
				repo: "acme/app",
				workflow: "proposer.yml",
				inputs: { x: "1" },
			}),
		);
		expect(error.status).toBe(422);
		expect(error.reason).toContain(
			"workflow proposer.yml の起動に失敗しました",
		);
	});

	it.each(["../../issues", "proposer", "sub/proposer.yml"])(
		"workflow のファイル名でない %j は送らない",
		async (workflow) => {
			const { client, apiRequests } = setup({});
			const error = await caught(
				client.dispatchWorkflow({ repo: "acme/app", workflow, inputs: {} }),
			);
			expect(error.status).toBeNull();
			expect(apiRequests()).toEqual([]);
		},
	);
});

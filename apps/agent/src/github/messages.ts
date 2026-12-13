import { dictionary } from "../i18n/locale";

/**
 * How long GitHub asks to wait after its API rate limit is reached: a number of minutes (`Retry-After`), a time
 * as ISO 8601 (`X-RateLimit-Reset`), or `null` when it says neither.
 */
export type RateLimitWait = { minutes: number } | { after: string } | null;

const ja = {
	failed: (operation: string, why: string) =>
		`${operation}に失敗しました: ${why}`,
	stopped: (operation: string, why: string) =>
		`${operation}をやめました: ${why}`,
	githubSays: (detail: string) => `（GitHub: ${detail}）`,
	unreachable:
		"GitHub に接続できませんでした。しばらくしてからやり直してください",
	rateLimited: (wait: RateLimitWait) => {
		const when =
			wait === null
				? "しばらくしてから"
				: "minutes" in wait
					? `${wait.minutes} 分ほど待ってから`
					: `${wait.after} 以降に`;
		return `GitHub の API の利用上限に達しました。${when}やり直してください`;
	},
	unauthorized:
		"agent の GitHub App の認証が通りませんでした。App ID と秘密鍵の設定を確かめてください",
	forbidden: "agent の GitHub App にこの操作の権限がありません",
	notFound:
		"repo・Issue・ブランチのいずれかが見つからないか、agent の GitHub App がその repo にインストールされていません",
	conflict:
		"repo の状態と食い違いました（空の repo や、同時に行われた変更など）",
	issuesDisabled: "repo で Issue が無効になっています",
	unprocessable: "GitHub が内容を受け付けませんでした",
	serverError: (status: number) =>
		`GitHub 側でエラーが起きました（${status}）。しばらくしてからやり直してください`,
	otherError: (status: number) => `GitHub がエラーを返しました（${status}）`,
	noDownloadLocation: "ダウンロード先が返りませんでした",
	issueMissing: "Issue が見つかりません",
	pullMissing: "PR が見つかりません",
	repoMissing: "repo が見つかりません",
	shaNotHex: "コミットの SHA が16進数ではありません",
	pullClosed: "PR が閉じています",
	pullHeadElsewhere: "PR のブランチが別の repo にあります",
	noFixWorkflow: (repo: string, workflow: string) =>
		`${repo} に .github/workflows/${workflow} がありません（omni-stove/.github の install.sh --fix で入ります）`,
	noAppSlug: "GitHub の応答に App の slug がありませんでした",
	noData: "GitHub の応答に結果がありませんでした",
	runIdNotNumeric: "run ID が数字ではありません",
	unsafePath:
		"ファイルのパスに空の部分・. ・.. があるか、/ で始まるか終わっています",
	notAFile:
		"そのパスはファイルではありません（ディレクトリ・シンボリックリンク・サブモジュールなど）",
	workflowNameInvalid:
		"workflow の名前が .github/workflows の .yml か .yaml のファイル名ではありません",
	unexpectedAnswer: "GitHub の応答の形が想定と違いました",
	unexpectedTokenAnswer: "GitHub の応答の形が想定と違いました",
	unreadableKey: "AGENT_GH_APP_PRIVATE_KEY を秘密鍵として読めませんでした",

	createIssue: "Issue の作成",
	commentOnIssue: (issue: number) => `#${issue} へのコメント`,
	addLabels: (issue: number, labels: readonly string[]) =>
		`#${issue} へのラベル ${labels.join(", ")} の付与`,
	addAssignees: (issue: number, assignees: readonly string[]) =>
		`#${issue} の担当者 ${assignees.join(", ")} の追加`,
	removeLabel: (issue: number, label: string) =>
		`#${issue} からのラベル ${label} の削除`,
	readRun: (runId: string) => `run ${runId} の状態の取得`,
	listArtifacts: (runId: string, name: string) =>
		`run ${runId} の artifact ${name} の一覧`,
	downloadArtifact: (artifactId: number) =>
		`artifact ${artifactId} のダウンロード`,
	readIssue: (issue: number) => `#${issue} の状態の取得`,
	updateIssueBody: (issue: number) => `#${issue} の本文の更新`,
	listSubIssues: (issue: number) => `#${issue} の sub-issue の取得`,
	removeSubIssue: (issue: number, subIssue: string) =>
		`#${issue} からの sub-issue ${subIssue} の取り外し`,
	listBlockedBy: (issue: number) => `#${issue} が待っている Issue の取得`,
	listOpenClosingPulls: (issue: number) => `#${issue} を閉じる PR の取得`,
	listMergedClosingPulls: (issue: number) =>
		`#${issue} を閉じた merge 済みの PR の取得`,
	closeIssue: (issue: number) => `#${issue} のクローズ`,
	listClosingIssues: (pull: number) => `PR #${pull} が閉じる Issue の取得`,
	listCommitPulls: (sha: string) => `コミット ${sha} を head に持つ PR の取得`,
	requestFix: (pull: number) => `PR #${pull} の修正の依頼`,
	readPull: (pull: number) => `PR #${pull} の取得`,
	listOpenPulls: (repo: string) => `${repo} の open な PR の取得`,
	listMergedPulls: (repo: string) => `${repo} の merge された PR の取得`,
	listFixRuns: (repo: string) => `${repo} の修正の依頼の実行状況の取得`,
	readRepo: (repo: string) => `${repo} の情報の取得`,
	readFile: (path: string) => `ファイル ${path} の読み取り`,
	createBranch: (branch: string) => `ブランチ ${branch} の作成`,
	commitFile: (path: string, branch: string) =>
		`ブランチ ${branch} への ${path} の commit `,
	createPull: (head: string) => `ブランチ ${head} の PR の作成`,
	dispatchWorkflow: (workflow: string) => `workflow ${workflow} の起動`,
	readApp: "GitHub App の情報の取得",
	checkInstallation: (repo: string) =>
		`${repo} の GitHub App のインストールの確認`,
	createToken: "GitHub App のトークンの取得",
	authenticate: "GitHub App の認証",
};

/** The words of {@link GitHubError} reasons in one language: what failed (operations) and why. */
export type GitHubWords = typeof ja;

/**
 * The words of the reasons the GitHub client gives in each language. An operation is a phrase that the
 * `failed` and `stopped` sentences take: a noun phrase in Japanese (「Issue の作成」), a verb phrase in English
 * ("create the issue").
 */
export const githubWords = dictionary<GitHubWords>({
	ja,
	en: {
		failed: (operation, why) => `Failed to ${operation}: ${why}`,
		stopped: (operation, why) => `Did not ${operation}: ${why}`,
		githubSays: (detail) => ` (GitHub: ${detail})`,
		unreachable: "Could not reach GitHub. Try again later",
		rateLimited: (wait) => {
			const when =
				wait === null
					? "later"
					: "minutes" in wait
						? `in about ${wait.minutes} minute${wait.minutes === 1 ? "" : "s"}`
						: `after ${wait.after}`;
			return `GitHub's API rate limit was reached. Try again ${when}`;
		},
		unauthorized:
			"GitHub did not accept the agent's GitHub App. Check the App ID and private key settings",
		forbidden: "The agent's GitHub App is not allowed to do this",
		notFound:
			"The repo, issue or branch was not found, or the agent's GitHub App is not installed on the repo",
		conflict:
			"It conflicted with the state of the repo (such as an empty repo, or a change made at the same time)",
		issuesDisabled: "Issues are turned off in the repo",
		unprocessable: "GitHub did not accept the content",
		serverError: (status) =>
			`GitHub had an error on its side (${status}). Try again later`,
		otherError: (status) => `GitHub returned an error (${status})`,
		noDownloadLocation: "GitHub gave no location to download it from",
		issueMissing: "The issue was not found",
		pullMissing: "The PR was not found",
		repoMissing: "The repo was not found",
		shaNotHex: "The commit SHA is not hexadecimal",
		pullClosed: "The PR is closed",
		pullHeadElsewhere: "The PR's branch is in another repo",
		noFixWorkflow: (repo, workflow) =>
			`${repo} has no .github/workflows/${workflow} (install.sh --fix of omni-stove/.github adds it)`,
		noAppSlug: "GitHub's answer had no App slug",
		noData: "GitHub's answer had no result",
		runIdNotNumeric: "The run ID is not a number",
		unsafePath:
			"The file path has an empty, . or .. part, or starts or ends with /",
		notAFile:
			"The path is not a file (it is a directory, a symlink, a submodule or the like)",
		workflowNameInvalid:
			"The workflow name is not a .yml or .yaml file name in .github/workflows",
		unexpectedAnswer: "GitHub's answer was not in the expected form",
		unexpectedTokenAnswer: "GitHub's answer was not in the expected form",
		unreadableKey:
			"AGENT_GH_APP_PRIVATE_KEY could not be read as a private key",

		createIssue: "create the issue",
		commentOnIssue: (issue) => `comment on #${issue}`,
		addLabels: (issue, labels) =>
			`add the label${labels.length === 1 ? "" : "s"} ${labels.join(", ")} to #${issue}`,
		addAssignees: (issue, assignees) =>
			`assign ${assignees.join(", ")} to #${issue}`,
		removeLabel: (issue, label) => `remove the label ${label} from #${issue}`,
		readRun: (runId) => `read the state of run ${runId}`,
		listArtifacts: (runId, name) =>
			`list the artifacts ${name} of run ${runId}`,
		downloadArtifact: (artifactId) => `download artifact ${artifactId}`,
		readIssue: (issue) => `read the state of #${issue}`,
		updateIssueBody: (issue) => `update the body of #${issue}`,
		listSubIssues: (issue) => `read the sub-issues of #${issue}`,
		removeSubIssue: (issue, subIssue) =>
			`detach the sub-issue ${subIssue} from #${issue}`,
		listBlockedBy: (issue) => `read the issues #${issue} is blocked by`,
		listOpenClosingPulls: (issue) => `read the PRs that close #${issue}`,
		listMergedClosingPulls: (issue) =>
			`read the merged PRs that closed #${issue}`,
		closeIssue: (issue) => `close #${issue}`,
		listClosingIssues: (pull) => `read the issues PR #${pull} closes`,
		listCommitPulls: (sha) => `read the PRs whose head is commit ${sha}`,
		requestFix: (pull) => `request a fix of PR #${pull}`,
		readPull: (pull) => `read PR #${pull}`,
		listOpenPulls: (repo) => `read the open PRs of ${repo}`,
		listMergedPulls: (repo) => `read the merged PRs of ${repo}`,
		listFixRuns: (repo) => `read the fix request runs of ${repo}`,
		readRepo: (repo) => `read the details of ${repo}`,
		readFile: (path) => `read the file ${path}`,
		createBranch: (branch) => `create the branch ${branch}`,
		commitFile: (path, branch) => `commit ${path} to the branch ${branch}`,
		createPull: (head) => `open a PR from the branch ${head}`,
		dispatchWorkflow: (workflow) => `start the workflow ${workflow}`,
		readApp: "read the GitHub App's details",
		checkInstallation: (repo) =>
			`check the GitHub App's installation on ${repo}`,
		createToken: "get a GitHub App token",
		authenticate: "authenticate as the GitHub App",
	},
});

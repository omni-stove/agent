import { dictionary } from "../../i18n/locale";
import type { IssueCloseReason, RequestRecord } from "../../types";

/**
 * A request as the sentences name it: its parent issue as `owner/name#number`, or `null` while the parent issue
 * is being created.
 */
export type RequestName = string | null;

// 「依頼 acme/app#12 」 keeps the space before the particle that follows it.
function jaRequest(name: RequestName): string {
	return name === null ? "この依頼" : `依頼 ${name} `;
}

function enRequest(name: RequestName): string {
	return name === null ? "this request" : `request ${name}`;
}

const ja = {
	statuses: {
		held: "起票のみ",
		planning: "計画中",
		waiting: "回答待ち",
		filed: "起票済み",
		cancelled: "取り消し",
	} satisfies Record<RequestRecord["status"], string>,
	closeReasons: {
		completed: "完了",
		not_planned: "見送り",
		duplicate: "重複",
	} satisfies Record<IssueCloseReason, string>,
	joinWarnings: (first: string, second: string) => `${first}。${second}`,

	noRequestYet: "このスレッドにはまだ依頼がありません",
	noFiledRequest: "このスレッドには起票した依頼がありません",
	unknownParentNumber:
		"依頼の親 Issue の番号が分かりませんでした。#12 のように番号で指定してください",
	noRequestForIssue: (issue: number) =>
		`#${issue} を親 Issue とする依頼はこのスレッドにありません`,
	requestCancelled: (name: RequestName) =>
		`${jaRequest(name)}は取り消されています`,
	parentBeingCreated:
		"親 Issue を作っている途中です。少し待ってからやり直してください",

	nothingDone: "済んだ操作はありません",
	done: (steps: readonly string[]) => `済んだ操作: ${steps.join("、")}`,
	stepsFailed: (heading: string, done: string, why: string, next: string) =>
		`${heading}。${done}。失敗した理由: ${why}。${next}`,
	removedLabel: (label: string) => `${label} を外した`,
	putLabelBack: (label: string) => `${label} を付け直した`,
	commentedOnParent: "親 Issue にコメントした",

	emptyTitle: "Issue のタイトルが空です",
	emptyRequest: "依頼の文が空です",
	unfinishedRequest:
		"このスレッドの依頼はまだ計画中か回答待ちです。別の依頼は新しいスレッドでお願いします。今の依頼をやめるなら、取り消すと言ってください",
	tooManyReferences: (max: number) =>
		`一度に渡せる資料は ${max} 件までです。残りは依頼の後に送ってください`,
	relatedUnchecked:
		"ほかのスレッドの依頼と重なっていないかを確かめられませんでした",
	plannerNotStarted: (url: string) =>
		`親 Issue ${url} は作りましたが、資料の登録か planner の起動に失敗したため計画を始めていません。その Issue を閉じて、もう一度依頼してください`,
	unlinkedFollowUp:
		"親 Issue は作りましたが、スレッドとの対応を保存できなかったため、worker の結果をこのスレッドに返せないかもしれません。親 Issue を見てください",
	unlinkedPlan:
		"親 Issue は作りましたが、スレッドとの対応を保存できなかったため、計画の結果をこのスレッドに返せないかもしれません。親 Issue のコメントを見てください",
	unassigned: (login: string) =>
		`親 Issue を ${login} さんに割り当てられませんでした`,
	handedToWorker: (url: string) =>
		`planner を通さず worker に渡しました: ${url}`,
	planning: (url: string, materials: readonly string[]) =>
		materials.length === 0
			? `計画しています: ${url}`
			: `計画しています: ${url}\n判断材料: ${materials.join("、")}`,
	followUpWithoutRelated:
		"planner を通さずに渡せるのは、既存の依頼の続きだけです。続きにする依頼を related_issue_urls で指定してください",
	followUpWithMaterials:
		"資料つきの依頼は planner を通します。planner を通さずに渡すなら資料を外してください",
	followedUnreadable: (url: string) =>
		`続きにする依頼 ${url} の状態を読めなかったため、起票していません`,
	followedUnsettled: (url: string) =>
		`続きにする依頼 ${url} にはまだ終わっていない作業があります。planner を通さずに渡せるのは、作業が終わった依頼の続きだけです`,
	relatedOutsideRepo: (repo: string, url: string) =>
		`関連する依頼に渡せるのは ${repo} の Issue の URL だけです: ${url}`,

	emptyReplanNote: "計画をやり直す理由が空です",
	nothingToReplan:
		"このスレッドには計画し直せる依頼がありません。新しく依頼してください",
	replanning: (url: string, withdrawn: readonly string[]) =>
		withdrawn.length === 0
			? `計画し直しています: ${url}`
			: `計画し直しています: ${url}\n取り下げた manual の Issue: ${withdrawn.join("、")}`,
	replanStopped: (url: string) =>
		`親 Issue ${url} の計画のやり直しは途中で止まりました`,
	replanStillWaiting:
		"依頼は回答待ちのままです。もう一度やり直しを頼んでください",
	replanStillPlanning:
		"依頼は計画中のままです。もう一度やり直しを頼んでください",
	replanStillHeld:
		"依頼は起票だけのままです。もう一度計画を頼んでください",
	replanOtherPlanned:
		"このスレッドでは別の依頼が計画中か回答待ちのため、この依頼の計画は始められません。その依頼が起票されるか取り消されてから、もう一度頼んでください",
	replanParentUnread: (url: string) =>
		`親 Issue ${url} の状態を読めなかったため、計画をやり直していません`,
	stillFiled: "依頼は起票済みのままです",
	stillFiledResume:
		"依頼は起票済みのままです。もう一度やり直しを頼むと、残りの操作から続けます",
	closedManual: (issue: string) => `manual の ${issue} を閉じた`,
	detachedSubIssue: (issue: string) => `${issue} を sub-issue から外した`,
	removedPlan: "親 Issue の本文から計画の節を消した",
	replanParentClosed: (url: string) =>
		`親 Issue ${url} は閉じています。この依頼の計画はやり直せません。やり直したい内容は、新しいスレッドで依頼し直してください`,
	replanWorkerLabels: (labels: readonly string[]) =>
		`親 Issue に issue-worker のラベル（${labels.join("、")}）が付いていて、作業が始まっている可能性があります。この依頼の計画はやり直せません。やり直したい内容は、新しいスレッドで依頼し直してください`,
	replanNonManualChildren: (issues: readonly string[]) =>
		`起票済みの子 Issue に manual 以外のもの（${issues.join("、")}）があり、作業が始まっている可能性があります。この依頼の計画はやり直せません。やり直したい内容は、新しいスレッドで依頼し直してください`,
	changedMeanwhile:
		"依頼の状態が変わったところでした。スレッドの状態を確かめて、もう一度お願いします",

	nothingToCancel: "このスレッドには取り消せる依頼がありません",
	filedCannotCancel:
		"起票済みの依頼は取り消せません。子 Issue を閉じる・PR を draft に戻すのは GitHub で行ってください",
	closedNotPlanned: "親 Issue を not_planned で閉じた",
	cancelStopped: (url: string) =>
		`依頼（${url}）の取り消しは途中で止まりました`,
	cancelStillOpen: (status: "held" | "planning" | "waiting") =>
		`依頼は${{ held: "起票だけ", planning: "計画中", waiting: "回答待ち" }[status]}のままです。もう一度取り消しを頼んでください`,
	filedWhileCancelling: (url: string) =>
		`親 Issue ${url} は閉じましたが、その間に planner が子 Issue を起票したため、依頼は起票済みになりました。子 Issue を閉じるのは GitHub で行ってください`,
	cancelled: (url: string) => `依頼を取り消しました: ${url}`,

	retryClosed: (issue: string) =>
		`${issue} は閉じているため、やり直せません。やり直すなら GitHub で Issue を開き直してから頼んでください`,
	retryRunning: (issue: string, workflow: string, url: string) =>
		`${issue} では ${workflow} が実行中です（${url}）。終わってからやり直してください`,
	retryAwaitingStart: (issue: string, workflow: string) =>
		`${issue} は ${workflow} の起動を待っています。起動しないままなら、このスレッドで知らせます。その後でやり直してください`,
	retrying: (issue: string, label: string, url: string, instructed: boolean) =>
		instructed
			? `${issue} の worker を指示つきでやり直します（${label}）: ${url}`
			: `${issue} の worker をやり直します（${label}）: ${url}`,
	retryParentWithChildren: (parent: number) =>
		`#${parent} は親 Issue で、worker は子 Issue で動きます。やり直す子 Issue を指定してください`,
	retryOutsideRequest: (issue: number, parent: number) =>
		`#${issue} はこのスレッドの依頼（#${parent}）の Issue ではないため、やり直せません`,
	retryManual: (issue: string) =>
		`${issue} はあなたの番の manual Issue で、worker では動かせません`,
	retryBlocked: (issue: string, blockers: readonly string[]) =>
		`${issue} は ${blockers.join(", ")} を待っているため、まだ worker のラベルが付いていません。待っている Issue が閉じると自動で始まります`,
	retryNoWorkerLabel: (issue: string, labels: readonly string[]) =>
		`${issue} には worker のラベル（${labels.join(" / ")}）が付いていないため、やり直せません`,
	retryLabelNotPutBack: (issue: string, label: string, reason: string) =>
		`${issue} からラベル ${label} を外しましたが、付け直せなかったため worker は動いていません。GitHub で ${issue} に ${label} を付けてください（${reason}）`,
	retryAfterInstruction: (urls: readonly string[], reason: string) =>
		`指示は ${urls.join("、")} に書きましたが、その先に失敗したため worker は動いていません（${reason}）`,

	emptyCorrection: "訂正の内容が空です",
	unknownRepo:
		"どの repo の Issue か分かりませんでした。Issue のリンクで指定してください",
	notRepoName: (repo: string) =>
		`${repo} は owner/name の形の repo 名ではありません`,
	unknownIssueNumber:
		"Issue の番号が分かりませんでした。#12 のように番号で指定してください",
	notFiledByAgent: (issue: string) =>
		`${issue} は agent が起票した Issue ではないため、訂正できません`,
	amendParent: (issue: string) =>
		`${issue} は依頼の親 Issue です。計画を直すなら、その依頼のスレッドで計画のやり直しを頼んでください`,
	amendClosed: (issue: string) =>
		`${issue} は閉じているため、訂正しても読まれません。直すなら新しく依頼してください`,
	amendRunActive: (issue: string, workflow: string) =>
		`${issue} では ${workflow} が動いているか起動を待っています。終わってから訂正を頼んでください`,
	amendPullsOpen: (issue: string, pulls: readonly string[]) =>
		`${issue} は worker が PR（${pulls.join(", ")}）を出したあとです。直すなら、その依頼のスレッドで指示つきのやり直しを頼んでください`,
	amended: (issue: string, url: string, ranBefore: boolean) =>
		ranBefore
			? `${issue} の本文に訂正を追記しました: ${url}\nworker を動かし直すなら、その依頼のスレッドでやり直しを頼んでください`
			: `${issue} の本文に訂正を追記しました: ${url}`,

	unknownSuccessor:
		"引き継ぐ相手が分かりませんでした。メンションで指定してください",
	alreadyRequester: (user: string, name: RequestName) =>
		`${user} はすでに${jaRequest(name)}の依頼者です`,
	successorUnregistered: (user: string) =>
		`${user} は登録されていないため、依頼を引き継げません。先に登録してから、もう一度頼んでください`,
	handOverCommentFailed: (reason: string) =>
		`親 Issue にコメントできなかったため、依頼者は替えていません: ${reason}`,
	requesterChangedMeanwhile: (name: RequestName) =>
		`引き継いでいる間に${jaRequest(name)}の依頼者がほかの操作で替わったため、替えませんでした。親 Issue のコメントは取り消されていないので、今の依頼者を確かめてください`,
	handedOver: (name: RequestName, user: string) =>
		`${jaRequest(name)}を ${user} に引き継ぎました`,

	remindersNotPaused: (name: RequestName) =>
		`${jaRequest(name)}のリマインダーは止まっていません`,
	remindersResumed: (name: RequestName) =>
		`${jaRequest(name)}のリマインダーを再開しました`,
	unknownReminderAction:
		"リマインダーを止めるのか再開するのかが分かりませんでした",
	remindersStopped: (name: RequestName) =>
		`${jaRequest(name)}のリマインダーを止めました`,
	unreadableUntil: (text: string) =>
		`期限 ${text} を日時として読めませんでした。いつまで止めるかを日付か日時で指定してください`,
	untilPassed: (at: string) =>
		`期限 ${at} はもう過ぎています。これから先の日時を指定してください`,
	remindersPostponed: (name: RequestName, until: string) =>
		`${jaRequest(name)}のリマインダーを ${until} まで止めました`,

	treeHeading: (request: string, status: string) =>
		`依頼 ${request}（${status}）`,
	treeParent: (issue: string) => `親 ${issue}`,
	treeClosed: (reason: string) => `closed（${reason}）`,
	treeLabels: (labels: readonly string[]) => `ラベル ${labels.join(", ")}`,
	treeWaitingFor: (issues: readonly string[]) => `待ち ${issues.join(", ")}`,
	treeRunExpected: (workflow: string) => `${workflow} 起動待ち`,
	treeRunRunning: (workflow: string, url: string) =>
		`${workflow} 実行中（${url}）`,
	yourTurn: "あなたの番:",
	yourTurnNone: "あなたの番: なし",

	emptyReferenceLink: "資料のリンクが空です",
	referenceAdded: (title: string, refreshed: boolean) =>
		`${refreshed ? "読み直しました" : "判断材料に足しました"}: ${title}\nplanner は次に計画するときにこの資料を読みます`,
	noReferences: "この依頼の判断材料はまだありません",
	referencesHeading: "この依頼の判断材料（planner が読む順）:",
	emptyRemovedLink: "外す資料のリンクが空です",
	referenceNotRegistered: (url: string) =>
		`${url} はこの依頼の判断材料に登録されていないため外せません。判断材料の一覧にあるリンクで指定してください`,
	referenceRemoved: (title: string) =>
		`判断材料から外しました: ${title}\n次に計画するときからこの資料は使いません`,
};

/** The words of the request tools (filing, planning again, cancelling, retrying, materials) in one language. */
export type RequestWords = typeof ja;

/** The words the request tools write for the thread (replies and refusals), in each language. */
export const requestWords = dictionary<RequestWords>({
	ja,
	en: {
		statuses: {
			held: "filed only",
			planning: "being planned",
			waiting: "waiting for answers",
			filed: "filed",
			cancelled: "cancelled",
		},
		closeReasons: {
			completed: "completed",
			not_planned: "not planned",
			duplicate: "duplicate",
		},
		joinWarnings: (first, second) => `${first}. ${second}`,

		noRequestYet: "This thread has no request yet",
		noFiledRequest: "This thread has no request with filed issues",
		unknownParentNumber:
			"Could not tell the number of the request's parent issue. Give it as a number, like #12",
		noRequestForIssue: (issue) =>
			`This thread has no request whose parent issue is #${issue}`,
		requestCancelled: (name) =>
			name === null
				? "This request was cancelled"
				: `Request ${name} was cancelled`,
		parentBeingCreated:
			"The parent issue is still being created. Wait a moment and try again",

		nothingDone: "Nothing was done yet",
		done: (steps) => `Done so far: ${steps.join(", ")}`,
		stepsFailed: (heading, done, why, next) =>
			`${heading}. ${done}. Why it failed: ${why}. ${next}`,
		removedLabel: (label) => `removed ${label}`,
		putLabelBack: (label) => `put ${label} back on`,
		commentedOnParent: "commented on the parent issue",

		emptyTitle: "The issue title is empty",
		emptyRequest: "The request has no text",
		unfinishedRequest:
			"This thread's request is still being planned or waiting for answers. Make another request in a new thread. To drop the current request, say you want to cancel it",
		tooManyReferences: (max) =>
			`Up to ${max} materials can be given at once. Send the rest after the request`,
		relatedUnchecked:
			"Could not check whether this overlaps requests in other threads",
		plannerNotStarted: (url) =>
			`Created the parent issue ${url}, but registering the materials or starting the planner failed, so planning has not started. Close that issue and make the request again`,
		unlinkedFollowUp:
			"Created the parent issue, but could not record which thread it belongs to, so the worker's result may not come back to this thread. Check the parent issue",
		unlinkedPlan:
			"Created the parent issue, but could not record which thread it belongs to, so the plan may not come back to this thread. Check the comments on the parent issue",
		unassigned: (login) => `Could not assign the parent issue to ${login}`,
		handedToWorker: (url) =>
			`Handed it to the worker without the planner: ${url}`,
		planning: (url, materials) =>
			materials.length === 0
				? `Planning: ${url}`
				: `Planning: ${url}\nMaterials: ${materials.join(", ")}`,
		followUpWithoutRelated:
			"Only a follow-up of an existing request can skip the planner. Name the requests it follows in related_issue_urls",
		followUpWithMaterials:
			"A request with materials goes through the planner. Remove the materials to skip the planner",
		followedUnreadable: (url) =>
			`Could not read where the request ${url} stands, so nothing was filed`,
		followedUnsettled: (url) =>
			`The request ${url} still has work that is not finished. Only a follow-up of a request whose work is finished can skip the planner`,
		relatedOutsideRepo: (repo, url) =>
			`Only issue URLs of ${repo} can be given as related requests: ${url}`,

		emptyReplanNote: "The reason to plan again is empty",
		nothingToReplan:
			"This thread has no request that can be planned again. Make a new request",
		replanning: (url, withdrawn) =>
			withdrawn.length === 0
				? `Planning again: ${url}`
				: `Planning again: ${url}\nWithdrawn manual issues: ${withdrawn.join(", ")}`,
		replanStopped: (url) =>
			`Planning the parent issue ${url} again stopped part-way`,
		replanStillWaiting:
			"The request is still waiting for answers. Ask to plan it again once more",
		replanStillPlanning:
			"The request is still being planned. Ask to plan it again once more",
		replanStillHeld:
			"The request is still filed only. Ask to plan it once more",
		replanOtherPlanned:
			"Another request in this thread is being planned or waiting for answers, so this one can't be planned yet. Ask again once that request is filed or cancelled",
		replanParentUnread: (url) =>
			`Could not read the parent issue ${url}, so it was not planned again`,
		stillFiled: "The request is still filed",
		stillFiledResume:
			"The request is still filed. Ask to plan it again and it continues from the remaining steps",
		closedManual: (issue) => `closed the manual issue ${issue}`,
		detachedSubIssue: (issue) => `detached ${issue} from the sub-issues`,
		removedPlan: "removed the plan from the parent issue's body",
		replanParentClosed: (url) =>
			`The parent issue ${url} is closed. This request cannot be planned again; make what you want changed as a new request in a new thread`,
		replanWorkerLabels: (labels) =>
			`The parent issue has the issue-worker label${labels.length === 1 ? "" : "s"} ${labels.join(", ")}, so work may have started. This request cannot be planned again; make what you want changed as a new request in a new thread`,
		replanNonManualChildren: (issues) =>
			`Filed child issues other than manual ones (${issues.join(", ")}) exist, so work may have started. This request cannot be planned again; make what you want changed as a new request in a new thread`,
		changedMeanwhile:
			"The request's status just changed. Check where the thread stands and ask again",

		nothingToCancel: "This thread has no request that can be cancelled",
		filedCannotCancel:
			"A request whose issues are filed cannot be cancelled. Close the child issues and turn the PRs back to drafts on GitHub",
		closedNotPlanned: "closed the parent issue as not planned",
		cancelStopped: (url) => `Cancelling the request (${url}) stopped part-way`,
		cancelStillOpen: (status) =>
			`The request is still ${{ held: "filed only", planning: "being planned", waiting: "waiting for answers" }[status]}. Ask to cancel it again`,
		filedWhileCancelling: (url) =>
			`Closed the parent issue ${url}, but the planner filed child issues meanwhile, so the request is now filed. Close the child issues on GitHub`,
		cancelled: (url) => `Cancelled the request: ${url}`,

		retryClosed: (issue) =>
			`${issue} is closed, so it cannot be retried. To retry it, reopen the issue on GitHub first, then ask`,
		retryRunning: (issue, workflow, url) =>
			`${workflow} is running on ${issue} (${url}). Retry once it finishes`,
		retryAwaitingStart: (issue, workflow) =>
			`${issue} is waiting for ${workflow} to start. If it does not start, this thread will be told; retry after that`,
		retrying: (issue, label, url, instructed) =>
			instructed
				? `Running the worker on ${issue} again with the instruction (${label}): ${url}`
				: `Running the worker on ${issue} again (${label}): ${url}`,
		retryParentWithChildren: (parent) =>
			`#${parent} is the parent issue, and the worker runs on its child issues. Say which child issue to retry`,
		retryOutsideRequest: (issue, parent) =>
			`#${issue} is not an issue of this thread's request (#${parent}), so it cannot be retried`,
		retryManual: (issue) =>
			`${issue} is a manual issue for you to do, which the worker cannot run on`,
		retryBlocked: (issue, blockers) =>
			`${issue} is waiting for ${blockers.join(", ")}, so it has no worker label yet. It starts on its own once those close`,
		retryNoWorkerLabel: (issue, labels) =>
			`${issue} has no worker label (${labels.join(" / ")}), so it cannot be retried`,
		retryLabelNotPutBack: (issue, label, reason) =>
			`Removed the label ${label} from ${issue} but could not put it back, so the worker is not running. Add ${label} to ${issue} on GitHub (${reason})`,
		retryAfterInstruction: (urls, reason) =>
			`Wrote the instruction in ${urls.join(", ")}, but a later step failed, so the worker is not running (${reason})`,

		emptyCorrection: "The correction is empty",
		unknownRepo:
			"Could not tell which repo the issue is in. Give the issue's link",
		notRepoName: (repo) => `${repo} is not a repo name of the form owner/name`,
		unknownIssueNumber:
			"Could not tell the issue number. Give it as a number, like #12",
		notFiledByAgent: (issue) =>
			`${issue} was not filed by the agent, so it cannot be corrected`,
		amendParent: (issue) =>
			`${issue} is the parent issue of a request. To change the plan, ask to plan it again in that request's thread`,
		amendClosed: (issue) =>
			`${issue} is closed, so a correction would not be read. Make a new request to change it`,
		amendRunActive: (issue, workflow) =>
			`${workflow} is running or about to start on ${issue}. Ask for the correction once it finishes`,
		amendPullsOpen: (issue, pulls) =>
			`The worker has already opened ${pulls.length === 1 ? "a PR" : "PRs"} (${pulls.join(", ")}) for ${issue}. To change it, ask for a retry with an instruction in that request's thread`,
		amended: (issue, url, ranBefore) =>
			ranBefore
				? `Added the correction to the body of ${issue}: ${url}\nTo run the worker again, ask for a retry in that request's thread`
				: `Added the correction to the body of ${issue}: ${url}`,

		unknownSuccessor:
			"Could not tell who to hand it over to. Mention them in the post",
		alreadyRequester: (user, name) =>
			`${user} is already the requester of ${enRequest(name)}`,
		successorUnregistered: (user) =>
			`${user} is not registered, so the request cannot be handed over to them. Have them register first, then ask again`,
		handOverCommentFailed: (reason) =>
			`Could not comment on the parent issue, so the requester was not changed: ${reason}`,
		requesterChangedMeanwhile: (name) =>
			`The requester of ${enRequest(name)} was changed by something else during the handover, so it was not changed. The comment on the parent issue was not taken back; check who the requester is now`,
		handedOver: (name, user) => `Handed ${enRequest(name)} over to ${user}`,

		remindersNotPaused: (name) =>
			`The reminders of ${enRequest(name)} are not paused`,
		remindersResumed: (name) => `Restarted the reminders of ${enRequest(name)}`,
		unknownReminderAction:
			"Could not tell whether to stop or restart the reminders",
		remindersStopped: (name) => `Stopped the reminders of ${enRequest(name)}`,
		unreadableUntil: (text) =>
			`Could not read ${text} as a date or time. Give the date, or the date and time, to hold them until`,
		untilPassed: (at) =>
			`${at} has already passed. Give a date and time in the future`,
		remindersPostponed: (name, until) =>
			`Held the reminders of ${enRequest(name)} until ${until}`,

		treeHeading: (request, status) => `Request ${request} (${status})`,
		treeParent: (issue) => `parent ${issue}`,
		treeClosed: (reason) => `closed (${reason})`,
		treeLabels: (labels) =>
			`label${labels.length === 1 ? "" : "s"} ${labels.join(", ")}`,
		treeWaitingFor: (issues) => `waiting for ${issues.join(", ")}`,
		treeRunExpected: (workflow) => `${workflow} waiting to start`,
		treeRunRunning: (workflow, url) => `${workflow} running (${url})`,
		yourTurn: "Your turn:",
		yourTurnNone: "Your turn: none",

		emptyReferenceLink: "The material's link is empty",
		referenceAdded: (title, refreshed) =>
			`${refreshed ? "Read again" : "Added to the materials"}: ${title}\nThe planner reads it the next time it plans`,
		noReferences: "This request has no materials yet",
		referencesHeading:
			"This request's materials (in the order the planner reads them):",
		emptyRemovedLink: "The link of the material to remove is empty",
		referenceNotRegistered: (url) =>
			`${url} is not one of this request's materials, so it cannot be removed. Give a link from the list of materials`,
		referenceRemoved: (title) =>
			`Removed from the materials: ${title}\nThe next plan will not use it`,
	},
});

import { GitHubError } from "../../github/errors";
import { mention } from "../../questions/card";
import { userKey } from "../../questions/comment";
import type { ThreadStore } from "../../questions/store";
import type {
	ChatUser,
	ConversationTool,
	GitHubOperations,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { isPlatformId, mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";
import {
	ISSUE_NUMBER_PROPERTY,
	requestLabel,
	requestToActOn,
} from "./thread-request";

/** The input of `hand_over_request`, as the model sends it. */
export interface HandOverRequestInput {
	user_id: string;
	issue_number?: number;
}

/** What `hand_over_request` returns to the model. */
export interface HandOverRequestOutput {
	/** The request as `owner/name#number`, or `null` while its parent issue is being created. */
	request: string | null;
	previous_user_id: string;
	user_id: string;
	github_login: string;
	/** The comment on the parent issue that tells of the change; `null` when there is no parent issue yet. */
	comment_url: string | null;
}

/**
 * Builds the conversation tool `hand_over_request`, with which a registered user makes another registered user
 * the requester of one of the thread's requests (「この依頼は B さんに引き継いで」).
 *
 * The change is told on the parent issue first, and the requester is changed only once that comment is posted,
 * so that a GitHub failure leaves the request as it was and can be retried. From then on the reminders and the
 * handover card mention the new requester, as they read the requester when they are posted.
 */
export function handOverRequestTool(deps: {
	store: ThreadStore;
	users: UserRegistry;
	github: GitHubOperations;
}): ConversationTool<HandOverRequestInput, HandOverRequestOutput> {
	return {
		name: "hand_over_request",
		description: [
			"Make another registered user the requester of a request in this thread, so that the reminders about its",
			"questions and decisions and the card handing its completion over go to them. Call it only when the posts",
			"ask to hand the request over to someone and name them with a mention; if nobody is named, ask who.",
			"After it succeeds, say in one line who the request was handed over to.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				user_id: {
					type: "string",
					description:
						"The chat user ID of the new requester, from their mention (Slack: U012AB3CD).",
				},
				issue_number: ISSUE_NUMBER_PROPERTY,
			},
			required: ["user_id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const request = requestToActOn(deps.store, input.issue_number);
			const userId = mentionedUserId(context.user.platform, input.user_id);
			if (!isPlatformId(userId)) {
				throw new ToolError(
					"引き継ぐ相手が分かりませんでした。メンションで指定してください",
				);
			}
			const to: ChatUser = { platform: context.user.platform, userId };
			const from = request.requestedBy;
			if (from.platform === to.platform && from.userId === to.userId) {
				throw new ToolError(
					`${mention(to)} はすでに${requestLabel(request)}の依頼者です`,
				);
			}
			const successor = await deps.users.find(to);
			if (successor === null) {
				throw new ToolError(
					`${mention(to)} は登録されていないため、依頼を引き継げません。先に登録してから、もう一度頼んでください`,
				);
			}
			const predecessor = await deps.users.find(from);
			let commentUrl: string | null = null;
			if (request.issueNumber !== null) {
				try {
					const comment = await deps.github.commentOnIssue({
						repo: request.repo,
						issue: request.issueNumber,
						body: handOverComment({
							from: predecessor?.githubLogin ?? userKey(from),
							to: successor.githubLogin,
							by: actor.user.githubLogin,
						}),
					});
					commentUrl = comment.url;
				} catch (error) {
					if (error instanceof GitHubError) {
						throw new ToolError(
							`親 Issue にコメントできなかったため、依頼者は替えていません: ${error.reason}`,
						);
					}
					throw error;
				}
			}
			if (deps.store.changeRequester(request.id, from, to) === null) {
				throw new ToolError(
					`引き継いでいる間に${requestLabel(request)}の依頼者がほかの操作で替わったため、替えませんでした。親 Issue のコメントは取り消されていないので、今の依頼者を確かめてください`,
				);
			}
			return {
				request:
					request.issueNumber === null
						? null
						: `${request.repo}#${request.issueNumber}`,
				previous_user_id: from.userId,
				user_id: to.userId,
				github_login: successor.githubLogin,
				comment_url: commentUrl,
			};
		},
	};
}

/**
 * Builds the parent issue's comment telling that the requester changed. Logins are written without `@`, as in
 * the answers comment, so that the change does not notify anyone on GitHub.
 *
 * @param input GitHub logins of the previous and new requesters and of who handed it over; the previous one may
 *   be `platform:userId` when they are no longer registered.
 */
export function handOverComment(input: {
	from: string;
	to: string;
	by: string;
}): string {
	return [
		"## 依頼者の変更",
		"",
		`この依頼の依頼者を ${input.from} から ${input.to} に替えました（${input.by} がスレッドで引き継ぎ）。`,
		`以降の質問・判断の催促と完了の受け渡しは ${input.to} に届きます。`,
		"",
	].join("\n");
}

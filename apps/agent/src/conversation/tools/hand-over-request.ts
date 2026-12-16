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
import { requestWords } from "./request-messages";
import {
	ISSUE_NUMBER_PROPERTY,
	requestName,
	requestToActOn,
} from "./thread-request";

/** The input of `hand_over_request`, as the model sends it. */
export interface HandOverRequestInput {
	user_id: string;
	issue_number?: number;
}

/** What `hand_over_request` returns to the model. */
export interface HandOverRequestOutput {
	/** The line to post to the thread. */
	reply: string;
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
 *
 * @feature hand_over_request
 */
export function handOverRequestTool(deps: {
	store: ThreadStore;
	users: UserRegistry;
	github: GitHubOperations;
}): ConversationTool<HandOverRequestInput, HandOverRequestOutput> {
	return {
		name: "hand_over_request",
		description: [
			"Make another registered user the requester of a request in this thread.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				user_id: {
					type: "string",
					description: "The chat user ID of the new requester.",
				},
				issue_number: ISSUE_NUMBER_PROPERTY,
			},
			required: ["user_id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const words = requestWords(context.locale);
			const request = requestToActOn(
				deps.store,
				input.issue_number,
				context.locale,
			);
			const name = requestName(request);
			const userId = mentionedUserId(context.user.platform, input.user_id);
			if (!isPlatformId(userId)) {
				throw new ToolError(words.unknownSuccessor);
			}
			const to: ChatUser = { platform: context.user.platform, userId };
			const from = request.requestedBy;
			if (from.platform === to.platform && from.userId === to.userId) {
				throw new ToolError(words.alreadyRequester(mention(to), name), {
					final: true,
				});
			}
			const successor = await deps.users.find(to);
			if (successor === null) {
				throw new ToolError(words.successorUnregistered(mention(to)), {
					final: true,
				});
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
						throw new ToolError(words.handOverCommentFailed(error.reason), {
							final: true,
						});
					}
					throw error;
				}
			}
			if (deps.store.changeRequester(request.id, from, to) === null) {
				throw new ToolError(words.requesterChangedMeanwhile(name), {
					final: true,
				});
			}
			return {
				reply: words.handedOver(name, mention(to)),
				request: name,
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

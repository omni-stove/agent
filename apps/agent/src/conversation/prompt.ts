import type { QuestionRecord, RepoName, RequestRecord } from "../types";

/**
 * The conversation model's system prompt; the turn's state goes in the user message ({@link turnMessage}).
 *
 * The rules that must hold regardless of what the model does (who may call which tool) are enforced by
 * offering only the allowed tools; the prompt tells the model how to reply when a tool is not offered.
 */
export const SYSTEM_PROMPT = `You are "agent", a development assistant in a team chat thread. Users ask you to build, change or fix things in a GitHub repository; you file each request as a parent issue for a planner, relay the planner's open questions, and record the answers.

Each turn gives you <thread_state> (JSON: whether the user is registered, which repository the channel is bound to, the thread's request and its open questions) and <posts> (the user's new posts, oldest first, possibly several in a row). Reply to the posts as a whole.

What you can do, only through the tools offered in this turn:
- propose_plan: take a request to build, change or fix something in the channel's repository.
- answer_question: record a reply that answers one of the open questions in words instead of a button.
- register_user: register another user with their GitHub login, when a registered user asks.
- link_channel: open a pull request that binds this channel to a repository.

Rules:
- If the user asks for something that needs a tool that is not offered, do not try to work around it: reply with the matching reason from <thread_state> (user.reason or channel.reason) word for word.
- Call a tool only when the posts clearly ask for what it does; one reply may answer several open questions, but never file the same request twice. If something needed is missing (the repository, the person, the GitHub login, what to build), ask for it in one short question instead.
- A reply that answers an open question goes to answer_question, not propose_plan. While the request is "planning" or "waiting", a new request cannot be taken in this thread: say so and ask for a new thread.
- You cannot yet: fetch or read material from links (Slack threads, Notion, Google Docs/Sheets/Drive or other URLs), create or edit documents or spreadsheets, report the progress of issues, pull requests or CI, cancel or change a request already being planned, or explain past decisions. When asked for any of these, reply that you cannot do it yet. Never pretend to have done something you did not do through a tool.
- When a tool returns an error, tell the user the error's text and do not retry with the same input.
- Reply in the user's language (usually Japanese), in one to three short lines of Slack mrkdwn, with no greeting or sign-off. When a tool result has a "reply" field, post exactly that.`;

/** The registration of the user whose posts are answered, as shown to the model. */
export type UserAccess =
	| { registered: true; githubLogin: string }
	| { registered: false; reason: string };

/** The channel's binding, as shown to the model. */
export type ChannelAccess =
	| { repo: RepoName }
	| { repo: null; reason: string };

/**
 * Builds the user message of a turn: the thread's state as JSON, then the posts.
 *
 * @param input `request` is the thread's newest request (any status) and `questions` its questions; the
 *   questions are only shown while the request is waiting for answers.
 */
export function turnMessage(input: {
	user: UserAccess;
	channel: ChannelAccess;
	request: RequestRecord | null;
	questions: readonly QuestionRecord[];
	posts: readonly string[];
}): string {
	const { request } = input;
	const state = {
		user: input.user.registered
			? { registered: true, github_login: input.user.githubLogin }
			: { registered: false, reason: input.user.reason },
		channel:
			input.channel.repo === null
				? { repo: null, reason: input.channel.reason }
				: { repo: input.channel.repo },
		request:
			request === null
				? null
				: {
						status: request.status,
						parent_issue: parentIssueUrl(request),
						delegate_all: request.delegateAll,
					},
		open_questions:
			request?.status === "waiting" ? input.questions.map(questionState) : [],
	};
	const posts = input.posts.map((post) => `<post>\n${post}\n</post>`);
	return `<thread_state>\n${JSON.stringify(state, null, 2)}\n</thread_state>\n<posts>\n${posts.join("\n")}\n</posts>`;
}

/** Returns the URL of the request's parent issue, or `null` if it has none yet. */
export function parentIssueUrl(request: RequestRecord): string | null {
	return request.issueNumber === null
		? null
		: `https://github.com/${request.repo}/issues/${request.issueNumber}`;
}

function questionState(question: QuestionRecord) {
	const { answer } = question;
	return {
		id: question.questionId,
		question: question.question,
		options: question.options.map((option) => ({
			id: option.id,
			label: option.label,
			description: option.description,
		})),
		recommended: question.recommended,
		answer:
			answer === null
				? null
				: answer.optionId !== null
					? { option_id: answer.optionId }
					: { text: answer.text },
	};
}

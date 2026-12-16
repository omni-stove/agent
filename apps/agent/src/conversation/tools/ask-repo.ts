import type { ChatChannel } from "../../channels/resolver";
import { askRepo, MAX_QUESTION_LENGTH } from "../../investigations/dispatch";
import { investigationWords } from "../../investigations/messages";
import type { InvestigationStore } from "../../investigations/store";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

/** The input of `ask_repo`, as the model sends it. */
export interface AskRepoInput {
	/** What to find out from the repo's code; see {@link QUESTION_DESCRIPTION}. */
	question: string;
}

/** What `ask_repo` returns to the model. */
export interface AskRepoOutput {
	/** The line to post to the thread: 「調べています」 and the link to the repo's investigator.yml runs. */
	reply: string;
	/** The question's id, which its answer comes back with. */
	investigation_id: string;
}

/**
 * What the model is told to write in `question`. It goes to investigator.yml as a `workflow_dispatch` input, which
 * stays in the repo's Actions logs, and the investigator cannot open the chat thread, so it has to stand alone and
 * leave out who the customers are, as `propose_plan`'s `request` does.
 */
export const QUESTION_DESCRIPTION = [
	"What to find out from the repository's code, in the user's language, written so that someone who reads only",
	"the code and this text can answer it. Take it from the posts and the attached files: when the user asks whether",
	"the product meets requirements (a customer's request, an RFP, a spec sheet), write every requirement out in",
	'full, one per line, rather than pointing to the file or the thread ("the attached list", "as above"). The',
	"investigator cannot see the thread. Leave out personal and customer details: names of people and companies",
	"outside the team, email addresses, phone numbers, addresses, and figures that identify a customer; write their",
	'role instead ("a customer", "the person in charge"). The text stays in the repository\'s Actions logs.',
	`At most ${MAX_QUESTION_LENGTH} characters.`,
].join(" ");

/** What {@link askRepoTool} needs. */
export interface AskRepoToolDeps {
	store: Pick<InvestigationStore, "record" | "forget">;
	github: Pick<GitHubOperations, "dispatchWorkflow">;
	users: UserRegistry;
	/** The repo the channel is bound to, whose investigator.yml is dispatched. */
	repo: RepoName;
	/** The thread's channel. */
	channel: ChatChannel;
}

/**
 * Builds the conversation tool `ask_repo`, with which a registered user asks the channel's repo's code a question:
 * what it does, or whether it meets a list of requirements. The question is recorded and the repo's investigator.yml
 * dispatched (`askRepo`); the answer, with a verdict for each requirement and links to the lines it rests on, comes
 * back to the thread through `POST /webhooks/investigations`, or that it could not be answered when no result comes in
 * time.
 *
 * The model writes the question from the posts and attachments, requirements and all, with customers' names and
 * contacts replaced by their roles ({@link QUESTION_DESCRIPTION}), as it stays in the Actions logs. Dispatching runs
 * an agent on the repo, so a caller without a GitHub link is refused. Register it in the turn's `ToolRegistry` for a
 * channel bound to a repo.
 *
 * @throws {ToolError} From `run`, when the question is empty or longer than {@link MAX_QUESTION_LENGTH} characters (the
 *   model can fix it), or the caller is not registered, the repo has no investigator.yml (with how to add it), or GitHub refused the dispatch (final).
 * @feature ask_repo
 */
export function askRepoTool(
	deps: AskRepoToolDeps,
): ConversationTool<AskRepoInput, AskRepoOutput> {
	return {
		name: "ask_repo",
		description: [
			"Ask the channel's repository's code a question: how something works, or whether the product meets",
			"requirements, each judged as supported, configurable, needing development or unsupported. The answer comes",
			"to this thread later with links to the lines it rests on. Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				question: { type: "string", description: QUESTION_DESCRIPTION },
			},
			required: ["question"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const words = investigationWords(locale);
			const question =
				typeof input.question === "string" ? input.question.trim() : "";
			if (question === "") {
				throw new ToolError(words.questionMissing);
			}
			if (question.length > MAX_QUESTION_LENGTH) {
				throw new ToolError(words.questionTooLong(MAX_QUESTION_LENGTH));
			}
			const actor = await checkRegistered(deps.users, context.user, locale);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const outcome = await askRepo(
				{ store: deps.store, github: deps.github },
				{
					repo: deps.repo,
					channel: deps.channel,
					threadId: context.threadId,
					locale,
					requestedBy: actor.user.githubLogin,
					question,
				},
			);
			if (outcome.kind === "failed") {
				throw new ToolError(outcome.reason, { final: true });
			}
			return {
				reply: words.investigating(deps.repo, outcome.runsUrl),
				investigation_id: outcome.investigation.id,
			};
		},
	};
}

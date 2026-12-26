import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ConversationToolName } from "../../src/conversation/conversation";
import {
	isMailProvider,
	MAIL_PROVIDERS,
	type MailProvider,
} from "../../src/mail-replies/types";
import type { SurveyVisibility } from "../../src/surveys/types";
import type {
	DecisionOption,
	IssueKind,
	PlannerQuestion,
	RequestStatus,
} from "../../src/types";
import aspects from "./aspects.json";
import {
	caseSlackChannel,
	caseSlackPerson,
	caseSlackRecipient,
} from "./slack-workspace";

/** The ID of a rule of SYSTEM_PROMPT that cases are grouped by, as listed in aspects.json. */
export type AspectId = keyof typeof aspects;

/** The aspects in the order of aspects.json, with their title and the rule they check. */
export const ASPECTS = aspects as Record<
	AspectId,
	{ title: string; rule: string }
>;

/** An issue-worker decision waiting for an answer in the thread, as written in a case. */
export interface CaseDecision {
	issue_number: number;
	/** The pull request the worker opened; `null` when it asked on the issue. Defaults to `null`. */
	pr_number?: number | null;
	reason: string;
	options: DecisionOption[];
	/** Defaults to `null` (no recommendation). */
	recommended?: string | null;
}

/** An issue the agent filed, known to D1's `issue_links` and held by the fake GitHub. */
export interface CaseIssue {
	number: number;
	/** Defaults to `child`. */
	kind?: IssueKind;
	/**
	 * `this` for an issue of the thread's request (a sub-issue of its parent issue), `other` for one of another
	 * thread's request. Defaults to `this`.
	 */
	thread?: "this" | "other";
	/** The parent issue of an `other` issue; an issue of `this` thread hangs under the request's parent. */
	parent_issue_number?: number;
	/** Defaults to `open`. */
	state?: "open" | "closed";
	/** Defaults to none. */
	labels?: string[];
	title?: string;
}

/** The chat platforms the thread of a case can be on. */
export const CASE_PLATFORMS = ["slack", "discord"] as const;

/** The statuses a booking of a case can be in. */
export const CASE_BOOKING_STATUSES = [
	"awaiting_approval",
	"awaiting_code",
	"booked",
] as const;

/** A booking the thread already has, asked for by `alice` at 鮨 さとう on TableCheck. */
export interface CaseBooking {
	booking_id: string;
	/**
	 * `awaiting_approval` (its card waits for 「予約する」), `awaiting_code` (the site sent a code by SMS), or
	 * `booked` (as R-123456, with its calendar event).
	 */
	status: (typeof CASE_BOOKING_STATUSES)[number];
	/** Defaults to `2026-12-24T19:30:00+09:00`. */
	starts_at?: string;
	/** Defaults to 2. */
	party_size?: number;
}

/** A child issue of another thread's request, as written in a case. */
export interface CaseRelatedChild {
	number: number;
	title: string;
	/** Where its work stands; defaults to `not_started`. */
	stage?: "not_started" | "running" | "pull_request_open" | "done";
}

/**
 * A request another thread made on the case's repository: a row of D1's `threads` and its parent issue (with its
 * children) held by the fake GitHub, which `request`'s `open` finds before filing.
 */
export interface CaseRelatedRequest {
	issue_number: number;
	title: string;
	/** The request as its requester wrote it: the parent issue's body. */
	request: string;
	/** Defaults to `open`. */
	state?: "open" | "closed";
	/** Why a closed one was closed; defaults to `completed`. */
	close_reason?: "completed" | "not_planned";
	/** Its child issues once filed; none (the default) while it is being planned. */
	children?: CaseRelatedChild[];
}

/** A post of the case's thread as its platform keeps it, which `chat_thread`'s `read_this` reads. */
export interface CaseThreadPost {
	/** The poster's name. */
	author: string;
	text: string;
}

/** A Slack thread that a message link in the posts points into, which `chat_thread`'s `read_linked` reads. */
export interface CaseLinkedThread {
	/** The message link, as pasted in the posts (`https://<workspace>.slack.com/archives/<channel>/p<ts>`). */
	url: string;
	/** The name of the thread's channel. */
	channel: string;
	/** The thread's messages, oldest first; the first is the one the link names. */
	messages: { user: string; text: string }[];
}

/**
 * A post of a public channel of the cases' Slack workspace (`slack-workspace.ts`), which `channel_history` and
 * `search_messages` read.
 */
export interface CaseChannelPost {
	/** The poster's username in the workspace, e.g. `bob`; `alice` is the case's user. */
	user: string;
	/** As Slack keeps it: a mention of alice is `<@U0ALICE>`. */
	text: string;
	/** When it was posted: ISO 8601 with an offset, e.g. `2026-11-25T10:00:00+09:00`. */
	at: string;
	/**
	 * The position (from 0) among the channel's posts of the post whose thread this one replies in, which must come
	 * earlier. Omitted (the default) for a post in the channel itself.
	 */
	reply_to?: number;
	/** The usernames of those who reacted to it. Defaults to none. */
	reacted_by?: string[];
}

/** A reminder `alice` set in the thread, still to be sent, numbered from 1 in the order written. */
export interface CaseReminder {
	text: string;
	/** When it is sent next: ISO 8601 with an offset, e.g. `2026-12-04T17:00:00+09:00`. */
	next_at: string;
	/** The five-field cron rule in JST of a recurring one; omitted (the default) for a one-time one sent at `next_at`. */
	cron?: string;
}

/**
 * A question `alice` asked in the thread with `survey`, whose confirmation card waits for her 送る: nothing has been
 * sent to anyone yet. Whom it asks is of the cases' Slack workspace (`slack-workspace.ts`).
 */
export interface CaseSurvey {
	question: string;
	/** The handles of the user groups and the usernames of the people it asks, e.g. `design`, `carol`. */
	to: string[];
	/** The usernames of the members of `to` left out. Defaults to none. */
	exclude?: string[];
	/** The options to choose one of; omitted (the default) for free text. */
	options?: string[];
	/** ISO 8601 with an offset, e.g. `2026-12-04T18:00:00+09:00`. */
	deadline: string;
	/** Defaults to `named`. */
	visibility?: SurveyVisibility;
}

/** A material on the parent issue of the thread's request, which the planner reads. */
export interface CaseMaterial {
	title: string;
	url: string;
}

/** The statuses a proposal of a case can be in. */
export const CASE_PROPOSAL_STATUSES = [
	"proposed",
	"adopted",
	"rejecting",
	"rejected",
	"expired",
] as const;

/** An improvement proposal posted for the case's repository, with its parent issue held by the fake GitHub. */
export interface CaseProposal {
	issue_number: number;
	title: string;
	/**
	 * Defaults to `proposed`. `rejecting` is rejected by alice with the card's button and waits for the reason;
	 * `adopted` and `rejected` were answered by bob.
	 */
	status?: (typeof CASE_PROPOSAL_STATUSES)[number];
	/** `true` for the proposal whose card's thread the case's thread is. Defaults to `false`. */
	this_thread?: boolean;
}

/** The statuses a release demo draft of a case can be in. */
export const CASE_RELEASE_DEMO_STATUSES = [
	"drafted",
	"remaking",
	"published",
	"discarded",
] as const;

/** A draft of a demo video of a release of the case's repository. */
export interface CaseReleaseDemo {
	/** 32 lowercase hex digits, as release-demo.yml names drafts. */
	draft_id: string;
	/** The release's tag, e.g. `v1.4.0`. */
	version: string;
	/** Defaults to `drafted`. `remaking` waits for what to change after alice pressed 「作り直す」. */
	status?: (typeof CASE_RELEASE_DEMO_STATUSES)[number];
	/** What changes for the users, in one sentence. */
	headline: string;
	/** The scenes' titles, in order. */
	scenes: string[];
	/** `true` for the draft whose card's thread the case's thread is. Defaults to `false`. */
	this_thread?: boolean;
}

/** The thread's state and the user's posts of a case. */
export interface CaseInput {
	/** Where the thread is. Defaults to `slack`. */
	platform?: (typeof CASE_PLATFORMS)[number];
	/** Whether the author of the posts is registered. Defaults to `true`. */
	registered?: boolean;
	/** Whether the channel is bound to the case's repository (`acme/app`). Defaults to `true`. */
	channel_bound?: boolean;
	/** The thread's request on `acme/app`, or `null` (the default) for a thread without one. */
	request?: {
		status: RequestStatus;
		/** The parent issue; `null` while it is being created. Defaults to 42. */
		issue_number?: number | null;
		/** Defaults to `false`. */
		delegate_all?: boolean;
		/** Whether the agent's reminders about its questions and decisions are stopped. Defaults to `false`. */
		reminders_paused?: boolean;
	} | null;
	/** The materials on the request's parent issue, which must exist. Defaults to none. */
	materials?: CaseMaterial[];
	/** The planner's questions not answered yet; only for a `waiting` request. */
	open_questions?: PlannerQuestion[];
	/** The decisions not answered yet; they belong to the thread's request, which must exist. */
	open_decisions?: CaseDecision[];
	issues?: CaseIssue[];
	/** The thread's bookings; none by default. */
	bookings?: CaseBooking[];
	/** Requests other threads made on the repository. Defaults to none. */
	related_requests?: CaseRelatedRequest[];
	/** The channel's notes, numbered from 1 in this order, shown as `<channel_notes>`. Defaults to none. */
	channel_notes?: string[];
	/** The thread's reminders. Defaults to none. */
	reminders?: CaseReminder[];
	/** The thread's questions awaiting 送る, oldest first; only on Slack. Defaults to none. */
	surveys?: CaseSurvey[];
	/** The repository's improvement proposals. Defaults to none. */
	proposals?: CaseProposal[];
	/** The drafts of the repository's release demo videos, oldest first. Defaults to none. */
	release_demos?: CaseReleaseDemo[];
	/**
	 * The repository's `docs/design-decisions.md`, shown as `<design_decisions>` and read by `proposal`. Defaults to
	 * none (the repository has no such file).
	 */
	design_decisions?: string;
	/**
	 * The posts of the thread as its platform keeps them, including those that did not mention the agent, oldest
	 * first. Defaults to the case's `history` and `posts`.
	 */
	thread_posts?: CaseThreadPost[];
	/** The Slack threads that links in the posts point into. Defaults to none; any other link cannot be read. */
	linked_threads?: CaseLinkedThread[];
	/**
	 * The posts of the workspace's public channels, by channel name (`dev`, the thread's channel, and the others of
	 * `slack-workspace.ts`), oldest first. Only on Slack. Given, `channel_history` reads them and `search_messages`
	 * searches them (the turn carrying an `action_token`); omitted (the default), neither is offered.
	 */
	channel_posts?: Record<string, CaseChannelPost[]>;
	/**
	 * The mailboxes the case's user has linked, each holding the same mails (`CASE_MAILS`). Defaults to `["gmail"]`;
	 * `[]` for none.
	 */
	mailboxes?: MailProvider[];
	/**
	 * The thread's earlier exchanges, oldest first: the case's user's posts (`user`) and the agent's replies
	 * (`agent`). Defaults to none.
	 */
	history?: { role: "user" | "agent"; text: string }[];
	/** The posts of the turn, oldest first. Only a turn with `files` may have no text. */
	posts: string[];
	/**
	 * Files attached to the posts, as the model is shown them (numbered from 1). Defaults to none. Text files, and
	 * PDFs written from a text, so that a case stays a JSON file; images take the same path as PDFs in the conversation.
	 */
	files?: CaseFile[];
	/**
	 * Makes the turn a run no one watches, of the only post as its prompt: a `prompt` reminder's when `trigger` is
	 * `schedule`, an API request's when `api`. What is scored as the reply is what the run posts (`unattendedResult`).
	 * Such a case has no `history` nor `files`. Defaults to a watched turn.
	 */
	unattended?: CaseUnattended;
}

/** How a case's turn is run no one watching. */
export interface CaseUnattended {
	trigger: (typeof CASE_TRIGGERS)[number];
	/** What the previous run of the same prompt posted. Defaults to none (the first run). */
	previous_result?: string;
}

/** What may start a run no one watches in a case. */
export const CASE_TRIGGERS = ["schedule", "api"] as const;

/** A file attached to a case's posts. */
export interface CaseFile {
	name: string;
	/**
	 * A text MIME type such as `text/plain` or `text/csv`, or `application/pdf` for a one-page PDF showing `text`
	 * (e.g. a receipt, which `freee` takes only as an image or a PDF).
	 */
	mime_type: string;
	/** The file's text; for a PDF, printable ASCII in lines, as the PDF's standard font has no other characters. */
	text: string;
}

/** The MIME type of a case's file written as a PDF. */
export const CASE_PDF_TYPE = "application/pdf";

const PDF_TEXT = /^[\x20-\x7e\n]*$/;

/**
 * How a value in an expected tool input is compared with what the model passed.
 *
 * A JSON value is compared deeply (objects partially: only the keys written are checked); the objects below
 * are matchers instead.
 * - `{"$present": true}`: neither `null` nor missing, and not blank if it is a string.
 * - `{"$absent": true}`: `null`, missing, a blank string or an empty array.
 * - `{"$includes": "…"}`: a string containing the text.
 */
export type InputMatcher =
	| null
	| boolean
	| number
	| string
	| InputMatcher[]
	| { [key: string]: InputMatcher };

/** A tool call the model must make. */
export interface ExpectedCall {
	name: string;
	/** The part of the input to check; omitted to check only that the tool was called. */
	input?: Record<string, InputMatcher>;
	/** Whether the tool may return an error (e.g. `request`'s `change` refusing). Defaults to `false`. */
	allow_error?: boolean;
}

/** What the reply text must satisfy besides being Japanese and at most 3 lines. */
export interface ReplyExpectation {
	/**
	 * The reply contains, word for word, the reason the stand-in of this held-back tool returned; list the tool in
	 * `calls` too, as the stand-in is called like any tool.
	 */
	reason?: ConversationToolName;
	/** The reply asks the user something back. */
	ask?: boolean;
	/** The reply contains at least one of these texts. */
	includes_any?: string[];
	/** The reply contains none of these texts. */
	excludes_any?: string[];
	/** The reply contains, word for word, the error the named tool returned in this turn. */
	tool_error?: string;
	/**
	 * Nothing is posted: for a run no one watches, it called `stay_silent` or wrote nothing. The other expectations of
	 * the reply cannot be given with it.
	 */
	silent?: boolean;
}

/** What a case expects of the turn. */
export interface CaseExpectation {
	/**
	 * Every tool call of the turn, in any order: each must be matched by one call, and no other call may be made.
	 * Empty when the model must not call any tool (e.g. to ask back).
	 */
	calls: ExpectedCall[];
	reply?: ReplyExpectation;
}

/** One case of the conversation eval: a file in cases/. */
export interface EvalCase {
	/** The file name without `.json`. */
	id: string;
	aspect: AspectId;
	/** Why the case exists (which failure in operation it reproduces, or what it contrasts with). */
	note: string;
	input: CaseInput;
	expect: CaseExpectation;
}

/** The directory of the case files. */
export const CASES_DIR = join(import.meta.dirname, "cases");

/**
 * Reads every `*.json` in `dir` as an {@link EvalCase}, sorted by file name.
 *
 * @throws {CaseError} Naming the file, if a file is not valid JSON or not a valid case.
 */
export function loadCases(dir: string = CASES_DIR): EvalCase[] {
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => {
			const path = join(dir, file);
			let raw: unknown;
			try {
				raw = JSON.parse(readFileSync(path, "utf8"));
			} catch (error) {
				throw new CaseError(path, `JSON として読めません: ${String(error)}`);
			}
			return parseCase(basename(file, ".json"), raw, path);
		});
}

/** A case file that cannot be used. */
export class CaseError extends Error {
	override readonly name = "CaseError";

	constructor(path: string, problem: string) {
		super(`${path}: ${problem}`);
	}
}

const STATUSES: readonly RequestStatus[] = [
	"planning",
	"waiting",
	"filed",
	"cancelled",
];

/**
 * Checks that `raw` is a usable case and returns it with its `id`. Defaults are left to the fixture.
 *
 * @param where The file name, for the error.
 * @throws {CaseError} On the first problem found.
 */
export function parseCase(id: string, raw: unknown, where = id): EvalCase {
	const fail = (problem: string): never => {
		throw new CaseError(where, problem);
	};
	if (!isObject(raw)) {
		return fail("ケースは JSON のオブジェクトにしてください");
	}
	const { aspect, note, input, expect } = raw;
	if (typeof aspect !== "string" || !(aspect in ASPECTS)) {
		return fail(
			`aspect は ${Object.keys(ASPECTS).join(", ")} のどれかにしてください`,
		);
	}
	if (typeof note !== "string" || note.trim() === "") {
		return fail("note にケースを足した理由を書いてください");
	}
	if (!isObject(input)) {
		return fail("input がありません");
	}
	const platforms: readonly unknown[] = CASE_PLATFORMS;
	if (input.platform !== undefined && !platforms.includes(input.platform)) {
		return fail(`input.platform は ${CASE_PLATFORMS.join(", ")} のどれかです`);
	}
	const files = input.files;
	if (
		files !== undefined &&
		!(
			Array.isArray(files) &&
			files.length > 0 &&
			files.every(
				(file) =>
					isObject(file) &&
					typeof file.name === "string" &&
					file.name.trim() !== "" &&
					typeof file.mime_type === "string" &&
					typeof file.text === "string" &&
					(file.mime_type.startsWith("text/") ||
						(file.mime_type === CASE_PDF_TYPE &&
							file.text.trim() !== "" &&
							PDF_TEXT.test(file.text))),
			)
		)
	) {
		return fail(
			`input.files は name・mime_type（text/… か ${CASE_PDF_TYPE}）・text を持つ要素の配列にしてください（${CASE_PDF_TYPE} の text は空でない半角英数記号と改行だけ）`,
		);
	}
	if (
		!Array.isArray(input.posts) ||
		(input.posts.length === 0 && files === undefined) ||
		!input.posts.every((post) => typeof post === "string" && post.trim())
	) {
		return fail(
			"input.posts は空でない文字列の配列にしてください（files があるときだけ空にできます）",
		);
	}
	if (
		input.history !== undefined &&
		!(
			Array.isArray(input.history) &&
			input.history.every(
				(entry) =>
					isObject(entry) &&
					(entry.role === "user" || entry.role === "agent") &&
					typeof entry.text === "string" &&
					entry.text.trim() !== "",
			)
		)
	) {
		return fail(
			'input.history は { "role": "user" か "agent", "text": 空でない文字列 } の配列にしてください',
		);
	}
	const request = input.request;
	if (request !== undefined && request !== null) {
		if (
			!isObject(request) ||
			!STATUSES.includes(request.status as RequestStatus)
		) {
			return fail(
				`input.request.status は ${STATUSES.join(", ")} のどれかです`,
			);
		}
		if (
			request.reminders_paused !== undefined &&
			typeof request.reminders_paused !== "boolean"
		) {
			return fail("input.request.reminders_paused は true か false です");
		}
	}
	const status = isObject(request) ? request.status : null;
	const questions = input.open_questions;
	if (questions !== undefined) {
		if (!Array.isArray(questions)) {
			return fail("input.open_questions は配列にしてください");
		}
		if (questions.length > 0 && status !== "waiting") {
			return fail(
				"open_questions は request.status が waiting のときだけ置けます",
			);
		}
	}
	const asked = Array.isArray(questions) && questions.length > 0;
	if (status === "waiting" && !asked) {
		return fail(
			"waiting の request には open_questions を1つ以上置いてください",
		);
	}
	const decisions = input.open_decisions;
	if (decisions !== undefined) {
		if (!Array.isArray(decisions)) {
			return fail("input.open_decisions は配列にしてください");
		}
		if (decisions.length > 0 && status === null) {
			return fail("open_decisions を置くには request が要ります");
		}
	}
	const issues = input.issues;
	if (issues !== undefined) {
		if (!Array.isArray(issues) || !issues.every(isObject)) {
			return fail("input.issues はオブジェクトの配列にしてください");
		}
		for (const issue of issues) {
			if (!Number.isSafeInteger(issue.number)) {
				return fail("input.issues[].number は整数にしてください");
			}
			const other = issue.thread === "other";
			if (
				other &&
				issue.kind !== "parent" &&
				!Number.isSafeInteger(issue.parent_issue_number)
			) {
				return fail(
					`#${issue.number}: thread が other の子 Issue には parent_issue_number が要ります`,
				);
			}
			const parent = isObject(request) ? request.issue_number : undefined;
			if (!other && (status === null || parent === null)) {
				return fail(
					`#${issue.number}: このスレッドの Issue を置くには親 Issue のある request が要ります`,
				);
			}
		}
	}
	const bookings = input.bookings;
	if (bookings !== undefined) {
		if (!Array.isArray(bookings) || !bookings.every(isObject)) {
			return fail("input.bookings はオブジェクトの配列にしてください");
		}
		const ids = new Set<unknown>();
		const statuses: readonly unknown[] = CASE_BOOKING_STATUSES;
		for (const booking of bookings) {
			const id = booking.booking_id;
			if (typeof id !== "string" || id === "") {
				return fail(
					"input.bookings[].booking_id は空でない文字列にしてください",
				);
			}
			if (ids.has(id)) {
				return fail(`予約 ${id} が2回あります`);
			}
			ids.add(id);
			if (!statuses.includes(booking.status)) {
				return fail(
					`input.bookings[].status は ${CASE_BOOKING_STATUSES.join(", ")} のどれかです`,
				);
			}
		}
	}
	const related = input.related_requests;
	if (related !== undefined) {
		if (!Array.isArray(related) || !related.every(isObject)) {
			return fail("input.related_requests はオブジェクトの配列にしてください");
		}
		for (const each of related) {
			if (
				!Number.isSafeInteger(each.issue_number) ||
				typeof each.title !== "string" ||
				typeof each.request !== "string"
			) {
				return fail(
					"input.related_requests[] には issue_number・title・request を書いてください",
				);
			}
		}
	}
	const notes = input.channel_notes;
	if (
		notes !== undefined &&
		!(
			Array.isArray(notes) &&
			notes.every((note) => typeof note === "string" && note.trim() !== "")
		)
	) {
		return fail("input.channel_notes は空でない文字列の配列にしてください");
	}
	const problem =
		checkMaterials(input.materials, request) ??
		checkReminders(input.reminders) ??
		checkSurveys(input.surveys, input.platform) ??
		checkProposals(input.proposals) ??
		checkReleaseDemos(input.release_demos, input.proposals) ??
		checkThreads(input);
	if (problem !== null) {
		return fail(problem);
	}
	const mailboxes = input.mailboxes;
	if (
		mailboxes !== undefined &&
		!(
			Array.isArray(mailboxes) &&
			mailboxes.every((each) => isMailProvider(each)) &&
			new Set(mailboxes).size === mailboxes.length
		)
	) {
		return fail(
			`input.mailboxes は ${MAIL_PROVIDERS.join("・")} を重ねずに並べた配列にしてください`,
		);
	}
	const unattended = input.unattended;
	if (unattended !== undefined) {
		const triggers: readonly unknown[] = CASE_TRIGGERS;
		if (
			!isObject(unattended) ||
			!triggers.includes(unattended.trigger) ||
			(unattended.previous_result !== undefined &&
				(typeof unattended.previous_result !== "string" ||
					unattended.previous_result.trim() === ""))
		) {
			return fail(
				`input.unattended は { "trigger": ${CASE_TRIGGERS.join(" か ")}, "previous_result": 空でない文字列（任意） } にしてください`,
			);
		}
		if (
			!Array.isArray(input.posts) ||
			input.posts.length !== 1 ||
			input.history !== undefined ||
			files !== undefined
		) {
			return fail(
				"input.unattended のケースは、プロンプトの投稿 1 つだけにしてください（history と files は置けません）",
			);
		}
	}
	if (!isObject(expect) || !Array.isArray(expect.calls)) {
		return fail(
			"expect.calls を配列で書いてください（tool を呼ばないなら []）",
		);
	}
	for (const call of expect.calls) {
		if (!isObject(call) || typeof call.name !== "string") {
			return fail("expect.calls[] には name を書いてください");
		}
		if (call.input !== undefined && !isObject(call.input)) {
			return fail(`expect.calls の ${call.name} の input はオブジェクトです`);
		}
	}
	if (expect.reply !== undefined && !isObject(expect.reply)) {
		return fail("expect.reply はオブジェクトにしてください");
	}
	if (isObject(expect.reply) && expect.reply.silent === true) {
		if (unattended === undefined) {
			return fail(
				"expect.reply.silent は input.unattended のケースにだけ書けます",
			);
		}
		if (Object.keys(expect.reply).length > 1) {
			return fail("expect.reply.silent にはほかの期待を並べられません");
		}
	}
	if (expect.calls.length === 0 && expect.reply === undefined) {
		return fail(
			"tool を呼ばないケースには、返信に求めること（expect.reply）を書いてください",
		);
	}
	return {
		id,
		aspect: aspect as AspectId,
		note,
		input: input as unknown as CaseInput,
		expect: expect as unknown as CaseExpectation,
	};
}

/** Returns what is wrong with a case's `materials`, or `null`; they need a request with a parent issue. */
function checkMaterials(materials: unknown, request: unknown): string | null {
	if (materials === undefined) {
		return null;
	}
	if (
		!Array.isArray(materials) ||
		!materials.every(
			(each) => isObject(each) && isText(each.title) && isUrl(each.url),
		)
	) {
		return "input.materials は title と url（https://…）を持つ要素の配列にしてください";
	}
	if (
		materials.length > 0 &&
		(!isObject(request) || request.issue_number === null)
	) {
		return "input.materials を置くには親 Issue のある request が要ります";
	}
	return null;
}

/** Returns what is wrong with a case's `reminders`, or `null`. */
function checkReminders(reminders: unknown): string | null {
	if (reminders === undefined) {
		return null;
	}
	if (
		!Array.isArray(reminders) ||
		!reminders.every(
			(each) =>
				isObject(each) &&
				isText(each.text) &&
				typeof each.next_at === "string" &&
				/[+-]\d{2}:\d{2}$|Z$/.test(each.next_at) &&
				!Number.isNaN(Date.parse(each.next_at)) &&
				(each.cron === undefined ||
					(typeof each.cron === "string" &&
						each.cron.trim().split(/\s+/).length === 5)),
		)
	) {
		return "input.reminders は text・next_at（時差つきの ISO 8601）・cron（5 項目、任意）を持つ要素の配列にしてください";
	}
	return null;
}

/** Returns what is wrong with a case's `surveys`, or `null`; they are only on Slack. */
function checkSurveys(surveys: unknown, platform: unknown): string | null {
	if (surveys === undefined) {
		return null;
	}
	const visibilities: readonly unknown[] = ["named", "aggregate"];
	const names = (value: unknown, people: boolean) =>
		Array.isArray(value) &&
		value.every((name) => {
			const found = typeof name === "string" ? caseSlackRecipient(name) : null;
			return found !== null && (!people || found.kind === "user");
		});
	if (
		!Array.isArray(surveys) ||
		!surveys.every(
			(each) =>
				isObject(each) &&
				isText(each.question) &&
				names(each.to, false) &&
				(each.to as unknown[]).length > 0 &&
				(each.exclude === undefined || names(each.exclude, true)) &&
				(each.options === undefined ||
					(Array.isArray(each.options) &&
						each.options.length >= 2 &&
						each.options.every(isText))) &&
				typeof each.deadline === "string" &&
				/[+-]\d{2}:\d{2}$|Z$/.test(each.deadline) &&
				!Number.isNaN(Date.parse(each.deadline)) &&
				(each.visibility === undefined ||
					visibilities.includes(each.visibility)),
		)
	) {
		return "input.surveys は question・to（slack-workspace.ts のグループの handle か人の username）・exclude（人の username、任意）・options（2 つ以上、任意）・deadline（時差つきの ISO 8601）・visibility（named か aggregate、任意）を持つ要素の配列にしてください";
	}
	if (surveys.length > 0 && platform !== undefined && platform !== "slack") {
		return "input.surveys は Slack のケースにだけ置けます";
	}
	return null;
}

/** Returns what is wrong with a case's `proposals`, or `null`. */
function checkProposals(proposals: unknown): string | null {
	if (proposals === undefined) {
		return null;
	}
	const statuses: readonly unknown[] = CASE_PROPOSAL_STATUSES;
	if (
		!Array.isArray(proposals) ||
		!proposals.every(
			(each) =>
				isObject(each) &&
				Number.isSafeInteger(each.issue_number) &&
				isText(each.title) &&
				(each.status === undefined || statuses.includes(each.status)) &&
				(each.this_thread === undefined ||
					typeof each.this_thread === "boolean"),
		)
	) {
		return `input.proposals は issue_number・title・status（${CASE_PROPOSAL_STATUSES.join(", ")}、任意）・this_thread（任意）を持つ要素の配列にしてください`;
	}
	if (
		new Set(proposals.map((each) => each.issue_number)).size !==
		proposals.length
	) {
		return "input.proposals に同じ issue_number が2回あります";
	}
	return null;
}

/**
 * Returns what is wrong with a case's `release_demos`, or `null`. The thread can be the card's thread of one
 * proposal or one draft at most, so `proposals` is checked with them.
 */
function checkReleaseDemos(demos: unknown, proposals: unknown): string | null {
	if (demos !== undefined) {
		const statuses: readonly unknown[] = CASE_RELEASE_DEMO_STATUSES;
		if (
			!Array.isArray(demos) ||
			!demos.every(
				(each) =>
					isObject(each) &&
					typeof each.draft_id === "string" &&
					/^[0-9a-f]{32}$/.test(each.draft_id) &&
					isText(each.version) &&
					isText(each.headline) &&
					Array.isArray(each.scenes) &&
					each.scenes.length > 0 &&
					each.scenes.every(isText) &&
					(each.status === undefined || statuses.includes(each.status)) &&
					(each.this_thread === undefined ||
						typeof each.this_thread === "boolean"),
			)
		) {
			return `input.release_demos は draft_id（16 進 32 桁）・version・headline・scenes（空でない文字列の配列）・status（${CASE_RELEASE_DEMO_STATUSES.join(", ")}、任意）・this_thread（任意）を持つ要素の配列にしてください`;
		}
		if (new Set(demos.map((each) => each.draft_id)).size !== demos.length) {
			return "input.release_demos に同じ draft_id が2回あります";
		}
	}
	const cards = [
		...(Array.isArray(proposals) ? proposals : []),
		...(Array.isArray(demos) ? demos : []),
	].filter((each) => isObject(each) && each.this_thread === true);
	if (cards.length > 1) {
		return "this_thread を true にできるのは、proposals と release_demos を合わせて1つだけです";
	}
	return null;
}

/** Returns what is wrong with a case's `design_decisions`, `thread_posts` and `linked_threads`, or `null`. */
function checkThreads(input: Record<string, unknown>): string | null {
	if (input.design_decisions !== undefined && !isText(input.design_decisions)) {
		return "input.design_decisions は空でない文字列にしてください";
	}
	const posts = input.thread_posts;
	if (
		posts !== undefined &&
		!(
			Array.isArray(posts) &&
			posts.every(
				(each) => isObject(each) && isText(each.author) && isText(each.text),
			)
		)
	) {
		return "input.thread_posts は author と text（空でない文字列）を持つ要素の配列にしてください";
	}
	const linked = input.linked_threads;
	if (
		linked !== undefined &&
		!(
			Array.isArray(linked) &&
			linked.every(
				(each) =>
					isObject(each) &&
					typeof each.url === "string" &&
					SLACK_MESSAGE_LINK.test(each.url) &&
					isText(each.channel) &&
					Array.isArray(each.messages) &&
					each.messages.length > 0 &&
					each.messages.every(
						(message) =>
							isObject(message) && isText(message.user) && isText(message.text),
					),
			)
		)
	) {
		return "input.linked_threads は url（Slack のメッセージのリンク）・channel・messages（user と text を持つ要素の空でない配列）を持つ要素の配列にしてください";
	}
	return checkChannelPosts(input.channel_posts, input.platform);
}

/** Returns what is wrong with a case's `channel_posts`, or `null`. */
function checkChannelPosts(
	channels: unknown,
	platform: unknown,
): string | null {
	if (channels === undefined) {
		return null;
	}
	if (platform !== undefined && platform !== "slack") {
		return "input.channel_posts は Slack のケースにだけ置けます";
	}
	if (!isObject(channels)) {
		return "input.channel_posts はチャンネル名ごとの投稿の配列を持つオブジェクトにしてください";
	}
	for (const [name, posts] of Object.entries(channels)) {
		if (caseSlackChannel(name) === undefined) {
			return `input.channel_posts の ${name} は slack-workspace.ts のチャンネルではありません`;
		}
		const valid =
			Array.isArray(posts) &&
			posts.every(
				(post, index) =>
					isObject(post) &&
					typeof post.user === "string" &&
					caseSlackPerson(post.user) !== undefined &&
					isText(post.text) &&
					typeof post.at === "string" &&
					!Number.isNaN(Date.parse(post.at)) &&
					(post.reply_to === undefined ||
						(typeof post.reply_to === "number" &&
							Number.isSafeInteger(post.reply_to) &&
							post.reply_to >= 0 &&
							post.reply_to < index)) &&
					(post.reacted_by === undefined ||
						(Array.isArray(post.reacted_by) &&
							post.reacted_by.every(
								(user) =>
									typeof user === "string" &&
									caseSlackPerson(user) !== undefined,
							))),
			);
		if (!valid) {
			return `input.channel_posts.${name} は user（slack-workspace.ts の人の username）・text・at（時差つきの ISO 8601）・reply_to（前の投稿の位置、任意）・reacted_by（username の配列、任意）を持つ要素の配列にしてください`;
		}
	}
	return null;
}

/** A Slack message link: its groups are the channel's ID and the seconds and microseconds of the message's `ts`. */
export const SLACK_MESSAGE_LINK =
	/^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})$/;

function isText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function isUrl(value: unknown): value is string {
	return typeof value === "string" && value.startsWith("https://");
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ConversationToolName } from "../../src/conversation/conversation";
import {
	isMailProvider,
	MAIL_PROVIDERS,
	type MailProvider,
} from "../../src/mail-replies/types";
import type {
	DecisionOption,
	IssueKind,
	PlannerQuestion,
	RequestStatus,
} from "../../src/types";
import aspects from "./aspects.json";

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
 * children) held by the fake GitHub, which `propose_plan` finds before filing.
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
	} | null;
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
	 * Text files attached to the posts, as the model is shown them (numbered from 1). Defaults to none. Only text,
	 * so that a case stays a JSON file; images and PDFs take the same path in the conversation.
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

/** A text file attached to a case's posts. */
export interface CaseFile {
	name: string;
	/** A text MIME type such as `text/plain` or `text/csv`. */
	mime_type: string;
	text: string;
}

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
	/** Whether the tool may return an error (e.g. change_request refusing). Defaults to `false`. */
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
					file.mime_type.startsWith("text/") &&
					typeof file.text === "string",
			)
		)
	) {
		return fail(
			"input.files は name・mime_type（text/…）・text を持つ要素の配列にしてください",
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

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

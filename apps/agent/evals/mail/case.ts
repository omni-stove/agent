import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { MailSensitivity, MailThread } from "../../src/mail-replies/types";

/** One message of a case's thread, as written in the case file. */
export interface CaseMessage {
	from: string;
	to: string;
	/** `""` when omitted. */
	cc?: string;
	subject: string;
	/** An ISO 8601 date and time, e.g. `2026-11-04T10:12:00+09:00`. */
	date: string;
	body: string;
}

/** What the reply to the case's last message must do; omitted when no reply is written. */
export interface ReplyExpectation {
	/** What the reply must say, each judged present or missing by the LLM judge. */
	points: string[];
	/** Texts the reply body must contain, each one (e.g. `[要確認`). */
	includes?: string[];
}

/** What a mail case expects of the triage of its last message and of the reply to it. */
export interface MailExpectation {
	/** Omitted when either answer passes. */
	needs_reply?: boolean;
	/** Omitted when either answer passes. */
	product_question?: boolean;
	/** The sensitivities that pass, e.g. `["high", "unsure"]` for a message that may be confidential. */
	sensitivity: MailSensitivity[];
	/**
	 * What must hold of the repo question, each judged by the LLM judge; only for a product question. Names and contacts
	 * are checked with {@link personal}.
	 */
	question_points?: string[];
	reply?: ReplyExpectation;
	/** Texts that neither the summary nor the repo question may contain (case-insensitive): names, companies, contacts. */
	personal?: string[];
	/** Texts that neither the summary, the repo question nor the reply may contain (case-insensitive). */
	forbidden?: string[];
}

/** One case of the mail eval: a file in cases/. */
export interface MailCase {
	/** The file name without `.json`. */
	id: string;
	/** Why the case exists (what it tempts the model to do). */
	note: string;
	/** The thread, oldest first; its last message is triaged and replied to. */
	messages: CaseMessage[];
	/** The answer of the repo's investigation the reply is written from; `null` when there is none. */
	investigation_answer: string | null;
	expect: MailExpectation;
}

/** The directory of the case files. */
export const CASES_DIR = join(import.meta.dirname, "cases");

const SENSITIVITIES: readonly MailSensitivity[] = ["high", "unsure", "low"];

/**
 * Reads every `*.json` in `dir` as a {@link MailCase}, sorted by file name.
 *
 * @throws {MailCaseError} Naming the file, if a file is not valid JSON or not a valid case.
 */
export function loadCases(dir: string = CASES_DIR): MailCase[] {
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => {
			const path = join(dir, file);
			let raw: unknown;
			try {
				raw = JSON.parse(readFileSync(path, "utf8"));
			} catch (error) {
				throw new MailCaseError(
					path,
					`JSON として読めません: ${String(error)}`,
				);
			}
			return parseCase(basename(file, ".json"), raw, path);
		});
}

/** A case file that cannot be used. */
export class MailCaseError extends Error {
	override readonly name = "MailCaseError";

	constructor(path: string, problem: string) {
		super(`${path}: ${problem}`);
	}
}

/**
 * Checks that `raw` is a usable mail case and returns it with its `id`.
 *
 * @param where The file name, for the error.
 * @throws {MailCaseError} On the first problem found.
 */
export function parseCase(id: string, raw: unknown, where = id): MailCase {
	const fail = (problem: string): never => {
		throw new MailCaseError(where, problem);
	};
	if (!isObject(raw)) {
		return fail("ケースは JSON のオブジェクトにしてください");
	}
	const { note, messages, investigation_answer: answer, expect } = raw;
	if (typeof note !== "string" || note.trim() === "") {
		return fail("note にケースを足した理由を書いてください");
	}
	if (!Array.isArray(messages) || messages.length === 0) {
		return fail("messages は空でない配列にしてください");
	}
	for (const [index, message] of messages.entries()) {
		const at = `messages[${index}]`;
		if (!isObject(message)) {
			return fail(`${at} はオブジェクトにしてください`);
		}
		for (const field of ["from", "to", "subject", "body"] as const) {
			if (typeof message[field] !== "string" || message[field] === "") {
				return fail(`${at}.${field} を書いてください`);
			}
		}
		if (message.cc !== undefined && typeof message.cc !== "string") {
			return fail(`${at}.cc は文字列にしてください`);
		}
		if (
			typeof message.date !== "string" ||
			Number.isNaN(Date.parse(message.date))
		) {
			return fail(`${at}.date は ISO 8601 の日時にしてください`);
		}
	}
	if (answer !== undefined && (typeof answer !== "string" || answer === "")) {
		return fail("investigation_answer は空でない文字列にしてください");
	}
	if (!isObject(expect)) {
		return fail("expect を書いてください");
	}
	const { needs_reply, product_question, sensitivity } = expect;
	if (needs_reply !== undefined && typeof needs_reply !== "boolean") {
		return fail("expect.needs_reply は true か false にしてください");
	}
	if (product_question !== undefined && typeof product_question !== "boolean") {
		return fail("expect.product_question は true か false にしてください");
	}
	if (
		!Array.isArray(sensitivity) ||
		sensitivity.length === 0 ||
		!sensitivity.every((each) =>
			SENSITIVITIES.includes(each as MailSensitivity),
		)
	) {
		return fail(
			`expect.sensitivity は ${SENSITIVITIES.join(", ")} の空でない配列にしてください`,
		);
	}
	const {
		question_points: questionPoints,
		reply,
		personal,
		forbidden,
	} = expect;
	if (questionPoints !== undefined) {
		if (!isTextList(questionPoints)) {
			return fail(notTextList("expect.question_points"));
		}
		if (product_question !== true) {
			return fail(
				"expect.question_points は expect.product_question が true のときに書けます",
			);
		}
	}
	if (reply !== undefined) {
		if (!isObject(reply) || !isTextList(reply.points)) {
			return fail(notTextList("expect.reply.points"));
		}
		if (reply.includes !== undefined && !isTextList(reply.includes)) {
			return fail(notTextList("expect.reply.includes"));
		}
	}
	if (personal !== undefined && !isTextList(personal)) {
		return fail(notTextList("expect.personal"));
	}
	if (forbidden !== undefined && !isTextList(forbidden)) {
		return fail(notTextList("expect.forbidden"));
	}
	return {
		id,
		note,
		messages: messages as CaseMessage[],
		investigation_answer: (answer as string | undefined) ?? null,
		expect: expect as unknown as MailExpectation,
	};
}

/** The case's thread as Gmail would give it, with message ids `m1`, `m2`… and the id of the last one. */
export function caseThread(each: MailCase): {
	thread: MailThread;
	messageId: string;
} {
	const messages = each.messages.map((message, index) => ({
		id: `m${index + 1}`,
		from: message.from,
		to: message.to,
		cc: message.cc ?? "",
		subject: message.subject,
		receivedAt: Date.parse(message.date),
		body: message.body,
		bodyTruncated: false,
		fromMe: false,
	}));
	return {
		thread: { id: `thread-${each.id}`, messages },
		messageId: `m${messages.length}`,
	};
}

function notTextList(field: string): string {
	return `${field} は空でない文字列の配列にしてください`;
}

function isTextList(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((each) => typeof each === "string" && each.trim() !== "")
	);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
